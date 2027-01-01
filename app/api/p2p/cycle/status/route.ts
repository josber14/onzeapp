import { NextRequest } from "next/server";
import { cookies } from "next/headers";
import { verifySessionToken } from "@/lib/session";
import { prisma } from "@/lib/prisma";
import { BinanceP2PClient } from "@/lib/p2p-bot/binance-adapter";
import { computeCycleOrderStats, computeLocalCycleStats, computeCycleProductionStats, excludeOrdersFromStats, mergeExtraOrdersIntoStats, resolveSetAsideOrders } from "@/lib/p2p-bot/cycle-stats";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(req: NextRequest) {
  try {
    const cookieStore = await cookies();
    const token = cookieStore.get("onze_session")?.value;
    const session = verifySessionToken(token);
    if (!session?.tenantId) {
      return Response.json({ ok: false, error: "No autorizado" }, { status: 401 });
    }

    const { searchParams } = new URL(req.url);
    const label = searchParams.get("label") || "ONZE";
    const exchange = searchParams.get("exchange") || "binance";
    const side = searchParams.get("side") === "BUY" ? "BUY" : "SELL";
    // El modal "Ver historial" (botCycleShowHistory) solo usa `recent` --
    // pero reusaba este mismo endpoint, pagando siempre el cálculo en vivo
    // del ciclo ACTIVO (llamada a Binance + producción) aunque nunca lo
    // mostrara. Confirmado en vivo (sep 2026): esto seguía sintiéndose
    // lento después de espaciar el refresco de fondo, porque cada apertura
    // del historial disparaba esa misma consulta pesada de nuevo. Con este
    // flag se salta todo ese bloque -- el historial pasa a ser trabajo
    // puramente de base de datos, rápido.
    const historyOnly = searchParams.get("historyOnly") === "1";

    // Bug real confirmado en vivo (dic 2026): los carteles "También cerrar
    // en:" / "También iniciar en:" (ver botCycleLoadCloseExtraChecks /
    // botCycleLoadStartExtraChecks en part-04.js) piden este mismo endpoint
    // para las 4 cuentas (Binance ONZE, Binance ZINPLE, Bybit, OKX) SOLO
    // para saber si cada una tiene un ciclo activo o no (`!d?.active`) --
    // pero el endpoint, sin este flag, siempre calcula ADEMÁS las
    // estadísticas en vivo (consulta real a Binance, producción, ganancia
    // estimada) aunque esos carteles nunca las muestren. Confirmado en vivo:
    // una cuenta de Binance con una conexión "pegada" al proxy puede tardar
    // hasta 22s en responder (20s de timeout + reintento, ver
    // binance-proxy.ts) -- con esto, el cartel se queda mostrando "Revisando
    // si hay otra cuenta..." todo ese tiempo. Este flag salta ese cálculo
    // pesado -- deja `active` con sus datos ya guardados en la DB (sin los
    // totales en vivo), que es lo único que esos carteles necesitan, y la
    // respuesta pasa a ser trabajo puramente de base de datos, rápido.
    const basicOnly = searchParams.get("basicOnly") === "1";

    // Diagnóstico temporal (oct 2026): este endpoint se cuelga 300s de vez
    // en cuando -- estos logs marcan cuándo entra/sale de cada paso para
    // ver en Vercel exactamente cuál nunca vuelve la próxima vez que pase.
    const diagTag = `${exchange}/${label}/${side}`;
    const diagT0 = Date.now();
    console.log(`[cycle/status] inicio ${diagTag}`);

    const active = historyOnly ? null : await prisma.p2PCycle.findFirst({
      where: { tenantId: session.tenantId, exchange, label, side, status: "active" },
      include: { manualSales: true },
    });
    console.log(`[cycle/status] findFirst activo ${diagTag} (${Date.now() - diagT0}ms)`);

    // Mientras el ciclo está activo, totalUsdt/totalBinanceClp en la DB siguen
    // en 0 (solo se calculan de verdad al cerrar) — se calculan en vivo acá
    // (Binance: consultando la API en vivo; otros exchanges: leyendo las
    // órdenes que el ciclo del bot ya sincroniza localmente), sin guardar
    // nada, para que el panel muestre lo que va entrando en tiempo real.
    let activeWithLiveStats: any = active;
    let orders: any[] = [];
    let production: any = null;
    let profitEstimate: number | null = null;
    let profitEstimateUsdt: number | null = null;
    let costPriceUsed: number | null = null;
    let setAsideCount = 0;
    let setAsideTotalClp = 0;

    if (active) {
      const startMs = Number(active.startTime);

      // Pedido explícito del usuario (ene 2027): una venta apartada (orden
      // que seguía en curso al cerrar el ciclo anterior) no debe quedar
      // esperando a que arranque OTRO ciclo para resolverse -- acá, en cada
      // refresco en vivo del ciclo activo, se vuelve a confirmar su
      // resultado real y, si ya se completó de verdad, se reclama YA MISMO
      // para este mismo ciclo (deja de verse como "apartada"). Se salta la
      // parte de Binance cuando basicOnly pide evitar justamente la llamada
      // lenta a la API en vivo (mismo criterio que el resto de este archivo).
      if (!(exchange === "binance" && basicOnly)) {
        try {
          const { confirmedCompletedOrderNumbers } = await resolveSetAsideOrders(prisma, session.tenantId, exchange, label, side);
          if (confirmedCompletedOrderNumbers.size) {
            await prisma.p2PCycleSetAsideOrder.updateMany({
              where: {
                tenantId: session.tenantId, exchange, label, side, claimedByCycleId: null, discarded: false,
                orderNumber: { in: Array.from(confirmedCompletedOrderNumbers) },
              },
              data: { claimedByCycleId: active.id, claimedAt: new Date() },
            });
          }
        } catch (e: any) {
          console.log(`[cycle/status] resolveSetAsideOrders ERROR ${diagTag} (${Date.now() - diagT0}ms) ${e?.name} ${e?.message}`);
        }
      }

      try {
        let stats: any = null;
        // Bug real confirmado en vivo (dic 2026): basicOnly nació para
        // evitar la llamada EN VIVO a Binance (computeCycleOrderStats, la
        // lenta -- puede tardar 20s+ si la conexión al proxy quedó pegada,
        // ver binance-proxy.ts), pero al saltar TODO este bloque también se
        // saltaba computeLocalCycleStats para Bybit/OKX -- esa consulta es
        // pura base de datos (nunca toca Binance ni Bybit en vivo, lee
        // P2PBotOrder) y SIEMPRE fue rápida. Al saltarla, el total de Bybit
        // quedaba en 0 y "También cerrar ciclo en:" lo escondía por
        // completo (el filtro de abajo oculta cuentas en $0) -- la cuenta
        // con plata real desaparecía de la lista, justo el bug que este
        // mismo bloque de código ya había arreglado antes para Binance.
        // Ahora basicOnly solo salta la parte de Binance (la única
        // realmente lenta); Bybit/OKX siguen calculando su total real
        // siempre, sea cual sea el valor de basicOnly.
        if (exchange === "binance") {
          if (!basicOnly) {
            const creds = await prisma.binanceCredentials.findFirst({
              where: { tenantId: session.tenantId, isActive: true, label },
              orderBy: { id: "asc" },
            });
            console.log(`[cycle/status] creds binance ${diagTag} (${Date.now() - diagT0}ms) found=${!!creds}`);
            if (creds) {
              const client = new BinanceP2PClient(creds.apiKey, creds.secretKey);
              stats = await computeCycleOrderStats(client, startMs, undefined, [], side);
              console.log(`[cycle/status] computeCycleOrderStats ${diagTag} (${Date.now() - diagT0}ms)`);
            }
          }
        } else {
          stats = await computeLocalCycleStats(prisma, session.tenantId, exchange, startMs, undefined, side, label);
          console.log(`[cycle/status] computeLocalCycleStats ${diagTag} (${Date.now() - diagT0}ms)`);
        }
        if (stats) {
          // Botón "Sacar del ciclo" (ago 2026): las ventas apartadas SIN
          // RECLAMAR nunca deben contar en el ciclo activo (el usuario las
          // sacó a propósito). Las que este mismo ciclo YA reclamó (al
          // iniciarse, ver start/route.ts) sí deben sumar, aunque su
          // createTime real sea anterior al startTime de este ciclo -- por
          // eso se agregan aparte, no filtrando por rango de fecha de nuevo.
          const setAsideRows = await prisma.p2PCycleSetAsideOrder.findMany({
            where: { tenantId: session.tenantId, exchange, label, side, OR: [{ claimedByCycleId: null }, { claimedByCycleId: active.id }] },
          });
          const unclaimed = setAsideRows.filter((o: any) => o.claimedByCycleId === null);
          const claimedByThisCycle = setAsideRows.filter((o: any) => o.claimedByCycleId === active.id);
          if (unclaimed.length) {
            stats = excludeOrdersFromStats(stats, new Set(unclaimed.map((o: any) => o.orderNumber)));
          }
          if (claimedByThisCycle.length) {
            stats = mergeExtraOrdersIntoStats(stats, claimedByThisCycle.map((o: any) => ({
              orderNumber: o.orderNumber, amount: o.amount, totalPrice: o.totalPrice, createTime: o.createTime.getTime(),
            })));
          }
          activeWithLiveStats = {
            ...active,
            totalUsdt: stats.totalUsdt,
            totalBinanceClp: stats.totalBinanceClp,
          };
          orders = (stats.orders || []).slice(-50).reverse();
          // El chip solo cuenta lo que el usuario todavía puede VER en la
          // lista de apartadas (ver GET de set-aside/route.ts) -- una vez
          // eliminada (discarded), sigue excluida de los totales para
          // siempre, pero ya no debe aparecer en el contador.
          const visibleUnclaimed = unclaimed.filter((o: any) => !o.discarded);
          setAsideCount = visibleUnclaimed.length;
          setAsideTotalClp = visibleUnclaimed.reduce((sum: number, o: any) => sum + Math.round(Number(o.totalPrice) || 0), 0);
        }
        console.log(`[cycle/status] bloque stats OK ${diagTag} (${Date.now() - diagT0}ms)`);
      } catch (e: any) {
        // si falla la consulta en vivo, se muestra lo que haya guardado (0) en vez de romper el status
        console.log(`[cycle/status] bloque stats ERROR ${diagTag} (${Date.now() - diagT0}ms) ${e?.name} ${e?.message}`);
      }

      // basicOnly no necesita producción ni ganancia estimada -- se saltan
      // para no sumar consultas de más a una respuesta pensada para ser
      // rápida (igual que antes, nunca fueron lo lento de este endpoint,
      // pero tampoco aportan nada a "¿tiene un ciclo activo?").
      if (!basicOnly) {
        try {
          production = await computeCycleProductionStats(prisma, session.tenantId, exchange, label, startMs);
          console.log(`[cycle/status] production OK ${diagTag} (${Date.now() - diagT0}ms)`);
        } catch (e: any) {
          console.log(`[cycle/status] production ERROR ${diagTag} (${Date.now() - diagT0}ms) ${e?.name} ${e?.message}`);
        }

        // Ganancia estimada: costo de la capacity activa AHORA MISMO (no la
        // histórica del inicio del ciclo, que no queda registrada) — se marca
        // explícitamente como estimado por eso.
        try {
          // Fijo en "CLP" por ahora -- el Ciclo de Ventas todavía no separa por
          // par (ver Etapa 4 del plan de soporte VES, oct 2026). Cuando el
          // ciclo tenga su propio campo `fiat`, acá se debe leer el de ESE
          // ciclo en vez de asumir CLP.
          const activeCap = await prisma.p2PCapacity.findFirst({
            where: { tenantId: session.tenantId, fiat: "CLP", status: "active", finishedAt: null },
            orderBy: { createdAt: "asc" },
          });
          if (activeCap?.buyPrice) {
            costPriceUsed = Number(activeCap.buyPrice);
            const totalUsdt = Number(activeWithLiveStats?.totalUsdt || 0);
            const totalClp = Number(activeWithLiveStats?.totalBinanceClp || 0) + Number(active.totalManualClp || 0);
            profitEstimate = totalClp - totalUsdt * costPriceUsed;
            // Mismo estimado, convertido a USDT con el costo de referencia usado arriba.
            profitEstimateUsdt = profitEstimate / costPriceUsed;
          }
          console.log(`[cycle/status] activeCap OK ${diagTag} (${Date.now() - diagT0}ms)`);
        } catch (e: any) {
          console.log(`[cycle/status] activeCap ERROR ${diagTag} (${Date.now() - diagT0}ms) ${e?.name} ${e?.message}`);
        }
      }
    }

    const recent = await prisma.p2PCycle.findMany({
      where: { tenantId: session.tenantId, exchange, label, side, status: "closed" },
      orderBy: { startTime: "desc" },
      take: 100,
      include: { manualSales: true },
    });
    console.log(`[cycle/status] recent OK ${diagTag} (${Date.now() - diagT0}ms)`);

    // displayNumber ya viene guardado en cada ciclo desde que se crea (ver
    // start/route.ts) -- antes acá se traían TODOS los ciclos históricos de
    // la cuenta en cada consulta solo para numerarlos, una consulta que
    // crecía para siempre y corría cada vez que se refrescaba el panel.
    // Fallback a c.id solo para ciclos viejos sin displayNumber asignado
    // (corregidos en una migración de datos única, no debería pasar más).
    const withNumber = (c: any) => (c ? { ...c, displayNumber: c.displayNumber ?? c.id } : c);

    return Response.json({
      ok: true,
      active: withNumber(activeWithLiveStats),
      recent: recent.map(withNumber),
      orders,
      production,
      profitEstimate,
      profitEstimateUsdt,
      costPriceUsed,
      setAsideCount,
      setAsideTotalClp,
    });
  } catch (error: any) {
    return Response.json({ ok: false, error: error.message }, { status: 500 });
  }
}
