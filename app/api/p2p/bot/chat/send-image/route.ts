import { NextRequest } from "next/server";
import { cookies } from "next/headers";
import { verifySessionToken } from "@/lib/session";
import { prisma } from "@/lib/prisma";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

// Enviar una imagen (ej. comprobante de pago ya guardado) al chat de una
// orden -- pedido explícito del usuario (dic 2026). Solo Binance por ahora
// (es lo único que confirmó soporte de Binance: ver binance-adapter.ts,
// sendChatImageWS/uploadChatImage). Separado de /api/p2p/bot/orders porque
// necesita multipart/form-data (el archivo), no JSON.
export async function POST(req: NextRequest) {
  try {
    const cookieStore = await cookies();
    const token = cookieStore.get("onze_session")?.value;
    const session = verifySessionToken(token);
    const tenantId = session?.tenantId;
    if (!tenantId) {
      return Response.json({ ok: false, error: "No autorizado" }, { status: 401 });
    }

    const form = await req.formData();
    const file = form.get("image");
    const orderNumber = String(form.get("orderNumber") || "");
    const exchange = String(form.get("exchange") || "binance");
    const label = String(form.get("label") || "ONZE");

    if (!orderNumber) {
      return Response.json({ ok: false, error: "orderNumber requerido" }, { status: 400 });
    }
    if (!(file instanceof File)) {
      return Response.json({ ok: false, error: "Imagen requerida" }, { status: 400 });
    }
    if (!file.type.startsWith("image/")) {
      return Response.json({ ok: false, error: "El archivo debe ser una imagen" }, { status: 400 });
    }
    // Mismo límite que ya usa el resto del panel para adjuntos -- de sobra
    // para una foto de un comprobante de pago.
    const MAX_BYTES = 8 * 1024 * 1024;
    if (file.size > MAX_BYTES) {
      return Response.json({ ok: false, error: "La imagen no puede superar 8 MB" }, { status: 400 });
    }

    if (exchange !== "binance") {
      return Response.json({ ok: false, error: `Enviar imágenes todavía no está disponible para ${exchange}` }, { status: 400 });
    }

    const creds = await prisma.binanceCredentials.findFirst({
      where: { tenantId, label, isActive: true },
    });
    if (!creds) {
      return Response.json({ ok: false, error: `Sin credenciales Binance para ${label}` }, { status: 400 });
    }

    const { BinanceP2PClient } = await import("@/lib/p2p-bot/binance-adapter");
    const client = new BinanceP2PClient(creds.apiKey, creds.secretKey);

    const buffer = Buffer.from(await file.arrayBuffer());
    let uploaded: { imageUrl: string; thumbnailUrl: string; width: number; height: number; imageType: string };
    try {
      uploaded = await client.uploadChatImage(buffer, file.name || `image.${file.type.split("/")[1] || "jpg"}`, file.type);
    } catch (e: any) {
      return Response.json({ ok: false, error: e.message || "No se pudo subir la imagen" }, { status: 502 });
    }

    const wsRes = await client.sendChatImageWS(orderNumber, uploaded);
    if (!wsRes.ok) {
      return Response.json({ ok: false, error: wsRes.error || "No se pudo enviar la imagen al chat" }, { status: 502 });
    }

    return Response.json({ ok: true, imageUrl: uploaded.imageUrl });
  } catch (error: any) {
    return Response.json({ ok: false, error: error.message }, { status: 500 });
  }
}
