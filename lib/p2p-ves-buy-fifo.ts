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

export interface VesCapacityConsumptionResult {
  id: string;
  paidVes: number;
  boughtUsdt: number; // neto (después de comisión)
  commissionUsdt: number;
  remainingVes: number;
  remainingUsdtTarget: number; // cuánto USDT falta recomprar para "cerrar" el ciclo
  profitVes: number; // VES que quedarían sin gastar si se detiene acá
}

export interface VesBuyFifoResult {
  capacities: VesCapacityConsumptionResult[];
  unassignedBuys: { orderNumber: string; ves: number; usdt: number; executedAt: Date }[];
}

export function computeVesBuyFifo(
  rawCapacities: VesCapacityInput[],
  rawBuyOrders: VesBuyOrderInput[]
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
  }));

  const unassignedBuys: VesBuyFifoResult["unassignedBuys"] = [];

  for (const buy of buys) {
    const netUsdt = Math.max(buy.amount - buy.commission, 0);
    let remainingVes = Math.max(buy.totalPrice, 0);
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
    return {
      id: cap.id,
      paidVes: cap.paidVes,
      boughtUsdt: cap.boughtUsdt,
      commissionUsdt: cap.commissionUsdt,
      remainingVes,
      remainingUsdtTarget,
      profitVes: remainingVes,
    };
  });

  return { capacities: results, unassignedBuys };
}
