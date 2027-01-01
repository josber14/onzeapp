import { BinanceP2PClient } from "./binance-adapter";
import { okxOrderGroup } from "./okx-adapter";

// getOrders() no reenvía un filtro de status a Binance (el endpoint no lo soporta
// de forma confiable) — hay que filtrar acá por completadas, si no se suman
// órdenes canceladas/apeladas/en curso que nunca se pagaron de verdad.
//
// El rango de fecha (startTimestamp/endTimestamp) SÍ se filtra directo en
// Binance — es más confiable que traer páginas sueltas y filtrar acá: con
// volumen alto de órdenes, nuevas órdenes se insertan mientras se pagina,
// corriendo los límites de cada página y perdiendo órdenes reales en el medio
// (confirmado en vivo: un ciclo perdió más de la mitad de sus ventas por esto).
// endMs por defecto es "ahora", para el cálculo en vivo del ciclo activo.
//
// extraOrders: órdenes ya obtenidas por el caller de una lectura más fresca
// (ej. el chequeo de "¿hay algo pendiente?" de autoCloseCycle, hecho
// milisegundos antes de cerrar). El endpoint de historial que se pagina acá
// abajo (listUserOrderHistory) puede tardar unos segundos en indexar una
// orden que ACABA de completarse — es una inconsistencia eventual real de
// Binance, no un bug de paginación. Confirmado en vivo: el ciclo 12 se cerró
// sin su última orden (ya completada, ya vista como "no pendiente" por el
// chequeo previo) porque el buscador de historial todavía no la reflejaba en
// el instante exacto del cierre. Pasar esa lectura fresca acá evita perderla.
// Forma final (liviana) en la que se muestran/guardan las órdenes de un
// ciclo -- usado tanto para el detalle en vivo como para el snapshot que se
// persiste al cerrar (P2PCycle.ordersJson), así las dos vistas son
// exactamente el mismo formato.
export function mapCycleOrdersForDisplay(orders: any[]) {
  return (orders || [])
    .map((o: any) => ({
      orderNumber: o.orderNumber ?? o.orderNo ?? null,
      totalPrice: Number(o.totalPrice) || 0,
      amount: Number(o.amount) || 0,
      createTime: Number(o.createTime) || Number(o.createDate) || (o.executedAt ? new Date(o.executedAt).getTime() : null),
    }))
    .sort((a: any, b: any) => (a.createTime || 0) - (b.createTime || 0));
}

export async function computeCycleOrderStats(
  client: BinanceP2PClient,
  startMs: number,
  endMs?: number,
  extraOrders: any[] = [],
  side: string = "SELL"
) {
  const endTimestamp = endMs ?? Date.now();
  // Antes: hasta 5 llamadas a Binance UNA DETRÁS DE OTRA (cada una esperando
  // a que la anterior respondiera) -- llamado cada 1s desde el panel
  // (botCycleRefresh), esto sumaba varios segundos de latencia seguida solo
  // para refrescar el ciclo. La página 1 sigue yendo sola (la mayoría de los
  // ciclos caben ahí, sin gastar llamadas de más); si viene LLENA (100 filas,
  // señal de que hay más), recién ahí se piden las 4 páginas restantes TODAS
  // A LA VEZ en vez de una por una.
  const firstPageRes = await client.getOrders({ page: 1, rows: 100, tradeType: side, startTimestamp: startMs, endTimestamp });
  const allOrders: any[] = [...(firstPageRes?.data || [])];
  if (allOrders.length === 100) {
    const remainingPages = await Promise.all(
      [2, 3, 4, 5].map((page) => client.getOrders({ page, rows: 100, tradeType: side, startTimestamp: startMs, endTimestamp }))
    );
    for (const pageRes of remainingPages) {
      allOrders.push(...(pageRes?.data || []));
    }
  }

  const seen = new Set<string>();
  const merged: any[] = [];
  for (const o of [...allOrders, ...extraOrders]) {
    const id = o.orderNumber ?? o.orderNo;
    if (seen.has(id)) continue;
    seen.add(id);
    merged.push(o);
  }

  // Por ahora "Ciclo de Ventas" solo cuenta ventas en CLP — la cuenta puede
  // tener anuncios en otras monedas (ej. VES) cuyas órdenes no deben mezclarse
  // en este total (confirmado en vivo: una orden en VES se sumó como si fuera
  // CLP, inflando el total real del ciclo). Si más adelante se quiere incluir
  // otras monedas, esto necesita un cambio explícito, no asumir CLP siempre.
  //
  // El rango de fecha se re-valida acá explícitamente (además del filtro que
  // ya hace Binance vía startTimestamp/endTimestamp) porque extraOrders puede
  // traer órdenes fuera de la ventana del ciclo actual.
  const cycleOrders = merged.filter((o: any) => {
    if (o.orderStatus !== "COMPLETED" || o.fiat !== "CLP") return false;
    const t = Number(o.createTime) || Number(o.createDate) || 0;
    return t >= startMs && t <= endTimestamp;
  });

  let totalUsdt = 0;
  let totalBinanceClp = 0;
  for (const o of cycleOrders) {
    totalUsdt += Number(o.amount) || 0;
    // El CLP no usa decimales, pero Binance a veces marca centavos (ej.
    // 999994.33) por cómo calcula internamente el monto — se redondea cada
    // orden ANTES de sumar, para que el total nunca arrastre fracciones de
    // peso que no existen en la vida real.
    totalBinanceClp += Math.round(Number(o.totalPrice) || 0);
  }

  const sortedByTime = [...cycleOrders].sort((a: any, b: any) => {
    const ta = Number(a.createTime) || Number(a.createDate) || 0;
    const tb = Number(b.createTime) || Number(b.createDate) || 0;
    return ta - tb;
  });
  const firstOrder = sortedByTime[0] || null;
  const lastOrder = sortedByTime[sortedByTime.length - 1] || null;

  return {
    totalUsdt,
    totalBinanceClp,
    orderCount: cycleOrders.length,
    firstOrder,
    lastOrder,
    // Lista completa para mostrar "qué órdenes van entrando" en el ciclo activo.
    orders: sortedByTime,
  };
}

// Botón "Sacar del ciclo" (ago 2026): recalcula totales/primera/última orden
// a partir de una lista de órdenes ya filtrada -- reutilizado tanto para
// EXCLUIR una orden apartada de los totales del ciclo activo, como para
// SUMAR una orden apartada reclamada por el ciclo nuevo (aunque su createTime
// real sea anterior al startTime de ese ciclo, por eso no puede pasar de
// nuevo por el filtro de rango de fecha de computeCycleOrderStats).
function recomputeStatsFromOrders(orders: any[]) {
  let totalUsdt = 0;
  let totalBinanceClp = 0;
  for (const o of orders) {
    totalUsdt += Number(o.amount) || 0;
    totalBinanceClp += Math.round(Number(o.totalPrice) || 0);
  }
  const sortedByTime = [...orders].sort((a: any, b: any) => (Number(a.createTime) || 0) - (Number(b.createTime) || 0));
  const firstOrder = sortedByTime[0] || null;
  const lastOrder = sortedByTime[sortedByTime.length - 1] || null;
  return { totalUsdt, totalBinanceClp, orderCount: orders.length, firstOrder, lastOrder, orders: sortedByTime };
}

export function excludeOrdersFromStats(stats: any, excludeOrderNumbers: Set<string>) {
  if (!excludeOrderNumbers.size) return stats;
  const filtered = (stats.orders || []).filter((o: any) => !excludeOrderNumbers.has(String(o.orderNumber)));
  if (filtered.length === (stats.orders || []).length) return stats;
  return recomputeStatsFromOrders(filtered);
}

export function mergeExtraOrdersIntoStats(stats: any, extraOrders: any[]) {
  if (!extraOrders.length) return stats;
  const seen = new Set((stats.orders || []).map((o: any) => String(o.orderNumber)));
  const merged = [...(stats.orders || [])];
  for (const o of extraOrders) {
    const id = String(o.orderNumber);
    if (seen.has(id)) continue;
    seen.add(id);
    merged.push(o);
  }
  return recomputeStatsFromOrders(merged);
}

// Estados que Binance/Bybit consideran definitivos como venta real completada
// (ver P2PBotOrder.status, guardado con el string crudo del exchange).
const COMPLETED_STATUSES = new Set(["COMPLETED", "completed"]);

// Para Bybit (y cualquier exchange sin una API de historial propia todavía
// integrada acá) usamos las órdenes que el propio ciclo del bot ya sincroniza
// a P2PBotOrder en cada vuelta (ver runBybitCycle en engine.ts, sección
// "Sync orders").
//
// Bug real confirmado en vivo (dic 2026): esta función nunca filtró por
// label, asumiendo que Bybit/OKX eran cuenta única -- pedido explícito del
// usuario: "lo que entre por bybit que sea por zinple no se puede reflejar
// en onze y viceversa". Ahora sí filtra por label, igual que Binance.
export async function computeLocalCycleStats(
  prisma: any,
  tenantId: number,
  exchange: string,
  startMs: number,
  endMs?: number,
  side: string = "SELL",
  label: string = "ONZE"
) {
  const endTimestamp = endMs ?? Date.now();
  const rows = await prisma.p2PBotOrder.findMany({
    where: {
      tenantId,
      exchange,
      label,
      executedAt: { gte: new Date(startMs), lte: new Date(endTimestamp) },
    },
    orderBy: { executedAt: "asc" },
  });

  // Hueco real que ya existía antes de este cambio: esta función nunca filtró
  // por lado (Bybit no tenía separación Compra/Venta). Con el Ciclo de Compra
  // separado, hay que filtrar acá igual que ya hace Binance vía `tradeType`
  // en `getOrders` -- si no, una orden de compra se sumaría también al total
  // de un Ciclo de Venta de Bybit (y viceversa).
  const completed = rows.filter((o: any) => COMPLETED_STATUSES.has(o.status) && (o.tradeType || "SELL") === side);

  let totalUsdt = 0;
  let totalClp = 0;
  for (const o of completed) {
    totalUsdt += Number(o.amount) || 0;
    totalClp += Math.round(Number(o.totalPrice) || 0);
  }

  // Bug real (confirmado en vivo, 31 dic 2026): esta función devolvía las
  // filas crudas de P2PBotOrder en `orders` -- esas filas tienen `executedAt`
  // (un Date), NO `createTime`. recomputeStatsFromOrders/mergeExtraOrdersIntoStats
  // (cycle/close y cycle/status, al sumar una venta reclamada vía "Sacar del
  // ciclo"/set-aside) solo saben leer `createTime` para ordenar por fecha --
  // al no encontrarlo en las órdenes normales, las trataba como si fueran de
  // 1970, invirtiendo cuál era la primera y cuál la última orden del ciclo, y
  // terminando en una fecha inválida al cerrar. Se normaliza acá mismo, en el
  // único lugar que arma esta lista, para que CUALQUIER consumidor de
  // `orders`/`firstOrder`/`lastOrder` reciba siempre el mismo formato
  // (orderNumber, totalPrice, amount, createTime en milisegundos) sin importar
  // si la orden vino del bot o se agregó a mano.
  const normalizedOrders = completed.map((o: any) => ({
    orderNumber: o.orderNumber,
    totalPrice: o.totalPrice,
    amount: o.amount,
    createTime: o.executedAt.getTime(),
  }));
  const firstOrder = normalizedOrders[0] || null;
  const lastOrder = normalizedOrders[normalizedOrders.length - 1] || null;

  return {
    totalUsdt,
    totalBinanceClp: totalClp,
    orderCount: completed.length,
    firstOrder,
    lastOrder,
    orders: normalizedOrders,
  };
}

// "Producción del bot": qué tanto trabajó el motor durante la ventana del
// ciclo — cambios de precio ejecutados y ciclos corridos — leído de
// P2PBotLog. Sirve para comparar cuánto se movió el bot vs. cuánto realmente
// se vendió, y para detectar ciclos donde el bot estuvo activo pero el
// mercado no dejó vender (mucha "producción", poca venta real).
export async function computeCycleProductionStats(
  prisma: any,
  tenantId: number,
  exchange: string,
  label: string,
  startMs: number,
  endMs?: number
) {
  const endTimestamp = endMs ?? Date.now();
  const range = { gte: new Date(startMs), lte: new Date(endTimestamp) };

  const [priceUpdates, cyclesRun] = await Promise.all([
    prisma.p2PBotLog.count({
      where: { tenantId, exchange, label, createdAt: range, message: { contains: "precio actualizado" } },
    }),
    prisma.p2PBotLog.count({
      where: { tenantId, exchange, label, createdAt: range, message: { contains: "Ciclo completado" } },
    }),
  ]);

  const hoursElapsed = Math.max((endTimestamp - startMs) / 3600000, 1 / 60);

  return {
    priceUpdates,
    cyclesRun,
    priceUpdatesPerHour: priceUpdates / hoursElapsed,
  };
}

// Apartado automático de órdenes en curso al cerrar (ene 2027, ver
// close/route.ts): confirma el resultado REAL de cada venta apartada sin
// reclamar todavía -- completada de verdad (se puede reclamar), cancelada
// (se descarta para siempre, nunca cuenta) o todavía sin resolver (se deja
// igual, se vuelve a intentar la próxima vez que se llame esta función).
// Compartida por start/route.ts (al arrancar un ciclo nuevo) y
// status/route.ts (en cada refresco en vivo del ciclo activo) para que una
// venta apartada no tenga que esperar a que arranque otro ciclo para
// resolverse -- ambos llamados usan exactamente el mismo criterio.
export async function resolveSetAsideOrders(
  prisma: any,
  tenantId: number,
  exchange: string,
  label: string,
  side: string
): Promise<{ confirmedCompletedOrderNumbers: Set<string> }> {
  const pendingSetAside = await prisma.p2PCycleSetAsideOrder.findMany({
    where: { tenantId, exchange, label, side, claimedByCycleId: null, discarded: false },
  });
  const confirmedCompletedOrderNumbers = new Set<string>();
  if (!pendingSetAside.length) return { confirmedCompletedOrderNumbers };

  const toDiscardIds: number[] = [];
  if (exchange === "binance") {
    const creds = await prisma.binanceCredentials.findFirst({
      where: { tenantId, isActive: true, label },
      orderBy: { id: "asc" },
    });
    if (creds) {
      const client = new BinanceP2PClient(creds.apiKey, creds.secretKey);
      const recentOrdersRes = await client.getOrders({ page: 1, rows: 100 });
      const recentOrders = recentOrdersRes?.data || [];
      const statusByOrderNumber = new Map<string, string>();
      for (const o of recentOrders) statusByOrderNumber.set(String(o.orderNumber), o.orderStatus);
      for (const row of pendingSetAside) {
        const status = statusByOrderNumber.get(row.orderNumber);
        if (status === "COMPLETED") confirmedCompletedOrderNumbers.add(row.orderNumber);
        else if (status === "CANCELLED" || status === "CANCELLED_BY_SYSTEM") toDiscardIds.push(row.id);
      }
    }
  } else {
    // Bybit/OKX ya sincronizan sus órdenes reales a P2PBotOrder en cada
    // vuelta del bot (ver engine.ts) -- alcanza con lo que ya guardó, sin
    // necesidad de volver a llamar al exchange.
    const rows = await prisma.p2PBotOrder.findMany({
      where: { tenantId, exchange, label, orderNumber: { in: pendingSetAside.map((o: any) => o.orderNumber) } },
      select: { orderNumber: true, status: true },
    });
    const statusByOrderNumber = new Map(rows.map((r: any) => [r.orderNumber, r.status]));
    for (const row of pendingSetAside) {
      const rawStatus = statusByOrderNumber.get(row.orderNumber) as string | undefined;
      if (rawStatus === undefined) continue;
      const group = exchange === "okx"
        ? okxOrderGroup(rawStatus)
        : (rawStatus === "completed" ? "completed" : ["cancelled", "pay_fail"].includes(rawStatus) ? "cancelled" : "pending");
      if (group === "completed") confirmedCompletedOrderNumbers.add(row.orderNumber);
      else if (group === "cancelled") toDiscardIds.push(row.id);
    }
  }
  if (toDiscardIds.length) {
    await prisma.p2PCycleSetAsideOrder.updateMany({ where: { id: { in: toDiscardIds } }, data: { discarded: true } });
  }
  return { confirmedCompletedOrderNumbers };
}
