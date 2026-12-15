import { NextRequest } from "next/server";
import { prisma } from "@/lib/prisma";
import { cookies } from "next/headers";
import { verifySessionToken } from "@/lib/session";
import { OkxP2PClient } from "@/lib/p2p-bot/okx-adapter";
import { syncOkxOrdersToDb } from "@/lib/p2p-bot/engine";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

async function getSession() {
  const cookieStore = await cookies();
  const token = cookieStore.get("onze_session")?.value;
  return verifySessionToken(token);
}

// Espejo de app/api/bybit/p2p-history/route.ts (dic 2026) -- a diferencia de
// Bybit/Binance, OKX no tiene una tabla propia de historial: usa
// P2PBotOrder (exchange="okx"), la misma que ya llena syncOkxOrdersToDb en
// cada ciclo del bot (lib/p2p-bot/engine.ts) -- se reusa esa función acá
// tal cual, en vez de reimplementar el mapeo de campos por separado, para no
// terminar con dos copias que puedan desincronizarse (la misma lección del
// Problema 1 de capacity: Neon es la única fuente de verdad).
export async function GET(req: NextRequest) {
  try {
    const session = await getSession();
    if (!session?.tenantId) {
      return Response.json({ ok: false, error: "No autorizado" }, { status: 401 });
    }
    const tenantId = session.tenantId;
    const { searchParams } = new URL(req.url);
    const label = searchParams.get("label") || "ONZE";

    // Mismo cutoff de reset que usan Binance/Bybit -- marcador global del
    // módulo P2P, no específico de un exchange.
    const settings = await prisma.tenantSettings.findUnique({
      where: { tenantId },
      select: { p2pResetCutoff: true },
    });
    const startTimestamp = settings?.p2pResetCutoff ? Number(settings.p2pResetCutoff) : undefined;

    const creds = await prisma.okxCredentials.findFirst({
      where: { tenantId, isActive: true, label },
      orderBy: { id: "asc" },
    });

    let liveSyncOk = false;
    if (creds?.apiKey && creds?.secretKey && creds?.passphrase) {
      try {
        const client = new OkxP2PClient(creds.apiKey, creds.secretKey, creds.passphrase);
        await syncOkxOrdersToDb(tenantId, client, label);
        liveSyncOk = true;
      } catch (e) {
        console.warn("OKX live fetch failed, falling back to DB:", e);
      }
    }

    // Igual que Bybit: el total que se devuelve (usado por "Hoy"/"Semana"/
    // "Mes"/"Total" del dashboard) se arma leyendo TODA la base de datos
    // desde el cutoff, no solo lo recién sincronizado -- lo viejo ya quedó
    // guardado por ciclos/sincronizaciones anteriores.
    const dbOrders = await prisma.p2PBotOrder.findMany({
      where: {
        tenantId,
        exchange: "okx",
        fiat: "CLP",
        ...(startTimestamp ? { executedAt: { gte: new Date(startTimestamp) } } : {}),
      },
      orderBy: { executedAt: "desc" },
    });

    return Response.json({
      ok: true,
      total: dbOrders.length,
      source: liveSyncOk ? "okx" : "database",
      orders: dbOrders.map((o) => ({
        orderNumber: o.orderNumber,
        tradeType: o.tradeType,
        asset: o.asset,
        fiat: o.fiat,
        amount: Number(o.amount),
        totalPrice: Number(o.totalPrice),
        unitPrice: Number(o.unitPrice),
        commission: Number(o.commission || 0),
        // Normalizado a mayúscula acá -- OKX guarda "completed" en minúscula
        // (ver okxOrderStatusLabel en okx-adapter.ts), pero el panel
        // (isCompletedSell en onze-panel-scripts/part-12.js) y el resto de
        // este endpoint ya asumen la convención "COMPLETED" de Binance/Bybit.
        orderStatus: String(o.status || "").toUpperCase(),
        payMethodName: "",
        counterPartNickName: o.counterparty || "",
        createTime: o.executedAt.getTime(),
        createdAt: o.executedAt.toISOString(),
      })),
      tenantId,
    });
  } catch (error: any) {
    console.error("OKX_P2P_HISTORY_ERROR:", error?.stack || error?.message || error);
    return Response.json(
      {
        ok: false,
        error: error?.message || "Error desconocido consultando OKX",
        detail: error?.stack?.split("\n").slice(0, 3).join(" | "),
      },
      { status: 500 }
    );
  }
}
