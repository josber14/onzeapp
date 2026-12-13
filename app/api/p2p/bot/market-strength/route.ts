import { NextRequest } from "next/server";
import { cookies } from "next/headers";
import { verifySessionToken } from "@/lib/session";
import { BinanceP2PClient, getBinanceCredentials } from "@/lib/p2p-bot/binance-adapter";
import { normalizeBinanceAd } from "@/lib/p2p-bot/engine";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

async function getSession() {
  const cookieStore = await cookies();
  const token = cookieStore.get("onze_session")?.value;
  return verifySessionToken(token);
}

// dic 2026, pedido explícito del usuario: vista de mercado APARTE (no por
// anuncio) que suma el capital TOTAL ofrecido en Venta (otra gente vendiendo
// USDT = oferta) contra el total pedido en Compra (otra gente comprando
// USDT = demanda), para todo el mercado de una moneda -- la idea es que un
// desequilibrio grande entre los dos lados sugiere hacia dónde hay presión
// de precio (más demanda que oferta -> presión a que el precio suba, y
// viceversa). Es un indicador direccional simple, de solo lectura -- NUNCA
// toca ni guarda nada de ningún anuncio.
async function fetchSideTotal(client: BinanceP2PClient, fiat: string, tradeTypeForApi: "SELL" | "BUY", pages: number) {
  const pageNums = Array.from({ length: pages }, (_, i) => i + 1);
  const pageResults = await Promise.all(
    pageNums.map((page) => client.getOnlineAds({ asset: "USDT", fiat, tradeType: tradeTypeForApi, rows: 20, page, payTypes: [] }))
  );
  const combined = pageResults.flatMap((p: any) => p?.data ?? []);
  const list = combined
    .map(normalizeBinanceAd)
    .filter((c: any) => !c.userType || c.userType === "merchant");
  const totalCapital = list.reduce((sum: number, c: any) => sum + Number(c.lastQuantity || 0), 0);
  const ventaSide = tradeTypeForApi === "BUY"; // misma convención ya usada en market-explore
  const sorted = [...list].sort((a: any, b: any) => (ventaSide ? Number(a.price) - Number(b.price) : Number(b.price) - Number(a.price)));
  const bestPrice = sorted.length ? Number(sorted[0].price) : null;
  return { totalCapital, count: list.length, bestPrice };
}

async function fetchFiatStrength(client: BinanceP2PClient, fiat: string, pages: number) {
  const [venta, compra] = await Promise.all([
    fetchSideTotal(client, fiat, "BUY", pages),
    fetchSideTotal(client, fiat, "SELL", pages),
  ]);
  const total = venta.totalCapital + compra.totalCapital;
  const compraShare = total > 0 ? compra.totalCapital / total : 0.5;
  let direction: "up" | "down" | "balanced" = "balanced";
  if (compraShare >= 0.6) direction = "up";
  else if (compraShare <= 0.4) direction = "down";
  return { fiat, venta, compra, compraShare, direction };
}

export async function GET(req: NextRequest) {
  try {
    const session = await getSession();
    if (!session?.tenantId) {
      return Response.json({ ok: false, error: "No autorizado" }, { status: 401 });
    }

    const { searchParams } = new URL(req.url);
    const label = searchParams.get("label") || "ONZE";
    const fiatParam = searchParams.get("fiat");
    const fiats = fiatParam ? [fiatParam.toUpperCase()] : ["CLP", "VES"];
    const pages = Math.min(5, Math.max(1, Number(searchParams.get("pages")) || 5));

    const creds = await getBinanceCredentials(session.tenantId, label);
    if (!creds) {
      return Response.json({ ok: false, error: "Sin credenciales Binance" });
    }
    const client = new BinanceP2PClient(creds.apiKey, creds.secretKey);

    const results = await Promise.all(fiats.map((fiat) => fetchFiatStrength(client, fiat, pages)));
    return Response.json({ ok: true, results });
  } catch (e: any) {
    return Response.json({ ok: false, error: e?.message || "Error desconocido" }, { status: 500 });
  }
}
