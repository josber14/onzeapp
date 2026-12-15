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
