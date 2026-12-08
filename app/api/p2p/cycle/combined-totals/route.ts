import { NextRequest } from "next/server";
import { cookies } from "next/headers";
import { verifySessionToken } from "@/lib/session";
import { prisma } from "@/lib/prisma";
import { BinanceP2PClient } from "@/lib/p2p-bot/binance-adapter";
import { computeCycleOrderStats, computeLocalCycleStats, excludeOrdersFromStats, mergeExtraOrdersIntoStats } from "@/lib/p2p-bot/cycle-stats";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

async function getSession() {
  const cookieStore = await cookies();
  const token = cookieStore.get("onze_session")?.value;
  return verifySessionToken(token);
}

// Pedido explícito del usuario (sep 2026): con 2 exchanges corriendo
// "Ciclo de Ventas" por separado (Binance y Bybit), tenía que sumar a mano
// cuánto entró en cada uno para saber el total real del día -- este
// endpoint calcula el total CLP del ciclo ACTIVO de venta de cada exchange
// (0 si no hay ninguno activo) y el combinado, para mostrarse igual en
// las dos pantallas ("Resumen combinado" en botCycleRefresh). Reusa
// exactamente el mismo cálculo que ya usa /api/p2p/cycle/status para el
// ciclo activo de cada exchange -- sin guardar nada nuevo, sin tocar la
// lógica de cierre.
async function totalForExchange(tenantId: number, label: string, exchange: string): Promise<number> {
  const cycle = await prisma.p2PCycle.findFirst({
    where: { tenantId, exchange, label, side: "SELL", status: "active" },
    include: { manualSales: true },
  });
  if (!cycle) return 0;

  const startMs = Number(cycle.startTime);
  let stats: any = null;
  try {
    if (exchange === "binance") {
      const creds = await prisma.binanceCredentials.findFirst({
        where: { tenantId, isActive: true, label },
        orderBy: { id: "asc" },
      });
      if (!creds) return Number(cycle.totalManualClp) || 0;
      const client = new BinanceP2PClient(creds.apiKey, creds.secretKey);
      stats = await computeCycleOrderStats(client, startMs, undefined, [], "SELL");
    } else {
      stats = await computeLocalCycleStats(prisma, tenantId, exchange, startMs, undefined, "SELL", label);
    }
  } catch {
    return Number(cycle.totalManualClp) || 0;
  }
  if (!stats) return Number(cycle.totalManualClp) || 0;

  const setAsideRows = await prisma.p2PCycleSetAsideOrder.findMany({
    where: { tenantId, exchange, label, side: "SELL", OR: [{ claimedByCycleId: null }, { claimedByCycleId: cycle.id }] },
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

  const manualClp = Number(cycle.manualSales?.reduce((sum: number, s: any) => sum + Number(s.amountClp), 0) || cycle.totalManualClp || 0);
  return Number(stats.totalBinanceClp || 0) + manualClp;
}

export async function GET(req: NextRequest) {
  try {
    const session = await getSession();
    if (!session?.tenantId) {
      return Response.json({ ok: false, error: "No autorizado" }, { status: 401 });
    }

    const { searchParams } = new URL(req.url);
    const label = searchParams.get("label") || "ONZE";

    // Pedido explícito del usuario (dic 2026): cada cuenta (ONZE/ZINPLE) debe
    // ver solo lo suyo en TODOS los exchanges, Bybit y OKX incluidos --
    // "lo que entre por bybit que sea por zinple no se puede reflejar en
    // onze y viceversa". Antes esto forzaba "ONZE" para Bybit/OKX sin
    // importar qué cuenta se estuviera mirando (bug real confirmado en vivo:
    // el usuario vio $100.000 de Bybit bajo ONZE que en realidad eran de la
    // operación de ZINPLE). Ahora usa el mismo label pedido, igual que ya
    // hace Binance.
    const [binanceTotal, bybitTotal, okxTotal] = await Promise.all([
      totalForExchange(session.tenantId, label, "binance"),
      totalForExchange(session.tenantId, label, "bybit"),
      totalForExchange(session.tenantId, label, "okx"),
    ]);

    return Response.json({
      ok: true,
      binanceTotal,
      bybitTotal,
      okxTotal,
      combinedTotal: binanceTotal + bybitTotal + okxTotal,
    });
  } catch (error: any) {
    return Response.json({ ok: false, error: error.message }, { status: 500 });
  }
}
