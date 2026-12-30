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

// % de "Comisión operadora" -- guardado en Tenant.p2pCommissionPct (igual
// que /api/p2p/ppm-config). Si nunca se configuró, el default es 10% (pedido
// explícito del usuario, dic 2026) para que la tarjeta funcione de entrada
// sin pedirle que la configure primero.
export async function GET() {
  const session = await getSession();
  if (!session?.tenantId) {
    return NextResponse.json({ ok: false, error: "No autorizado" }, { status: 401 });
  }
  const tenant = await prisma.tenant.findUnique({ where: { id: session.tenantId } });
  const value = tenant?.p2pCommissionPct !== null && tenant?.p2pCommissionPct !== undefined
    ? Number(tenant.p2pCommissionPct)
    : 10;
  return NextResponse.json({ ok: true, value });
}

export async function POST(req: NextRequest) {
  const session = await getSession();
  if (!session?.tenantId) {
    return NextResponse.json({ ok: false, error: "No autorizado" }, { status: 401 });
  }
  const body = await req.json().catch(() => ({}));
  const value = Number(body?.value);
  if (!Number.isFinite(value) || value < 0 || value > 100) {
    return NextResponse.json({ ok: false, error: "Porcentaje inválido (0-100)" }, { status: 400 });
  }
  await prisma.tenant.update({
    where: { id: session.tenantId },
    data: { p2pCommissionPct: value },
  });
  return NextResponse.json({ ok: true, value });
}
