import { prisma } from "@/lib/prisma";
import { computeP2PCapacityFifo, type FifoCapacityInput, type FifoSaleInput } from "@/lib/p2p-capacity-fifo";
import { computeVesBuyFifo } from "@/lib/p2p-ves-buy-fifo";

// Motor de Capacity del lado del servidor -- ver AGENTS.md, "Motor de
// Capacity del lado del servidor". Extraído de
// app/api/internal/p2p-capacity-engine/route.ts (oct 2026, pedido explícito
// del usuario: "no se puede quedar ese capacity ahí de primero si ya se
// completó, tiene que ir a completado de una") para poder llamarlo tanto
// desde el cron de cada 30 min COMO al instante, justo después de que entra
// una venta real o manual -- así un capacity que se completa de golpe no
// tiene que esperar hasta el próximo tick del cron para reflejarlo.

// Junta las ventas reales de un tenant desde las 3 fuentes que hoy
// alimentan calculateP2PCapacityStats() en el navegador (Binance, todas las
// cuentas ONZE/ZINPLE; Bybit; ventas manuales) -- pero directo de Neon, sin
// límite de 500/100 filas como tienen las rutas de solo-lectura del panel
// (acá se necesita el historial COMPLETO para que el reparto FIFO sea
// correcto).
async function loadTenantSales(tenantId: number, fiat: string): Promise<FifoSaleInput[]> {
  const [binanceOrders, bybitOrders, okxOrders, manualSales, settings] = await Promise.all([
    // selfFundedCapacity=true (soporte Venezuela, dic 2026) excluye la venta
    // que YA generó su propio capacity nuevo al completarse (ver
    // createVesAutoCapacity/syncBinanceOrdersOnly en engine.ts) -- si no se
    // excluyera acá, el motor la "gastaría" dos veces: una creando su propio
    // capacity, otra intentando cerrar uno viejo con la misma plata. Nunca
    // es true para CLP, así que esto no cambia nada de su comportamiento.
    prisma.p2PBotOrder.findMany({
      // Soporte Venezuela (dic 2026), pedido explícito del usuario: "la api
      // de VES solo debe conectar con la sesión ONZE y la sesión ZINPLE no
      // conecta con nada que tenga que ver con Vzla". A diferencia de CLP
      // (que sí combina ONZE+ZINPLE a propósito, ver comentario de arriba),
      // VES se restringe al label ONZE -- confirmado en vivo que ZINPLE
      // tiene ventas reales propias en VES (ajenas a este negocio) que de
      // otro modo se colarían acá y contaminarían el capacity/contabilidad
      // de Venezuela.
      where: {
        tenantId,
        exchange: "binance",
        tradeType: "SELL",
        fiat,
        status: "COMPLETED",
        selfFundedCapacity: false,
        ...(fiat === "VES" ? { label: "ONZE" } : {}),
      },
      select: { orderNumber: true, amount: true, totalPrice: true, unitPrice: true, commission: true, executedAt: true },
    }),
    prisma.bybitOrder.findMany({
      where: { tenantId, tradeType: "SELL", fiat, orderStatus: "COMPLETED" },
      select: { orderNumber: true, amount: true, totalPrice: true, unitPrice: true, commission: true, createdAt: true },
    }),
    // OKX (dic 2026): a diferencia de Binance/Bybit (tablas propias), OKX
    // guarda su historial en P2PBotOrder (exchange="okx", ver
    // syncOkxOrdersToDb en engine.ts) -- mismo patrón que la cuenta
    // ONZE/ZINPLE de Binance de arriba, solo filtrando exchange. status
    // viene en minúscula ("completed") de OKX, a diferencia de "COMPLETED"
    // de Binance/Bybit -- ver cycle-stats.ts (COMPLETED_STATUSES) para el
    // mismo chequeo ya usado en otro lugar del proyecto.
    prisma.p2PBotOrder.findMany({
      where: { tenantId, exchange: "okx", tradeType: "SELL", fiat, status: { in: ["COMPLETED", "completed"] } },
      select: { orderNumber: true, amount: true, totalPrice: true, unitPrice: true, commission: true, executedAt: true },
    }),
    prisma.p2PManualSale.findMany({
      where: { tenantId, fiat },
      select: { id: true, exchange: true, amount: true, totalPrice: true, unitPrice: true, commission: true, executedAt: true },
    }),
    prisma.tenantSettings.findUnique({ where: { tenantId }, select: { p2pResetCutoff: true } }),
  ]);

  // Bug real confirmado en vivo (oct 2026, plata real afectada): el motor del
  // SERVIDOR (este archivo -- usado tanto por el cron como por "Completar
  // saldo") nunca respetaba p2pResetCutoff ("Empezar de cero"), a diferencia
  // del navegador (ver getP2PCapacityBaselineTs/calculateP2PCapacityStats en
  // onze-panel.html, que SÍ lo filtra). Resultado: una venta de MESES antes
  // del reinicio, invisible en el panel, podía reaparecer por el lado del
  // servidor y colarse en un capacity nuevo (confirmado: una venta real del
  // 9 de julio apareciendo en un capacity creado en octubre, pese a que el
  // navegador ya no la mostraba). Ahora ambos motores aplican el mismo corte.
  const cutoff = settings?.p2pResetCutoff ? Number(settings.p2pResetCutoff) : 0;

  const sales: FifoSaleInput[] = [];
  for (const o of binanceOrders) {
    if (cutoff && o.executedAt.getTime() < cutoff) continue;
    sales.push({
      orderNumber: o.orderNumber,
      exchange: "binance",
      amount: Number(o.amount),
      totalPrice: Number(o.totalPrice),
      unitPrice: Number(o.unitPrice),
      commission: Number(o.commission || 0),
      executedAt: o.executedAt,
    });
  }
  for (const o of bybitOrders) {
    if (cutoff && o.createdAt.getTime() < cutoff) continue;
    sales.push({
      orderNumber: o.orderNumber,
      exchange: "bybit",
      amount: Number(o.amount),
      totalPrice: Number(o.totalPrice),
      unitPrice: Number(o.unitPrice),
      commission: Number(o.commission || 0),
      executedAt: o.createdAt,
    });
  }
  for (const o of okxOrders) {
    if (cutoff && o.executedAt.getTime() < cutoff) continue;
    sales.push({
      orderNumber: o.orderNumber,
      exchange: "okx",
      amount: Number(o.amount),
      totalPrice: Number(o.totalPrice),
      unitPrice: Number(o.unitPrice),
      commission: Number(o.commission || 0),
      executedAt: o.executedAt,
    });
  }
  for (const m of manualSales) {
    if (cutoff && new Date(m.executedAt).getTime() < cutoff) continue;
    sales.push({
      orderNumber: m.id,
      exchange: m.exchange,
      amount: Number(m.amount),
      totalPrice: Number(m.totalPrice),
      unitPrice: Number(m.unitPrice),
      commission: Number(m.commission || 0),
      executedAt: m.executedAt,
    });
  }
  return sales;
}

// Cálculo FIFO fresco, de solo lectura -- NO escribe nada en Neon. Pensado
// para validar una acción del cliente (ej. "Completar saldo") contra la
// verdad del servidor antes de aceptarla, sin los efectos secundarios de
// processTenantCapacityEngine() (que si puede cerrar capacitys). Reusa la
// misma fuente de datos que el motor real, así nunca puede dar un número
// distinto al que el cron/disparo inmediato ya usan.
export async function computeFreshCapacityFifoResult(tenantId: number, fiat: string = "CLP") {
  // Bug real confirmado en vivo (oct 2026, plata real afectada): esta
  // consulta no excluía la fila especial "_capital" (capital inicial,
  // nunca debe competir por ventas nuevas -- ver calculateP2PCapacityStats()
  // en el navegador, que SÍ la filtra). Al incluirla, computeP2PCapacityFifo
  // la trataba como un capacity activo más (status != "finished"), y como
  // su fecha es la más antigua de todas, siempre absorbía la primera venta
  // real disponible hasta completar su propio capacityClp -- robándole esa
  // plata a los capacitys reales en TODOS los cálculos de este motor
  // (incluye "Completar saldo" y el cierre automático). Confirmado:
  // $18.880,60 de una venta real de Bybit (9 oct 2026) quedaban atrapados
  // ahí para siempre, restando exactamente ese monto a todo capacity real
  // desde ese punto en adelante -- por eso "Completar saldo" mostraba un
  // "restante" distinto (mayor) al de la tarjeta principal del panel.
  const capacityRows = await prisma.p2PCapacity.findMany({ where: { tenantId, fiat, status: { not: "_capital" } }, orderBy: { id: "asc" } });
  if (!capacityRows.length) return null;

  const capacities: FifoCapacityInput[] = capacityRows.map((c) => ({
    id: c.id,
    capacityClp: Number(c.capacityClp),
    buyPrice: Number(c.buyPrice),
    usdtAmount: Number(c.usdtAmount),
    date: c.date,
    createdAt: c.createdAt,
    status: c.status,
    manualPaymentsClp: Number(c.manualPaymentsClp || 0),
    finalSoldUsdt: c.finalSoldUsdt !== null ? Number(c.finalSoldUsdt) : null,
    finalClpReceived: c.finalClpReceived !== null ? Number(c.finalClpReceived) : null,
    finalCommissionUsdt: c.finalCommissionUsdt !== null ? Number(c.finalCommissionUsdt) : null,
    finalCommissionClp: c.finalCommissionClp !== null ? Number(c.finalCommissionClp) : null,
    finalSaleParts: Array.isArray(c.finalSaleParts) ? (c.finalSaleParts as any) : null,
  }));

  const [sales, markedRows] = await Promise.all([
    loadTenantSales(tenantId, fiat),
    prisma.p2PCapitalMarkedSale.findMany({ where: { tenantId }, select: { id: true, totalPrice: true } }),
  ]);
  const markedAsOwnCapital = new Map(markedRows.map((r) => [r.id, Number(r.totalPrice)]));
  return computeP2PCapacityFifo(capacities, sales, markedAsOwnCapital);
}

// Candado de solo este tenant (ver comentario completo junto al campo en
// prisma/schema.prisma) -- evita que 2 corridas de processTenantCapacityEngine
// se solapen para la misma cuenta. TTL de 60s: de sobra para una corrida
// normal (lee capacitys+ventas, calcula en memoria, escribe); si una corrida
// se cuelga de verdad, el candado igual se libera solo pasado ese tiempo.
async function claimCapacityEngineLock(tenantId: number): Promise<boolean> {
  const lockMs = 60000;
  const result = await prisma.tenantSettings.updateMany({
    where: {
      tenantId,
      OR: [{ capacityEngineLockUntil: null }, { capacityEngineLockUntil: { lt: new Date() } }],
    },
    data: { capacityEngineLockUntil: new Date(Date.now() + lockMs) },
  });
  return result.count > 0;
}

async function releaseCapacityEngineLock(tenantId: number): Promise<void> {
  await prisma.tenantSettings.updateMany({ where: { tenantId }, data: { capacityEngineLockUntil: null } });
}

// Bug real confirmado en vivo (oct 2026, plata real afectada -- cuenta del
// usuario principal, Josber, tenant 1): el candado de arriba solo protegía
// processTenantCapacityEngine() contra SÍ MISMO -- pero "Completar saldo"
// (app/api/p2p/capacity/route.ts, POST con manualAction=true) escribe un
// capacity "finished" por una vía COMPLETAMENTE DISTINTA, sin pasar nunca
// por processTenantCapacityEngine ni por este candado. Confirmado en vivo:
// un capacity recién creado (cap_1791488772069, creado 17:27) quedó
// "finished" con las MISMAS 8 ventas reales que OTRO capacity ya había
// cerrado 12 minutos antes (cap_1791562112423, completado 17:15) -- $4,885,000
// CLP contados dos veces. La validación de "Completar saldo" solo compara
// el NÚMERO total (claimedReceived vs fresco calculado), nunca si esas
// ventas ya estaban bloqueadas por otro capacity que se cerró en el
// instante exacto entre la validación y la escritura real -- una carrera
// clásica entre dos escrituras que nunca se enteran una de la otra.
// Se exporta el candado para que CUALQUIER código que vaya a ESCRIBIR un
// capacity "finished" (automático o manual) tome el mismo candado por
// tenant antes de hacerlo -- una sola fuente de exclusión mutua real,
// sin importar por qué puerta entre la escritura.
export { claimCapacityEngineLock, releaseCapacityEngineLock };

export async function processTenantCapacityEngine(tenantId: number) {
  // Bug real confirmado en vivo (oct 2026, cuenta de Hector, plata real
  // afectada): sin este candado, 2 disparos casi simultáneos (ej. una venta
  // de Binance y una de Bybit sincronizando casi al mismo tiempo) corrían
  // esta función en PARALELO -- cada uno leía el mismo snapshot de
  // capacitys ANTES de que el otro guardara su resultado, y ambos le
  // asignaban la MISMA venta real completa a un capacity DISTINTO,
  // duplicando el monto (confirmado: una misma orden contada completa en
  // 2, 3 y hasta 4 capacitys a la vez). Si no se puede tomar el candado,
  // esta corrida se salta entera -- el cron de cada 30 min, o el próximo
  // disparo real, la termina agarrando igual con datos frescos.
  const gotLock = await claimCapacityEngineLock(tenantId);
  if (!gotLock) {
    return { tenantId, skipped: true, reason: "ya hay otra corrida del motor de capacity en curso para este tenant" };
  }
  try {
    // Un solo candado cubre las 2 monedas (CLP y VES, oct 2026) -- son pools
    // independientes entre sí, pero corren en SERIE dentro de la misma
    // sección crítica en vez de 2 candados separados, para no complicar el
    // historial de bugs de carreras ya resueltos acá (ver comentarios abajo).
    const results = [];
    for (const fiat of ["CLP", "VES"]) {
      results.push(await processTenantCapacityEngineLocked(tenantId, fiat));
    }
    return { tenantId, byFiat: results };
  } finally {
    await releaseCapacityEngineLock(tenantId);
  }
}

// Cierre automático de capacity VES (dic 2026, pedido explícito del
// usuario: "quiero que los capacity de VES se cierren solos, igual que
// CLP" -- confirmado antes de escribir esto, ver AGENTS.md). Hasta acá, un
// capacity VES NUNCA se cerraba solo: el motor de arriba (CLP, "las ventas
// consumen el capacity") evalúa VES tratando SIEMPRE su consumo como 0 (ver
// el comentario de calculateP2PCapacityStats en part-12.js, "usedUsdt/
// clpReceived... van a dar SIEMPRE 0 para VES") porque en VES el capacity
// NO lo consume una venta -- lo consume ONZE recomprando USDT con esos
// mismos Bs (ver lib/p2p-ves-buy-fifo.ts, el mismo motor que ya usa el
// panel para mostrar "Restante"). Sin esta rama, "shouldBeFinished" para
// VES siempre daba false y el capacity se quedaba "Activo" para siempre,
// aunque el panel ya mostrara Restante en 0 -- solo "Completar saldo"
// (botón manual) podía cerrarlo. Ahora este motor usa el MISMO cálculo que
// ya usa el panel, en vez del motor de CLP, para decidir y cerrar solo.
async function processVesCapacityEngineLocked(tenantId: number) {
  const settings = await prisma.tenantSettings.findUnique({
    where: { tenantId },
    select: { p2pCapacityServerAuthority: true },
  });
  // Bug real confirmado en vivo (dic 2026, plata real afectada, primer
  // capacity VES que se cerró): acá solo se leían los capacity ACTIVOS --
  // sin los ya finalizados, computeVesBuyFifo no tenía forma de saber qué
  // compras reales ya habían cerrado a uno de ellos, y se las volvía a
  // repartir desde cero al siguiente activo, duplicando el gasto. Ahora se
  // leen TODOS (activos y finalizados) y se arma `lockedVesByOrder` (monto
  // de cada compra ya usado por un finalizado) para pasárselo al cálculo --
  // mismo mecanismo que ya usa /api/p2p/capacity (GET) para el panel.
  const allCapacityRows = await prisma.p2PCapacity.findMany({
    where: { tenantId, fiat: "VES" },
    orderBy: { id: "asc" },
  });
  const capacityRows = allCapacityRows.filter((c) => c.status === "active");
  if (!capacityRows.length) return { tenantId, fiat: "VES", skipped: true };

  const buyPriceById = new Map(capacityRows.map((c) => [c.id, Number(c.buyPrice)]));

  const lockedVesByOrder = new Map<string, number>();
  for (const c of allCapacityRows) {
    if (c.status !== "finished") continue;
    const parts = Array.isArray(c.finalSaleParts) ? (c.finalSaleParts as any[]) : [];
    for (const p of parts) {
      const key = String(p.orderNumber || "");
      if (!key) continue;
      lockedVesByOrder.set(key, (lockedVesByOrder.get(key) || 0) + Number(p.assignedVes || 0));
    }
  }

  const vesBuyOrders = await prisma.p2PBotOrder.findMany({
    where: { tenantId, exchange: "binance", label: "ONZE", fiat: "VES", tradeType: "BUY", status: "COMPLETED" },
    select: { orderNumber: true, amount: true, totalPrice: true, unitPrice: true, commission: true, executedAt: true },
  });

  const fifo = computeVesBuyFifo(
    allCapacityRows.map((c) => ({
      id: c.id,
      capacityClp: Number(c.capacityClp),
      buyPrice: Number(c.buyPrice),
      usdtAmount: Number(c.usdtAmount),
      date: c.date,
      createdAt: c.createdAt,
      status: c.status,
    })),
    vesBuyOrders.map((o) => ({
      orderNumber: o.orderNumber,
      amount: Number(o.amount),
      totalPrice: Number(o.totalPrice),
      unitPrice: Number(o.unitPrice),
      commission: Number(o.commission || 0),
      executedAt: o.executedAt,
    })),
    lockedVesByOrder
  );

  const authoritative = !!settings?.p2pCapacityServerAuthority;
  // Mismo umbral (0,5) que ya usa computeVesBuyFifo para separar "cubierto"
  // de "sobra real sin asignar" -- un resto microscópico de redondeo entre
  // Bs y USDT no debe dejar un capacity activo para siempre.
  const toFinish = fifo.capacities.filter((c) => c.remainingVes <= 0.5);

  for (const cap of toFinish) {
    const action = authoritative ? "finished" : "would_finish";
    const already = await prisma.p2PCapacityEngineLog.findUnique({
      where: { capacityId_action: { capacityId: cap.id, action } },
    }).catch(() => null);
    if (already) continue;

    await prisma.p2PCapacityEngineLog.create({
      data: { tenantId, capacityId: cap.id, action, computedClp: cap.paidVes, computedUsdt: cap.boughtUsdt },
    });

    if (authoritative) {
      const buyPrice = buyPriceById.get(cap.id) || 0;
      // Backstop igual al del motor de CLP de abajo: no pisar un capacity
      // que ya esté "finished" en Neon (carrera con otra corrida de esto
      // mismo, o con "Completar saldo" a mano al mismo tiempo).
      await prisma.p2PCapacity.updateMany({
        where: { id: cap.id, tenantId, status: "active" },
        data: {
          status: "finished",
          finishedAt: new Date(),
          finalSoldUsdt: cap.boughtUsdt,
          finalClpReceived: cap.paidVes,
          finalCommissionUsdt: cap.commissionUsdt,
          finalCommissionClp: cap.commissionUsdt * buyPrice,
          finalSaleParts: cap.buyParts as any,
        },
      });
    }
  }

  const justFinishedIds = new Set(authoritative ? toFinish.map((c) => c.id) : []);
  const stillActive = fifo.capacities.filter((c) => !justFinishedIds.has(c.id));
  if (stillActive.length) {
    const now = new Date();
    await Promise.all(
      stillActive.map((cap) =>
        prisma.p2PCapacity.updateMany({
          where: { id: cap.id, tenantId, status: "active" },
          data: { livePendingClp: cap.remainingVes, liveComputedAt: now },
        })
      )
    );
  }

  return {
    tenantId,
    fiat: "VES",
    authoritative,
    capacitiesEvaluated: fifo.capacities.length,
    newlyFinished: toFinish.length,
    unassignedSales: fifo.unassignedBuys.length,
  };
}

async function processTenantCapacityEngineLocked(tenantId: number, fiat: string) {
  if (fiat === "VES") return processVesCapacityEngineLocked(tenantId);

  const settings = await prisma.tenantSettings.findUnique({
    where: { tenantId },
    select: { p2pCapacityServerAuthority: true },
  });
  const result = await computeFreshCapacityFifoResult(tenantId, fiat);
  if (!result) return { tenantId, fiat, skipped: true };

  const authoritative = !!settings?.p2pCapacityServerAuthority;
  const toFinish = result.capacities.filter((c) => c.shouldBeFinished);

  for (const cap of toFinish) {
    const action = authoritative ? "finished" : "would_finish";
    // Una sola fila por capacityId+action -- no repetir el mismo aviso/
    // acción cada vez que esto corre mientras siga en el mismo estado.
    const already = await prisma.p2PCapacityEngineLog.findUnique({
      where: { capacityId_action: { capacityId: cap.id, action } },
    }).catch(() => null);
    if (already) continue;

    await prisma.p2PCapacityEngineLog.create({
      data: {
        tenantId,
        capacityId: cap.id,
        action,
        computedClp: cap.clpReceived,
        computedUsdt: cap.usedUsdt,
      },
    });

    if (authoritative) {
      // Backstop igual al de /api/p2p/capacity: no pisar un capacity que ya
      // esté "finished" en Neon (una carrera con otra corrida de esto mismo,
      // o con el cron de cada 30 min corriendo casi al mismo tiempo).
      await prisma.p2PCapacity.updateMany({
        where: { id: cap.id, tenantId, status: "active" },
        data: {
          status: "finished",
          finishedAt: cap.proposedFinishedAt || new Date(),
          finalSoldUsdt: cap.usedUsdt,
          finalClpReceived: cap.clpReceived,
          finalCommissionUsdt: cap.commissionUsdt,
          finalCommissionClp: cap.commissionClp,
          finalSaleParts: cap.saleParts as any,
        },
      });
    }
  }

  // Pedido explícito del usuario (oct 2026): mientras un capacity espera su
  // turno para voltearse a "finished" (candado ocupado, o recién se detectó
  // la venta que lo llenó), el precio del bot (getActiveCapacity en
  // engine.ts) no debe seguir leyéndolo como si todavía tuviera saldo. Guardar
  // acá el `pendingClp` fresco de CADA capacity activo (se cierre o no en
  // esta misma corrida) le da al bot una pista barata para saltarlo sin tener
  // que repetir este cálculo completo en cada ciclo de precio -- no es un
  // valor autoritativo, es solo la última foto de este motor.
  const justFinishedIds = new Set(authoritative ? toFinish.map((c) => c.id) : []);
  const stillActive = result.capacities.filter((c) => c.status === "active" && !justFinishedIds.has(c.id));
  if (stillActive.length) {
    const now = new Date();
    await Promise.all(
      stillActive.map((cap) =>
        prisma.p2PCapacity.updateMany({
          where: { id: cap.id, tenantId, status: "active" },
          data: { livePendingClp: cap.pendingClp, liveComputedAt: now },
        })
      )
    );
  }

  return {
    tenantId,
    fiat,
    authoritative,
    capacitiesEvaluated: result.capacities.length,
    newlyFinished: toFinish.length,
    unassignedSales: result.unassignedSales.length,
  };
}

// Dispara el motor para un tenant justo después de guardar una venta real o
// manual, en caliente -- pensado para que el caller lo llame con `await`
// (en funciones serverless no hay garantía de que un fire-and-forget sin
// esperar termine antes de que Vercel recicle la instancia). Nunca tira el
// error hacia arriba -- si el cálculo falla, el cron de cada 30 min lo
// termina agarrando igual; lo que no puede pasar es que un error acá tumbe
// la respuesta de guardar la venta real.
export async function triggerCapacityEngineNow(tenantId: number) {
  try {
    await processTenantCapacityEngine(tenantId);
  } catch (e: any) {
    console.warn("[p2p-capacity-engine] error en disparo inmediato para tenant", tenantId, e?.message || e);
  }
}
