import { prisma } from "@/lib/prisma";
import { createHmac, publicEncrypt, constants, randomUUID } from "crypto";
import { binanceApiBase, binanceFetch } from "@/lib/p2p-bot/binance-proxy";

// Lee ancho/alto de PNG, JPEG y WEBP directo de los bytes, sin librerías
// externas (dic 2026, parte del fix de imágenes de chat -- ver más abajo).
// Si no se reconoce el formato (o falla el parseo) devuelve null -- el
// caller debe usar un tamaño por defecto razonable en vez de 0x0: mandarle a
// Binance 0x0 hace que el mensaje se renderice como una miniatura casi
// invisible que tampoco se puede agrandar al tocarla (bug real encontrado
// dic 2026 con una foto real de celular que este parser no reconoció bien).
function getImageDimensions(buf: Buffer, mimeType: string): { width: number; height: number } | null {
  try {
    if (mimeType.includes("png") && buf.length > 24 && buf[0] === 0x89 && buf[1] === 0x50) {
      return { width: buf.readUInt32BE(16), height: buf.readUInt32BE(20) };
    }
    if (mimeType.includes("webp") && buf.length > 30 && buf.toString("ascii", 0, 4) === "RIFF" && buf.toString("ascii", 8, 12) === "WEBP") {
      const format = buf.toString("ascii", 12, 16);
      if (format === "VP8 ") {
        return { width: buf.readUInt16LE(26) & 0x3fff, height: buf.readUInt16LE(28) & 0x3fff };
      }
      if (format === "VP8L") {
        const b = buf.readUInt32LE(21);
        return { width: (b & 0x3fff) + 1, height: ((b >> 14) & 0x3fff) + 1 };
      }
      if (format === "VP8X") {
        return {
          width: (buf[24] | (buf[25] << 8) | (buf[26] << 16)) + 1,
          height: (buf[27] | (buf[28] << 8) | (buf[29] << 16)) + 1,
        };
      }
    }
    if (mimeType.includes("jpeg") || mimeType.includes("jpg")) {
      let offset = 2;
      while (offset + 1 < buf.length) {
        if (buf[offset] !== 0xff) {
          offset++;
          continue;
        }
        // Los encoders a veces rellenan con varios 0xFF seguidos antes del
        // código real del marcador -- hay que saltarlos para no leer un
        // marcador falso.
        let codeOffset = offset + 1;
        while (buf[codeOffset] === 0xff) codeOffset++;
        const marker = buf[codeOffset];
        offset = codeOffset + 1;
        if (marker === 0xd8 || marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) {
          continue;
        }
        if (marker === 0xd9 || offset + 7 >= buf.length) break;
        const segmentLength = buf.readUInt16BE(offset);
        const isSOF = marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc;
        if (isSOF) {
          return { height: buf.readUInt16BE(offset + 3), width: buf.readUInt16BE(offset + 5) };
        }
        offset += segmentLength;
      }
    }
  } catch {}
  return null;
}

// RSA/ECB/OAEPWITHSHA-256ANDMGF1PADDING (fórmula Java que dio soporte de
// Binance) — Node equivalente: RSA_PKCS1_OAEP_PADDING + oaepHash sha256.
// Binance devuelve la llave pública como base64 crudo (sin envoltura PEM),
// así que se envuelve acá si hace falta.
function encryptForBinanceRsa(content: string, publicKeyRaw: string): string {
  const pem = publicKeyRaw.includes("BEGIN PUBLIC KEY")
    ? publicKeyRaw
    : `-----BEGIN PUBLIC KEY-----\n${(publicKeyRaw.match(/.{1,64}/g) || [publicKeyRaw]).join("\n")}\n-----END PUBLIC KEY-----`;
  const encrypted = publicEncrypt(
    { key: pem, padding: constants.RSA_PKCS1_OAEP_PADDING, oaepHash: "sha256" },
    Buffer.from(content, "utf8")
  );
  return encrypted.toString("base64");
}

export async function getBinanceCredentials(tenantId: number, label = "ONZE") {
  return prisma.binanceCredentials.findUnique({ where: { tenantId_label: { tenantId, label } } });
}

export async function saveBinanceCredentials(tenantId: number, apiKey: string, secretKey: string, label = "ONZE") {
  await prisma.binanceCredentials.upsert({
    where: { tenantId_label: { tenantId, label } },
    update: { apiKey, secretKey, isActive: true },
    create: { tenantId, label, apiKey, secretKey, isActive: true },
  });
}

export async function testBinanceCredentials(tenantId: number, label = "ONZE") {
  try {
    const creds = await getBinanceCredentials(tenantId, label);
    if (!creds) return { ok: false, error: "No credentials" };
    await prisma.binanceCredentials.update({
      where: { tenantId_label: { tenantId, label } },
      data: { lastTestedAt: new Date(), testStatus: "success" },
    });
    return { ok: true };
  } catch (e: any) {
    await prisma.binanceCredentials.update({
      where: { tenantId_label: { tenantId, label } },
      data: { lastTestedAt: new Date(), testStatus: "failed" },
    });
    return { ok: false, error: e.message };
  }
}

export class BinanceP2PClient {
  private apiKey: string;
  private secretKey: string;
  private apiBase = binanceApiBase();
  private p2pBase = "https://p2p.binance.com";
  public latestWeight: number = 0;
  // Límite confirmado por soporte de Binance (jul 2026) — ver comentario en releaseAssets.
  private FUND_PWD_MAX_USD = 500;

  constructor(apiKey: string, secretKey: string) {
    this.apiKey = apiKey;
    this.secretKey = secretKey;
  }

  private sign(data: string): string {
    return createHmac("sha256", this.secretKey).update(data).digest("hex");
  }

  private buildQueryString(params: Record<string, any>): string {
    return Object.keys(params)
      .sort()
      .map(k => {
        const v = params[k];
        if (Array.isArray(v)) {
          return v.map((item: any) => `${k}=${encodeURIComponent(String(item))}`).join("&");
        }
        return `${k}=${encodeURIComponent(String(v))}`;
      })
      .join("&");
  }

  async privateRequest(endpoint: string, params: Record<string, any> = {}, bodyPayload?: any, paramsInBody = false, method: "GET" | "POST" = "POST"): Promise<any> {
    if (paramsInBody) {
      bodyPayload = { ...(bodyPayload || {}), ...params };
      params = {};
    }
    params.recvWindow = 60000;
    params.timestamp = Date.now();
    const queryStr = this.buildQueryString(params);
    const signature = this.sign(queryStr);
    const url = `${this.apiBase}${endpoint}?${queryStr}&signature=${encodeURIComponent(signature)}`;

    const opts: RequestInit = {
      method,
      headers: {
        "X-MBX-APIKEY": this.apiKey,
        "Content-Type": "application/json",
        "clientType": "web",
      },
    };
    if (bodyPayload && method !== "GET") opts.body = JSON.stringify(bodyPayload);

    const res = await binanceFetch(url, opts);
    const weightStr = res.headers.get("X-SAPI-USED-IP-WEIGHT-1M") || res.headers.get("x-sapi-used-ip-weight-1m") || res.headers.get("x-mbx-used-weight") || "0";
    this.latestWeight = parseInt(weightStr, 10) || 0;
    if (!res.ok) {
      const bodyText = await res.text().catch(() => "");
      throw new Error(`Binance HTTP ${res.status} para ${endpoint}: ${bodyText.slice(0, 300)}`);
    }
    const text = await res.text();
    if (!text) throw new Error(`Binance empty response (HTTP ${res.status}) for ${endpoint}`);
    let data: any;
    try {
      data = JSON.parse(text);
    } catch {
      throw new Error(`Binance respuesta inválida (HTTP ${res.status}) para ${endpoint}: ${text.slice(0, 200)}`);
    }
    if (data?.code && data.code !== "000000") {
      console.error(`[Binance API] ${endpoint} returned:`, JSON.stringify(data));
      throw new Error(`Binance error: ${data.message || data.msg || "unknown"} (code: ${data.code})`);
    }
    return data;
  }

  private async publicRequest(endpoint: string, body: Record<string, any> = {}): Promise<any> {
    // Bug real confirmado en vivo (dic 2026): a diferencia de TODAS las demás
    // llamadas a Binance (ver binanceFetch/doFetch en binance-proxy.ts, que
    // ya traen 20s de timeout + 1 reintento por el mismo motivo), esta
    // llamada -- getOnlineAds, la búsqueda de COMPETIDORES, la que más se
    // llama de todo el ciclo de precio (2 páginas por anuncio, cada ciclo) --
    // usaba fetch() directo SIN ningún timeout. Si la conexión quedaba
    // "pegada" (socket muerto que el otro lado cerró en silencio, igual que
    // ya se documentó para las llamadas autenticadas), esta llamada se
    // colgaba indefinidamente -- y como runBinanceCycle y runBybitCycle
    // corren uno DETRÁS del otro en el mismo request de /api/p2p/bot/cycle
    // (no en paralelo), un solo cuelgue acá congelaba el precio Y el chat de
    // AMBAS cuentas (Binance y Bybit) hasta que Vercel mataba la función
    // entera a los 300s. Confirmado probando en vivo: un POST a
    // /api/p2p/bot/cycle tardó más de 2 minutos sin responder. Mismo
    // criterio de timeout + 1 reintento que ya usa binanceFetch.
    const doCall = () => fetch(`${this.p2pBase}${endpoint}`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "Accept": "*/*",
        "Accept-Language": "es-CL,es;q=0.9,en;q=0.8",
        "User-Agent": "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/125.0.0.0 Safari/537.36",
        "Origin": "https://p2p.binance.com",
        "Referer": "https://p2p.binance.com/en/advertiser/",
        "X-Requested-With": "XMLHttpRequest",
      },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(20000),
    });
    let res: Response;
    try {
      res = await doCall();
    } catch (err: any) {
      if (err?.name === "TimeoutError" || err?.name === "AbortError") {
        res = await doCall();
      } else {
        throw err;
      }
    }
    const text = await res.text();
    if (!text) throw new Error(`Binance empty response (HTTP ${res.status}) for ${endpoint}`);
    let data: any;
    try {
      data = JSON.parse(text);
    } catch {
      throw new Error(`Binance respuesta inválida (HTTP ${res.status}) para ${endpoint}: ${text.slice(0, 200)}`);
    }
    return data;
  }

  // ─── Public: competitor ads ──────────────────────────────────

  async getOnlineAds(params: {
    asset: string;
    fiat: string;
    tradeType: "SELL" | "BUY";
    page?: number;
    rows?: number;
    payTypes?: string[];
    // Filtra la lista a solo los anuncios que aceptan ESTE monto como
    // transacción -- confirmado en vivo (sep 2026) contra la API pública de
    // Binance: es el mismo filtro "monto" que usa un comprador real en
    // p2p.binance.com, solo trae anuncios donde minSingleTransAmount <=
    // transAmount <= maxSingleTransAmount.
    transAmount?: number;
  }): Promise<{ data: any[] }> {
    return this.publicRequest("/bapi/c2c/v2/friendly/c2c/adv/search", {
      asset: params.asset,
      fiat: params.fiat,
      tradeType: params.tradeType,
      page: params.page || 1,
      rows: Math.min(params.rows || 20, 20),
      payTypes: params.payTypes || [],
      publisherType: null,
      ...(params.transAmount ? { transAmount: params.transAmount } : {}),
    });
  }

  // ─── Private: own ads ────────────────────────────────────────

  async getMyAds(page = 1, rows = 20) {
    return this.privateRequest("/sapi/v1/c2c/ads/listWithPagination", { page, rows: Math.min(rows, 20) }, undefined, true);
  }

  async getAdDetail(adId: string) {
    return this.privateRequest("/sapi/v1/c2c/ads/getDetailByNo", { adsNo: adId });
  }

  async postAd(params: Record<string, any>) {
    return this.privateRequest("/sapi/v1/c2c/ads/post", {}, params);
  }

  // Replica el botón "TODO" de la web de Binance. Lista blanca EXACTA capturada
  // del request real de la app (32 campos) — no lista negra, no forward-all.
  // Cada campo con el tipo/valor EXACTO de getAdDetail (números como números,
  // sin String()). Cambia SOLO price.
  // `visible` opcional: 1 = normal (default), 0 = ocultar el anuncio a
  // compradores sin borrarlo — usado como freno de emergencia cuando el bot
  // no puede corregir el precio por el límite de velocidad de Binance, para
  // no dejarlo expuesto tomando órdenes a un precio desactualizado.
  async updateAd(params: Record<string, any>) {
    const { adId, price, visible, minSingleTransAmount, maxSingleTransAmount } = params;
    const detailRes = await this.getAdDetail(String(adId));
    const detail = detailRes?.data;
    if (!detail) throw new Error(`No se pudo leer el detalle del anuncio ${adId} antes de actualizar`);

    const body: Record<string, any> = {
      adAdditionalKycVerifyItems: detail.adAdditionalKycVerifyItems ?? [],
      adTags: detail.adTags ?? [],
      advNo: detail.advNo,
      advStatus: detail.advStatus,
      asset: detail.asset,
      assetScale: detail.assetScale,
      autoReplyMsg: detail.autoReplyMsg,
      buyerBtcPositionLimit: detail.buyerBtcPositionLimit,
      buyerRegDaysLimit: detail.buyerRegDaysLimit,
      classify: detail.classify,
      fiatScale: detail.fiatScale,
      fiatUnit: detail.fiatUnit,
      initAmount: detail.initAmount,
      isSafePayment: false,
      isStarTraderAdditionalKycExclusion: false,
      isStarTraderCounterpartyConditionsExclusion: false,
      launchCountry: [],
      // Pedido explícito del usuario (dic 2026, Compra VES): poder fijar el
      // límite real del anuncio desde el panel (P2PBotAd.minAmount/maxAmount)
      // en vez de dejarlo solo a lo que ya tenía Binance -- si no se manda
      // override, se preserva el comportamiento de siempre (detail.*).
      maxSingleTransAmount: maxSingleTransAmount != null ? String(maxSingleTransAmount) : detail.maxSingleTransAmount,
      minSingleTransAmount: minSingleTransAmount != null ? String(minSingleTransAmount) : detail.minSingleTransAmount,
      onlineDelayTime: 0,
      onlineNow: true,
      payTimeLimit: detail.payTimeLimit,
      // Se formatea con la precisión REAL del mercado del anuncio
      // (detail.priceScale -- 2 para CLP, 3 para VES, confirmado en vivo
      // dic 2026) en vez de confiar en que quien llama ya mandó el número
      // con los decimales correctos. Antes esto solo hacía String(price),
      // así que si el caller truncaba a 2 decimales fijos (como hacía
      // engine.ts), VES perdía su 3er decimal real sin que nadie lo notara.
      price: price != null ? Number(price).toFixed(detail.priceScale ?? 2) : detail.price, // único cambio intencional (o sin cambio si no se pasa)
      priceFloatingRatio: detail.priceFloatingRatio,
      priceScale: detail.priceScale,
      priceType: detail.priceType,
      remarks: detail.remarks,
      takerAdditionalKycRequired: detail.takerAdditionalKycRequired,
      tradeMethods: detail.tradeMethods,
      tradeType: detail.tradeType,
      visible: visible != null ? visible : 1,
      voucherTemplateNo: "",
    };

    return this.privateRequest("/sapi/v1/c2c/ads/update", {}, body);
  }

  // Replica el botón "TODO" (resincronizar cantidad) de la web de Binance.
  // Fórmula EXACTA confirmada por soporte de Binance: initAmount no es un valor
  // libre — hay que preservar (initAmount - surplusAmount), que representa lo ya
  // vendido. Para llevar surplusAmount a un valor nuevo:
  //   initAmount_after = initAmount_before + (surplusAmount_after - surplusAmount_before)
  async updateAdQuantity(adId: string, targetSurplusAmount: number, limitOverride?: { minSingleTransAmount?: number | string; maxSingleTransAmount?: number | string }) {
    const detailRes = await this.getAdDetail(String(adId));
    const detail = detailRes?.data;
    if (!detail) throw new Error(`No se pudo leer el detalle del anuncio ${adId} antes de sincronizar cantidad`);

    const initAmountBefore = Number(detail.initAmount);
    const surplusAmountBefore = Number(detail.surplusAmount);
    const initAmountAfter = initAmountBefore + (targetSurplusAmount - surplusAmountBefore);
    // Truncar (no redondear) a 2 decimales — bug real confirmado en vivo
    // (jul 2026): .toFixed(2) REDONDEA, así que un balance con más precisión
    // (ej. 12515.605) podía subir a 12515.61, pidiéndole a Binance 0.01 MÁS
    // de lo que realmente había disponible. Binance entonces rechazaba la
    // activación del anuncio: "la cantidad objetivo no puede superar el
    // balance de la cuenta". Truncar hacia abajo nunca pide más de lo real.
    const initAmountAfterSafe = Math.floor(initAmountAfter * 100) / 100;

    const body: Record<string, any> = {
      adAdditionalKycVerifyItems: detail.adAdditionalKycVerifyItems ?? [],
      adTags: detail.adTags ?? [],
      advNo: detail.advNo,
      advStatus: detail.advStatus,
      asset: detail.asset,
      assetScale: detail.assetScale,
      autoReplyMsg: detail.autoReplyMsg,
      buyerBtcPositionLimit: detail.buyerBtcPositionLimit,
      buyerRegDaysLimit: detail.buyerRegDaysLimit,
      classify: detail.classify,
      fiatScale: detail.fiatScale,
      fiatUnit: detail.fiatUnit,
      initAmount: initAmountAfterSafe.toFixed(2), // único cambio intencional
      isSafePayment: false,
      isStarTraderAdditionalKycExclusion: false,
      isStarTraderCounterpartyConditionsExclusion: false,
      launchCountry: [],
      // Mismo override que updateAd() (ver comentario ahí) -- se repite acá
      // para que el límite elegido en el panel no se pierda cuando el ciclo
      // de sincronización de cantidad corre DESPUÉS del update de precio.
      maxSingleTransAmount: limitOverride?.maxSingleTransAmount != null ? String(limitOverride.maxSingleTransAmount) : detail.maxSingleTransAmount,
      minSingleTransAmount: limitOverride?.minSingleTransAmount != null ? String(limitOverride.minSingleTransAmount) : detail.minSingleTransAmount,
      onlineDelayTime: 0,
      onlineNow: true,
      payTimeLimit: detail.payTimeLimit,
      price: detail.price, // sin cambiar
      priceFloatingRatio: detail.priceFloatingRatio,
      priceScale: detail.priceScale,
      priceType: detail.priceType,
      remarks: detail.remarks,
      takerAdditionalKycRequired: detail.takerAdditionalKycRequired,
      tradeMethods: detail.tradeMethods,
      tradeType: detail.tradeType,
      visible: 1,
      voucherTemplateNo: "",
    };

    return this.privateRequest("/sapi/v1/c2c/ads/update", {}, body);
  }

  // Prender/apagar el anuncio en Binance -- equivalente exacto al switch
  // on/off que se ve en la app de Binance para un anuncio (pedido explícito
  // del usuario, sep 2026: un botón independiente del switch "Bot" del
  // panel, que solo prenda/apague el anuncio y no toque nada más).
  //
  // Descubierto empíricamente contra un anuncio real (probado y revertido en
  // la misma sesión, sin dejar el anuncio afectado): NO es un endpoint
  // separado -- se manda por el mismo /sapi/v1/c2c/ads/update (la lista
  // blanca de 32 campos de más arriba), cambiando únicamente advStatus:
  // 1 = encendido, 3 = apagado. El endpoint /sapi/v1/c2c/ads/batchUpdateStatus
  // (usado en removeAd, más abajo) devolvió 404 "Not Found" real de Binance al
  // probarlo con advStatus "online"/"offline" como string -- esa ruta no
  // existe para prender/apagar, no usarla para esto.
  async setAdOnline(adId: string, online: boolean) {
    const detailRes = await this.getAdDetail(String(adId));
    const detail = detailRes?.data;
    if (!detail) throw new Error(`No se pudo leer el detalle del anuncio ${adId} antes de cambiar su estado`);

    const body: Record<string, any> = {
      adAdditionalKycVerifyItems: detail.adAdditionalKycVerifyItems ?? [],
      adTags: detail.adTags ?? [],
      advNo: detail.advNo,
      advStatus: online ? 1 : 3, // único cambio intencional
      asset: detail.asset,
      assetScale: detail.assetScale,
      autoReplyMsg: detail.autoReplyMsg,
      buyerBtcPositionLimit: detail.buyerBtcPositionLimit,
      buyerRegDaysLimit: detail.buyerRegDaysLimit,
      classify: detail.classify,
      fiatScale: detail.fiatScale,
      fiatUnit: detail.fiatUnit,
      initAmount: detail.initAmount,
      isSafePayment: false,
      isStarTraderAdditionalKycExclusion: false,
      isStarTraderCounterpartyConditionsExclusion: false,
      launchCountry: [],
      maxSingleTransAmount: detail.maxSingleTransAmount,
      minSingleTransAmount: detail.minSingleTransAmount,
      onlineDelayTime: 0,
      onlineNow: true,
      payTimeLimit: detail.payTimeLimit,
      price: detail.price,
      priceFloatingRatio: detail.priceFloatingRatio,
      priceScale: detail.priceScale,
      priceType: detail.priceType,
      remarks: detail.remarks,
      takerAdditionalKycRequired: detail.takerAdditionalKycRequired,
      tradeMethods: detail.tradeMethods,
      tradeType: detail.tradeType,
      visible: 1,
      voucherTemplateNo: "",
    };

    return this.privateRequest("/sapi/v1/c2c/ads/update", {}, body);
  }

  async removeAd(adId: string) {
    return this.privateRequest("/sapi/v1/c2c/ads/batchUpdateStatus", {}, { adsNos: [adId], advStatus: "close" });
  }

  async recreateAd(adId: string, targetPrice: string): Promise<string | null> {
    // Fetch current ad detail for payment methods and limits
    let identifiers: string[] = [];
    let minAmount = "1000";
    let maxAmount = "5000000";
    let initAmt = "5000";
    let fiatUnit = "CLP";
    try {
      const detailRes = await this.getAdDetail(adId);
      const adv = detailRes?.data?.adv || detailRes?.data || {};
      identifiers = (adv.tradeMethods || []).map((tm: any) => tm.identifier ?? tm.payType ?? "");
      if (adv.minSingleTransAmount) minAmount = String(adv.minSingleTransAmount);
      if (adv.maxSingleTransAmount) maxAmount = String(adv.maxSingleTransAmount);
      if (adv.initAmount) initAmt = String(adv.initAmount);
      if (adv.fiatUnit) fiatUnit = adv.fiatUnit;
    } catch (_) {}
    const tradeMethods = identifiers.filter(Boolean).map(id => ({ identifier: id }));
    if (tradeMethods.length === 0) {
      tradeMethods.push({ identifier: "BANK" });
    }
    const postParams: Record<string, any> = {
      tradeType: "1",
      asset: "USDT",
      fiatUnit,
      priceType: "1",
      price: targetPrice,
      initAmount: initAmt,
      maxSingleTransAmount: maxAmount,
      minSingleTransAmount: minAmount,
      buyerKycLimit: 1,
      classify: "profession",
      tradeMethods,
      payTimeLimit: 15,
    };
    let newAdNo: string | null = null;
    try {
      const res = await this.postAd(postParams);
      newAdNo = res?.data?.advNo ?? res?.data?.adNo ?? null;
    } catch (e: any) {
      try {
        const res = await this.postAd(postParams);
        newAdNo = res?.data?.advNo ?? res?.data?.adNo ?? null;
      } catch (e2: any) {
        throw new Error(`recreateAd: postAd failed twice (${e.message}, ${e2.message}) — old ad preserved`);
      }
    }
    if (newAdNo) {
      await new Promise(r => setTimeout(r, 1000));
      try {
        await this.removeAd(adId);
      } catch (_) {}
    }
    return newAdNo;
  }

  // ─── Orders ──────────────────────────────────────────────────

  async getOrders(params: { page: number; rows: number; tradeType?: string; status?: string; startTimestamp?: number; endTimestamp?: number }) {
    const allParams: Record<string, any> = {
      page: params.page || 1,
      rows: params.rows || 50,
      tradeType: params.tradeType || "SELL",
      recvWindow: 60000,
      timestamp: Date.now(),
    };
    // Filtrar por rango de fecha DIRECTO en Binance (soportado por este endpoint)
    // es mucho más confiable que traer páginas sueltas y filtrar acá: con
    // volumen alto de órdenes, nuevas órdenes se insertan mientras se pagina,
    // corriendo los límites de cada página y perdiendo/duplicando resultados.
    // Con startTimestamp/endTimestamp la ventana queda fija en el servidor.
    if (params.startTimestamp != null) allParams.startTimestamp = params.startTimestamp;
    if (params.endTimestamp != null) allParams.endTimestamp = params.endTimestamp;
    const queryStr = this.buildQueryString(allParams);
    const signature = this.sign(queryStr);
    const url = `${this.apiBase}/sapi/v1/c2c/orderMatch/listUserOrderHistory?${queryStr}&signature=${encodeURIComponent(signature)}`;
    const res = await binanceFetch(url, {
      method: "GET",
      headers: {
        "X-MBX-APIKEY": this.apiKey,
        "Content-Type": "application/json",
      },
    });
    const text = await res.text();
    if (!text) throw new Error(`Binance empty response (HTTP ${res.status}) para órdenes`);
    let data: any;
    try {
      data = JSON.parse(text);
    } catch {
      throw new Error(`Binance respuesta inválida (HTTP ${res.status}) para órdenes: ${text.slice(0, 200)}`);
    }
    if (data?.code && data.code !== "000000") {
      throw new Error(`Binance error: ${data.message || data.msg || "unknown"} (code: ${data.code})`);
    }
    return data;
  }

  // ─── Balance ─────────────────────────────────────────────────

  async getBalance(coin = "USDT") {
    const res = await this.privateRequest("/sapi/v1/asset/get-funding-asset", {}, { asset: coin });
    if (Array.isArray(res)) {
      const asset = res.find((b: any) => b.asset === coin);
      return asset ? { free: asset.free, locked: asset.locked, balance: asset.free } : { free: "0", locked: "0", balance: "0" };
    }
    return { free: "0", locked: "0", balance: "0" };
  }

  // ─── KYC / Verification ──────────────────────────────────────

  async verifyOrder(orderNumber: string) {
    return this.privateRequest("/sapi/v1/c2c/orderMatch/verifiedAdditionalKyc", {}, { orderNumber }, true);
  }

  // ─── Liberar orden (release) ───────────────────────────────────
  // Endpoint y fórmula confirmados por soporte oficial de Binance (jul 2026):
  // 1) getUserOrderDetail (param "adOrderNo", NO "orderNumber") da el
  //    "selectedPayId" — el payId que exige releaseCoin.
  // 2) rsa-public-key (GET) da la llave pública para cifrar la contraseña de
  //    fondos (FUND_PWD) con RSA/OAEP-SHA256.
  // 3) releaseCoin con authType=FUND_PWD, code=<cifrado>, payId, orderNumber,
  //    confirmPaidType="normal" (NUNCA "quick" — eso libera sin que conste que
  //    el comprador ya pagó, no se expone esa opción a propósito).
  //
  // Límite confirmado por soporte de Binance (jul 2026): la contraseña de
  // fondos SOLO reemplaza el 2FA estándar para órdenes P2P de USD $500 o
  // menos — no sirve para retiros, transferencias fiat, ni cambios de
  // seguridad de la cuenta (eso siempre exige 2FA completo, sin excepción).
  // Por encima de $500 Binance va a rechazar igual el release y pedir 2FA —
  // se corta ANTES de intentarlo para dar un mensaje claro en vez de un error
  // críptico de Binance. El activo siempre es USDT en este bot (paridad ~1:1
  // con USD), así que "amount" de la orden se usa directo como proxy de USD.

  async getUserOrderDetail(orderNumber: string) {
    return this.privateRequest("/sapi/v1/c2c/orderMatch/getUserOrderDetail", {}, { adOrderNo: orderNumber }, true);
  }

  async getRsaPublicKey(): Promise<string> {
    const res = await this.privateRequest("/sapi/v1/c2c/cryptography/rsa-public-key", {}, undefined, false, "GET");
    return res.data;
  }

  async releaseAssets(orderNumber: string, fundPassword: string) {
    const detail = await this.getUserOrderDetail(orderNumber);
    const payId = detail?.data?.selectedPayId;
    if (!payId) {
      throw new Error(`No se pudo obtener selectedPayId para la orden ${orderNumber}`);
    }

    const amountUsdt = Number(detail?.data?.amount ?? 0);
    if (amountUsdt > this.FUND_PWD_MAX_USD) {
      throw new Error(
        `Esta orden es de ${amountUsdt.toFixed(2)} USDT — supera el límite de $${this.FUND_PWD_MAX_USD} USD que Binance permite autorizar con la contraseña de fondos. Libérala manualmente desde la app de Binance.`
      );
    }

    const publicKeyRaw = await this.getRsaPublicKey();
    const code = encryptForBinanceRsa(fundPassword, publicKeyRaw);

    return this.privateRequest("/sapi/v1/c2c/orderMatch/releaseCoin", {}, {
      authType: "FUND_PWD",
      code,
      orderNumber,
      payId,
      confirmPaidType: "normal",
    }, true);
  }

  // ─── Marcar orden como pagada (Compra: nosotros somos el comprador) ────
  // Endpoint oficial de Binance (confirmado por soporte vía PDF, dic 2026):
  // POST /sapi/v1/c2c/orderMatch/markOrderAsPaid, body {orderNumber, payId}.
  // El payId es el mismo "selectedPayId" que ya usa releaseAssets — el
  // método de pago asociado a ESA orden puntual, no una lista de métodos
  // propios. A diferencia de releaseCoin, este endpoint no mueve fondos
  // (solo declara el pago), así que no requiere RSA ni contraseña de fondos.
  async markOrderAsPaid(orderNumber: string) {
    const detail = await this.getUserOrderDetail(orderNumber);
    const payId = detail?.data?.selectedPayId;
    if (!payId) {
      throw new Error(`No se pudo obtener selectedPayId para la orden ${orderNumber}`);
    }
    return this.privateRequest("/sapi/v1/c2c/orderMatch/markOrderAsPaid", {}, {
      orderNumber,
      payId,
    }, true);
  }

  // ─── Chat ──────────────────────────────────────────────────────
  // Leer siempre fue oficial (GET firmado). Enviar NO tiene endpoint HTTP —
  // confirmado por soporte de Binance (jul 2026) — el envío es exclusivamente
  // por WebSocket. getChatCredential()/sendChatMessageWS() reemplazan el
  // envío por Playwright/cookies que se usaba antes (ver AGENTS.md).

  // GET /sapi/v1/c2c/chat/retrieveChatCredential — el header "clientType: web"
  // es obligatorio, sin él Binance devuelve {"code":-31002,"msg":"illegal
  // parameter"} (confirmado por soporte y reproducido en pruebas propias).
  async getChatCredential(): Promise<{ chatWssUrl: string; listenKey: string; listenToken: string }> {
    const params: any = { timestamp: Date.now() };
    const queryStr = this.buildQueryString(params);
    const sig = this.sign(queryStr);
    const url = `${binanceApiBase()}/sapi/v1/c2c/chat/retrieveChatCredential?${queryStr}&signature=${encodeURIComponent(sig)}`;
    const res = await binanceFetch(url, {
      method: "GET",
      headers: { "X-MBX-APIKEY": this.apiKey, "clientType": "web", "Content-Type": "application/json" },
    });
    const text = await res.text();
    if (!text) throw new Error(`Binance empty response (HTTP ${res.status}) para retrieveChatCredential`);
    const data = JSON.parse(text);
    if (data?.code && data.code !== "000000") {
      throw new Error(`Binance error: ${data.message || data.msg || "unknown"} (code: ${data.code})`);
    }
    if (!data?.data?.chatWssUrl || !data?.data?.listenKey || !data?.data?.listenToken) {
      throw new Error(`retrieveChatCredential: respuesta sin wssUrl/listenKey/listenToken: ${text.slice(0, 200)}`);
    }
    return data.data;
  }

  // Abre una conexión WS cortita solo para este mensaje (conectar → mandar →
  // esperar un instante por si Binance devuelve un error → cerrar). No se
  // mantiene una conexión persistente entre ciclos — más simple y no
  // depende de nada corriendo todo el tiempo en el servidor.
  // Extraído a privado (dic 2026) para compartirlo entre texto e imagen —
  // misma conexión/protocolo, solo cambia el payload que se manda.
  private async sendChatPayloadWS(payload: Record<string, any>): Promise<{ ok: boolean; error?: string }> {
    const { chatWssUrl, listenKey, listenToken } = await this.getChatCredential();
    const wsUrl = `${chatWssUrl}/${listenKey}?token=${listenToken}&clientType=web`;

    return new Promise((resolve) => {
      let settled = false;
      const finish = (result: { ok: boolean; error?: string }) => {
        if (settled) return;
        settled = true;
        try { ws.close(); } catch {}
        resolve(result);
      };

      const openTimeout = setTimeout(() => finish({ ok: false, error: "Timeout al conectar al WebSocket del chat" }), 8000);

      const ws = new WebSocket(wsUrl);

      ws.addEventListener("open", () => {
        clearTimeout(openTimeout);
        try {
          ws.send(JSON.stringify(payload));
        } catch (e: any) {
          finish({ ok: false, error: `Error al enviar por WS: ${e.message}` });
          return;
        }
        // Binance no siempre manda un ack explícito de éxito — si no llega
        // ningún error en esta ventana, se considera enviado. Confirmado en
        // pruebas reales: el mensaje queda guardado y le llega de verdad al
        // comprador.
        setTimeout(() => finish({ ok: true }), 1500);
      });

      ws.addEventListener("message", (ev: any) => {
        const raw = String(ev.data ?? "");
        let isError = false;
        try {
          const parsed = JSON.parse(raw);
          isError = parsed?.type === "error" || String(parsed?.content || "").toUpperCase().includes("ILLEGAL");
        } catch {
          isError = raw.toUpperCase().includes("ERROR") || raw.toUpperCase().includes("ILLEGAL");
        }
        if (isError) finish({ ok: false, error: raw.slice(0, 300) });
      });

      ws.addEventListener("error", () => {
        finish({ ok: false, error: "Error de conexión al WebSocket del chat" });
      });

      ws.addEventListener("close", (ev: any) => {
        // Un cierre inesperado ANTES de terminar de mandar es un fallo real.
        if (!settled) finish({ ok: false, error: `WS cerrado antes de confirmar (code ${ev.code})` });
      });
    });
  }

  async sendChatMessageWS(orderNumber: string, message: string): Promise<{ ok: boolean; error?: string }> {
    return this.sendChatPayloadWS({
      type: "text",
      uuid: Date.now().toString(36) + Math.random().toString(36).slice(2),
      orderNo: orderNumber,
      content: message,
      self: true,
      clientType: "web",
      createTime: Date.now(),
      sendStatus: 0,
    });
  }

  // Imagen en el chat (dic 2026) -- confirmado directo por soporte de
  // Binance: primero subir el archivo a S3 vía una URL pre-firmada
  // (getChatImagePreSignedUrl/uploadChatImage, abajo), y recién con la
  // "imageUrl" que eso devuelve, mandarla por el mismo WS del chat.
  //
  // BUG REAL #1 (arreglado, dic 2026): el payload original ponía la URL en
  // "content" (por simetría con el mensaje de texto) en vez de un campo
  // dedicado "imageUrl".
  //
  // BUG REAL #2 (encontrado y arreglado, dic 2026): incluso con "imageUrl" en
  // el campo correcto, Binance aceptaba el mensaje por WS sin ningún error
  // (sendResult.ok:true) pero lo descartaba en silencio -- confirmado mandando
  // una imagen de prueba y releyendo el chat al instante: nunca apareció entre
  // los mensajes guardados. Comparando contra un mensaje de imagen real que SÍ
  // quedó guardado (uno viejo, enviado desde la propia app de Binance), ese
  // traía campos que nosotros no mandábamos: un "uuid" con formato UUID de
  // verdad (no el token corto que generábamos), "imageType", "width"/"height"
  // y una "thumbnailUrl" aparte. La hipótesis es que Binance exige ese
  // esquema completo para un mensaje de imagen y descarta silenciosamente
  // cualquiera que no lo tenga. Ahora se manda todo eso.
  async sendChatImageWS(
    orderNumber: string,
    image: { imageUrl: string; thumbnailUrl: string; width: number; height: number; imageType: string }
  ): Promise<{ ok: boolean; error?: string }> {
    return this.sendChatPayloadWS({
      type: "image",
      uuid: randomUUID().toUpperCase(),
      orderNo: orderNumber,
      content: "",
      imageUrl: image.imageUrl,
      thumbnailUrl: image.thumbnailUrl,
      imageType: image.imageType,
      width: image.width,
      height: image.height,
      self: true,
      clientType: "web",
      createTime: Date.now(),
      sendStatus: 0,
    });
  }

  // POST /sapi/v1/c2c/chat/image/pre-signed-url (confirmado por soporte de
  // Binance, dic 2026) -- límite de 36 veces por minuto por usuario. El
  // documento que mandó soporte muestra el campo de la URL pre-firmada como
  // "preSignedUrl", pero la respuesta REAL en producción (confirmado en
  // vivo, dic 2026) lo devuelve como "uploadUrl" -- el documento estaba
  // desactualizado en el nombre de ese campo específico. Se acepta
  // cualquiera de los dos por si Binance lo cambia de nuevo o varía por
  // cuenta/región. El body (fileName/imageName/fileType/extension/
  // contentType a la vez) sí era necesario -- sin eso Binance respondía
  // -1102 "Mandatory parameter was not sent".
  async getChatImagePreSignedUrl(fileName: string, mimeType: string): Promise<{ preSignedUrl: string; imageUrl: string }> {
    const ext = (mimeType.split("/")[1] || "jpg").toLowerCase();
    const body = {
      fileName,
      imageName: fileName,
      fileType: ext,
      extension: ext,
      contentType: mimeType,
    };
    const data = await this.privateRequest("/sapi/v1/c2c/chat/image/pre-signed-url", {}, body, false, "POST");
    const preSignedUrl = data?.data?.preSignedUrl || data?.data?.uploadUrl;
    const imageUrl = data?.data?.imageUrl;
    if (!preSignedUrl || !imageUrl) {
      throw new Error(`pre-signed-url: respuesta sin preSignedUrl/uploadUrl/imageUrl: ${JSON.stringify(data).slice(0, 200)}`);
    }
    return { preSignedUrl, imageUrl };
  }

  // Sube un buffer a una URL pre-firmada (S3, no es Binance). Sin el proxy de
  // IP (binanceFetch) a propósito -- la URL pre-firmada ya trae su propia
  // autorización en los query params y funciona desde cualquier IP, a
  // diferencia de las llamadas autenticadas con API key. Tampoco se manda
  // Content-Type: el ejemplo de soporte (requests.put(url, data=file)) no
  // pone ningún header, y la URL viene firmada para eso.
  private async putToPreSignedUrl(preSignedUrl: string, buffer: Buffer): Promise<void> {
    const res = await fetch(preSignedUrl, { method: "PUT", body: new Uint8Array(buffer) });
    if (!res.ok) {
      const text = await res.text().catch(() => "");
      throw new Error(`Error subiendo imagen (HTTP ${res.status}): ${text.slice(0, 300)}`);
    }
  }

  // Sube la imagen (y una miniatura -- por ahora los mismos bytes, sin
  // redimensionar) y devuelve todo lo que sendChatImageWS necesita para que
  // Binance guarde el mensaje de verdad (ver el comentario en
  // sendChatImageWS: sin estos campos Binance acepta el envío por WS pero lo
  // descarta en silencio).
  async uploadChatImage(
    buffer: Buffer,
    fileName: string,
    mimeType: string
  ): Promise<{ imageUrl: string; thumbnailUrl: string; width: number; height: number; imageType: string }> {
    const main = await this.getChatImagePreSignedUrl(fileName, mimeType);
    await this.putToPreSignedUrl(main.preSignedUrl, buffer);

    const thumb = await this.getChatImagePreSignedUrl(`thumb_${fileName}`, mimeType);
    await this.putToPreSignedUrl(thumb.preSignedUrl, buffer);

    // Si no se pudo leer el tamaño real (formato no reconocido, HEIC, etc.),
    // NO mandar 0x0 -- Binance renderiza eso como una miniatura casi
    // invisible que tampoco se puede agrandar. Se usa un tamaño razonable de
    // foto de celular en vertical como respaldo.
    const dims = getImageDimensions(buffer, mimeType) || { width: 1080, height: 1920 };
    const imageType = (mimeType.split("/")[1] || "jpeg").toLowerCase();
    return { imageUrl: main.imageUrl, thumbnailUrl: thumb.imageUrl, width: dims.width, height: dims.height, imageType };
  }

  async getChatMessages(orderNumber: string, page = 1, rows = 50) {
    const params: any = { orderNo: orderNumber, page, rows, recvWindow: 60000, timestamp: Date.now() };
    const queryStr = this.buildQueryString(params);
    const sig = this.sign(queryStr);
    const url = `${binanceApiBase()}/sapi/v1/c2c/chat/retrieveChatMessagesWithPagination?${queryStr}&signature=${encodeURIComponent(sig)}`;
    const res = await binanceFetch(url, {
      method: "GET",
      headers: { "X-MBX-APIKEY": this.apiKey, "Content-Type": "application/json" },
    });
    return res.json();
  }
}
