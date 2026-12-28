import { NextRequest } from "next/server";
import { prisma } from "@/lib/prisma";
import { cookies } from "next/headers";
import { verifySessionToken } from "@/lib/session";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

async function getSession() {
  const cookieStore = await cookies();
  const token = cookieStore.get("onze_session")?.value;
  return verifySessionToken(token);
}

// Reescrito (ago 2026, pedido explícito del usuario): antes esta ruta hacía
// una llamada EN VIVO a Binance cada vez que alguien la pedía (botón
// "Sincronizar" o el timer de 15s del panel) -- dependía de que un
// navegador estuviera abierto, guardaba en una tabla (BinanceOrder) sin
// separar por cuenta (ONZE/ZINPLE mezclados) y podía fallar por límite de
// velocidad de Binance justo cuando se necesitaba el dato.
//
// Ahora lee directo de P2PBotOrder, que el propio ciclo del bot (en
// engine.ts, "5. Sync orders") ya llena y mantiene al día SOLO, sin
// depender de ningún navegador -- corrige de paso los dos bugs reales que
// tenía esa sincronización (no guardaba `label`, no refrescaba el estado
// de una orden después de crearla). Empieza "limpio": las órdenes viejas
// guardadas antes de ese arreglo (label=null) no tienen forma confiable de
// saber a qué cuenta pertenecían, así que quedan afuera a propósito -- no
// se usan para ningún cálculo nuevo.
export async function GET(req: NextRequest) {
  try {
    const session = await getSession();
    if (!session?.tenantId) {
      return Response.json({ ok: false, error: "No autorizado" }, { status: 401 });
    }

    const tenantId = session.tenantId;
    const label = req.nextUrl.searchParams.get("label") || "ONZE";
    // Soporte Venezuela (dic 2026), pedido explícito del usuario ("solo
    // VES, no tocar nada de CLP"): sin este parámetro (o con fiat=CLP, el
    // comportamiento de siempre) esta ruta sigue devolviendo EXACTAMENTE lo
    // mismo que antes -- CLP, solo ventas. Con fiat=VES, además de ventas
    // devuelve las compras completadas (el anuncio BUY de ONZE recomprando
    // USDT con los VES recibidos), para que el panel pueda mostrar ambas
    // con su propio botón ("Compra"/"Venta") en vez de solo ventas.
    const fiat = req.nextUrl.searchParams.get("fiat") || "CLP";
    const tradeTypes = fiat === "VES" ? ["SELL", "BUY"] : ["SELL"];

    const rows = await prisma.p2PBotOrder.findMany({
      where: {
        tenantId,
        label,
        exchange: "binance",
        tradeType: { in: tradeTypes },
        fiat,
        status: "COMPLETED",
      },
      orderBy: { executedAt: "desc" },
      take: 500,
    });

    const orders = rows.map((o) => ({
      orderNumber: o.orderNumber,
      tradeType: o.tradeType,
      asset: o.asset,
      fiat: o.fiat,
      amount: Number(o.amount),
      totalPrice: Number(o.totalPrice),
      unitPrice: Number(o.unitPrice),
      commission: Number(o.commission || 0),
      orderStatus: o.status,
      payMethodName: "",
      counterPartNickName: o.counterparty || "",
      createTime: o.executedAt.getTime(),
      createdAt: o.executedAt.toISOString(),
      // dic 2026, pedido explícito del usuario: antes se perdía acá --
      // syncAllLabelsBinanceSalesForCapacity() ya pide ONZE y ZINPLE por
      // separado, pero al mezclarlas en una sola lista (saveBinanceSales)
      // no quedaba forma de saber cuál era cuál en la tabla "Ventas
      // Binance". No afecta el cálculo de Capacity/Dashboard -- eso ya
      // suma ambas cuentas igual, esto es solo para mostrarlo.
      label,
    }));

    // tenantId incluido a propósito (sep 2026): el panel usa esto para
    // confirmar que la sesión real que respondió es la que el navegador
    // CREE que está viendo antes de guardar nada en localStorage -- ver
    // saveBinanceSales en part-12.js. Bug real encontrado: si la cookie de
    // sesión cambia (ej. alguien inicia sesión con OTRA cuenta en una
    // pestaña del mismo navegador) mientras esta pestaña sigue con su
    // sincronización de fondo corriendo, esta ruta sigue siendo 100%
    // correcta (responde con los datos de `session.tenantId`, la cookie
    // ACTUAL) pero el navegador podía guardar esa respuesta bajo la
    // etiqueta de la cuenta VIEJA que tenía en memoria, mezclando ventas de
    // una cuenta con otra en el mismo caché local.
    return Response.json({ ok: true, total: orders.length, source: "database", orders, tenantId });
  } catch (error: any) {
    console.error("BINANCE_P2P_HISTORY_ERROR:", error?.stack || error?.message || error);
    return Response.json(
      { ok: false, error: error?.message || "Error desconocido consultando el historial" },
      { status: 500 }
    );
  }
}
