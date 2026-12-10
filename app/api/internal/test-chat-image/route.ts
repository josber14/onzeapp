import { NextRequest, NextResponse } from "next/server";
import { timingSafeEqual } from "crypto";
import { deflateSync } from "zlib";
import { prisma } from "@/lib/prisma";
import { BinanceP2PClient } from "@/lib/p2p-bot/binance-adapter";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 30;

// Ruta temporal de diagnóstico (dic 2026) -- SOLO para probar el envío de
// imágenes por chat sin depender de que el usuario repita la prueba manual
// cada vez. Borrar una vez que el bug de "la imagen no llega al comprador"
// quede confirmado y arreglado.
function isAuthorized(req: NextRequest): boolean {
  const secret = process.env.CRON_SECRET;
  if (!secret) {
    console.error("AUTHDEBUG sin CRON_SECRET en el entorno de esta función");
    return false;
  }
  const expected = Buffer.from(`Bearer ${secret}`);
  const received = Buffer.from(req.headers.get("authorization") || "");
  if (received.length !== expected.length) {
    console.error(`AUTHDEBUG largo distinto expected=${expected.length} received=${received.length}`);
    return false;
  }
  const ok = timingSafeEqual(received, expected);
  if (!ok) console.error("AUTHDEBUG mismo largo pero no coincide");
  return ok;
}

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    table[n] = c >>> 0;
  }
  return table;
})();
function crc32(buf: Buffer): number {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}
function chunk(type: string, data: Buffer): Buffer {
  const typeBuf = Buffer.from(type, "ascii");
  const lenBuf = Buffer.alloc(4);
  lenBuf.writeUInt32BE(data.length, 0);
  const crcBuf = Buffer.alloc(4);
  crcBuf.writeUInt32BE(crc32(Buffer.concat([typeBuf, data])), 0);
  return Buffer.concat([lenBuf, typeBuf, data, crcBuf]);
}
function buildWhitePng(size = 32): Buffer {
  const sig = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  const ihdrData = Buffer.alloc(13);
  ihdrData.writeUInt32BE(size, 0);
  ihdrData.writeUInt32BE(size, 4);
  ihdrData[8] = 8; // bit depth
  ihdrData[9] = 2; // color type RGB
  ihdrData[10] = 0;
  ihdrData[11] = 0;
  ihdrData[12] = 0;
  const ihdr = chunk("IHDR", ihdrData);
  const rowSize = 1 + size * 3;
  const raw = Buffer.alloc(rowSize * size, 0xff); // white pixels; filter byte 0 defaults from alloc? need per-row filter=0
  for (let y = 0; y < size; y++) raw[y * rowSize] = 0; // filter type 0 for each row
  const idatData = deflateSync(raw);
  const idat = chunk("IDAT", idatData);
  const iend = chunk("IEND", Buffer.alloc(0));
  return Buffer.concat([sig, ihdr, idat, iend]);
}

export async function GET(req: NextRequest) {
  if (!isAuthorized(req)) {
    return NextResponse.json({ ok: false, error: "No autorizado" }, { status: 401 });
  }
  const { searchParams } = new URL(req.url);
  const orderNumber = searchParams.get("orderNumber");
  const label = searchParams.get("label") || "ONZE";
  if (!orderNumber) {
    return NextResponse.json({ ok: false, error: "orderNumber requerido" }, { status: 400 });
  }

  const steps: Record<string, any> = {};
  try {
    const creds = await prisma.binanceCredentials.findFirst({
      where: { label, isActive: true },
    });
    if (!creds) {
      return NextResponse.json({ ok: false, error: `Sin credenciales Binance para label=${label}`, steps });
    }
    const client = new BinanceP2PClient(creds.apiKey, creds.secretKey);

    const png = buildWhitePng(32);
    steps.pngBytes = png.length;

    const imageUrl = await client.uploadChatImage(png, "test-white.png", "image/png");
    steps.imageUrl = imageUrl;

    const sendResult = await client.sendChatImageWS(orderNumber, imageUrl);
    steps.sendResult = sendResult;

    // Releer mensajes para ver si quedó guardado del lado de Binance.
    const after = await client.getChatMessages(orderNumber, 1, 10);
    const list = Array.isArray(after?.data) ? after.data : [];
    const lastOwnImage = [...list].reverse().find((m: any) => m?.type === "image" && m?.self);
    steps.messagesTotal = list.length;
    steps.lastOwnImageMessage = lastOwnImage || null;

    return NextResponse.json({ ok: true, orderNumber, label, steps });
  } catch (error: any) {
    return NextResponse.json({ ok: false, error: error.message, steps }, { status: 500 });
  }
}
