import { NextRequest } from "next/server";
import { cookies } from "next/headers";
import { verifySessionToken } from "@/lib/session";
import { prisma } from "@/lib/prisma";
import { BinanceP2PClient } from "@/lib/p2p-bot/binance-adapter";
import { BybitP2PClient, getBybitCredentials, bybitOrderGroup } from "@/lib/p2p-bot/bybit-adapter";
import { OkxP2PClient, getOkxCredentials, okxOrderIsFinal } from "@/lib/p2p-bot/okx-adapter";
import { computeCycleOrderStats, computeLocalCycleStats, mapCycleOrdersForDisplay, excludeOrdersFromStats, mergeExtraOrdersIntoStats } from "@/lib/p2p-bot/cycle-stats";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

async function getSession() {
  const cookieStore = await cookies();
  const token = cookieStore.get("onze_session")?.value;
  return verifySessionToken(token);
}

export async function POST(req: NextRequest) {
  try {
    const session = await getSession();
    if (!session?.tenantId) {
      return Response.json({ ok: false, error: "No autorizado" }, { status: 401 });
    }

    const body = await req.json().catch(() => ({}));
    const label = body.label || "ONZE";
    const exchange = body.exchange || "binance";
    const side = body.side === "BUY" ? "BUY" : "SELL";

    const cycle = await prisma.p2PCycle.findFirst({
      where: { tenantId: session.tenantId, exchange, label, side, status: "active" },
      include: { manualSales: true },
    });
    if (!cycle) {
      return Response.json({ ok: false, error: "No hay un ciclo activo para esta etiqueta" });
    }

    const startMs = Number(cycle.startTime);
    const endMs = Date.now();

    // Blindaje (dic 2026): el cierre AUTOMÁTICO (autoCloseCycle, engine.ts)
    // ya esperaba a que no quedara ninguna orden reciente sin llegar a un
    // estado FINAL antes de cerrar -- este botón de cierre MANUAL nunca tuvo
    // ese mismo chequeo. Confirmado en vivo (31 dic 2026): una venta real de
    // OKX (200.000 CLP) quedó afuera de un ciclo cerrado a mano porque en el
    // instante del click todavía estaba en un estado intermedio (pagada, sin
    // liberar) -- minutos después sí se completó, pero el ciclo ya estaba
    // cerrado y guardado para siempre. Mismo criterio que autoCloseCycle,
    // repetido acá para los 3 exchanges.
    let hasPending = false;
    let client: any = null;
    if (exchange === "binance") {
      const creds = await prisma.binanceCredentials.findFirst({
        where: { tenantId: session.tenantId, isActive: true, label },
        orderBy: { id: "asc" },
      });
      if (!creds) {
        return Response.json({ ok: false, error: "Sin credenciales Binance" });
      }
      client = new BinanceP2PClient(creds.apiKey, creds.secretKey);
      const FINAL_ORDER_STATUSES = new Set(["COMPLETED", "CANCELLED", "CANCELLED_BY_SYSTEM"]);
      const recentOrdersRes = await client.getOrders({ page: 1, rows: 20 });
      const recentOrders = recentOrdersRes?.data || [];
      hasPending = recentOrders.some((o: any) => !FINAL_ORDER_STATUSES.has(o.orderStatus));
    } else if (exchange === "okx") {
      const creds = await getOkxCredentials(session.tenantId, label);
      if (creds && creds.passphrase) {
        const okxClient = new OkxP2PClient(creds.apiKey, creds.secretKey, creds.passphrase);
        const recentOrdersRes = await okxClient.getOrders({ page: 1, limit: 20, side: "all" });
        const recentOrders = recentOrdersRes?.data || [];
        hasPending = recentOrders.some((o: any) => !okxOrderIsFinal(o.orderStatus));
      }
    } else if (exchange === "bybit") {
      const creds = await getBybitCredentials(session.tenantId, label);
      if (creds) {
        const bybitClient = new BybitP2PClient(creds.apiKey, creds.secretKey);
        const recentOrdersRes = await bybitClient.getOrders({ page: 1, size: 20 });
        const recentOrders = recentOrdersRes?.result?.items || [];
        hasPending = recentOrders.some((o: any) => bybitOrderGroup(Number(o.status)) === "pending");
      }
    }
    if (hasPending) {
      return Response.json({
        ok: false,
        error: "Hay una orden sin resolver todavía (pagada pero sin liberar, por ejemplo) -- esperá un momento a que se resuelva y volvé a intentar cerrar el ciclo.",
      });
    }

    let stats: any;
    if (exchange === "binance") {
      stats = await computeCycleOrderStats(client, startMs, endMs, [], side);
    } else {
      // Bybit/OKX: sin API de historial propia integrada acá todavía --
      // usamos las órdenes que el ciclo del bot ya sincroniza a P2PBotOrder.
      stats = await computeLocalCycleStats(prisma, session.tenantId, exchange, startMs, endMs, side, label);
    }

    // Botón "Sacar del ciclo" (ago 2026): mismo criterio que status/route.ts
    // -- lo que sigue sin reclamar se excluye del total que se está por
    // guardar; lo que este mismo ciclo ya reclamó (si el usuario sacó algo y
    // después empezó ESTE ciclo mientras seguía activo) se suma igual.
    const setAsideRows = await prisma.p2PCycleSetAsideOrder.findMany({
      where: { tenantId: session.tenantId, exchange, label, side, OR: [{ claimedByCycleId: null }, { claimedByCycleId: cycle.id }] },
    });
    const unclaimed = setAsideRows.filter((o: any) => o.claimedByCycleId === null);
    const claimedByThisCycle = setAsideRows.filter((o: any) => o.claimedByCycleId === cycle.id);
    if (unclaimed.length) {
      stats = excludeOrdersFromStats(stats, new Set(unclaimed.map((o: any) => o.orderNumber)));
    }
    if (claimedByThisCycle.length) {
      stats = mergeExtraOrdersIntoStats(stats, claimedByThisCycle.map((o: any) => ({
        orderNumber: o.orderNumber, amount: o.amount, totalPrice: o.totalPrice, createTime: o.createTime.getTime(),
      })));
    }
    const { totalUsdt, totalBinanceClp, orderCount, firstOrder, lastOrder, orders } = stats;

    const totalManualClp = Number(cycle.totalManualClp);

    // Blindaje (dic 2026): el `update` de abajo no tenía ninguna protección
    // contra un doble-cierre (dos clicks, o un cierre manual corriendo casi
    // al mismo tiempo que uno automático) -- el segundo en terminar podía
    // pisar silenciosamente el resultado correcto del primero. `updateMany`
    // con `status: "active"` en el where hace que solo UNO de los dos pueda
    // ganar la carrera; el que pierde recibe un error claro en vez de
    // corromper el ciclo ya cerrado por el otro.
    const updateResult = await prisma.p2PCycle.updateMany({
      where: { id: cycle.id, status: "active" },
      data: {
        status: "closed",
        endTime: new Date(endMs),
        totalUsdt,
        totalBinanceClp,
        totalManualClp,
        firstOrderNumber: firstOrder?.orderNumber ?? null,
        firstOrderClp: firstOrder ? Math.round(Number(firstOrder.totalPrice)) || 0 : null,
        firstOrderTime: firstOrder ? new Date(Number(firstOrder.createTime) || Number(firstOrder.createDate)) : null,
        lastOrderNumber: lastOrder?.orderNumber ?? null,
        lastOrderClp: lastOrder ? Math.round(Number(lastOrder.totalPrice)) || 0 : null,
        lastOrderTime: lastOrder ? new Date(Number(lastOrder.createTime) || Number(lastOrder.createDate)) : null,
        // Pedido explícito del usuario (ago 2026): las órdenes que se ven en
        // el detalle de un ciclo YA CERRADO deben ser las mismas que se
        // vieron mientras estaba activo -- se guarda acá la misma lista que
        // acaba de generar los totales de arriba, en vez de dejar que el
        // detalle vuelva a pedírsela a Binance más tarde (ver
        // mapCycleOrdersForDisplay / P2PCycle.ordersJson).
        ordersJson: mapCycleOrdersForDisplay(orders),
      },
    });
    if (updateResult.count === 0) {
      return Response.json({ ok: false, error: "Este ciclo ya se cerró (otra solicitud se adelantó) -- recargá para ver el resultado." });
    }
    const closed = await prisma.p2PCycle.findUnique({ where: { id: cycle.id }, include: { manualSales: true } });

    return Response.json({
      ok: true,
      cycle: closed,
      orderCount,
    });
  } catch (error: any) {
    return Response.json({ ok: false, error: error.message }, { status: 500 });
  }
}
