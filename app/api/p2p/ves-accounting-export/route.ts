import { NextRequest, NextResponse } from "next/server";
import { cookies } from "next/headers";
import { verifySessionToken } from "@/lib/session";
import { prisma } from "@/lib/prisma";

export const dynamic = "force-dynamic";

// Contabilidad VES (dic 2026, pedido explícito del usuario): esto es para su
// declaración anual de impuestos en Venezuela, así que la definición de
// "Entrada"/"Salida" es la que el usuario mismo dio, no una que se asume acá:
//
//   Entrada = cada venta real completada en Binance (vendo USDT, me entran
//   Bs). Incluye ventas manuales (P2PManualSale) porque también son dinero
//   real entrando.
//
//   Salida = cada COMPRA real completada en Binance (compro USDT, pago con
//   Bs) -- dinero real que sale de la cuenta.
//
// Corrección (10 dic 2026, confirmado en vivo por el usuario): antes "Salida"
// leía P2PCapacity -- pero el ÚNICO capacity que existe en VES es el que el
// propio bot crea automáticamente cada vez que se completa una venta
// (createVesAutoCapacity, provider "Auto (venta Binance)"), que es solo un
// apunte interno para que el bot calcule su próximo precio -- NO es plata
// que salió de nuevo. Mientras tanto, las compras reales (P2PBotOrder
// tradeType=BUY) quedaban completamente afuera del reporte. El capacity VES
// no tiene nada que ver con esta contabilidad -- "las salidas son cuando yo
// pago Bs y las entradas son cuando recibo los Bs", punto. Ahora Salida lee
// directamente las compras VES reales completadas.
//
// Nada de esto toca capacity de CLP ni el motor de FIFO -- es una lectura
// de solo consulta sobre estas tablas, filtrada por fiat=VES y por rango de
// fecha.
export async function GET(req: NextRequest) {
  try {
    const cookieStore = await cookies();
    const token = cookieStore.get("onze_session")?.value;
    const session = verifySessionToken(token);
    if (!session?.tenantId) {
      return NextResponse.json({ ok: false, error: "No autorizado" }, { status: 401 });
    }
    const tenantId = session.tenantId;

    const { searchParams } = new URL(req.url);
    const fromMs = Number(searchParams.get("from"));
    const toMs = Number(searchParams.get("to"));
    if (!fromMs || !toMs || toMs < fromMs) {
      return NextResponse.json({ ok: false, error: "Rango de fechas inválido" }, { status: 400 });
    }
    const fromDate = new Date(fromMs);
    const toDate = new Date(toMs);

    const [realSales, manualSales, realBuys] = await Promise.all([
      prisma.p2PBotOrder.findMany({
        // Pedido explícito del usuario (dic 2026): "la api de VES solo debe
        // conectar con la sesión ONZE y la sesión ZINPLE no conecta con nada
        // que tenga que ver con Vzla" -- ZINPLE tiene ventas reales propias
        // en VES, ajenas a este negocio, que si no se filtran acá se cuelan
        // como si fueran ingresos de la operación de Venezuela.
        where: {
          tenantId,
          label: "ONZE",
          fiat: "VES",
          tradeType: "SELL",
          status: "COMPLETED",
          executedAt: { gte: fromDate, lte: toDate },
        },
        orderBy: { executedAt: "asc" },
      }),
      prisma.p2PManualSale.findMany({
        where: {
          tenantId,
          fiat: "VES",
          executedAt: { gte: fromDate, lte: toDate },
        },
        orderBy: { executedAt: "asc" },
      }),
      prisma.p2PBotOrder.findMany({
        where: {
          tenantId,
          label: "ONZE",
          fiat: "VES",
          tradeType: "BUY",
          status: "COMPLETED",
          executedAt: { gte: fromDate, lte: toDate },
        },
        orderBy: { executedAt: "asc" },
      }),
    ]);

    const rows: Array<{
      date: string;
      tipo: "Entrada" | "Salida";
      referencia: string;
      usdt: number;
      ves: number;
    }> = [];

    for (const o of realSales) {
      rows.push({
        date: o.executedAt.toISOString(),
        tipo: "Entrada",
        referencia: o.orderNumber,
        usdt: Number(o.amount),
        ves: Number(o.totalPrice),
      });
    }
    for (const m of manualSales) {
      rows.push({
        date: m.executedAt.toISOString(),
        tipo: "Entrada",
        referencia: "Manual " + m.id,
        usdt: Number(m.amount),
        ves: Number(m.totalPrice),
      });
    }
    for (const b of realBuys) {
      rows.push({
        date: b.executedAt.toISOString(),
        tipo: "Salida",
        referencia: b.orderNumber,
        usdt: Number(b.amount),
        ves: Number(b.totalPrice),
      });
    }

    rows.sort((a, b) => new Date(a.date).getTime() - new Date(b.date).getTime());

    const totals = rows.reduce(
      (acc, r) => {
        if (r.tipo === "Entrada") {
          acc.entradaUsdt += r.usdt;
          acc.entradaVes += r.ves;
        } else {
          acc.salidaUsdt += r.usdt;
          acc.salidaVes += r.ves;
        }
        return acc;
      },
      { entradaUsdt: 0, entradaVes: 0, salidaUsdt: 0, salidaVes: 0 }
    );

    return NextResponse.json({
      ok: true,
      rows,
      totals: {
        ...totals,
        netoVes: totals.entradaVes - totals.salidaVes,
      },
    });
  } catch (e: any) {
    return NextResponse.json({ ok: false, error: e?.message || "Error interno" }, { status: 500 });
  }
}
