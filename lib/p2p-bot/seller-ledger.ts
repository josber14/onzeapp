import { prisma } from "@/lib/prisma";

// "Libro de ventas": ver el comentario del modelo P2PSellerSnapshot en
// schema.prisma. Esta foto se toma reusando la MISMA llamada de mercado que
// el bot ya hace cada ciclo para competir -- no agrega ninguna llamada nueva
// a Bybit/OKX, solo guarda lo que ya llegó.

type SellerInput = {
  sellerKey: string;
  nickName: string;
  orderCount: number;
  availableUsdt: number;
  price?: number;
  isOwner?: boolean;
  orderSizeEstimate?: number;
};

const lastSnapshotAt = new Map<string, number>();
// Antes 5 min -- bajado a 1 min (dic 2026, pedido explícito del usuario):
// un vendedor que repone su anuncio rápido después de vender puede "curar"
// la baja de USDT antes de la siguiente foto, perdiendo esa venta del todo
// en el estimado (ver computeSellerLedger). Con fotos más seguidas se
// pierden menos casos -- no es una solución perfecta (ningún exchange
// expone el historial real de otra cuenta), pero sí una mejora real.
const SNAPSHOT_INTERVAL_MS = 1 * 60 * 1000; // una foto cada 1 min por mercado
const PRUNE_INTERVAL_MS = 60 * 60 * 1000; // intento de poda cada 1h
const RETENTION_MS = 3 * 24 * 60 * 60 * 1000; // guarda 3 días de fotos
let lastPruneAt = 0;

export async function recordSellerSnapshot(
  tenantId: number,
  label: string,
  exchange: "bybit" | "okx",
  fiat: string,
  sellers: SellerInput[]
) {
  const throttleKey = `${tenantId}:${label}:${exchange}:${fiat}`;
  const now = Date.now();
  const last = lastSnapshotAt.get(throttleKey);
  if (last && now - last < SNAPSHOT_INTERVAL_MS) return;
  lastSnapshotAt.set(throttleKey, now);

  // Un mismo vendedor puede tener varios anuncios activos a la vez -- se
  // agrupan ANTES de guardar para que cada foto tenga una sola fila por
  // vendedor (si no, "última fila gana" al leer se vuelve ambiguo entre
  // varios anuncios de la misma cuenta en la misma foto).
  const grouped = new Map<
    string,
    { nickName: string; orderCount: number; availableUsdt: number; priceWeighted: number; adsCount: number; isOwner: boolean; orderSizeSum: number }
  >();
  for (const s of sellers) {
    if (!s.sellerKey) continue;
    const usdt = Number(s.availableUsdt) || 0;
    const price = Number(s.price) || 0;
    const orderSize = Number(s.orderSizeEstimate) || 0;
    const existing = grouped.get(s.sellerKey);
    if (existing) {
      existing.availableUsdt += usdt;
      existing.priceWeighted += price * usdt;
      existing.adsCount += 1;
      existing.orderCount = Math.max(existing.orderCount, Math.round(s.orderCount) || 0);
      existing.isOwner = existing.isOwner || !!s.isOwner;
      existing.orderSizeSum += orderSize;
    } else {
      grouped.set(s.sellerKey, {
        nickName: s.nickName || s.sellerKey,
        orderCount: Math.max(0, Math.round(s.orderCount) || 0),
        availableUsdt: usdt,
        priceWeighted: price * usdt,
        adsCount: 1,
        isOwner: !!s.isOwner,
        orderSizeSum: orderSize,
      });
    }
  }

  const rows = Array.from(grouped.entries()).map(([sellerKey, g]) => ({
    tenantId,
    label,
    exchange,
    fiat: fiat.toUpperCase(),
    sellerKey,
    nickName: g.nickName,
    orderCount: g.orderCount,
    availableUsdt: g.availableUsdt,
    avgPrice: g.availableUsdt > 0 ? g.priceWeighted / g.availableUsdt : 0,
    adsCount: g.adsCount,
    isOwner: g.isOwner,
    avgOrderSizeEstimate: g.adsCount > 0 ? g.orderSizeSum / g.adsCount : 0,
  }));
  if (rows.length === 0) return;

  try {
    await prisma.p2PSellerSnapshot.createMany({ data: rows });
  } catch (e) {
    // no debe romper el ciclo de precio por esto
  }

  if (now - lastPruneAt > PRUNE_INTERVAL_MS) {
    lastPruneAt = now;
    prisma.p2PSellerSnapshot
      .deleteMany({ where: { tenantId, exchange, fiat: fiat.toUpperCase(), capturedAt: { lt: new Date(now - RETENTION_MS) } } })
      .catch(() => {});
  }
}

export type SellerLedgerRow = {
  sellerKey: string;
  nickName: string;
  ordersInWindow: number;
  usdtSoldInWindow: number;
  currentAvailableUsdt: number;
  currentAvgPrice: number;
  currentAdsCount: number;
  sharePct: number;
  isSelf: boolean;
  isRoughEstimate: boolean;
};

// Recorre TODAS las fotos de la ventana en orden y por cada vendedor suma:
// - cuántas órdenes nuevas completó (orderCount subió)
// - cuánto USDT bajó su disponible EN LOS MISMOS pasos donde subieron
//   órdenes (eso es lo que realmente vendió -- una baja de USDT sin que
//   suban las órdenes es reposición/retiro de inventario, no una venta, y
//   no se cuenta).
export async function computeSellerLedger(
  tenantId: number,
  label: string,
  exchange: "bybit" | "okx",
  fiat: string,
  sinceMs: number
): Promise<SellerLedgerRow[]> {
  const snapshots = await prisma.p2PSellerSnapshot.findMany({
    where: { tenantId, label, exchange, fiat: fiat.toUpperCase(), capturedAt: { gte: new Date(sinceMs) } },
    orderBy: { capturedAt: "asc" },
    select: {
      sellerKey: true,
      nickName: true,
      orderCount: true,
      availableUsdt: true,
      avgPrice: true,
      adsCount: true,
      capturedAt: true,
      isOwner: true,
      avgOrderSizeEstimate: true,
    },
  });

  const bySeller = new Map<string, typeof snapshots>();
  for (const row of snapshots) {
    const arr = bySeller.get(row.sellerKey);
    if (arr) arr.push(row);
    else bySeller.set(row.sellerKey, [row]);
  }

  const result: SellerLedgerRow[] = [];
  for (const [sellerKey, rows] of bySeller) {
    let ordersInWindow = 0;
    let usdtSoldInWindow = 0;
    for (let i = 1; i < rows.length; i++) {
      const prev = rows[i - 1];
      const cur = rows[i];
      const orderDelta = cur.orderCount - prev.orderCount;
      if (orderDelta > 0) {
        ordersInWindow += orderDelta;
        const usdtDelta = prev.availableUsdt - cur.availableUsdt;
        if (usdtDelta > 0) usdtSoldInWindow += usdtDelta;
      }
    }
    const last = rows[rows.length - 1];
    let isRoughEstimate = false;
    // OKX cancela y recrea el anuncio en cada update (confirmado contra su
    // API oficial) -- el disponible puede saltar para arriba justo después
    // de una venta real en vez de bajar, así que el estimado por diferencia
    // de fotos de arriba NUNCA detecta esa venta ahí, sin importar qué tan
    // seguido se saque la foto (a diferencia de Bybit, que sí actualiza el
    // mismo anuncio en el lugar). Para terceros (no nosotros) en OKX, si el
    // estimado por fotos quedó en 0 pero sí hubo órdenes nuevas (dato
    // confiable, es un contador de por vida), se usa un piso estimado:
    // órdenes nuevas * tamaño de orden típico del anuncio (promedio de
    // min/max que ya publica el vendedor). Sigue siendo un estimado, no el
    // monto real -- se marca con isRoughEstimate para que la UI lo aclare.
    if (exchange === "okx" && !rows.some((r) => r.isOwner) && ordersInWindow > 0 && usdtSoldInWindow === 0 && last.avgOrderSizeEstimate > 0) {
      usdtSoldInWindow = ordersInWindow * last.avgOrderSizeEstimate;
      isRoughEstimate = true;
    }
    result.push({
      sellerKey,
      nickName: last.nickName,
      ordersInWindow,
      usdtSoldInWindow: Math.round(usdtSoldInWindow * 100) / 100,
      currentAvailableUsdt: last.availableUsdt,
      currentAvgPrice: last.avgPrice,
      currentAdsCount: last.adsCount,
      sharePct: 0,
      isSelf: rows.some((r) => r.isOwner),
      isRoughEstimate,
    });
  }

  // Bug real confirmado en vivo (dic 2026): para NUESTRA propia cuenta, el
  // estimado por fotos (arriba) casi siempre da 0 vendido -- el bot repone
  // el anuncio al saldo completo de la wallet apenas entra una orden (ver
  // "sync de cantidad" en engine.ts), muchas veces en menos de los 5
  // minutos que separan dos fotos, así que la baja real nunca llega a
  // verse. Para nuestra cuenta SÍ tenemos el dato exacto (P2PBotOrder, las
  // órdenes reales ya sincronizadas) -- se usa ese en vez del estimado.
  // Para el resto de los vendedores no hay forma de tener este dato real
  // (ningún exchange expone el historial de otra cuenta), así que ahí sigue
  // el estimado por fotos -- que por el mismo motivo (reposición rápida)
  // puede quedar CORTO si ese vendedor también repone rápido, nunca de más.
  if (result.some((r) => r.isSelf)) {
    const ourOrders = await prisma.p2PBotOrder.findMany({
      where: {
        tenantId,
        label,
        exchange,
        tradeType: "SELL",
        status: "completed",
        executedAt: { gte: new Date(sinceMs) },
      },
      select: { amount: true },
    });
    const realSoldUsdt = ourOrders.reduce((sum, o) => sum + (Number(o.amount) || 0), 0);
    for (const r of result) {
      if (r.isSelf) {
        r.usdtSoldInWindow = Math.round(realSoldUsdt * 100) / 100;
        r.ordersInWindow = ourOrders.length;
      }
    }
  }

  // "Parte" (%) = qué proporción del USDT disponible AHORA MISMO (entre
  // todos los vendedores visibles en esta ventana) tiene cada uno -- es un
  // dato "en vivo", no de la ventana de tiempo elegida.
  const totalAvailable = result.reduce((sum, r) => sum + r.currentAvailableUsdt, 0);
  if (totalAvailable > 0) {
    for (const r of result) r.sharePct = Math.round((r.currentAvailableUsdt / totalAvailable) * 1000) / 10;
  }

  // Ranking por lo que REALMENTE vendió en la ventana (dato real, no por
  // cuánto tiene disponible ahora) -- pedido explícito del usuario, dic 2026.
  result.sort((a, b) => b.usdtSoldInWindow - a.usdtSoldInWindow || b.currentAvailableUsdt - a.currentAvailableUsdt);
  return result;
}
