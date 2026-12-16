import { BinanceP2PClient } from "./binance-adapter";
import { BybitP2PClient } from "./bybit-adapter";
import { OkxP2PClient } from "./okx-adapter";
import { prisma } from "@/lib/prisma";

type BotExchange = "binance" | "bybit" | "okx";

const cache = new Map<string, { data: any; expiresAt: number }>();

function getCached<T>(key: string): T | null {
  const entry = cache.get(key);
  if (!entry) return null;
  if (Date.now() > entry.expiresAt) {
    cache.delete(key);
    return null;
  }
  return entry.data as T;
}

function setCache(key: string, data: any, ttlMs: number) {
  cache.set(key, { data, expiresAt: Date.now() + ttlMs });
}

async function getClient(exchange: BotExchange, tenantId: number, label = "ONZE") {
  if (exchange === "binance") {
    const creds = await prisma.binanceCredentials.findFirst({
      where: { tenantId, isActive: true, label },
      orderBy: { id: "asc" },
    });
    if (!creds) throw new Error("Sin credenciales Binance configuradas");
    return { client: new BinanceP2PClient(creds.apiKey, creds.secretKey) as any, exchange };
  }
  if (exchange === "bybit") {
    const creds = await prisma.bybitCredentials.findFirst({
      where: { tenantId, isActive: true, label },
      orderBy: { id: "asc" },
    });
    if (!creds) throw new Error("Sin credenciales Bybit configuradas");
    return { client: new BybitP2PClient(creds.apiKey, creds.secretKey) as any, exchange };
  }
  if (exchange === "okx") {
    // Credenciales de OKX en texto plano, igual que en runOkxCycle (engine.ts)
    // -- OkxCredentials no tiene campos cifrados, ver prisma/schema.prisma.
    const creds = await prisma.okxCredentials.findFirst({
      where: { tenantId, isActive: true, label },
      orderBy: { id: "asc" },
    });
    if (!creds) throw new Error("Sin credenciales OKX configuradas");
    return { client: new OkxP2PClient(creds.apiKey, creds.secretKey, creds.passphrase || "") as any, exchange };
  }
  throw new Error("Exchange no soportado: " + exchange);
}

// Restaurada (sep 2026): se había borrado junto con el Oráculo de Mercado
// (que sí gastaba de más, escribiendo un snapshot en cada ciclo del bot),
// pero el selector "Elegir" comerciante (Excluir comerciantes / Comerciantes
// con los que puedo igualar precio, en la config de cada anuncio) TAMBIÉN
// la usaba para traer la lista de comerciantes en vivo -- quedó rota
// (fetch a una ruta borrada, "Unexpected token '<' ... is not valid JSON")
// hasta este arreglo. A diferencia del Oráculo, esto NO escribe nada a la
// base de datos ni corre solo -- solo se llama cuando el usuario abre ese
// selector puntual, así que no reintroduce el gasto que se eliminó.
export async function fetchLiveMarket(exchange: BotExchange, tenantId: number, side: "0" | "1" = "1", label = "ONZE") {
  const cacheKey = `market:${tenantId}:${label}:${exchange}:${side}`;
  const cached = getCached<{ competitors: any[]; totalCompetitors: number; cycleAt: string; ourAd: null; targetPrice: null }>(cacheKey);
  if (cached) return cached;

  const { client } = await getClient(exchange, tenantId, label);

  let rawCompetitors: any[] = [];
  if (exchange === "binance") {
    for (let page = 1; page <= 2; page++) {
      const res = await client.getOnlineAds({
        asset: "USDT", fiat: "CLP", tradeType: side === "1" ? "BUY" : "SELL", rows: 20, page, payTypes: [],
      });
      const pageData = res?.data ?? [];
      if (pageData.length > 0) rawCompetitors = rawCompetitors.concat(pageData);
      if (pageData.length === 0) break;
    }
    rawCompetitors = rawCompetitors.map(normalizeBinanceAd);
  } else if (exchange === "okx") {
    // side="1" acá siempre significa "competidores que venden" (mismo
    // significado que tradeType:"BUY" en Binance -- ver AGENTS.md sobre esa
    // confusión histórica), o sea sellAds de OKX -- igual que getCompetitors
    // en engine.ts (runOkxCycle), 2 páginas en paralelo, CLP fijo (OKX es
    // CLP-only, ver AGENTS.md).
    const [p1, p2] = await Promise.all([
      client.getMarketplaceList(side === "1" ? "sell" : "buy", "USDT", "CLP", 1),
      client.getMarketplaceList(side === "1" ? "sell" : "buy", "USDT", "CLP", 2),
    ]);
    rawCompetitors = [...(p1?.data?.[0]?.sellAds || p1?.data?.[0]?.buyAds || []), ...(p2?.data?.[0]?.sellAds || p2?.data?.[0]?.buyAds || [])];
    rawCompetitors = rawCompetitors.map(normalizeOkxAd);
  } else {
    const res = await client.getOnlineAds({
      tokenId: "USDT", currencyId: "CLP", side,
    });
    rawCompetitors = res?.result?.items ?? [];
    rawCompetitors = rawCompetitors.map(normalizeBybitAd);
  }

  const competitors = rawCompetitors
    .sort((a: any, b: any) => Number(a.price) - Number(b.price))
    .slice(0, 200)
    .map((c: any, i: number) => ({
      rank: i + 1,
      nickName: c.nickName || c.advertiser?.nickName || "",
      price: Number(c.price),
      minAmount: Number(c.minAmount ?? c.minSingleTransAmount ?? 0),
      maxAmount: Number(c.maxAmount ?? c.maxSingleTransAmount ?? 0),
      available: Number(c.lastQuantity ?? c.quantity ?? c.surplusAmount ?? 0),
      orderCount: Number(c.orderCount ?? c.monthOrderCount ?? 0),
      completionRate: Number(c.completionRate ?? c.monthFinishRate ?? 0),
      paymentMethods: (c.paymentMethods || c.tradeMethods || []).map((pm: any) => ({
        name: pm.name || pm.tradeMethodName || pm.paymentMethodName || String(pm),
        identifier: pm.identifier || pm.paymentMethodId || "",
      })),
    }));

  const result = {
    competitors,
    totalCompetitors: competitors.length,
    cycleAt: new Date().toISOString(),
    ourAd: null,
    targetPrice: null,
  };

  setCache(cacheKey, result, 6000);
  return result;
}

function normalizeBinanceAd(ad: any): any {
  const adv = ad.adv ?? ad;
  const advertiser = ad.advertiser ?? {};
  return {
    id: adv.advNo ?? adv.adNo ?? adv.id ?? "",
    tokenId: adv.asset ?? "USDT",
    currencyId: adv.fiatUnit ?? adv.fiat ?? "CLP",
    side: adv.tradeType === "SELL" ? 1 : adv.tradeType === "BUY" ? 0 : (adv.side ?? 1),
    price: Number(adv.price) || 0,
    lastQuantity: Number(adv.surplusAmount ?? adv.tradableQuantity ?? adv.lastQuantity ?? adv.quantity ?? 0),
    quantity: Number(adv.surplusAmount ?? adv.tradableQuantity ?? adv.lastQuantity ?? adv.quantity ?? 0),
    minAmount: Number(adv.minSingleTransAmount ?? adv.minAmount ?? 0),
    maxAmount: Number(adv.maxSingleTransAmount ?? adv.maxAmount ?? 0),
    paymentMethods: (adv.tradeMethods ?? adv.paymentMethods ?? []).map((pm: any) => ({
      name: pm.tradeMethodName ?? pm.paymentMethodName ?? pm.name ?? String(pm),
      identifier: pm.paymentMethodId ?? pm.identifier ?? pm.payType ?? "",
    })),
    payments: (adv.tradeMethods ?? adv.paymentMethods ?? []).map((pm: any) =>
      pm.paymentMethodId ?? pm.identifier ?? pm.payType ?? String(pm)
    ),
    orderCount: Number(advertiser.monthOrderCount ?? adv.orderCount ?? 0),
    completionRate: Number(advertiser.monthFinishRate ?? adv.completionRate ?? 0),
    nickName: advertiser.nickName ?? adv.nickName ?? "",
    userType: advertiser.userType ?? "",
  };
}

function normalizeOkxAd(ad: any): any {
  const creator = ad.creator ?? {};
  return {
    id: ad.adId ?? ad.id ?? "",
    tokenId: ad.cryptoCurrency ?? "USDT",
    currencyId: ad.fiatCurrency ?? "CLP",
    side: 1,
    price: Number(ad.unitPrice ?? ad.price) || 0,
    lastQuantity: Number(ad.availableAmount ?? 0),
    quantity: Number(ad.availableAmount ?? 0),
    minAmount: Number(ad.minOrderSize ?? ad.minAmountPerOrder ?? 0),
    maxAmount: Number(ad.maxOrderSize ?? ad.maxAmountPerOrder ?? 0),
    paymentMethods: (ad.paymentMethods ?? []).map((pm: any) => ({
      name: pm.name ?? String(pm),
      identifier: pm.paymentMethodId ?? pm.identifier ?? String(pm),
    })),
    payments: (ad.paymentMethods ?? []).map((pm: any) => pm.paymentMethodId ?? pm.identifier ?? String(pm)),
    orderCount: Number(creator.completedOrders ?? 0),
    completionRate: Number(creator.completionRate ?? creator.completionRate30Day ?? 0),
    nickName: creator.nickName ?? "",
    userType: creator.type ?? "",
  };
}

function normalizeBybitAd(ad: any): any {
  return {
    id: ad.id ?? ad.itemId ?? ad.adId ?? "",
    tokenId: ad.tokenId ?? "USDT",
    currencyId: ad.currencyId ?? "CLP",
    side: ad.side === 0 ? 0 : 1,
    price: Number(ad.price) || 0,
    lastQuantity: Number(ad.quantity ?? ad.maxQuantity ?? 0),
    quantity: Number(ad.quantity ?? 0),
    minAmount: Number(ad.minAmount ?? 0),
    maxAmount: Number(ad.maxAmount ?? 0),
    paymentMethods: (ad.paymentMethods ?? []).map((pm: any) => ({
      name: pm.name ?? String(pm),
      identifier: pm.identifier ?? String(pm),
    })),
    payments: (ad.paymentMethods ?? []).map((pm: any) => pm.identifier ?? String(pm)),
    orderCount: Number(ad.orderCount ?? 0),
    completionRate: Number(ad.completionRate ?? 0),
    nickName: ad.nickName ?? ad.advertiser?.nickName ?? "",
    userType: ad.userType ?? "",
  };
}

export async function fetchLiveOrders(exchange: BotExchange, tenantId: number, limit = 50, label = "ONZE") {
  // Bug real confirmado en vivo (sep 2026): esta clave de caché NO incluía
  // tenantId ni label -- dos pestañas/cuentas pidiendo órdenes del mismo
  // exchange casi al mismo tiempo podían recibir la lista de la OTRA cuenta
  // durante la ventana de 6s. Muy probablemente la causa real de la alarma
  // de "orden nueva" sonando sin que llegara ninguna orden.
  const cacheKey = `orders:${tenantId}:${label}:${exchange}:${limit}`;
  const cached = getCached<{ orders: any[] }>(cacheKey);
  if (cached) return cached;

  const { client } = await getClient(exchange, tenantId, label);

  let orders: any[] = [];
  if (exchange === "binance") {
    // Bug real confirmado en vivo (dic 2026, reportado por el usuario: "no
    // me sale las compras solo las ventas" en Panel P2P): esta llamada no
    // pasaba tradeType, y getOrders() en binance-adapter.ts por defecto usa
    // "SELL" cuando no se lo pasan -- así que esta función SIEMPRE devolvía
    // solo el lado Venta, sin importar la cuenta/fiat (afecta también al
    // dashboard principal, que reusa este mismo fetch). Se pide Venta y
    // Compra en paralelo y se combinan, igual que ya hacen otros puntos del
    // código (ver app/api/p2p/bot/orders/route.ts, acción "verify").
    const [sellRes, buyRes] = await Promise.all([
      client.getOrders({ page: 1, rows: limit, tradeType: "SELL" }),
      client.getOrders({ page: 1, rows: limit, tradeType: "BUY" }),
    ]);
    const sellOk = Array.isArray(sellRes?.data);
    const buyOk = Array.isArray(buyRes?.data);
    if (sellOk || buyOk) {
      orders = [...(sellOk ? sellRes.data : []), ...(buyOk ? buyRes.data : [])];
    } else {
      const err = sellRes?.error || sellRes?.message || buyRes?.error || buyRes?.message || "error desconocido";
      throw new Error(`Binance API: ${err}`);
    }
  } else {
    const res = await client.getOrders({ page: 1, size: limit });
    orders = res?.result?.items ?? [];
  }

  const mapped = orders.map((o: any) => {
    const rawStatus = o.orderStatus ?? o.status ?? "";
    return {
    id: o.orderNumber ?? o.orderNo ?? o.id ?? o.orderId ?? "",
    orderNumber: o.orderNumber ?? o.orderNo ?? o.id ?? o.orderId ?? "",
    exchange,
    tradeType: o.tradeType === "BUY" || o.side === 0 ? "BUY" : "SELL",
    asset: o.asset ?? o.tokenId ?? "USDT",
    fiat: o.fiat ?? o.currencyId ?? "CLP",
    amount: Number(o.amount ?? o.quantity ?? 0),
    unitPrice: Number(o.price ?? o.unitPrice ?? 0),
    totalPrice: Number(o.totalPrice ?? Number(o.amount ?? 0) * Number(o.price ?? 0)),
    status: rawStatus === "COMPLETED" || rawStatus === 50 || rawStatus === "completed" ? "completed"
      : rawStatus === "CANCELLED" || rawStatus === "CANCELLED_BY_SYSTEM" || rawStatus === 60 || rawStatus === "cancelled" ? "cancelled"
      : rawStatus === "PAID" || rawStatus === "BUYER_PAYED" || rawStatus === 30 ? "paid"
      : rawStatus === "APPEALED" || rawStatus === 40 ? "appealed"
      : rawStatus === "TRADING" || rawStatus === 20 ? "pending"
      : "pending",
    group: rawStatus === "COMPLETED" || rawStatus === 50 || rawStatus === "completed" ? "completed"
      : rawStatus === "CANCELLED" || rawStatus === "CANCELLED_BY_SYSTEM" || rawStatus === 60 || rawStatus === "cancelled" ? "cancelled"
      : rawStatus === "PAID" || rawStatus === "BUYER_PAYED" || rawStatus === 30 ? "pending"
      : "pending",
    counterparty: o.advertiser?.nickName ?? o.nickName ?? o.counterPartNickName ?? o.counterpartNickName ?? o.targetNickName ?? "",
    createdAt: o.createTime ?? o.createdAt ?? o.createDate ?? "",
    paymentMethod: o.payMethodName ?? o.paymentMethod ?? "",
    payTime: Number(o.payTime ?? o.paymentTime ?? o.payWindow ?? 15),
    verified: o.additionalKycVerify === 2 || o.additionalKycVerify === true || o.additionalKycVerify === "2",
    };
  });

  const result = { orders: mapped };
  setCache(cacheKey, result, 5000);
  return result;
}
