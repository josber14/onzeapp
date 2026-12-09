import { NextRequest } from "next/server";
import { prisma } from "@/lib/prisma";
import { cookies } from "next/headers";
import { verifySessionToken } from "@/lib/session";
import { BybitP2PClient, bybitOrderStatusLabel } from "@/lib/p2p-bot/bybit-adapter";
import { triggerCapacityEngineNow } from "@/lib/p2p-capacity-engine";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

async function getSession() {
  const cookieStore = await cookies();
  const token = cookieStore.get("onze_session")?.value;
  return verifySessionToken(token);
}

// Bybit no cobra comisión en P2P (a diferencia de Binance) -- se guarda
// siempre en 0, no se lee de ningún campo de la API.
function formatOrder(o: any) {
  return {
    orderNumber: String(o.id || ""),
    tradeType: "SELL",
    asset: String(o.tokenId || "USDT"),
    fiat: "CLP",
    amount: Number(o.notifyTokenQuantity || 0),
    totalPrice: Number(o.amount || 0),
    unitPrice: Number(o.price || 0),
    commission: 0,
    orderStatus: bybitOrderStatusLabel(Number(o.status)).toUpperCase(),
    payMethodName: "",
    counterPartNickName: String(o.targetNickName || ""),
    createTime: Number(o.createDate || 0),
    createdAt: o.createDate ? new Date(Number(o.createDate)).toISOString() : new Date().toISOString(),
  };
}

// Bug real confirmado en vivo (dic 2026): esta función recorría TODO el
// historial de Bybit desde la página 1 en cada sincronización (el panel la
// dispara sola cada 60s), sin parar nunca antes de `startTimestamp`
// (filtraba con `continue`, no con `break`) -- solo se detenía cuando una
// página venía incompleta. Mientras más vieja/grande se pone la cuenta, más
// páginas en vivo hay que pedirle a Bybit cada vez, y cada página es una
// llamada real que puede tardar varios segundos -- confirmado que esto podía
// volverse tan lento que la sincronización no llegaba a terminar, y ventas
// nuevas (del día) nunca se guardaban.
//
// Arreglo: se confirmó en vivo (`createTime` de una respuesta real) que
// Bybit devuelve las órdenes de la MÁS NUEVA a la MÁS VIEJA -- así que en
// cuanto una página trae algo más viejo que `sinceMs`, todas las páginas
// siguientes van a ser todavía más viejas, y se puede cortar ahí mismo en
// vez de seguir pidiendo página por página. Esta función ya NO intenta traer
// el historial completo -- solo una ventana reciente (ver `RECENT_WINDOW_MS`
// más abajo). El historial más viejo ya quedó guardado en `BybitOrder` por
// sincronizaciones anteriores, así que no se pierde para los rangos de
// Semana/Mes/Total -- ver el GET de más abajo, que mezcla esto con lo que ya
// hay en la base de datos.
async function fetchRecentBybitOrders(client: BybitP2PClient, sinceMs: number) {
  const allOrders: any[] = [];
  let page = 1;

  while (page <= 50) {
    const res = await client.getOrders({ page, size: 30 });
    const items = res?.result?.items || [];
    if (items.length === 0) break;

    let sawOlderThanCutoff = false;
    for (const item of items) {
      const createTime = Number(item.createDate || 0);
      if (createTime < sinceMs) {
        sawOlderThanCutoff = true;
        continue;
      }
      if (
        Number(item.side) === 1 &&
        String(item.currencyId || "").toUpperCase() === "CLP" &&
        Number(item.status) === 50
      ) {
        allOrders.push(formatOrder(item));
      }
    }

    if (sawOlderThanCutoff) break;
    if (items.length < 30) break;
    page++;
  }

  return allOrders;
}

// Margen de sobra sobre 24h para que ninguna venta del día quede afuera por
// diferencia de huso horario o pequeños desfaces de reloj.
const RECENT_WINDOW_MS = 36 * 60 * 60 * 1000;

export async function GET(req: NextRequest) {
  try {
    const session = await getSession();
    if (!session?.tenantId) {
      return Response.json({ ok: false, error: "No autorizado" }, { status: 401 });
    }

    const tenantId = session.tenantId;

    // Bug real confirmado en vivo (dic 2026): esta ruta asumía "Bybit es
    // cuenta única, siempre label ONZE" y filtraba por ese label exacto --
    // pero la única credencial Bybit activa real está guardada con label
    // "ZINPLE" (la cuenta real que opera Bybit). Esto hacía que `creds`
    // siempre diera null acá, cayendo siempre al modo "solo base de datos"
    // de más abajo (sin sincronizar nada en vivo) -- una venta nueva real
    // aparecía correcto en el Ciclo (que sí usa el label real vía
    // computeLocalCycleStats/P2PBotOrder) pero nunca llegaba a "Ventas
    // Bybit"/"Resumen P2P", que dependen de esta ruta. Como de verdad es
    // cuenta única (un solo BybitCredentials por tenant, sin importar qué
    // label tenga), no hay que adivinar el label -- se toma el que sea.
    const creds = await prisma.bybitCredentials.findFirst({
      where: { tenantId, isActive: true },
      orderBy: { id: "asc" },
      select: { apiKey: true, secretKey: true },
    });

    // Mismo cutoff de reset que usa Binance -- es un marcador global del
    // módulo P2P, no específico de un exchange.
    const settings = await prisma.tenantSettings.findUnique({
      where: { tenantId },
      select: { p2pResetCutoff: true },
    });
    const startTimestamp = settings?.p2pResetCutoff ? Number(settings.p2pResetCutoff) : undefined;

    if (!creds?.apiKey || !creds?.secretKey) {
      const orders = await prisma.bybitOrder.findMany({
        where: { tenantId, fiat: "CLP" },
        orderBy: { createTime: "desc" },
        take: 100,
      });

      return Response.json({
        ok: true,
        total: orders.length,
        source: "database",
        orders: orders.map((o) => ({
          orderNumber: o.orderNumber,
          tradeType: o.tradeType,
          asset: o.asset,
          fiat: o.fiat,
          amount: Number(o.amount),
          totalPrice: Number(o.totalPrice),
          unitPrice: Number(o.unitPrice),
          commission: Number(o.commission),
          orderStatus: o.orderStatus,
          payMethodName: o.payMethodName,
          counterPartNickName: o.counterPartNickName,
          createTime: Number(o.createTime),
          createdAt: o.createdAt.toISOString(),
        })),
        // Ver comentario en app/api/binance/p2p-history/route.ts -- mismo
        // chequeo anti-mezcla de cuentas en el navegador.
        tenantId,
      });
    }

    try {
      const client = new BybitP2PClient(creds.apiKey, creds.secretKey);
      const sinceMs = Date.now() - RECENT_WINDOW_MS;
      const allOrders = await fetchRecentBybitOrders(client, sinceMs);

      // Pedido explícito del usuario (oct 2026): un capacity que se completa
      // al 100% con una venta real de Bybit no puede quedar "Activo"
      // esperando hasta 30 min al próximo cron del motor de capacity -- se
      // dispara en caliente, una sola vez por esta sincronización, si
      // alguna orden pasó a COMPLETED recién acá (nueva o recién
      // completada).
      let shouldTriggerCapacityEngine = false;
      for (const o of allOrders) {
        try {
          const existing = await prisma.bybitOrder.findUnique({
            where: { orderNumber: o.orderNumber },
            select: { orderStatus: true },
          });
          await prisma.bybitOrder.upsert({
            where: { orderNumber: o.orderNumber },
            update: { orderStatus: o.orderStatus, syncedAt: new Date() },
            create: {
              tenantId,
              orderNumber: o.orderNumber,
              tradeType: "SELL",
              asset: o.asset,
              fiat: "CLP",
              amount: o.amount,
              totalPrice: o.totalPrice,
              unitPrice: o.unitPrice,
              commission: 0,
              orderStatus: o.orderStatus,
              payMethodName: o.payMethodName,
              counterPartNickName: o.counterPartNickName,
              createTime: BigInt(o.createTime),
              createdAt: new Date(o.createTime),
            },
          });
          if (o.orderStatus === "COMPLETED" && existing?.orderStatus !== "COMPLETED") {
            shouldTriggerCapacityEngine = true;
          }
        } catch (_) {}
      }
      if (shouldTriggerCapacityEngine) {
        await triggerCapacityEngineNow(tenantId);
      }

      // El fetch en vivo de arriba ya no trae el historial completo (ver
      // comentario en fetchRecentBybitOrders) -- lo que ya se sincronizó en
      // el pasado sigue guardado acá en BybitOrder, así que el total que se
      // devuelve (usado por "Semana"/"Mes"/"Total" en el dashboard) se arma
      // leyendo la base de datos completa desde `startTimestamp`, no solo lo
      // recién traído de Bybit.
      const dbOrders = await prisma.bybitOrder.findMany({
        where: {
          tenantId,
          fiat: "CLP",
          ...(startTimestamp ? { createTime: { gte: BigInt(startTimestamp) } } : {}),
        },
        orderBy: { createTime: "desc" },
      });

      return Response.json({
        ok: true,
        total: dbOrders.length,
        source: "bybit",
        orders: dbOrders.map((o) => ({
          orderNumber: o.orderNumber,
          tradeType: o.tradeType,
          asset: o.asset,
          fiat: o.fiat,
          amount: Number(o.amount),
          totalPrice: Number(o.totalPrice),
          unitPrice: Number(o.unitPrice),
          commission: Number(o.commission),
          orderStatus: o.orderStatus,
          payMethodName: o.payMethodName,
          counterPartNickName: o.counterPartNickName,
          createTime: Number(o.createTime),
          createdAt: o.createdAt.toISOString(),
        })),
        tenantId,
      });
    } catch (e) {
      console.warn("Bybit live fetch failed, falling back to DB:", e);
    }

    const orders = await prisma.bybitOrder.findMany({
      where: { tenantId, fiat: "CLP" },
      orderBy: { createTime: "desc" },
      take: 100,
    });

    return Response.json({
      ok: true,
      total: orders.length,
      source: "database",
      orders: orders.map((o) => ({
        orderNumber: o.orderNumber,
        tradeType: o.tradeType,
        asset: o.asset,
        fiat: o.fiat,
        amount: Number(o.amount),
        totalPrice: Number(o.totalPrice),
        unitPrice: Number(o.unitPrice),
        commission: Number(o.commission),
        orderStatus: o.orderStatus,
        payMethodName: o.payMethodName,
        counterPartNickName: o.counterPartNickName,
        createTime: Number(o.createTime),
        createdAt: o.createdAt.toISOString(),
      })),
      tenantId,
    });
  } catch (error: any) {
    console.error("BYBIT_P2P_HISTORY_ERROR:", error?.stack || error?.message || error);
    return Response.json(
      {
        ok: false,
        error: error?.message || "Error desconocido consultando Bybit",
        detail: error?.stack?.split("\n").slice(0, 3).join(" | "),
      },
      { status: 500 }
    );
  }
}
