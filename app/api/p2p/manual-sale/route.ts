import { NextRequest, NextResponse } from "next/server";
import { cookies } from "next/headers";
import { verifySessionToken } from "@/lib/session";
import { prisma } from "@/lib/prisma";
import { triggerCapacityEngineNow } from "@/lib/p2p-capacity-engine";

export const dynamic = "force-dynamic";

async function getSession() {
  const cookieStore = await cookies();
  const token = cookieStore.get("onze_session")?.value || null;
  return verifySessionToken(token);
}

// Ventas manuales (Bybit/OKX sin API conectada, o correcciones manuales de
// Binance) -- antes solo vivían en localStorage del panel, ver comentario en
// prisma/schema.prisma sobre P2PManualSale. Este endpoint las persiste en
// Neon para que sobrevivan a un cambio de navegador/dispositivo, igual que
// ya se hizo con /api/p2p/capacity.
export async function GET(req: NextRequest) {
  const session = await getSession();
  if (!session?.tenantId) {
    return NextResponse.json({ ok: false, error: "No autorizado" }, { status: 401 });
  }
  const tenantId = session.tenantId;
  const { searchParams } = new URL(req.url);
  const exchange = searchParams.get("exchange");

  const items = await prisma.p2PManualSale.findMany({
    where: { tenantId, ...(exchange ? { exchange } : {}) },
    orderBy: { executedAt: "desc" },
  });

  const orders = items.map((it: any) => ({
    orderNumber: it.id,
    tradeType: "SELL",
    asset: "USDT",
    fiat: it.fiat || "CLP",
    amount: Number(it.amount),
    totalPrice: Number(it.totalPrice),
    unitPrice: Number(it.unitPrice),
    commission: Number(it.commission),
    orderStatus: "COMPLETED",
    payMethodName: "Manual",
    counterPartNickName: "Manual",
    createTime: it.executedAt.getTime(),
    createdAt: it.executedAt.toISOString(),
    _manual: true,
    exchange: it.exchange,
  }));

  return NextResponse.json({ ok: true, orders });
}

// Pedido explícito del usuario (oct 2026): "1 solo proceso" -- antes, una
// venta manual (Binance/Bybit/OKX) había que cargarla DOS VECES: acá (para
// que cuente para ganancia/capacity) y de nuevo a mano con el botón
// "+ Venta Manual" del Ciclo de Ventas (para que cuente en el combinado /
// Resumen P2P del ciclo). Ahora, si hay un ciclo de VENTA activo para este
// exchange y label, esta misma venta se suma sola a ese ciclo.
// Upsert por sourceManualSaleId -- idempotente, así un reintento de red
// (postP2PManualSaleToServer reintenta hasta 3 veces) nunca duplica la
// entrada del ciclo aunque dupliqué la llamada a este endpoint.
//
// Bug real confirmado en vivo (dic 2026): esto forzaba "ONZE" para
// Bybit/OKX sin importar qué cuenta estuviera activa al cargar la venta --
// una venta manual de Bybit hecha bajo ZINPLE se sumaba igual al ciclo de
// ONZE. Pedido explícito del usuario: "lo que entre por bybit que sea por
// zinple no se puede reflejar en onze y viceversa". Ahora usa siempre el
// label real con el que se cargó la venta.
// Dic 2026 (pedido explícito del usuario, investigación en vivo: "en
// ocasiones si se suben y en ocasiones no"): se cruzaron las 91 ventas
// manuales Binance de los últimos 14 días contra los ciclos abiertos en el
// instante exacto de cada una -- 8 fallaron, y en 6 de esas 8 SÍ había un
// ciclo activo válido para la cuenta correcta en ese momento (no era un
// problema de elegir mal la cuenta ni de estar justo en el límite de cierre
// de un ciclo). Esto descarta "no había ciclo" como causa y apunta a un
// fallo transitorio de conexión a la base de datos en este paso en
// particular (que hace 3 consultas seguidas: buscar el ciclo, upsert, sumar
// total) -- esta función nunca reintentaba, y el error quedaba solo en un
// console.warn que el usuario nunca ve. Ahora reintenta hasta 3 veces (con
// una pausa corta entre intentos) y DEVUELVE si logró sumarse o no, para que
// quien llama pueda avisar al usuario en vez de fallar en silencio.
//
// Importante: "no hay ningún ciclo activo para esta cuenta" NO es un error
// -- es un estado normal y esperado (ej. vendiendo por Bybit sin tener
// todavía un ciclo abierto para ese exchange). Solo se reporta `false`
// cuando SÍ había un ciclo al que sumar y la escritura en sí falló tras
// agotar los reintentos.
async function syncManualSaleToActiveCycle(tenantId: number, exchange: string, label: string, orderNumber: string, totalPrice: number): Promise<boolean> {
  const MAX_ATTEMPTS = 3;
  for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt++) {
    try {
      const cycleLabel = label;
      const cycle = await prisma.p2PCycle.findFirst({
        where: { tenantId, exchange, label: cycleLabel, side: "SELL", status: "active" },
      });
      if (!cycle) return true;

      const concept = `Venta manual ${exchange}`;
      await prisma.p2PCycleManualSale.upsert({
        where: { sourceManualSaleId: orderNumber },
        update: { amountClp: totalPrice, concept },
        create: { cycleId: cycle.id, concept, amountClp: totalPrice, sourceManualSaleId: orderNumber },
      });

      const totalManualClp = await prisma.p2PCycleManualSale.aggregate({
        where: { cycleId: cycle.id },
        _sum: { amountClp: true },
      });
      await prisma.p2PCycle.update({
        where: { id: cycle.id },
        data: { totalManualClp: totalManualClp._sum.amountClp || 0 },
      });
      return true;
    } catch (e: any) {
      console.warn(`[P2P manual-sale] No se pudo sumar al ciclo activo (intento ${attempt}/${MAX_ATTEMPTS}):`, e?.message);
      if (attempt < MAX_ATTEMPTS) {
        await new Promise((r) => setTimeout(r, 400 * attempt));
      }
    }
  }
  // No bloquear el guardado de la venta manual por esto -- la venta ya
  // quedó guardada (lo que importa para ganancia/capacity); se avisa al
  // que llama para que el usuario pueda sumarla a mano como respaldo.
  return false;
}

// Borra, si existe, la entrada de ciclo que se había creado automáticamente
// para esta venta manual -- simétrico a syncManualSaleToActiveCycle(), para
// que borrar una venta manual (ej. cargada por error) no deje su monto
// pegado para siempre en el total del ciclo.
async function removeManualSaleFromCycle(orderNumber: string) {
  try {
    const row = await prisma.p2PCycleManualSale.findUnique({ where: { sourceManualSaleId: orderNumber } });
    if (!row) return;
    await prisma.p2PCycleManualSale.delete({ where: { id: row.id } });
    const totalManualClp = await prisma.p2PCycleManualSale.aggregate({
      where: { cycleId: row.cycleId },
      _sum: { amountClp: true },
    });
    await prisma.p2PCycle.update({
      where: { id: row.cycleId },
      data: { totalManualClp: totalManualClp._sum.amountClp || 0 },
    });
  } catch (e: any) {
    console.warn("[P2P manual-sale] No se pudo quitar del ciclo activo:", e?.message);
  }
}

export async function POST(req: NextRequest) {
  const session = await getSession();
  if (!session?.tenantId) {
    return NextResponse.json({ ok: false, error: "No autorizado" }, { status: 401 });
  }
  const tenantId = session.tenantId;
  const body = await req.json();
  const item = body?.item;
  if (!item?.orderNumber || !item?.exchange) {
    return NextResponse.json({ ok: false, error: "Falta orderNumber o exchange" }, { status: 400 });
  }

  const existing = await prisma.p2PManualSale.findUnique({ where: { id: String(item.orderNumber) } });
  if (existing && existing.tenantId !== tenantId) {
    return NextResponse.json({ ok: false, error: "No autorizado" }, { status: 403 });
  }

  const existingFiat = existing?.fiat;
  const data = {
    tenantId,
    exchange: String(item.exchange),
    // La moneda de una venta manual nunca cambia tras creada (oct 2026,
    // soporte VES) -- igual que P2PCapacity.fiat.
    fiat: existingFiat || String(item.fiat || "CLP"),
    amount: Number(item.amount || 0),
    totalPrice: Number(item.totalPrice || 0),
    unitPrice: Number(item.unitPrice || 0),
    commission: Number(item.commission || 0),
    executedAt: item.createdAt ? new Date(item.createdAt) : new Date(),
  };

  await prisma.p2PManualSale.upsert({
    where: { id: String(item.orderNumber) },
    update: data,
    create: { id: String(item.orderNumber), ...data },
  });

  // Bybit y OKX son exclusivos de ZINPLE (ONZE nunca tiene credenciales de
  // esos dos) -- blindaje server-side del mismo bug real confirmado en el
  // panel (dic 2026): si por cualquier motivo llega un label distinto para
  // estos exchanges, se ignora y se usa ZINPLE siempre, para que la venta
  // nunca quede sin sumarse a ningún ciclo real por buscar una combinación
  // (ej. ONZE+okx) que no existe.
  const cycleLabel = (data.exchange === "bybit" || data.exchange === "okx") ? "ZINPLE" : String(item.label || "ONZE");
  const cycleSynced = await syncManualSaleToActiveCycle(tenantId, data.exchange, cycleLabel, String(item.orderNumber), data.totalPrice);

  // Pedido explícito del usuario (oct 2026): un capacity que se completa al
  // 100% con esta venta no puede quedar "Activo" esperando hasta 30 min al
  // próximo cron -- se dispara el motor de inmediato, en el servidor (nunca
  // el cálculo inseguro del navegador), para que pase a "finished" en el
  // acto si corresponde.
  await triggerCapacityEngineNow(tenantId);

  return NextResponse.json({ ok: true, cycleSynced });
}

export async function DELETE(req: NextRequest) {
  const session = await getSession();
  if (!session?.tenantId) {
    return NextResponse.json({ ok: false, error: "No autorizado" }, { status: 401 });
  }
  const tenantId = session.tenantId;
  const { searchParams } = new URL(req.url);
  const id = searchParams.get("id");
  if (!id) {
    return NextResponse.json({ ok: false, error: "Falta id" }, { status: 400 });
  }

  await prisma.p2PManualSale.deleteMany({ where: { id, tenantId } });
  await removeManualSaleFromCycle(id);

  return NextResponse.json({ ok: true });
}
