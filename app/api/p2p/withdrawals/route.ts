import { NextRequest, NextResponse } from "next/server";
import { cookies } from "next/headers";
import { verifySessionToken } from "@/lib/session";
import { prisma } from "@/lib/prisma";

export const dynamic = "force-dynamic";

async function getSession() {
  const cookieStore = await cookies();
  const token = cookieStore.get("onze_session")?.value || null;
  return verifySessionToken(token);
}

// Mismo esquema de id que capitalRecordId() en app/api/p2p/initial-capital/route.ts
// -- el registro especial de P2PCapacity que guarda Inicial/Acumulado de
// Capital P2P, por tenant y por moneda.
function capitalRecordId(tenantId: number, fiat: string) {
  return fiat === "CLP" ? `_p2p_initial_capital_${tenantId}` : `_p2p_initial_capital_${tenantId}_${fiat}`;
}

// Espejo de /api/partner/withdrawals pero para el "Capital P2P" propio de
// ONZE (Métricas P2P en el panel) -- una sola bolsa por tenant, sin "label".
// Dos tipos (`kind`): "retiro" (alguien saca plata) y "gasto" (ej: pago del
// PPM). Ambos restan igual del Capital P2P mostrado en el panel.
export async function GET(req: NextRequest) {
  const session = await getSession();
  if (!session?.tenantId) {
    return NextResponse.json({ ok: false, error: "No autorizado" }, { status: 401 });
  }
  const { searchParams } = new URL(req.url);
  const from = searchParams.get("from");
  const to = searchParams.get("to");
  // Soporte Venezuela (dic 2026): sin `fiat` en la URL, se devuelve TODO el
  // historial (comportamiento de siempre, para no romper a ningún caller que
  // todavía no haya sido actualizado) -- con `fiat`, se filtra a esa moneda
  // nada más, para que el Capital P2P de cada moneda reste solo SUS propios
  // retiros.
  const fiat = searchParams.get("fiat");

  const withdrawals = await prisma.p2PWithdrawal.findMany({
    where: {
      tenantId: session.tenantId,
      ...(fiat ? { fiat: fiat.toUpperCase() } : {}),
      ...(from ? { withdrawnAt: { gte: new Date(from + "T00:00:00.000Z"), ...(to ? { lte: new Date(to + "T23:59:59.999Z") } : {}) } } : {}),
    },
    orderBy: { withdrawnAt: "desc" },
    take: 200,
  });

  return NextResponse.json({
    ok: true,
    withdrawals: withdrawals.map((w) => ({
      id: w.id,
      kind: w.kind,
      person: w.person,
      amountUsdt: Number(w.amountUsdt),
      note: w.note,
      fiat: w.fiat,
      withdrawnAt: w.withdrawnAt.toISOString(),
    })),
  });
}

export async function POST(req: NextRequest) {
  const session = await getSession();
  if (!session?.tenantId) {
    return NextResponse.json({ ok: false, error: "No autorizado" }, { status: 401 });
  }
  const body = await req.json().catch(() => ({}));
  const kind = body?.kind === "gasto" ? "gasto" : "retiro";
  const person = String(body?.person || "").trim();
  const amountUsdt = Number(body?.amountUsdt);
  const note = body?.note ? String(body.note).slice(0, 300) : null;
  const withdrawnAt = body?.withdrawnAt ? new Date(body.withdrawnAt) : new Date();
  const fiat = String(body?.fiat || "CLP").toUpperCase();

  if (!person) {
    return NextResponse.json({
      ok: false,
      error: kind === "gasto" ? "Falta indicar el concepto del gasto" : "Falta indicar quién retiró",
    }, { status: 400 });
  }
  if (!Number.isFinite(amountUsdt) || amountUsdt <= 0) {
    return NextResponse.json({ ok: false, error: "Monto inválido" }, { status: 400 });
  }
  if (Number.isNaN(withdrawnAt.getTime())) {
    return NextResponse.json({ ok: false, error: "Fecha inválida" }, { status: 400 });
  }

  const chileMonth = new Date().toLocaleDateString("en-CA", { timeZone: "America/Santiago" }).slice(0, 7);
  const capitalId = capitalRecordId(session.tenantId, fiat);

  // Pedido explícito del usuario (ene 2027): un retiro/gasto debe restar UNA
  // SOLA VEZ, en el momento en que se aplica, y quedar fundido para siempre
  // en la "Ganancia acumulada" -- antes se guardaba en una lista aparte que
  // la tarjeta de Capital P2P restaba en vivo para siempre (hasta un
  // "Empezar de cero" manual), lo que hacía crecer indefinidamente la
  // distancia entre "Inicial" y el total mostrado. NO se toca "Inicial"
  // (capacityClp, el aporte original fijo) -- se resta de `usdtAmount`
  // (Ganancia acumulada), el mismo casillero donde el rollover de fin de mes
  // ya suma la ganancia de cada mes cerrado, así un retiro de este mes
  // simplemente baja ese número y sigue sumando bien al pasar de mes.
  const [withdrawal] = await prisma.$transaction([
    prisma.p2PWithdrawal.create({
      data: { tenantId: session.tenantId, kind, person, amountUsdt, note, withdrawnAt, fiat },
    }),
    prisma.p2PCapacity.upsert({
      where: { id: capitalId },
      update: { usdtAmount: { decrement: amountUsdt } },
      create: {
        id: capitalId,
        tenantId: session.tenantId,
        capacityClp: 0,
        buyPrice: 0,
        usdtAmount: -amountUsdt,
        provider: "_initial_capital",
        status: "_capital",
        date: `${chileMonth}-01`,
      },
    }),
  ]);

  return NextResponse.json({
    ok: true,
    withdrawal: {
      id: withdrawal.id,
      kind: withdrawal.kind,
      person: withdrawal.person,
      amountUsdt: Number(withdrawal.amountUsdt),
      note: withdrawal.note,
      fiat: withdrawal.fiat,
      withdrawnAt: withdrawal.withdrawnAt.toISOString(),
    },
  });
}

export async function DELETE(req: NextRequest) {
  const session = await getSession();
  if (!session?.tenantId) {
    return NextResponse.json({ ok: false, error: "No autorizado" }, { status: 401 });
  }
  const body = await req.json().catch(() => ({}));
  const id = Number(body?.id);
  if (!Number.isFinite(id)) {
    return NextResponse.json({ ok: false, error: "Falta id" }, { status: 400 });
  }

  const existing = await prisma.p2PWithdrawal.findFirst({
    where: { id, tenantId: session.tenantId },
  });
  if (!existing) {
    return NextResponse.json({ ok: false, error: "Retiro no encontrado" }, { status: 404 });
  }

  // Deshace exactamente el efecto que este retiro aplicó sobre "Ganancia
  // acumulada" al crearse (ver POST más arriba) -- vuelve a sumarle el mismo
  // monto, dejando todo como si ese retiro nunca hubiese pasado.
  const capitalId = capitalRecordId(session.tenantId, existing.fiat);
  await prisma.$transaction([
    prisma.p2PWithdrawal.delete({ where: { id: existing.id } }),
    prisma.p2PCapacity.upsert({
      where: { id: capitalId },
      update: { usdtAmount: { increment: Number(existing.amountUsdt) } },
      create: {
        id: capitalId,
        tenantId: session.tenantId,
        capacityClp: 0,
        buyPrice: 0,
        usdtAmount: Number(existing.amountUsdt),
        provider: "_initial_capital",
        status: "_capital",
        date: new Date().toLocaleDateString("en-CA", { timeZone: "America/Santiago" }).slice(0, 7) + "-01",
      },
    }),
  ]);

  return NextResponse.json({ ok: true });
}
