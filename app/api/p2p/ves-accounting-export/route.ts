import { NextRequest, NextResponse } from "next/server";
import { cookies } from "next/headers";
import { verifySessionToken } from "@/lib/session";
import { prisma } from "@/lib/prisma";

export const dynamic = "force-dynamic";

// Contabilidad VES (dic 2026, pedido explícito del usuario): esto es para su
// declaración anual de impuestos en Venezuela, así que la definición de
// "Entrada"/"Salida" es la que el usuario mismo dio, no una que se asume acá:
//
//   Entrada = cada venta real completada en Binance (USDT vendido, VES
//   recibido) -- "lo que entra, yo estaría comprando VES". Incluye ventas
//   manuales (P2PManualSale) porque también son dinero real entrando.
//
//   Salida = cada capacity VES que se crea (automático al completarse una
//   venta, o manual) -- representa el VES que se "gasta" para volver a
//   quedar con USDT y seguir el ciclo. "lo que sale vendrían siendo las
//   ventas de estos Bs que se generan por cada venta que entra".
//
// Nada de esto toca capacity de CLP ni el motor de FIFO -- es una lectura
// de solo consulta sobre las mismas 3 tablas que ya existen, filtrada por
// fiat=VES y por rango de fecha.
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

    const [realSales, manualSales, capacities] = await Promise.all([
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
      prisma.p2PCapacity.findMany({
        where: {
          tenantId,
          fiat: "VES",
          createdAt: { gte: fromDate, lte: toDate },
        },
        orderBy: { createdAt: "asc" },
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
    for (const cap of capacities) {
      rows.push({
        date: cap.createdAt.toISOString(),
        tipo: "Salida",
        referencia: (cap.provider || "Capacity") + " #" + cap.id,
        usdt: Number(cap.usdtAmount || 0),
        ves: Number(cap.capacityClp || 0),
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
