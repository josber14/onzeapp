import { NextRequest } from "next/server";
import { cookies } from "next/headers";
import { verifySessionToken } from "@/lib/session";
import { prisma } from "@/lib/prisma";
import { BinanceP2PClient, getBinanceCredentials } from "@/lib/p2p-bot/binance-adapter";
import { BybitP2PClient, getBybitCredentials } from "@/lib/p2p-bot/bybit-adapter";
import { OkxP2PClient, getOkxCredentials } from "@/lib/p2p-bot/okx-adapter";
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

    // dic 2026, pedido explícito del usuario ("explorador de mercado" más
    // profundo): modo Avanzado -- en vez de 1 solo monto por lado, compara
    // VARIOS montos a la vez (ej. Venta en 1.000.000 y 500.000, Compra en
    // 50.000 y 100.000) para encontrar dónde está el mejor margen. Son
    // parámetros NUEVOS y OPCIONALES -- si no vienen, el comportamiento de
    // siempre (1 monto por lado, un solo resultado) queda intacto.
    function parseAmountsList(raw: string | null): number[] {
      if (!raw) return [];
      const nums = raw.split(",").map((s) => Number(s.trim())).filter((n) => Number.isFinite(n) && n > 0);
      // Tope duro de 6 montos únicos por lado -- cada uno es 2 llamadas al
      // endpoint público de Binance (2 páginas), no tiene sentido pedir
      // decenas de una sola consulta manual.
      return [...new Set(nums)].slice(0, 6);
    }
    const ventaAmountsList = parseAmountsList(searchParams.get("ventaAmounts"));
    const compraAmountsList = parseAmountsList(searchParams.get("compraAmounts"));
    // dic 2026, pedido explícito del usuario: el monitor en vivo del panel
    // ahora quiere ver el Top 5 de cada lado DESDE EL PRINCIPIO, sin que la
    // operadora tenga que elegir un Límite primero ("que aparezca con los
    // competidores... sin límites ni nada eso"). `wantCandidates=1` (lo
    // manda SOLO ese monitor) activa el modo Avanzado igual sin montos --
    // cada lado sin lista propia usa `[null]` (sin filtro de monto, Top 5
    // de TODO el mercado para ese método de pago). No cambia nada para el
    // Explorador viejo (modo Avanzado de Compra), que nunca manda este flag.
    const wantCandidates = searchParams.get("wantCandidates") === "1";
    const isMatrixMode = ventaAmountsList.length > 0 || compraAmountsList.length > 0 || wantCandidates;
    const ventaEntries: (number | null)[] = ventaAmountsList.length > 0 ? ventaAmountsList : (wantCandidates ? [null] : []);
    const compraEntries: (number | null)[] = compraAmountsList.length > 0 ? compraAmountsList : (wantCandidates ? [null] : []);
    // "Banco" (dic 2026, pedido explícito del usuario): un selector único
    // (al lado del ecualizador en el monitor en vivo) para ver el Top 5 de
    // un método de pago/banco específico (ej. "Mercantil") en vez del
    // filtro "mismos métodos del anuncio" de siempre -- útil para armar la
    // estrategia banco por banco a medida que se agreguen más. Si no viene,
    // el comportamiento de siempre (mismos métodos del anuncio) sigue igual.
    const payTypeFilter = searchParams.get("payType") || null;

    if (!localId) {
      return Response.json({ ok: false, error: "Falta el anuncio de referencia" }, { status: 400 });
    }

    const managedAd = await prisma.p2PBotAd.findFirst({
      where: { id: Number(localId), tenantId: session.tenantId, label },
    });
    if (!managedAd || !managedAd.adId) {
      return Response.json({ ok: false, error: "Anuncio no encontrado" }, { status: 404 });
    }

    const fiat = String(managedAd.fiat || "CLP").toUpperCase();
    const exchange = String(managedAd.exchange || "binance").toLowerCase();

    // dic 2026, bug real reportado por el usuario ("en bybit no me sale el
    // top 5 y en okx tampoco"): este endpoint nació pensado solo para
    // Binance (credenciales/cliente hardcodeados) -- para un anuncio de
    // Bybit u OKX, `getBinanceCredentials` buscaba credenciales de Binance
    // que no tenían por qué existir para ese label, el fetch fallaba con
    // "Sin credenciales Binance", y el panel (botFetchLiveMonitorTop5, ver
    // part-04.js) se queda pegado en "Buscando competidores…" para siempre
    // porque silenciosamente no actualiza nada cuando `ok:false`. Se agrega
    // soporte real a los otros dos exchanges, reusando los mismos clientes
    // ya probados en engine.ts (motor real de precios) -- NO se inventa
    // ningún endpoint nuevo.
    //
    // Alcance de este arreglo, explicado para no prometer de más: Bybit y
    // OKX, en el motor real (engine.ts), hoy SOLO corren el ciclo de VENTA
    // (no existe un equivalente a processBuyAds para ellos) -- acá se
    // refleja lo mismo: Top 5 Compra para un anuncio Bybit/OKX queda vacío
    // a propósito (no roto, simplemente no implementado todavía, igual que
    // el bot real). Tampoco se filtra por método de pago para estos dos
    // (el bot real de OKX tampoco lo hace; para Bybit se deja para una
    // próxima sesión en vez de arriesgar un filtro adivinado que vuelva a
    // dejar la lista vacía) -- muestran el Top 5 general del mercado.
    let client: BinanceP2PClient | BybitP2PClient | OkxP2PClient;
    let ourPayMethods: string[] = [];
    if (exchange === "bybit") {
      const bybitCreds = await getBybitCredentials(session.tenantId, label);
      if (!bybitCreds) return Response.json({ ok: false, error: "Sin credenciales Bybit" });
      client = new BybitP2PClient(bybitCreds.apiKey, bybitCreds.secretKey);
    } else if (exchange === "okx") {
      const okxCreds = await getOkxCredentials(session.tenantId, label);
      if (!okxCreds || !okxCreds.passphrase) return Response.json({ ok: false, error: "Sin credenciales OKX" });
      client = new OkxP2PClient(okxCreds.apiKey, okxCreds.secretKey, okxCreds.passphrase);
    } else {
      const creds = await getBinanceCredentials(session.tenantId, label);
      if (!creds) return Response.json({ ok: false, error: "Sin credenciales Binance" });
      client = new BinanceP2PClient(creds.apiKey, creds.secretKey);

      // Mismos métodos de pago que tiene publicados ESTE anuncio en Binance
      // (igual que el filtro "Mismos del anuncio" que ya usa el motor del
      // bot para Compra/Venta) -- así la simulación usa exactamente los
      // mismos comerciantes con los que el anuncio real podría competir.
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
    }

    async function fetchSideBinance(tradeTypeForApi: "SELL" | "BUY", amount: number | null, minCapital: number, pages: number) {
      const binanceClient = client as BinanceP2PClient;
      const pageNums = Array.from({ length: pages }, (_, i) => i + 1);
      const pageResults = await Promise.all(
        pageNums.map((page) =>
          binanceClient.getOnlineAds({ asset: "USDT", fiat, tradeType: tradeTypeForApi, rows: 20, page, payTypes: [], ...(amount ? { transAmount: amount } : {}) })
        )
      );
      const combined = pageResults.flatMap((p: any) => p?.data ?? []);
      let list = combined.map(normalizeBinanceAd);
      // "cuando coloco todos debe salir la lista principal de binance"
      // (dic 2026, bug real reportado por el usuario): el pad "Banco" en
      // "Todos" mandaba simplemente SIN payType, pero acá abajo, sin
      // payType, el código caía al filtro de siempre (métodos del PROPIO
      // anuncio, ourPayMethods) -- para un anuncio de un banco puntual
      // (ej. Banco Estado) "Todos" terminaba mostrando el mismo Top 5 de
      // Banco Estado de nuevo, nunca la lista general. "__ALL__" es la
      // señal explícita de "sin ningún filtro de método de pago" -- salta
      // los dos filtros de abajo.
      if (payTypeFilter === "__ALL__") {
        // sin filtro: lista general del mercado, tal cual la deja Binance.
      } else if (payTypeFilter) {
        // "Banco" elegido a mano en el monitor en vivo -- reemplaza el
        // filtro de siempre (métodos del anuncio) por ESE método puntual,
        // comparación sin mayúsculas/minúsculas (los identificadores de
        // Binance no siempre coinciden exacto en case).
        const wanted = payTypeFilter.toLowerCase();
        list = list.filter((c: any) => {
          const cmpAll = [
            ...(c.payments || []).map((p: any) => String(p)),
            ...(c.paymentMethods || []).map((p: any) => String(p)),
          ];
          return cmpAll.some((p: string) => p.toLowerCase() === wanted);
        });
      } else if (ourPayMethods.length > 0) {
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

    // Bybit: mismo endpoint (`item/online`) y misma forma de los campos
    // (price/nickName/lastQuantity/minAmount/maxAmount) que ya usa
    // runBybitCycle en engine.ts para el precio real -- no hace falta
    // normalizar nada, topOf/topN de abajo ya los leen tal cual.
    async function fetchSideBybit(ventaSide: boolean, minCapital: number): Promise<any[]> {
      if (!ventaSide) return []; // Compra: no implementado todavía (ver nota de alcance arriba)
      const bybitClient = client as BybitP2PClient;
      let raw: any[] = [];
      try {
        const pageRes = await bybitClient.getOnlineAds({ tokenId: "USDT", currencyId: fiat, side: "1", page: "1", size: "100" });
        raw = pageRes?.result?.items || [];
      } catch (e: any) {
        throw new Error(`Bybit getOnlineAds: ${e.message}`);
      }
      if (minCapital <= 0) return raw;
      return raw.filter((c: any) => Number(c.lastQuantity ?? c.quantity ?? 0) >= minCapital);
    }

    // OKX: la forma de los campos es distinta (unitPrice, creator.nickName,
    // availableAmount -- ver runOkxCycle en engine.ts) -- se normaliza acá a
    // la misma forma común que ya esperan topOf/topN.
    async function fetchSideOkx(ventaSide: boolean, minCapital: number): Promise<any[]> {
      if (!ventaSide) return []; // Compra: no implementado todavía (ver nota de alcance arriba)
      const okxClient = client as OkxP2PClient;
      let raw: any[] = [];
      try {
        // dic 2026, bug real reportado por el usuario (Top 5 con
        // competidores repetidos): getMarketplaceList ya pide limit:100 (ver
        // okx-adapter.ts) -- el mercado real de OKX nunca llega a eso, así
        // que pedir una "página 2" devuelve EXACTAMENTE la misma página 1 de
        // nuevo (confirmado en vivo), no más competidores. Una sola llamada
        // alcanza.
        const p1 = await okxClient.getMarketplaceList("sell", "USDT", fiat, 1);
        raw = p1?.data?.[0]?.sellAds || [];
      } catch (e: any) {
        throw new Error(`OKX getMarketplaceList: ${e.message}`);
      }
      let list = raw.filter((c: any) => String(c.isOwner) !== "true");
      if (minCapital > 0) list = list.filter((c: any) => Number(c.availableAmount || 0) >= minCapital);
      return list.map((c: any) => ({
        price: Number(c.unitPrice),
        nickName: c.creator?.nickName || "",
        lastQuantity: Number(c.availableAmount || 0),
        minAmount: Number(c.minOrderSize || 0),
        maxAmount: Number(c.maxOrderSize || 0),
      }));
    }

    async function fetchSide(tradeTypeForApi: "SELL" | "BUY", amount: number | null, minCapital: number, pages: number = 2) {
      // Mismo quirk ya documentado arriba: tradeTypeForApi="BUY" = lado
      // VENTA nuestro (competidores vendiendo), "SELL" = lado COMPRA.
      if (exchange === "bybit") return fetchSideBybit(tradeTypeForApi === "BUY", minCapital);
      if (exchange === "okx") return fetchSideOkx(tradeTypeForApi === "BUY", minCapital);
      return fetchSideBinance(tradeTypeForApi, amount, minCapital, pages);
    }

    // Compra (nosotros compradores): la API usa tradeType="SELL" para
    // devolver los anuncios de COMPRA reales de otros usuarios (mismo quirk
    // ya documentado y confirmado en vivo en engine.ts). El precio relevante
    // para competir como comprador es el MÁS ALTO de la lista filtrada (a
    // ese hay que ganarle pagando más).
    // Venta (nosotros vendedores): tradeType="BUY" trae los anuncios de
    // VENTA reales. El precio relevante es el MÁS BAJO (a ese hay que
    // ganarle cobrando menos).
    function topOf(list: any[], ventaSide: boolean) {
      const sorted = [...list].sort((a: any, b: any) => ventaSide ? Number(a.price) - Number(b.price) : Number(b.price) - Number(a.price));
      return sorted[0] || null;
    }

    // dic 2026, pedido explícito del usuario: el monto que escribe ("1.000.000")
    // es solo el filtro para preguntarle a Binance "quién acepta transar esta
    // cantidad" -- el precio TOP que devuelve ese monto puede venir de un
    // competidor completamente distinto al que mejor precio tiene a un monto
    // más chico (ej. 50.000), porque cada competidor tiene su PROPIO límite
    // mínimo/máximo real de transacción. Para que el usuario pueda decidir en
    // qué límite conviene vender/comprar, no alcanza con el top 1 -- hace
    // falta ver varios candidatos CON su límite real (minAmount/maxAmount de
    // CADA uno, no el monto que se consultó).
    function topN(list: any[], ventaSide: boolean, n: number) {
      const sorted = [...list].sort((a: any, b: any) => ventaSide ? Number(a.price) - Number(b.price) : Number(b.price) - Number(a.price));
      return sorted.slice(0, n).map((c: any) => ({
        price: Number(c.price),
        nickName: c.nickName,
        capital: Number(c.lastQuantity || 0),
        minAmount: Number(c.minAmount || 0),
        maxAmount: Number(c.maxAmount || 0),
      }));
    }

    if (isMatrixMode) {
      // Modo Avanzado: 1 fetch por cada monto ÚNICO de cada lado (nunca por
      // combinación -- el cruce Venta×Compra se arma del lado del panel,
      // puramente aritmético sobre estos resultados ya traídos).
      // 5 páginas (igual que el modo "Mismos del anuncio" de engine.ts) --
      // con el filtro de método de pago aplicado localmente, 2 páginas se
      // quedan cortas para armar un top 10 confiable (mismo bug ya
      // documentado y resuelto en dic 2026 para ese otro modo).
      const [ventaFetched, compraFetched] = await Promise.all([
        Promise.all(ventaEntries.map((amt) => fetchSide("BUY", amt, ventaMinCapital, 5))),
        Promise.all(compraEntries.map((amt) => fetchSide("SELL", amt, compraMinCapital, 5))),
      ]);
      const ventaResults = ventaEntries.map((amt, i) => {
        const top = topOf(ventaFetched[i], true);
        const candidates = topN(ventaFetched[i], true, 10);
        return top
          ? { amount: amt, price: Number(top.price), nickName: top.nickName, capital: Number(top.lastQuantity || 0), count: ventaFetched[i].length, candidates }
          : { amount: amt, price: null, count: ventaFetched[i].length, candidates: [] };
      });
      const compraResults = compraEntries.map((amt, i) => {
        const top = topOf(compraFetched[i], false);
        const candidates = topN(compraFetched[i], false, 10);
        return top
          ? { amount: amt, price: Number(top.price), nickName: top.nickName, capital: Number(top.lastQuantity || 0), count: compraFetched[i].length, candidates }
          : { amount: amt, price: null, count: compraFetched[i].length, candidates: [] };
      });
      return Response.json({ ok: true, fiat, ventaResults, compraResults });
    }

    const [compraList, ventaList] = await Promise.all([
      fetchSide("SELL", compraAmount, compraMinCapital),
      fetchSide("BUY", ventaAmount, ventaMinCapital),
    ]);
    const compraTop = topOf(compraList, false);
    const ventaTop = topOf(ventaList, true);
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
