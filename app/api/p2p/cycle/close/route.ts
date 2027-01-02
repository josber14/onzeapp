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
    const tenantId = session.tenantId;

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

    // Pedido explícito del usuario (ene 2027): el cierre MANUAL ya NO espera
    // a que una orden en curso se resuelva -- "no se sabe si la van a
    // completar o no (puede pagar o cancelar) -- el ciclo debe ver solo lo
    // que ya está completado". En vez de bloquear el botón, cualquier orden
    // que siga sin resolver en el instante de cerrar se aparta SOLA (mismo
    // mecanismo que el botón manual "Sacar del ciclo", pero automático, sin
    // que el usuario tenga que tocar nada). El total de este ciclo nunca la
    // cuenta (no está completada todavía); cuando se confirme su resultado
    // real, el próximo ciclo que arranque la reclama o la descarta (ver
    // start/route.ts) según haya terminado en venta real o en cancelación.
    let client: any = null;
    const autoSetAsideOrders: { orderNumber: string; amount: number; totalPrice: number; createTime: number }[] = [];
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
      for (const o of recentOrders) {
        if (FINAL_ORDER_STATUSES.has(o.orderStatus)) continue;
        // "Ciclo de Ventas" (P2PCycle) solo existe para CLP -- igual que
        // computeCycleOrderStats más abajo. Sin este filtro, una orden
        // pendiente en OTRA moneda (ej. VES, en la misma cuenta de Binance)
        // se apartaba bajo este ciclo de CLP sin ninguna relación real
        // (confirmado en vivo, ene 2027: apareció como "apartada" en el
        // ciclo CLP de ZINPLE una orden que era de VES).
        if (o.fiat !== "CLP") continue;
        const t = Number(o.createTime) || Number(o.createDate) || 0;
        if (t < startMs || t > endMs) continue;
        autoSetAsideOrders.push({ orderNumber: String(o.orderNumber), amount: Number(o.amount) || 0, totalPrice: Number(o.totalPrice) || 0, createTime: t });
      }
    } else if (exchange === "okx") {
      const creds = await getOkxCredentials(session.tenantId, label);
      if (creds && creds.passphrase) {
        const okxClient = new OkxP2PClient(creds.apiKey, creds.secretKey, creds.passphrase);
        const recentOrdersRes = await okxClient.getOrders({ page: 1, limit: 20, side: "all" });
        const recentOrders = recentOrdersRes?.data || [];
        for (const o of recentOrders) {
          if (okxOrderIsFinal(o.orderStatus)) continue;
          const t = Number(o.createdTimestamp) || 0;
          if (t < startMs || t > endMs) continue;
          autoSetAsideOrders.push({ orderNumber: String(o.orderId), amount: Number(o.cryptoAmount) || 0, totalPrice: Number(o.fiatAmount) || 0, createTime: t });
        }
      }
    } else if (exchange === "bybit") {
      const creds = await getBybitCredentials(session.tenantId, label);
      if (creds) {
        const bybitClient = new BybitP2PClient(creds.apiKey, creds.secretKey);
        const recentOrdersRes = await bybitClient.getOrders({ page: 1, size: 20 });
        const recentOrders = recentOrdersRes?.result?.items || [];
        for (const o of recentOrders) {
          if (bybitOrderGroup(Number(o.status)) !== "pending") continue;
          const t = Number(o.createDate) || 0;
          if (t < startMs || t > endMs) continue;
          autoSetAsideOrders.push({ orderNumber: String(o.id), amount: Number(o.notifyTokenQuantity) || 0, totalPrice: Number(o.amount) || 0, createTime: t });
        }
      }
    }
    if (autoSetAsideOrders.length) {
      await prisma.$transaction(
        autoSetAsideOrders.map((o) =>
          prisma.p2PCycleSetAsideOrder.upsert({
            where: { tenantId_exchange_label_orderNumber: { tenantId, exchange, label, orderNumber: o.orderNumber } },
            update: {},
            create: {
              tenantId, exchange, label, side,
              orderNumber: o.orderNumber, amount: o.amount, totalPrice: o.totalPrice,
              createTime: new Date(o.createTime),
            },
          })
        )
      );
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
