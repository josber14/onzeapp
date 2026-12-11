// Motor de "compras consumen capacity" -- SOLO para VES (dic 2026, pedido
// explícito del usuario, confirmado paso a paso antes de escribir esto).
//
// Contexto de negocio (explicado por el usuario): en VES, ONZE primero
// VENDE USDT y recibe VES -- eso ya crea un capacity propio automático
// (ver createVesAutoCapacity en lib/p2p-bot/engine.ts). Después, ONZE usa
// esos mismos VES para COMPRAR de vuelta USDT (anuncio BUY). Esas compras
// tienen que "gastar" ese capacity para poder calcular la ganancia real del
// ciclo completo (vendí caro, compré barato) y para que el bot tenga una
// referencia de precio de lo que está comprando.
//
// Esto es un motor DISTINTO y completamente separado de
// lib/p2p-capacity-fifo.ts (el de CLP, donde las VENTAS consumen el
// capacity). Nunca se toca ni se reutiliza ese archivo -- este acá solo
// existe para la dirección opuesta (COMPRAS consumen capacity), y solo se
// llama desde rutas que ya filtran fiat === "VES". Si CLP alguna vez
// necesitara algo parecido, NO reusar este archivo: pedir confirmación y
// escribir su propio motor, para no arriesgar mezclar las dos lógicas.

export interface VesCapacityInput {
  id: string;
  capacityClp: number; // en realidad VES para este fiat, mismo nombre de campo en Neon
  buyPrice: number; // tasa VES/USDT de la venta que originó este capacity
  usdtAmount: number;
  date: string;
  createdAt: Date;
  status: string; // "active" | "finished" -- un capacity finalizado no participa
}

export interface VesBuyOrderInput {
  orderNumber: string;
  amount: number; // USDT bruto recibido en la compra
  totalPrice: number; // VES pagado
  unitPrice: number;
  commission: number; // USDT de comisión (si Binance la cobra en la compra)
  executedAt: Date;
}

export interface VesBuyPart {
  orderNumber: string;
  assignedVes: number;
  assignedUsdt: number;
  unitPrice: number;
  commissionUsdt: number;
  executedAt: string;
}

export interface VesCapacityConsumptionResult {
  id: string;
  paidVes: number;
  boughtUsdt: number; // neto (después de comisión)
  commissionUsdt: number;
  remainingVes: number;
  remainingUsdtTarget: number; // cuánto USDT falta recomprar para "cerrar" el ciclo
  profitVes: number; // VES que quedarían sin gastar si se detiene acá
  // Detalle por-compra (dic 2026): necesario para que el resumen "Hoy"/
  // "Este mes" del panel pueda filtrar la ganancia por la fecha de CADA
  // compra (no por la fecha del capacity) -- mismo rol que saleParts
  // cumple para CLP.
  buyParts: VesBuyPart[];
}

export interface VesBuyFifoResult {
  capacities: VesCapacityConsumptionResult[];
  unassignedBuys: { orderNumber: string; ves: number; usdt: number; executedAt: Date }[];
}

export function computeVesBuyFifo(
  rawCapacities: VesCapacityInput[],
  rawBuyOrders: VesBuyOrderInput[],
  // Bug real confirmado en vivo (dic 2026, plata real afectada, primer
  // capacity VES que se cerró): esta función SIEMPRE filtró los capacity
  // "finished" de su propio reparto (no reciben más compras nuevas), pero
  // nunca tuvo forma de saber que una compra YA se había usado para cerrar
  // uno de esos capacity ahora congelados -- al no pasarle ese capacity
  // finalizado (o al pasarlo pero filtrarlo acá adentro), la MISMA compra
  // real se volvía a repartir desde cero contra el siguiente capacity
  // activo, duplicando el gasto. Confirmado: el capacity #2 mostraba
  // "Ganancia: -0,32 USDT" porque arrastraba 8 compras de hace días que en
  // realidad ya habían cerrado al capacity #1. `lockedVesByOrder` (monto en
  // Bs de CADA compra ya usado por un capacity finalizado) se resta del
  // monto disponible de esa compra ANTES de repartirla -- mismo mecanismo
  // que "lockedByOrder" ya usa calculateP2PCapacityStats() en el navegador
  // para CLP. El caller arma este mapa sumando los buyParts/finalSaleParts
  // de los capacity YA finalizados.
  lockedVesByOrder?: Map<string, number>
): VesBuyFifoResult {
  const capacities = [...rawCapacities]
    .filter((c) => c.status !== "finished")
    .sort((a, b) => {
      const dateA = new Date(a.date || a.createdAt || 0).getTime();
      const dateB = new Date(b.date || b.createdAt || 0).getTime();
      if (dateA !== dateB) return dateA - dateB;
      return a.createdAt.getTime() - b.createdAt.getTime();
    });

  const buys = [...rawBuyOrders].sort((a, b) => a.executedAt.getTime() - b.executedAt.getTime());

  const working = capacities.map((c) => ({
    ...c,
    paidVes: 0,
    boughtUsdt: 0,
    commissionUsdt: 0,
    buyParts: [] as VesBuyPart[],
  }));

  const unassignedBuys: VesBuyFifoResult["unassignedBuys"] = [];

  for (const buy of buys) {
    const netUsdt = Math.max(buy.amount - buy.commission, 0);
    const locked = lockedVesByOrder?.get(buy.orderNumber) || 0;
    let remainingVes = Math.max(buy.totalPrice - locked, 0);
    if (remainingVes <= 0) continue;

    for (const cap of working) {
      if (remainingVes <= 0) break;
      const availableVes = Math.max(cap.capacityClp - cap.paidVes, 0);
      if (availableVes <= 0) continue;

      const assignedVes = Math.min(availableVes, remainingVes);
      const ratio = buy.totalPrice > 0 ? assignedVes / buy.totalPrice : 0;
      const assignedUsdt = netUsdt * ratio;
      const assignedCommissionUsdt = buy.commission * ratio;

      cap.paidVes += assignedVes;
      cap.boughtUsdt += assignedUsdt;
      cap.commissionUsdt += assignedCommissionUsdt;
      cap.buyParts.push({
        orderNumber: buy.orderNumber,
        assignedVes,
        assignedUsdt,
        unitPrice: buy.unitPrice,
        commissionUsdt: assignedCommissionUsdt,
        executedAt: buy.executedAt.toISOString(),
      });

      remainingVes -= assignedVes;
    }

    if (remainingVes > 0.5) {
      const ratio = buy.totalPrice > 0 ? remainingVes / buy.totalPrice : 0;
      unassignedBuys.push({
        orderNumber: buy.orderNumber,
        ves: remainingVes,
        usdt: netUsdt * ratio,
        executedAt: buy.executedAt,
      });
    }
  }

  const results: VesCapacityConsumptionResult[] = working.map((cap) => {
    const remainingVes = Math.max(cap.capacityClp - cap.paidVes, 0);
    const remainingUsdtTarget = Math.max(cap.usdtAmount - cap.boughtUsdt, 0);
    // Ganancia REAL (dic 2026, corregido a pedido del usuario): NO es el
    // sobrante sin gastar (eso es "Restante", plata que todavía falta
    // recomprar) -- es la diferencia entre lo que esos mismos USDT
    // recomprados habrían costado a la tasa de VENTA (el costo real de
    // este capacity) y lo que de verdad se pagó por ellos. Si se compró
    // más barato que la tasa de venta (el objetivo del arbitraje), esto da
    // positivo y crece con cada compra -- sin depender de que el ciclo
    // completo de recompra ya haya terminado.
    const profitVes = cap.boughtUsdt * cap.buyPrice - cap.paidVes;
    return {
      id: cap.id,
      paidVes: cap.paidVes,
      boughtUsdt: cap.boughtUsdt,
      commissionUsdt: cap.commissionUsdt,
      remainingVes,
      remainingUsdtTarget,
      profitVes,
      buyParts: cap.buyParts,
    };
  });

  return { capacities: results, unassignedBuys };
}
