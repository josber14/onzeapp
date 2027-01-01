import { NextRequest } from "next/server";
import { cookies } from "next/headers";
import { verifySessionToken } from "@/lib/session";
import { prisma } from "@/lib/prisma";
import { BinanceP2PClient } from "@/lib/p2p-bot/binance-adapter";
import { okxOrderGroup } from "@/lib/p2p-bot/okx-adapter";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(req: NextRequest) {
  try {
    const cookieStore = await cookies();
    const token = cookieStore.get("onze_session")?.value;
    const session = verifySessionToken(token);
    if (!session?.tenantId) {
      return Response.json({ ok: false, error: "No autorizado" }, { status: 401 });
    }

    const tenantId = session.tenantId;
    const body = await req.json().catch(() => ({}));
    const label = body.label || "ONZE";
    const exchange = body.exchange || "binance";
    const side = body.side === "BUY" ? "BUY" : "SELL";
    const minCloseBalance = body.minCloseBalance ? Number(body.minCloseBalance) : null;

    // Bug real confirmado en vivo (jul 2026): dos clics casi simultáneos en
    // "Iniciar Ciclo" (10ms de diferencia, confirmado por los timestamps en
    // producción) generaron DOS ciclos activos para la misma cuenta -- ambas
    // llamadas leyeron "no hay ciclo activo" antes de que la primera
    // terminara de crear el suyo (el chequeo de arriba y el create no eran
    // atómicos). El usuario cerró el que veía en pantalla, pero el segundo
    // quedó activo escondido, y en cuanto cerró el primero el panel mostró
    // el segundo como si el ciclo "hubiera revivido". Un advisory lock de
    // Postgres, scopeado a esta cuenta (tenantId+exchange+label) y liberado
    // automáticamente al terminar la transacción, hace que una segunda
    // llamada simultánea tenga que ESPERAR a que la primera termine de
    // crear su ciclo antes de poder hacer su propio chequeo -- así siempre
    // lo ve y nunca puede crear un duplicado.
    // Pedido explícito del usuario (ene 2027): desde que el cierre aparta
    // órdenes en curso SOLO (sin que el usuario las haya mirado y confirmado
    // a mano, como sí pasaba siempre con el botón "Sacar del ciclo"), acá hay
    // que volver a chequear el resultado REAL de cada una antes de sumarla al
    // ciclo que arranca: si de verdad se completó, se reclama; si se
    // canceló, se descarta (nunca debe contar); si sigue sin resolver, se
    // deja igual -- se vuelve a intentar la próxima vez que arranque un ciclo.
    const pendingSetAside = await prisma.p2PCycleSetAsideOrder.findMany({
      where: { tenantId, exchange, label, side, claimedByCycleId: null, discarded: false },
    });
    const confirmedCompletedOrderNumbers = new Set<string>();
    if (pendingSetAside.length) {
      const toDiscardIds: number[] = [];
      if (exchange === "binance") {
        const creds = await prisma.binanceCredentials.findFirst({
          where: { tenantId, isActive: true, label },
          orderBy: { id: "asc" },
        });
        if (creds) {
          const client = new BinanceP2PClient(creds.apiKey, creds.secretKey);
          const recentOrdersRes = await client.getOrders({ page: 1, rows: 100 });
          const recentOrders = recentOrdersRes?.data || [];
          const statusByOrderNumber = new Map<string, string>();
          for (const o of recentOrders) statusByOrderNumber.set(String(o.orderNumber), o.orderStatus);
          for (const row of pendingSetAside) {
            const status = statusByOrderNumber.get(row.orderNumber);
            if (status === "COMPLETED") confirmedCompletedOrderNumbers.add(row.orderNumber);
            else if (status === "CANCELLED" || status === "CANCELLED_BY_SYSTEM") toDiscardIds.push(row.id);
          }
        }
      } else {
        // Bybit/OKX ya sincronizan sus órdenes reales a P2PBotOrder en cada
        // vuelta del bot (ver engine.ts) -- alcanza con lo que ya guardó,
        // sin necesidad de volver a llamar al exchange.
        const rows = await prisma.p2PBotOrder.findMany({
          where: { tenantId, exchange, label, orderNumber: { in: pendingSetAside.map((o) => o.orderNumber) } },
          select: { orderNumber: true, status: true },
        });
        const statusByOrderNumber = new Map(rows.map((r) => [r.orderNumber, r.status]));
        for (const row of pendingSetAside) {
          const rawStatus = statusByOrderNumber.get(row.orderNumber);
          if (rawStatus === undefined) continue;
          const group = exchange === "okx"
            ? okxOrderGroup(rawStatus)
            : (rawStatus === "completed" ? "completed" : ["cancelled", "pay_fail"].includes(rawStatus) ? "cancelled" : "pending");
          if (group === "completed") confirmedCompletedOrderNumbers.add(row.orderNumber);
          else if (group === "cancelled") toDiscardIds.push(row.id);
        }
      }
      if (toDiscardIds.length) {
        await prisma.p2PCycleSetAsideOrder.updateMany({ where: { id: { in: toDiscardIds } }, data: { discarded: true } });
      }
    }

    const result = await prisma.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(${tenantId}, hashtext(${exchange + ":" + label + ":" + side}))`;

      const existing = await tx.p2PCycle.findFirst({
        where: { tenantId, exchange, label, side, status: "active" },
      });
      if (existing) {
        return { alreadyActive: true as const, cycle: existing };
      }

      // El nuevo ciclo continúa exactamente donde terminó el último cerrado
      // (un instante después de su última orden capturada), no desde "ahora".
      // Así, si el usuario se demora en iniciar el siguiente ciclo, ninguna
      // orden que haya entrado en el medio queda sin contar. Si el ciclo
      // anterior no tuvo ninguna orden, se usa su hora de cierre. Si es el
      // primer ciclo de todos, arranca desde ahora (comportamiento original).
      const lastClosed = await tx.p2PCycle.findFirst({
        where: { tenantId, exchange, label, side, status: "closed" },
        orderBy: { id: "desc" },
      });

      let startTime = new Date();
      if (lastClosed?.lastOrderTime) {
        startTime = new Date(lastClosed.lastOrderTime.getTime() + 1);
      } else if (lastClosed?.endTime) {
        startTime = lastClosed.endTime;
      }

      // Número mostrado en el panel ("Ciclo #N") -- se calcula una sola vez
      // acá, no en cada consulta de estado (ver comentario en el schema).
      const priorCount = await tx.p2PCycle.count({ where: { tenantId, exchange, label, side } });

      const created = await tx.p2PCycle.create({
        data: {
          tenantId,
          label,
          exchange,
          side,
          status: "active",
          startTime,
          minCloseBalance: minCloseBalance ?? undefined,
          displayNumber: priorCount + 1,
        },
      });

      // Botón "Sacar del ciclo" (ago 2026) + apartado automático de órdenes en
      // curso (ene 2027): acá solo se reclaman las que ya se verificaron como
      // completadas DE VERDAD más arriba -- las que siguen sin resolver
      // quedan esperando a que arranque otro ciclo, para volver a intentarlo.
      if (confirmedCompletedOrderNumbers.size) {
        await tx.p2PCycleSetAsideOrder.updateMany({
          where: {
            tenantId, exchange, label, side, claimedByCycleId: null, discarded: false,
            orderNumber: { in: Array.from(confirmedCompletedOrderNumbers) },
          },
          data: { claimedByCycleId: created.id, claimedAt: new Date() },
        });
      }

      // Bug real confirmado en vivo (dic 2026): Bybit no tiene una API de
      // historial propia como Binance -- sus ventas manuales (registradas
      // desde "Registrar venta manual") son la ÚNICA fuente de sus totales de
      // ciclo. Esa venta se intenta sumar al ciclo activo en el momento de
      // guardarla (ver /api/p2p/manual-sale, syncManualSaleToActiveCycle) --
      // pero si en ese momento NO había ningún ciclo abierto, la venta queda
      // guardada (no se pierde) pero nunca atada a ningún ciclo, y nada la
      // vuelve a intentar sumar después. Binance no sufre esto porque sus
      // totales se leen en vivo de la API de Binance por rango de fecha, así
      // que un ciclo nuevo "redescubre" solo cualquier orden real que haya
      // pasado en el hueco. Acá se hace lo mismo a mano para Bybit: al abrir
      // un ciclo nuevo, se buscan ventas manuales de este exchange hechas
      // DESPUÉS de donde terminó el ciclo anterior (mismo `startTime` de
      // arriba) que todavía no estén atadas a ningún ciclo, y se suman acá.
      //
      // OKX se sacó de esta lista (dic 2026): desde que tiene su propio sync
      // automático de órdenes reales (syncOkxOrdersToDb en engine.ts, igual
      // que Binance), las ventas manuales viejas de OKX (cargadas a mano
      // ANTES de que existiera ese sync) quedaban huérfanas y esta lógica las
      // "readoptaba" en cada ciclo nuevo -- duplicando el total, porque esas
      // mismas órdenes YA se cuentan solas vía el sync real. Confirmado en
      // vivo: una venta manual de $310.000 reapareció en un ciclo nuevo
      // después de haber sido borrada por duplicada, porque esta búsqueda la
      // volvió a encontrar como "huérfana". OKX ahora se trata igual que
      // Binance acá: sus totales ya se arman solos con órdenes reales, sin
      // necesitar ayuda de ventas manuales.
      //
      // LIMITACIÓN CONOCIDA (dic 2026, separación ONZE/ZINPLE): P2PManualSale
      // no tiene columna `label` -- esta búsqueda no distingue de qué cuenta
      // es cada venta manual huérfana, solo por exchange+fiat. Mientras
      // ZINPLE no tenga sus propias credenciales de Bybit esto no es un
      // problema real (todas las ventas manuales de ese exchange son de
      // ONZE), pero el día que ambas cuentas usen Bybit con ventas manuales,
      // una venta huérfana podría "entrar" al ciclo equivocado acá. Si eso
      // llega a pasar, hay que agregar `label` a P2PManualSale.
      if (exchange === "bybit" && side === "SELL") {
        const orphanSales = await tx.p2PManualSale.findMany({
          where: { tenantId, exchange, fiat: "CLP", executedAt: { gte: startTime } },
        });
        for (const sale of orphanSales) {
          const alreadyLinked = await tx.p2PCycleManualSale.findUnique({
            where: { sourceManualSaleId: sale.id },
          });
          if (alreadyLinked) continue;
          await tx.p2PCycleManualSale.create({
            data: {
              cycleId: created.id,
              concept: `Venta manual ${exchange}`,
              amountClp: sale.totalPrice,
              sourceManualSaleId: sale.id,
            },
          });
        }
        if (orphanSales.length) {
          const totalManualClp = await tx.p2PCycleManualSale.aggregate({
            where: { cycleId: created.id },
            _sum: { amountClp: true },
          });
          await tx.p2PCycle.update({
            where: { id: created.id },
            data: { totalManualClp: totalManualClp._sum.amountClp || 0 },
          });
        }
      }

      return { alreadyActive: false as const, cycle: created };
    });

    if (result.alreadyActive) {
      return Response.json({ ok: false, error: "Ya hay un ciclo activo para esta etiqueta", cycle: result.cycle });
    }

    return Response.json({ ok: true, cycle: result.cycle });
  } catch (error: any) {
    return Response.json({ ok: false, error: error.message }, { status: 500 });
  }
}
