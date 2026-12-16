import crypto from "crypto";
import { prisma } from "@/lib/prisma";
import { okxApiBase, okxFetch } from "@/lib/p2p-bot/okx-proxy";

// Cliente real de la API P2P de OKX (dic 2026). Endpoints documentados en
// docs/okx-p2p-api-reference.md (PDF oficial que OKX envió tras aprobar el
// acceso de comerciante P2P -- NO inventar endpoints fuera de ese documento).
//
// Por ahora SOLO lectura (getMyAds / testConnection) -- crear/actualizar/
// cancelar anuncios reales en OKX queda para una sesión aparte, con
// confirmación explícita del usuario antes de tocar precio/cantidad (mismo
// criterio que Binance/Bybit), porque además ahí hay un detalle de
// arquitectura distinto a los otros dos exchanges: `ad/update` en OKX
// CANCELA el anuncio viejo y CREA uno nuevo (adId cambia en cada update).
export class OkxP2PClient {
  constructor(private apiKey: string, private secretKey: string, private passphrase: string) {}

  private sign(timestamp: string, method: string, requestPath: string, body: string): string {
    const prehash = timestamp + method.toUpperCase() + requestPath + body;
    return crypto.createHmac("sha256", this.secretKey).update(prehash).digest("base64");
  }

  private async request(method: "GET" | "POST", requestPath: string, body?: any): Promise<any> {
    const timestamp = new Date().toISOString();
    const bodyStr = body ? JSON.stringify(body) : "";
    const sig = this.sign(timestamp, method, requestPath, bodyStr);
    const res = await okxFetch(okxApiBase() + requestPath, {
      method,
      headers: {
        "OK-ACCESS-KEY": this.apiKey,
        "OK-ACCESS-SIGN": sig,
        "OK-ACCESS-TIMESTAMP": timestamp,
        "OK-ACCESS-PASSPHRASE": this.passphrase,
        "Content-Type": "application/json",
      },
      body: bodyStr || undefined,
    });
    const json = await res.json().catch(() => ({}));
    if (!res.ok || json?.code !== "0" && json?.code !== 0) {
      throw new Error(`OKX HTTP ${res.status}: ${JSON.stringify(json)}`);
    }
    return json;
  }

  // GET /api/v5/p2p/user/basic-info -- prueba de conexión real (no un no-op).
  async getBasicInfo() {
    return this.request("GET", "/api/v5/p2p/user/basic-info");
  }

  // GET /api/v5/p2p/ad/active-list -- anuncios propios activos.
  async getMyAds(side: "buy" | "sell", cryptoCurrency: string, fiatCurrency: string) {
    const qs = new URLSearchParams({ side, cryptoCurrency, fiatCurrency }).toString();
    return this.request("GET", `/api/v5/p2p/ad/active-list?${qs}`);
  }

  // GET /api/v5/p2p/ad/marketplace-list -- anuncios de competidores (no
  // propios). sortType "price_asc" para competir en Venta (más barato
  // primero). page va de 1 en 1 -- OKX pagina, no hay un "traerlos todos".
  async getMarketplaceList(side: "buy" | "sell", cryptoCurrency: string, fiatCurrency: string, page = 1) {
    const qs = new URLSearchParams({
      side, cryptoCurrency, fiatCurrency, sortType: "price_asc", limit: "100", page: String(page),
    }).toString();
    return this.request("GET", `/api/v5/p2p/ad/marketplace-list?${qs}`);
  }

  // POST /api/v5/p2p/ad/update -- OJO: esto CANCELA el anuncio viejo y CREA
  // uno nuevo (confirmado en la doc oficial, docs/okx-p2p-api-reference.md).
  // La respuesta trae oldAdId/newAdId -- el caller SIEMPRE debe guardar el
  // newAdId, nunca asumir que el adId se mantiene igual tras este llamado.
  async updateAd(fields: Record<string, any>) {
    return this.request("POST", "/api/v5/p2p/ad/update", fields);
  }

  // GET /api/v5/p2p/user/balance
  async getBalance(currencySymbol: string): Promise<number> {
    const res = await this.request("GET", `/api/v5/p2p/user/balance?currencySymbol=${encodeURIComponent(currencySymbol)}`);
    const row = (res?.data || [])[0];
    return row ? Number(row.availableAmount) || 0 : 0;
  }

  // GET /api/v5/p2p/ad/config -- valores REALES válidos para esta cuenta
  // (orderLimits.min/max, entre otros), según lo que OKX permite ahora mismo
  // para este side+cryptoCurrency+fiatCurrency. A diferencia de leer el
  // límite del mensaje de un rechazo (código 55723), esto consulta el
  // número vigente directamente, sin tener que fallar primero para saberlo.
  async getAdConfig(side: "buy" | "sell", cryptoCurrency: string, fiatCurrency: string) {
    const qs = new URLSearchParams({ side, cryptoCurrency, fiatCurrency }).toString();
    return this.request("GET", `/api/v5/p2p/ad/config?${qs}`);
  }

  // GET /api/v5/p2p/order/list
  async getOrders(opts: { page?: number; limit?: number; side?: "buy" | "sell" | "all" } = {}) {
    const qs = new URLSearchParams({
      pageIndex: String(opts.page || 1),
      limit: String(opts.limit || 30),
      side: opts.side || "all",
    }).toString();
    return this.request("GET", `/api/v5/p2p/order/list?${qs}`);
  }

  // GET /api/v5/p2p/chat/history -- dic 2026, chat automático OKX. Mensajes
  // del SISTEMA no vienen en esta respuesta (confirmado en la doc oficial),
  // a diferencia de Binance/Bybit donde sí llegan mezclados.
  async getChatHistory(orderId: string, pageSize = 100) {
    const qs = new URLSearchParams({ orderId, pageSize: String(pageSize) }).toString();
    return this.request("GET", `/api/v5/p2p/chat/history?${qs}`);
  }

  // POST /api/v5/p2p/chat/send-message -- contentType 101 = texto.
  async sendChatMessage(orderId: string, content: string) {
    return this.request("POST", "/api/v5/p2p/chat/send-message", { orderId, content, contentType: 101 });
  }
}

// orderStatus real de OKX (confirmado en vivo, dic 2026): "completed",
// "cancelled" son los únicos que vimos en el historial real de la cuenta.
// Por la misma lección aprendida con Binance (ver AGENTS.md, punto 9 del
// problema 187049/187040): CUALQUIER valor no reconocido se trata como NO
// final (pendiente) -- nunca al revés. Mejor esperar de más a que el ciclo
// de ventas se cierre antes de tiempo por un estado intermedio que no
// conocíamos todavía.
const OKX_FINAL_STATUSES = new Set(["completed", "cancelled"]);
export function okxOrderStatusLabel(orderStatus: string): string {
  const s = String(orderStatus || "").toLowerCase();
  if (s === "completed") return "completed";
  if (s === "cancelled" || s === "canceled") return "cancelled";
  return s || "unknown";
}
export function okxOrderGroup(orderStatus: string): "pending" | "completed" | "cancelled" {
  const s = String(orderStatus || "").toLowerCase();
  if (s === "completed") return "completed";
  if (s === "cancelled" || s === "canceled") return "cancelled";
  return "pending";
}
export function okxOrderIsFinal(orderStatus: string): boolean {
  return OKX_FINAL_STATUSES.has(String(orderStatus || "").toLowerCase());
}

export async function getOkxCredentials(tenantId: number, label = "ONZE") {
  return prisma.okxCredentials.findFirst({
    where: { tenantId, isActive: true, label },
    orderBy: { id: "asc" },
  });
}

export async function saveOkxCredentials(
  tenantId: number,
  apiKey: string,
  secretKey: string,
  passphrase?: string,
  label = "ONZE"
) {
  const existing = await prisma.okxCredentials.findFirst({
    where: { tenantId, label },
  });
  if (existing) {
    await prisma.okxCredentials.update({
      where: { id: existing.id },
      data: { apiKey, secretKey, passphrase, isActive: true },
    });
  } else {
    await prisma.okxCredentials.create({
      data: { tenantId, label, apiKey, secretKey, passphrase, isActive: true },
    });
  }
}

export async function deleteOkxCredentials(tenantId: number, label = "ONZE") {
  await prisma.okxCredentials.deleteMany({ where: { tenantId, label } });
}

export async function testOkxCredentials(tenantId: number, label = "ONZE") {
  try {
    const creds = await getOkxCredentials(tenantId, label);
    if (!creds) return { ok: false, error: "No credentials" };
    if (!creds.passphrase) return { ok: false, error: "Falta el Passphrase" };
    const client = new OkxP2PClient(creds.apiKey, creds.secretKey, creds.passphrase);
    await client.getBasicInfo(); // llamada real -- lanza si la API rechaza las credenciales
    await prisma.okxCredentials.update({
      where: { id: creds.id },
      data: { lastTestedAt: new Date(), testStatus: "success" },
    });
    return { ok: true };
  } catch (e: any) {
    const creds = await getOkxCredentials(tenantId, label);
    if (creds) {
      await prisma.okxCredentials.update({
        where: { id: creds.id },
        data: { lastTestedAt: new Date(), testStatus: "failed" },
      });
    }
    return { ok: false, error: e.message };
  }
}
