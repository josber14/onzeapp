import { NextRequest } from "next/server";
import { cookies } from "next/headers";
import { verifySessionToken } from "@/lib/session";
import { prisma } from "@/lib/prisma";
import { BinanceP2PClient, getBinanceCredentials } from "@/lib/p2p-bot/binance-adapter";
import { normalizeBinanceAd } from "@/lib/p2p-bot/engine";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

async function getSession() {
  const cookieStore = await cookies();
  const token = cookieStore.get("onze_session")?.value;
  return verifySessionToken(token);
}

// dic 2026, pedido explícito del usuario: antes de tocar los parámetros
// reales de un anuncio, quiere poder "simular" -- con un monto y un capital
// mínimo DISTINTOS para el lado Compra y el lado Venta, ver a cuánto está
// comprando y vendiendo el mercado AHORA (mismos filtros que usa el bot:
// comerciante verificado, mismo método de pago del anuncio) -- y de ahí
// calcular la diferencia % para decidir la estrategia antes de guardar nada.
// Es de SOLO LECTURA: no modifica ningún anuncio ni guarda nada en la DB
// (el guardado real pasa por /api/p2p/bot/ads, ya existente, cuando el
// usuario aprieta "Aplicar" en el panel).
export async function GET(req: NextRequest) {
  try {
    const session = await getSession();
    if (!session?.tenantId) {
      return Response.json({ ok: false, error: "No autorizado" }, { status: 401 });
    }

    const { searchParams } = new URL(req.url);
    const localId = searchParams.get("id");
    const label = searchParams.get("label") || "ONZE";
    const compraAmount = searchParams.get("compraAmount") ? Number(searchParams.get("compraAmount")) : null;
    const compraMinCapital = searchParams.get("compraMinCapital") ? Number(searchParams.get("compraMinCapital")) : 0;
    const ventaAmount = searchParams.get("ventaAmount") ? Number(searchParams.get("ventaAmount")) : null;
    const ventaMinCapital = searchParams.get("ventaMinCapital") ? Number(searchParams.get("ventaMinCapital")) : 0;

    if (!localId) {
      return Response.json({ ok: false, error: "Falta el anuncio de referencia" }, { status: 400 });
    }

    const managedAd = await prisma.p2PBotAd.findFirst({
      where: { id: Number(localId), tenantId: session.tenantId, label },
    });
    if (!managedAd || !managedAd.adId) {
      return Response.json({ ok: false, error: "Anuncio no encontrado" }, { status: 404 });
    }

    const creds = await getBinanceCredentials(session.tenantId, label);
    if (!creds) {
      return Response.json({ ok: false, error: "Sin credenciales Binance" });
    }
    const client = new BinanceP2PClient(creds.apiKey, creds.secretKey);

    const fiat = String(managedAd.fiat || "CLP").toUpperCase();

    // Mismos métodos de pago que tiene publicados ESTE anuncio en Binance
    // (igual que el filtro "Mismos del anuncio" que ya usa el motor del bot
    // para Compra/Venta) -- así la simulación usa exactamente los mismos
    // comerciantes con los que el anuncio real podría competir.
    let ourPayMethods: string[] = [];
    try {
      const detailRes: any = await client.getAdDetail(String(managedAd.adId));
      const detail = detailRes?.data ?? detailRes;
      const methods = detail?.tradeMethods || [];
      const ids = methods.map((p: any) => String(p.identifier ?? p.payType ?? ""));
      const names = methods.map((p: any) => String(p.tradeMethodName ?? p.identifier ?? ""));
      ourPayMethods = [...new Set([...ids, ...names])].filter(Boolean);
    } catch (e: any) {
      return Response.json({ ok: false, error: `No se pudo leer el anuncio en Binance: ${e.message}` });
    }

    async function fetchSide(tradeTypeForApi: "SELL" | "BUY", amount: number | null, minCapital: number) {
      const [page1, page2] = await Promise.all([
        client.getOnlineAds({ asset: "USDT", fiat, tradeType: tradeTypeForApi, rows: 20, page: 1, payTypes: [], ...(amount ? { transAmount: amount } : {}) }),
        client.getOnlineAds({ asset: "USDT", fiat, tradeType: tradeTypeForApi, rows: 20, page: 2, payTypes: [], ...(amount ? { transAmount: amount } : {}) }),
      ]);
      const combined = [...(page1?.data ?? []), ...(page2?.data ?? [])];
      let list = combined.map(normalizeBinanceAd);
      if (ourPayMethods.length > 0) {
        list = list.filter((c: any) => {
          const cmpAll = [
            ...(c.payments || []).map((p: any) => String(p)),
            ...(c.paymentMethods || []).map((p: any) => String(p)),
          ];
          return cmpAll.some((p: string) => ourPayMethods.includes(p));
        });
      }
      list = list.filter((c: any) => {
        if (c.userType && c.userType !== "merchant") return false;
        if (minCapital > 0) {
          const cap = Number(c.lastQuantity ?? c.surplusAmount ?? c.tradableQuantity ?? c.quantity ?? 0);
          if (cap < minCapital) return false;
        }
        return true;
      });
      return list;
    }

    // Compra (nosotros compradores): la API usa tradeType="SELL" para
    // devolver los anuncios de COMPRA reales de otros usuarios (mismo quirk
    // ya documentado y confirmado en vivo en engine.ts). El precio relevante
    // para competir como comprador es el MÁS ALTO de la lista filtrada (a
    // ese hay que ganarle pagando más).
    // Venta (nosotros vendedores): tradeType="BUY" trae los anuncios de
    // VENTA reales. El precio relevante es el MÁS BAJO (a ese hay que
    // ganarle cobrando menos).
    const [compraList, ventaList] = await Promise.all([
      fetchSide("SELL", compraAmount, compraMinCapital),
      fetchSide("BUY", ventaAmount, ventaMinCapital),
    ]);
    compraList.sort((a: any, b: any) => Number(b.price) - Number(a.price));
    ventaList.sort((a: any, b: any) => Number(a.price) - Number(b.price));

    const compraTop = compraList[0] || null;
    const ventaTop = ventaList[0] || null;
    const compraPrice = compraTop ? Number(compraTop.price) : null;
    const ventaPrice = ventaTop ? Number(ventaTop.price) : null;
    const diffPct = compraPrice && ventaPrice ? ((ventaPrice - compraPrice) / compraPrice) * 100 : null;

    return Response.json({
      ok: true,
      fiat,
      compra: compraTop ? { price: compraPrice, nickName: compraTop.nickName, capital: Number(compraTop.lastQuantity || 0), count: compraList.length } : { price: null, count: 0 },
      venta: ventaTop ? { price: ventaPrice, nickName: ventaTop.nickName, capital: Number(ventaTop.lastQuantity || 0), count: ventaList.length } : { price: null, count: 0 },
      diffPct,
    });
  } catch (error: any) {
    return Response.json({ ok: false, error: error.message }, { status: 500 });
  }
}
