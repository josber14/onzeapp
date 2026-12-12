import { NextRequest, NextResponse } from "next/server";
import { cookies } from "next/headers";
import { verifySessionToken } from "@/lib/session";
import { prisma } from "@/lib/prisma";
import { computeFreshCapacityFifoResult, claimCapacityEngineLock, releaseCapacityEngineLock } from "@/lib/p2p-capacity-engine";
import type { FifoCapacityResult } from "@/lib/p2p-capacity-fifo";
import { computeVesBuyFifo } from "@/lib/p2p-ves-buy-fifo";

export const dynamic = "force-dynamic";

function chileDayKey(d: Date): string {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: "America/Santiago",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).formatToParts(d);
  const y = parts.find((p) => p.type === "year")?.value || "";
  const m = parts.find((p) => p.type === "month")?.value || "";
  const day = parts.find((p) => p.type === "day")?.value || "";
  return y && m && day ? `${y}-${m}-${day}` : "";
}

function chileMonthKey(d: Date): string {
  const key = chileDayKey(d);
  return key ? key.slice(0, 7) : "";
}

type RawSalePart = {
  orderNumber?: string;
  createdAt?: string;
  exchange?: string;
  assignedUsdt?: number;
  assignedClp?: number;
  unitPrice?: number;
  commissionUsdt?: number;
  buyPrice?: number;
};

// Capacitys terminados hace más de un mes calendario (Chile) se "aligeran"
// en esta respuesta: en vez de mandar el detalle venta-por-venta completo
// (finalSaleParts puede tener cientos de entradas en cuentas de alto
// volumen -- ver AGENTS.md, "Alivianar sesión de Hector"), se manda un
// resumen por día (dailyBuckets, suficiente para "Este mes"/"Total"/rango
// personalizado, que siempre agrupan por día) y una lista mínima de
// órdenes ya usadas (lockedOrders, solo para que la protección de "no
// contar una venta dos veces" siga funcionando). El detalle completo NUNCA
// se borra de la base de datos -- solo se deja de mandar en esta lista
// para capacitys viejos. Pedido explícito del usuario (sep 2026): nunca
// hace falta ver el detalle venta-por-venta de un capacity de hace más de
// un mes.
function summarizeOldCapacitySaleParts(parts: RawSalePart[], capBuyPrice: number) {
  const buckets = new Map<
    string,
    {
      day: string;
      exchange: string;
      soldUsdt: number;
      clpReceived: number;
      commissionUsdt: number;
      commissionClp: number;
      costClp: number;
      profitClp: number;
      orderNumbers: Set<string>;
    }
  >();
  const lockedOrders: { orderNumber: string; assignedClp: number }[] = [];

  for (const part of parts) {
    const orderNumber = String(part.orderNumber || "");
    const assignedClp = Number(part.assignedClp || 0);
    if (orderNumber) lockedOrders.push({ orderNumber, assignedClp });

    if (!part.createdAt) continue;
    const day = chileDayKey(new Date(part.createdAt));
    if (!day) continue;
    const exchange = part.exchange || "binance";
    const key = `${day}|${exchange}`;

    const assignedUsdt = Number(part.assignedUsdt || 0);
    const unitPrice = Number(part.unitPrice || 0);
    const commissionUsdt = Number(part.commissionUsdt || 0);
    const commissionClp = commissionUsdt * (unitPrice || 0);
    const partBuyPrice = Number(part.buyPrice || capBuyPrice);
    const costClp = assignedUsdt * partBuyPrice;
    const profitClp = assignedClp - costClp - commissionClp;

    let b = buckets.get(key);
    if (!b) {
      b = { day, exchange, soldUsdt: 0, clpReceived: 0, commissionUsdt: 0, commissionClp: 0, costClp: 0, profitClp: 0, orderNumbers: new Set() };
      buckets.set(key, b);
    }
    b.soldUsdt += assignedUsdt;
    b.clpReceived += assignedClp;
    b.commissionUsdt += commissionUsdt;
    b.commissionClp += commissionClp;
    b.costClp += costClp;
    b.profitClp += profitClp;
    if (orderNumber) b.orderNumbers.add(orderNumber);
  }

  const dailyBuckets = Array.from(buckets.values()).map((b) => ({
    day: b.day,
    exchange: b.exchange,
    soldUsdt: b.soldUsdt,
    clpReceived: b.clpReceived,
    commissionUsdt: b.commissionUsdt,
    commissionClp: b.commissionClp,
    costClp: b.costClp,
    profitClp: b.profitClp,
    ordersCount: b.orderNumbers.size,
  }));

  return { dailyBuckets, lockedOrders };
}

export async function GET(req: NextRequest) {
  const cookieStore = await cookies();
  const token = cookieStore.get("onze_session")?.value || null;
  const session = verifySessionToken(token);
  if (!session?.tenantId) {
    return NextResponse.json({ ok: false, error: "No autorizado" }, { status: 401 });
  }

  // Pedido explícito del usuario (oct 2026, plata real afectada): en días de
  // mucho volumen de ventas, el "ya recibido" que calcula el navegador
  // (datos cacheados en localStorage) queda desactualizado casi al instante,
  // chocando una y otra vez contra la validación de "Completar saldo" (ver
  // POST más abajo) y obligando a recargar toda la página cada vez. Este
  // endpoint le permite al panel consultar el número REAL y fresco de un
  // capacity puntual (misma fuente que usa la validación del servidor,
  // computeFreshCapacityFifoResult) justo antes de abrir el modal y justo
  // antes de enviarlo -- así el margen de desfase pasa de "lo que tarde el
  // usuario en volver a la pestaña" a solo los segundos entre esta consulta
  // y el envío, mucho más difícil de que una venta nueva alcance a colarse.
  const freshReceivedFor = req.nextUrl.searchParams.get("freshReceivedFor");
  if (freshReceivedFor) {
    // La moneda del capacity decide qué pool (CLP o VES) hay que recalcular
    // -- se lee del propio registro en vez de confiar en un parámetro del
    // cliente (oct 2026, soporte VES).
    const capRow = await prisma.p2PCapacity.findUnique({ where: { id: freshReceivedFor }, select: { fiat: true } });
    const fresh = await computeFreshCapacityFifoResult(session.tenantId, capRow?.fiat || "CLP");
    const capFresh = fresh?.capacities.find((c) => c.id === freshReceivedFor);
    if (!capFresh) {
      return NextResponse.json({ ok: false, error: "Capacity no encontrado" }, { status: 404 });
    }
    // Bug real confirmado en vivo (oct 2026): finishCapacityManually() en el
    // panel usaba clpReceived de ACÁ (motor del servidor) pero usedUsdt/
    // commissionUsdt/commissionClp/saleParts del motor del NAVEGADOR
    // (calculateP2PCapacityStats, consultado en un instante distinto) --
    // dos fuentes mezcladas en una sola fila "finished" de Neon, que podían
    // no coincidir entre sí (confirmado: un capacity quedó con
    // finalClpReceived $2.193.218 pero la suma real de su propio
    // finalSaleParts daba $2.196.635). Ahora se devuelven TODOS los campos
    // del mismo cálculo fresco, para que el panel deje de mezclar motores.
    return NextResponse.json({
      ok: true,
      clpReceived: capFresh.clpReceived,
      pendingClp: capFresh.pendingClp,
      usedUsdt: capFresh.usedUsdt,
      commissionUsdt: capFresh.commissionUsdt,
      commissionClp: capFresh.commissionClp,
      saleParts: capFresh.saleParts,
    });
  }

  // Moneda activa en el panel (CLP/VES, oct 2026) -- default CLP para que
  // una pestaña vieja que todavía no manda este parámetro siga viendo
  // exactamente lo mismo que antes.
  const fiatFilter = req.nextUrl.searchParams.get("fiat") || "CLP";
  const [items, settings] = await Promise.all([
    prisma.p2PCapacity.findMany({
      where: { tenantId: session.tenantId, fiat: fiatFilter },
      orderBy: { id: "asc" },
    }),
    prisma.tenantSettings.findUnique({
      where: { tenantId: session.tenantId },
      select: { p2pCapacityServerAuthority: true, p2pResetCutoff: true },
    }),
  ]);
  // Consumo de capacity por COMPRAS, SOLO para VES (dic 2026, pedido
  // explícito del usuario: "no toque absolutamente nada de lo que capacity
  // CLP. solo vas a trabajar en lo que es VES"). Ver lib/p2p-ves-buy-fifo.ts
  // -- motor completamente separado del de CLP (lib/p2p-capacity-engine.ts /
  // p2p-capacity-fifo.ts), nunca se toca ni se reusa ese código. Si
  // fiatFilter no es "VES" (el caso de CLP), este bloque ni siquiera corre.
  let vesBuyConsumption: Map<string, ReturnType<typeof computeVesBuyFifo>["capacities"][number]> | null = null;
  // Compras VES que exceden a TODOS los capacity activos (sobreventa de Bs,
  // dic 2026, pedido explícito del usuario) -- se exponen al panel para
  // avisar "cuánto está pendiente de asignar", mismo dato que ya usa este
  // motor para decidir qué repartir en cuanto se registre un capacity nuevo.
  let vesUnassignedBuys: ReturnType<typeof computeVesBuyFifo>["unassignedBuys"] = [];
  if (fiatFilter === "VES") {
    const vesBuyOrders = await prisma.p2PBotOrder.findMany({
      where: {
        tenantId: session.tenantId,
        exchange: "binance",
        label: "ONZE",
        fiat: "VES",
        tradeType: "BUY",
        status: "COMPLETED",
      },
      select: { orderNumber: true, amount: true, totalPrice: true, unitPrice: true, commission: true, executedAt: true },
    });
    // Bug real confirmado en vivo (dic 2026, plata real afectada): un
    // capacity VES finalizado ya "gastó" un conjunto de compras reales (ver
    // finalSaleParts, mismo campo que usa CLP) -- sin esto, esas mismas
    // compras se le volvían a repartir desde cero al siguiente capacity
    // activo, duplicando el gasto y arruinando su ganancia calculada. Mismo
    // mecanismo que "lockedByOrder" ya usa calculateP2PCapacityStats() en
    // el navegador para CLP.
    const lockedVesByOrder = new Map<string, number>();
    for (const it of items) {
      if (it.status !== "finished") continue;
      const parts = Array.isArray(it.finalSaleParts) ? (it.finalSaleParts as any[]) : [];
      for (const p of parts) {
        const key = String(p.orderNumber || "");
        if (!key) continue;
        lockedVesByOrder.set(key, (lockedVesByOrder.get(key) || 0) + Number(p.assignedVes || 0));
      }
    }
    const fifo = computeVesBuyFifo(
      items.map((it) => ({
        id: it.id,
        capacityClp: Number(it.capacityClp),
        buyPrice: Number(it.buyPrice),
        usdtAmount: Number(it.usdtAmount),
        date: it.date,
        createdAt: it.createdAt,
        status: it.status,
      })),
      vesBuyOrders.map((o) => ({
        orderNumber: o.orderNumber,
        amount: Number(o.amount),
        totalPrice: Number(o.totalPrice),
        unitPrice: Number(o.unitPrice),
        commission: Number(o.commission),
        executedAt: o.executedAt,
      })),
      lockedVesByOrder
    );
    vesBuyConsumption = new Map(fifo.capacities.map((c) => [c.id, c]));
    vesUnassignedBuys = fifo.unassignedBuys;
  }

  const currentMonthKey = chileMonthKey(new Date());
  const normalized = items.map((it: any) => {
    const rawParts: RawSalePart[] = Array.isArray(it.finalSaleParts) ? it.finalSaleParts : [];
    const finishedMonthKey = it.finishedAt ? chileMonthKey(it.finishedAt) : "";
    const isOld = it.status === "finished" && !!finishedMonthKey && finishedMonthKey < currentMonthKey;

    let finalSaleParts: any[] = rawParts;
    let dailyBuckets: ReturnType<typeof summarizeOldCapacitySaleParts>["dailyBuckets"] | undefined;
    let lockedOrders: ReturnType<typeof summarizeOldCapacitySaleParts>["lockedOrders"] | undefined;

    if (isOld && rawParts.length) {
      const summary = summarizeOldCapacitySaleParts(rawParts, Number(it.buyPrice));
      finalSaleParts = [];
      dailyBuckets = summary.dailyBuckets;
      lockedOrders = summary.lockedOrders;
    }

    return {
      id: it.id,
      fiat: it.fiat || "CLP",
      provider: it.provider,
      capacityClp: Number(it.capacityClp),
      buyPrice: Number(it.buyPrice),
      usdtAmount: Number(it.usdtAmount),
      date: it.date,
      status: it.status,
      finishedAt: it.finishedAt ? it.finishedAt.toISOString() : null,
      finalSoldUsdt: it.finalSoldUsdt !== null ? Number(it.finalSoldUsdt) : null,
      finalClpReceived: it.finalClpReceived !== null ? Number(it.finalClpReceived) : null,
      finalCommissionUsdt: it.finalCommissionUsdt !== null ? Number(it.finalCommissionUsdt) : null,
      finalCommissionClp: it.finalCommissionClp !== null ? Number(it.finalCommissionClp) : null,
      finalSaleParts,
      saleParts: finalSaleParts,
      ...(dailyBuckets ? { dailyBuckets } : {}),
      ...(lockedOrders ? { lockedOrders } : {}),
      manualPaymentClp: it.manualPaymentClp !== null ? Number(it.manualPaymentClp) : null,
      manualPaymentsClp: it.manualPaymentsClp !== null ? Number(it.manualPaymentsClp) : null,
      manualPayments: it.manualPayments || [],
      // Ver AGENTS.md / lib/p2p-capacity-engine.ts -- pista barata (no
      // autoritativa) de si este capacity activo ya quedó en $0 según la
      // última corrida del motor, aunque el status todavía no se haya
      // volteado a "finished".
      livePendingClp: it.livePendingClp !== null ? Number(it.livePendingClp) : null,
      createdAt: it.createdAt.toISOString(),
      // Solo presente cuando fiat === "VES" -- ver bloque vesBuyConsumption
      // arriba. El panel lo usa para mostrar "VES pagado"/"Restante"/
      // "Ganancia" reales en vez de los campos de venta (siempre en 0 para
      // VES, ya que las ventas VES siempre financian su PROPIO capacity
      // nuevo en vez de consumir uno existente -- ver AGENTS.md).
      ...(vesBuyConsumption && it.status !== "finished"
        ? (() => {
            const c = vesBuyConsumption!.get(it.id);
            if (!c) return {};
            return {
              vesPaid: c.paidVes,
              vesBoughtUsdt: c.boughtUsdt,
              vesBuyCommissionUsdt: c.commissionUsdt,
              vesRemaining: c.remainingVes,
              vesRemainingUsdtTarget: c.remainingUsdtTarget,
              vesProfit: c.profitVes,
              vesBuyParts: c.buyParts,
            };
          })()
        : {}),
    };
  });
  return NextResponse.json({
    ok: true,
    items: normalized,
    // Ver AGENTS.md, "Motor de Capacity del lado del servidor" -- le avisa
    // al panel si esta cuenta ya está en modo autoritativo, para que deje de
    // auto-completar capacities por su cuenta (ver autoFinishP2PCapacities
    // en onze-panel.html).
    serverAuthority: !!settings?.p2pCapacityServerAuthority,
    // Fecha del último "Empezar de cero" (POST /api/p2p/reset), en ms epoch.
    // Reemplaza la vieja fecha de inicio "inventada" por cada navegador
    // (bug real confirmado sep 2026: localhost, web y celular mostraban
    // "Este mes"/"Capital P2P" distintos porque cada uno se guardaba su
    // propia fecha de corte en localStorage la primera vez que abría el
    // panel) -- ver getP2PCapacityBaselineTs() en onze-panel.html, que ahora
    // lee este valor en vez de auto-generar uno.
    resetCutoff: settings?.p2pResetCutoff ? Number(settings.p2pResetCutoff) : null,
    // Compras VES que exceden TODOS los capacity activos (sobreventa de Bs,
    // dic 2026) -- queda a la espera de un capacity nuevo para asignarse
    // solo (ver lib/p2p-ves-buy-fifo.ts). El panel lo usa para avisar al
    // usuario cuánto VES está pendiente de asignar en ese momento. Solo
    // viene no-vacío cuando fiatFilter === "VES".
    unassignedBuys: vesUnassignedBuys.map((u) => ({
      orderNumber: u.orderNumber,
      ves: u.ves,
      usdt: u.usdt,
      executedAt: u.executedAt instanceof Date ? u.executedAt.toISOString() : u.executedAt,
    })),
  });
}

export async function POST(req: NextRequest) {
  const cookieStore = await cookies();
  const token = cookieStore.get("onze_session")?.value || null;
  const session = verifySessionToken(token);
  if (!session?.tenantId) {
    return NextResponse.json({ ok: false, error: "No autorizado" }, { status: 401 });
  }
  const body = await req.json();
  const item = body?.item;
  const manualAction = !!body?.manualAction;
  const { searchParams } = new URL(req.url);
  const confirmPost = searchParams.get("confirm");
  console.log("[P2P POST] from", session.email || session.tenantId, "id:", item?.id, "provider:", item?.provider, "confirm:", confirmPost, "referer:", req.headers.get("referer") || "none");

  if (!item?.id) {
    return NextResponse.json({ ok: false, error: "Falta id" }, { status: 400 });
  }
  const existing = await prisma.p2PCapacity.findUnique({ where: { id: String(item.id) } });
  if (existing && existing.tenantId !== session.tenantId) {
    return NextResponse.json({ ok: false, error: "No autorizado" }, { status: 403 });
  }
  const incomingStatus = String(item.status || "active");
  if (existing?.status === "finished" && incomingStatus === "active" && !confirmPost) {
    return NextResponse.json({ ok: false, error: "Capacity ya estaba finalizado en servidor" }, { status: 409 });
  }

  // Bug real confirmado en vivo (oct 2026, plata real afectada): un capacity
  // YA finalizado se volvió a recalcular y sobrescribir con números
  // distintos (y hasta ventas ya asignadas a OTRO capacity se contaron de
  // nuevo acá, doble) -- causado por una pestaña vieja (localhost o
  // producción) que seguía corriendo el cálculo inseguro del navegador sin
  // enterarse de que esta cuenta ya pasó al motor autoritativo del
  // servidor. Un capacity "finished" tiene que quedar CONGELADO para
  // siempre -- ni el navegador ni ninguna pestaña vieja pueden volver a
  // tocar sus números finales, pase lo que pase del lado del cliente. Se
  // permite únicamente un reenvío IDÉNTICO (mismo monto final, mismo pago
  // manual) -- un reintento de red inofensivo, no una re-escritura real.
  //
  // Bug real confirmado en vivo DE NUEVO (oct 2026, plata real afectada,
  // tenant 1, cuenta con 2 personas usando el panel a la vez -- dueño +
  // operadora anotando ventas OKX en otra pestaña): esta validación solo
  // comparaba los DOS TOTALES (finalClpReceived, manualPaymentsClp), nunca
  // el detalle de finalSaleParts. Dos pestañas pueden llegar al MISMO total
  // (ej. $10.000.000, el capacityClp completo) repartiéndolo entre
  // ÓRDENES DISTINTAS -- cada pestaña ve "su" combinación de ventas reales
  // disponibles en el momento en que calculó, y ambas pueden sumar el mismo
  // número sin que ninguna de las dos sepa que la otra ya usó alguna de esas
  // órdenes para OTRO capacity. El chequeo de arriba (solo totales) dejaba
  // pasar esto como "reenvío idéntico inofensivo" y sobrescribía el detalle
  // real y correcto con uno nuevo que duplicaba órdenes ya usadas en otro
  // capacity -- confirmado: 3 capacitys afectados, $2.234.278 CLP contados
  // dos veces en menos de una hora. Ahora también se compara la FIRMA del
  // detalle (cada orderNumber + su assignedClp, redondeado, ordenado) -- un
  // reenvío solo se considera idéntico si el detalle completo coincide, no
  // solo el total.
  function salePartsSignature(parts: any): string {
    const arr = Array.isArray(parts) ? parts : [];
    return arr
      .map((p: any) => `${String(p?.orderNumber || "")}:${Math.round(Number(p?.assignedClp || 0))}`)
      .sort()
      .join("|");
  }
  if (existing?.status === "finished" && incomingStatus === "finished") {
    const sameClp = Number(existing.finalClpReceived || 0) === Number(item.finalClpReceived || 0);
    const sameManual = Number(existing.manualPaymentsClp || 0) === Number(item.manualPaymentsClp || 0);
    const incomingParts = item.finalSaleParts && Array.isArray(item.finalSaleParts) ? item.finalSaleParts
      : (item.saleParts && Array.isArray(item.saleParts) ? item.saleParts : null);
    const sameParts = salePartsSignature(existing.finalSaleParts) === salePartsSignature(incomingParts);
    if (!sameClp || !sameManual || !sameParts) {
      console.warn("[P2P POST] BLOQUEADO: intento de re-finalizar capacity ya congelado", item.id,
        "existente:", existing.finalClpReceived?.toString(), existing.manualPaymentsClp?.toString(),
        "nuevo:", item.finalClpReceived, item.manualPaymentsClp,
        "mismoDetalle:", sameParts);
      return NextResponse.json(
        { ok: false, error: "Este capacity ya está finalizado y congelado -- no se puede volver a cerrar con otros números." },
        { status: 409 }
      );
    }
  }

  // Motor de Capacity del lado del servidor (ver AGENTS.md). Backstop de
  // respaldo para una pestaña vieja que no se enteró del modo autoritativo
  // (ver window.__p2pServerAuthority / autoFinishP2PCapacities en el panel):
  // si esta cuenta ya está en modo autoritativo, el cierre AUTOMÁTICO de un
  // capacity lo decide el cron del servidor, no el navegador. Un cierre
  // MANUAL explícito (manualAction=true, botón "Completar capacity") sigue
  // permitido siempre -- es una decisión deliberada del usuario, no el mismo
  // bug que este motor busca evitar.
  if (existing?.status === "active" && incomingStatus === "finished" && !manualAction) {
    const settings = await prisma.tenantSettings.findUnique({
      where: { tenantId: session.tenantId },
      select: { p2pCapacityServerAuthority: true },
    });
    if (settings?.p2pCapacityServerAuthority) {
      return NextResponse.json(
        { ok: false, error: "Esta cuenta usa el motor de capacity del servidor -- el cierre automático lo hace el cron, no el navegador." },
        { status: 409 }
      );
    }
  }

  // Bug real confirmado en vivo DOS VECES el mismo día (oct 2026, plata
  // real afectada): el botón "Completar saldo" rellena el monto con el
  // "Restante" que esa pestaña puntual tiene calculado -- si esa pestaña
  // (muy probablemente el teléfono, por quedarse abierta sin refrescar más
  // tiempo que el resto) tiene un "ya recibido por ventas reales"
  // desactualizado, el pago manual calculado sale mal (de más o de menos),
  // aunque el capacity quede "matemáticamente cuadrado" (total = ventas +
  // pago manual, sin importar que la ventas reales estén mal repartidas).
  // Pedido explícito del usuario tras el segundo incidente: que el SERVIDOR
  // sea el único juez de "cuánto se ha recibido de verdad" antes de aceptar
  // un cierre manual -- recalcula fresco acá mismo (misma fuente que el
  // cron/disparo inmediato, nunca el navegador) y rechaza si lo que mandó
  // el cliente como "ya recibido por ventas" no coincide.
  // Bug real confirmado en vivo (oct 2026, plata real afectada, tenant 1):
  // el candado de processTenantCapacityEngine() (lib/p2p-capacity-engine.ts)
  // solo protegía al motor automático contra SÍ MISMO -- esta escritura
  // manual ("Completar saldo") es una vía COMPLETAMENTE DISTINTA que nunca
  // pasaba por ese candado. Confirmado: un capacity recién creado quedó
  // "finished" usando las MISMAS 8 ventas reales que el motor automático
  // YA había usado para cerrar OTRO capacity 12 minutos antes -- $4.885.000
  // CLP contados dos veces, porque la validación de arriba (comparar el
  // monto) corrió, pasó, y la escritura real sucedió DESPUÉS, sin ningún
  // candado que impidiera que el motor automático hiciera lo mismo con las
  // mismas ventas en el medio. Ahora se toma el MISMO candado por tenant
  // que usa el motor automático, desde ANTES de la validación fresca hasta
  // DESPUÉS de la escritura -- cualquier otra escritura (automática o
  // manual) que intente tocar capacitys de este tenant al mismo tiempo se
  // tiene que esperar o se salta, nunca corre en paralelo con esta.
  const isNewFinish = existing?.status === "active" && incomingStatus === "finished";
  let gotLock = true;
  if (isNewFinish) {
    gotLock = await claimCapacityEngineLock(session.tenantId);
    if (!gotLock) {
      return NextResponse.json(
        { ok: false, error: "Hay otra actualización de capacity corriendo para esta cuenta justo ahora -- esperá unos segundos y probá de nuevo." },
        { status: 409 }
      );
    }
  }

  // Detalle fresco calculado por EL SERVIDOR para este capacity -- solo se
  // llena cuando este POST va a finalizar el capacity a mano (ver más abajo).
  let freshCapForWrite: FifoCapacityResult | null = null;

  try {
    if (isNewFinish && manualAction) {
      try {
        const fresh = await computeFreshCapacityFifoResult(session.tenantId, existing?.fiat || "CLP");
        const freshCap = fresh?.capacities.find((c) => c.id === String(item.id));
        if (freshCap) {
          const claimedReceived = Number(item.finalClpReceived || 0);
          const realReceived = freshCap.clpReceived;
          if (Math.abs(claimedReceived - realReceived) > 1) {
            console.warn("[P2P POST] BLOQUEADO: Completar saldo con 'ya recibido' desactualizado", item.id,
              "pantalla dice:", claimedReceived, "servidor calcula:", realReceived);
            return NextResponse.json(
              {
                ok: false,
                error: `Tu pantalla tiene datos desactualizados -- según el servidor, este capacity ya recibió $${Math.round(realReceived).toLocaleString("es-CL")} CLP por ventas reales (tu pantalla decía $${Math.round(claimedReceived).toLocaleString("es-CL")}). Recarga la página y vuelve a intentar completar el saldo.`,
              },
              { status: 409 }
            );
          }
          // Bug real confirmado en vivo (oct 2026, plata real afectada,
          // tenant 1, $950.000 contados dos veces): esta validación solo
          // compara el TOTAL (claimedReceived vs realReceived) -- un capacity
          // grande con muchas ventas puede alcanzar el MISMO total sumando un
          // combo de órdenes distinto al que el servidor acaba de calcular
          // (ej. porque OTRO capacity se cerró segundos antes y ya bloqueó
          // alguna de las órdenes que esta pantalla todavía creía libres). El
          // total pasa la validación, pero el DETALLE (finalSaleParts) que se
          // guardaba era el que mandó el navegador -- repitiendo órdenes ya
          // usadas en otro capacity. Ahora se guarda SIEMPRE el detalle que
          // el servidor acaba de calcular fresco (freshCap), nunca el del
          // navegador -- el total ya se validó arriba, así que coinciden.
          freshCapForWrite = freshCap;
        }
      } catch (e: any) {
        console.warn("[P2P POST] Error validando Completar saldo contra el servidor:", e?.message);
        // No bloquear el cierre si la validación en sí falla (ej. error de
        // red interno) -- solo bloquear cuando SÍ se pudo comparar y no coincidió.
      }
    }

    const data: any = {
      tenantId: session.tenantId,
      // La moneda de un capacity NUNCA cambia después de creado (si existe,
      // se preserva la que ya tenía -- oct 2026, soporte VES).
      fiat: existing ? existing.fiat : String(item.fiat || "CLP"),
      provider: String(item.provider || ""),
      capacityClp: Number(item.capacityClp || 0),
      buyPrice: Number(item.buyPrice || 0),
      usdtAmount: Number(item.usdtAmount || 0),
      date: String(item.date || ""),
      status: incomingStatus,
      finishedAt: item.finishedAt ? new Date(item.finishedAt) : null,
      finalSoldUsdt: freshCapForWrite ? freshCapForWrite.usedUsdt
        : (item.finalSoldUsdt !== undefined && item.finalSoldUsdt !== null ? Number(item.finalSoldUsdt) : null),
      finalClpReceived: freshCapForWrite ? freshCapForWrite.clpReceived
        : (item.finalClpReceived !== undefined && item.finalClpReceived !== null ? Number(item.finalClpReceived) : null),
      finalCommissionUsdt: freshCapForWrite ? freshCapForWrite.commissionUsdt
        : (item.finalCommissionUsdt !== undefined && item.finalCommissionUsdt !== null ? Number(item.finalCommissionUsdt) : null),
      finalCommissionClp: freshCapForWrite ? freshCapForWrite.commissionClp
        : (item.finalCommissionClp !== undefined && item.finalCommissionClp !== null ? Number(item.finalCommissionClp) : null),
      finalSaleParts: freshCapForWrite ? (freshCapForWrite.saleParts as any)
        : ((item.finalSaleParts && Array.isArray(item.finalSaleParts) ? item.finalSaleParts : null)
          || (item.saleParts && Array.isArray(item.saleParts) ? item.saleParts : null)),
      manualPaymentClp: item.manualPaymentClp !== undefined && item.manualPaymentClp !== null ? Number(item.manualPaymentClp) : null,
      manualPaymentsClp: item.manualPaymentsClp !== undefined && item.manualPaymentsClp !== null ? Number(item.manualPaymentsClp) : null,
      manualPayments: Array.isArray(item.manualPayments) ? item.manualPayments : null,
    };
    const upserted = existing
      ? await prisma.p2PCapacity.update({ where: { id: String(item.id) }, data })
      : await prisma.p2PCapacity.create({ data: { id: String(item.id), ...data } });
    console.log("[P2P POST] upserted", upserted.id, "→ status:", upserted.status);
    return NextResponse.json({ ok: true });
  } finally {
    if (isNewFinish && gotLock) await releaseCapacityEngineLock(session.tenantId);
  }
}

export async function DELETE(req: NextRequest) {
  const cookieStore = await cookies();
  const token = cookieStore.get("onze_session")?.value || null;
  const session = verifySessionToken(token);
  if (!session?.tenantId) {
    return NextResponse.json({ ok: false, error: "No autorizado" }, { status: 401 });
  }
  const { searchParams } = new URL(req.url);
  const id = searchParams.get("id");
  const confirmDelete = searchParams.get("confirm");

  if (!id) {
    return NextResponse.json({ ok: false, error: "Falta id" }, { status: 400 });
  }

  // Protección anti-borrado automático:
  // Solo permitimos borrar si viene desde el botón manual del panel.
  if (confirmDelete !== "manual") {
    return NextResponse.json(
      { ok: false, error: "DELETE bloqueado: falta confirmación manual" },
      { status: 409 }
    );
  }

  await prisma.p2PCapacity.deleteMany({
    where: { id, tenantId: session.tenantId },
  });

  return NextResponse.json({ ok: true });
}
