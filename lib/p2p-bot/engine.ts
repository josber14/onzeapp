import { prisma } from "@/lib/prisma";
import { BybitP2PClient, bybitOrderGroup, bybitOrderStatusLabel } from "./bybit-adapter";
import { BinanceP2PClient } from "./binance-adapter";
import { OkxP2PClient, okxOrderStatusLabel, okxOrderIsFinal } from "./okx-adapter";
import { canCallPriority, canCallNonUrgent, recordCall, getUsage } from "./rate-limiter";
import { computeCycleOrderStats, computeLocalCycleStats, mapCycleOrdersForDisplay, excludeOrdersFromStats, mergeExtraOrdersIntoStats } from "./cycle-stats";
import { processChats } from "./chat-agent";
import { processVesKycAutoSend, processVesClosingMessage, processVesBuyClosingMessage, processVesPaymentAck } from "./ves-kyc-chat";
import { triggerCapacityEngineNow } from "../p2p-capacity-engine";
import { recordSellerSnapshot } from "./seller-ledger";
import type {
  P2PBotConfigData,
  P2PBotExchangeConfigData,
  BotExchange,
  BotAction,
  BotState,
} from "./types";

function getBaseUrl(): string {
  if (process.env.VERCEL_URL) return `https://${process.env.VERCEL_URL}`;
  return process.env.NEXT_PUBLIC_BASE_URL || "http://localhost:3000";
}

// ─── In-memory per-tenant bot state ───────────────────────────────
interface AdState {
  updateTimestamps: number[];
  lastUpdateAt: number;
  currentWeight: number;
  lastRateLimitError: number;
  rateLimitBackoffMs: number;
  lastPrice: number;
  lastTarget: number;
  lastPriceUpAt: number;
  priceUpTimestamps: number[];
  lastQty: number;
  qtySyncCooldownUntil: number;
  // Autolímite 36/min: cuando una corrección de precio empieza a fallar y no
  // se logra resolver en unos segundos, el anuncio se oculta como freno de
  // emergencia (ver rate-limiter.ts) en vez de quedar expuesto a un precio
  // desactualizado. correctionFailSince=0 → sin problema. hiddenAt>0 → oculto.
  correctionFailSince: number;
  hiddenAt: number;
  lastRetryAttemptAt: number;
}
interface CompetitorCacheEntry {
  lastFetch: number;
  cached: any[];
  isFetching: boolean;
  lastCount: number;
}
interface BinanceState {
  // Pedido explícito del usuario (dic 2026, soporte VES): antes había UN
  // solo cache de competidores de Venta por cuenta, fijo en CLP -- ahora es
  // un cache por moneda, para que un anuncio VES compare contra el mercado
  // VES y uno CLP siga comparando contra CLP, sin mezclarse entre sí.
  competitorCacheByFiat: Record<string, CompetitorCacheEntry>;
  cachedMyAds: any[];
  adStates: Map<string, AdState>;
  // Motor de precio de anuncios de Compra (Parte 2, sep 2026, processBuyAds)
  // -- cache de competidores de Compra POR MONEDA, separada de
  // competitorCacheByFiat (que es de Venta) para no mezclar las dos
  // direcciones de mercado. Antes era un único cache fijo en CLP (dic 2026,
  // soporte VES: un anuncio de Compra en VES nunca se gestionaba porque este
  // cache -- y el filtro de más abajo -- asumían CLP siempre).
  buyCompetitorCacheByFiat: Record<string, CompetitorCacheEntry>;
}
// Dic 2026: antes la clave era SOLO tenantId -- ONZE y ZINPLE de un mismo
// tenant (que sí corren con cuentas de Binance distintas) compartían el
// mismo "cajón" en memoria (anuncios propios cacheados, caché de
// competidores, adStates). Nunca causó un bug real porque el cron de
// respaldo (bot-cycle-cron) siempre procesó las cuentas una por una, en fila
// -- un label nunca se ejecutaba mientras el otro seguía corriendo, así que
// nunca llegaban a pisarse. Se vuelve necesario arreglarlo AHORA porque el
// paso siguiente (paralelizar ese mismo cron, pedido explícito del usuario
// para que VES reaccione más rápido sin sumar un segundo llamado/costo)
// haría que ONZE y ZINPLE corran de verdad al mismo tiempo por primera vez
// -- sin esto, uno podría sobrescribir el `cachedMyAds`/caché de competidores
// del otro a mitad de ciclo y calcular un precio con datos de la cuenta
// equivocada. Clave ahora: "tenantId:label", igual que ya usan
// lastFullCycleAt/rateLimitKey/etc.
const binanceStates = new Map<string, BinanceState>();

// Freno mínimo entre ciclos completos reales por cuenta+exchange (ver uso en
// executeBotCycle) -- clave "tenantId:label:exchange" para no mezclar ONZE
// con ZINPLE ni Binance con Bybit.
const lastFullCycleAt = new Map<string, number>();
const MIN_CYCLE_GAP_MS = 300;

// Freno propio para el sync de órdenes independiente del bot de precio (ver
// syncBinanceOrdersOnly y su llamado en executeBotCycle) -- no necesita
// correr cada 300ms como el precio, con la cuenta operando a mano el
// historial de órdenes no cambia tan seguido. 10s alcanza de sobra para que
// una venta real aparezca casi al instante, sin llamar a Binance de más
// mientras el bot de precio está apagado.
const lastOrderSyncOnlyAt = new Map<string, number>();
const ORDER_SYNC_ONLY_GAP_MS = 10000;

// Freno para el chequeo de auto-cierre del Ciclo de Compra por CLP gastado
// (autoCloseCycle, rama side==="BUY"): a diferencia de Venta (que solo lee un
// saldo en vivo, barato), Compra necesita paginar el historial real de
// órdenes para saber cuánto CLP lleva gastado el ciclo -- si esto corriera en
// cada vuelta del motor (cada ~1s con el panel abierto) repetiría esa consulta
// sin necesidad, el mismo tipo de gasto de Vercel/Binance ya identificado y
// corregido esta sesión para bank-quota y el cron de precio. Se limita a
// 1 vez por minuto por cuenta -- de sobra para un límite diario en CLP.
const lastBuyAutoCloseCheckAt = new Map<string, number>();
const BUY_AUTO_CLOSE_CHECK_GAP_MS = 60_000;

// El bloqueo contra procesamiento concurrente del chat vive DENTRO de
// processChats (chat-agent.ts), a nivel de cada ORDEN individual, no acá a
// nivel de cuenta completa — un lock por cuenta completa causaba que, con
// varias conversaciones activas a la vez, todo el mundo esperara en fila
// detrás de quien se estuviera atendiendo en ese momento (confirmado en vivo
// jul 2026: un comprador esperó ~2 min por su respuesta con solo 5
// conversaciones activas). Ver chat-lock.ts para el mecanismo del lock.

function getBinanceState(tenantId: number, label: string): BinanceState {
  const key = `${tenantId}:${label}`;
  let s = binanceStates.get(key);
  if (!s) {
    s = {
      competitorCacheByFiat: {},
      cachedMyAds: [],
      adStates: new Map(),
      buyCompetitorCacheByFiat: {},
    };
    binanceStates.set(key, s);
  }
  return s;
}

function getCompetitorCache(bs: BinanceState, fiat: string): CompetitorCacheEntry {
  let c = bs.competitorCacheByFiat[fiat];
  if (!c) {
    c = { lastFetch: 0, cached: [], isFetching: false, lastCount: 0 };
    bs.competitorCacheByFiat[fiat] = c;
  }
  return c;
}

function getBuyCompetitorCache(bs: BinanceState, fiat: string): CompetitorCacheEntry {
  let c = bs.buyCompetitorCacheByFiat[fiat];
  if (!c) {
    c = { lastFetch: 0, cached: [], isFetching: false, lastCount: 0 };
    bs.buyCompetitorCacheByFiat[fiat] = c;
  }
  return c;
}

function getAdState(bs: BinanceState, adId: string): AdState {
  let as = bs.adStates.get(adId);
  if (!as) {
    as = {
      updateTimestamps: [],
      lastUpdateAt: 0,
      currentWeight: 0,
      lastRateLimitError: 0,
      rateLimitBackoffMs: 0,
      lastPrice: 0,
      lastTarget: 0,
      lastPriceUpAt: 0,
      priceUpTimestamps: [],
      lastQty: 0,
      qtySyncCooldownUntil: 0,
      correctionFailSince: 0,
      hiddenAt: 0,
      lastRetryAttemptAt: 0,
    };
    bs.adStates.set(adId, as);
  }
  return as;
}

async function buildBinanceState(bs: BinanceState, rateLimitKey?: string): Promise<any> {
  const now = Date.now();
  const oneHourAgo = now - 3600000;
  const allTimestamps: number[] = [];
  const allPriceUpTimestamps: number[] = [];
  let minLastUpdate = 0;
  let anyCooldown = 0;
  let maxWeight = 0;
  let anyHidden = false;
  for (const as of bs.adStates.values()) {
    allTimestamps.push(...as.updateTimestamps.filter(t => t > oneHourAgo));
    allPriceUpTimestamps.push(...as.priceUpTimestamps.filter(t => t > oneHourAgo));
    if (as.lastUpdateAt > minLastUpdate) minLastUpdate = as.lastUpdateAt;
    const backoff = as.rateLimitBackoffMs || 60000;
    if (as.lastRateLimitError > 0 && as.lastRateLimitError + backoff > anyCooldown) anyCooldown = as.lastRateLimitError + backoff;
    if (as.currentWeight > maxWeight) maxWeight = as.currentWeight;
    if (as.hiddenAt > 0) anyHidden = true;
  }
  const active = allTimestamps;
  const activeUp = allPriceUpTimestamps;
  const ultimoCambioHace = minLastUpdate > 0 ? Math.round((now - minLastUpdate) / 1000) : -1;
  // Soporte VES (dic 2026): ahora hay un cache de competidores por moneda --
  // para este status general se usa el fetch más reciente y la suma de
  // competidores de todas las monedas activas (antes solo existía CLP).
  const competitorCaches = Object.values(bs.competitorCacheByFiat);
  const lastAnyCompetitorFetch = competitorCaches.reduce((max, c) => Math.max(max, c.lastFetch), 0);
  const totalCompetitorCount = competitorCaches.reduce((sum, c) => sum + c.lastCount, 0);
  const proximoFetchEn = Math.max(0, 6 - Math.round((now - lastAnyCompetitorFetch) / 1000));
  const puedeActualizar = active.length < 30
    && (now - minLastUpdate >= 5000 || minLastUpdate === 0)
    && maxWeight < 4000
    && now >= anyCooldown;
  const rateLimit = rateLimitKey ? await getUsage(rateLimitKey) : { used: 0, cap: 32, reserved: 4, resetInMs: 0 };
  return {
    cambiosEstaHora: active.length,
    cambiosMax: 30,
    subidasEstaHora: activeUp.length,
    subidasMax: 10,
    ultimoCambioHace,
    weightActual: maxWeight,
    weightMax: 4000,
    proximoFetchEn,
    competidores: totalCompetitorCount,
    puedeActualizar,
    // Autolímite real de Binance (36/min por cuenta, confirmado por soporte jul 2026)
    rateLimitUsado: rateLimit.used,
    rateLimitCap: rateLimit.cap,
    rateLimitReservado: rateLimit.reserved,
    rateLimitResetEnMs: rateLimit.resetInMs,
    anuncioOculto: anyHidden,
  };
}

export async function getBotConfig(
  tenantId: number
): Promise<P2PBotConfigData | null> {
  const config = await prisma.p2PBotConfig.findUnique({
    where: { tenantId },
  });
  if (!config) return null;
  return {
    id: config.id,
    tenantId: config.tenantId,
    enabled: config.enabled,
    strategy: config.strategy as "top1" | "spread",
    top1Diff: Number(config.top1Diff),
    spreadPct: Number(config.spreadPct),
    priceFloorPct: Number(config.priceFloorPct),
    priceSource: (config as any).priceSource || "capacity",
    dailyVolumeCapUsdt: config.dailyVolumeCapUsdt
      ? Number(config.dailyVolumeCapUsdt)
      : null,
    circuitBreakPct: Number(config.circuitBreakPct),
    minAdPriceDiffPct: config.minAdPriceDiffPct != null ? Number(config.minAdPriceDiffPct) : 0.1,
    pauseUntil: config.pauseUntil?.toISOString() || null,
    lastStartedAt: config.lastStartedAt?.toISOString() || null,
    lastStoppedAt: config.lastStoppedAt?.toISOString() || null,
    exchanges: (Array.isArray(config.exchanges)
      ? config.exchanges
      : ["binance"]) as BotExchange[],
    competePayTypes: config.competePayTypes as string[] | null,
    commissionPct: Number(config.commissionPct) || 0.14,
    safeMarginPct: Number(config.safeMarginPct) || 0,
  };
}

export async function saveBotConfig(
  tenantId: number,
  data: Partial<P2PBotConfigData>
) {
  const update: any = {};
  if (data.strategy !== undefined) update.strategy = data.strategy;
  if (data.top1Diff !== undefined) update.top1Diff = data.top1Diff;
  if (data.spreadPct !== undefined) update.spreadPct = data.spreadPct;
  if (data.priceFloorPct !== undefined)
    update.priceFloorPct = data.priceFloorPct;
  if (data.priceSource !== undefined) update.priceSource = data.priceSource;
  if (data.dailyVolumeCapUsdt !== undefined)
    update.dailyVolumeCapUsdt = data.dailyVolumeCapUsdt;
  if (data.circuitBreakPct !== undefined)
    update.circuitBreakPct = data.circuitBreakPct;
  if (data.exchanges !== undefined)
    update.exchanges = data.exchanges;
  if (data.enabled !== undefined) update.enabled = data.enabled;
  if (data.competePayTypes !== undefined) update.competePayTypes = data.competePayTypes;
  if (data.commissionPct !== undefined) update.commissionPct = data.commissionPct;
  if (data.safeMarginPct !== undefined) update.safeMarginPct = data.safeMarginPct;

  await prisma.p2PBotConfig.upsert({
    where: { tenantId },
    update,
      create: {
        tenantId,
        enabled: data.enabled ?? false,
        strategy: data.strategy ?? "top1",
        top1Diff: data.top1Diff ?? 0.1,
        spreadPct: data.spreadPct ?? 0.5,
        priceFloorPct: data.priceFloorPct ?? 0,
        dailyVolumeCapUsdt: data.dailyVolumeCapUsdt ?? null,
        circuitBreakPct: data.circuitBreakPct ?? 3,
        exchanges: data.exchanges ?? ["binance", "bybit"],
        competePayTypes: (data.competePayTypes ?? null) as any,
        commissionPct: data.commissionPct ?? 0.14,
        safeMarginPct: data.safeMarginPct ?? 0,
      },
  });
}

export async function startBot(tenantId: number) {
  const config = await getBotConfig(tenantId);
  if (!config) {
    await saveBotConfig(tenantId, { enabled: true });
  } else {
    await prisma.p2PBotConfig.update({
      where: { tenantId },
      data: {
        enabled: true,
        pauseUntil: null,
        lastStartedAt: new Date(),
      },
    });
  }
  await logBot(tenantId, "info", null, "Bot iniciado manualmente");
  return { ok: true };
}

export async function stopBot(tenantId: number) {
  await prisma.p2PBotConfig.update({
    where: { tenantId },
    data: { enabled: false, lastStoppedAt: new Date() },
  });
  await logBot(tenantId, "info", null, "Bot detenido manualmente");
  return { ok: true };
}

export async function getBotStatus(
  tenantId: number
): Promise<BotState | null> {
  const config = await getBotConfig(tenantId);
  if (!config) return null;

  const isPaused =
    config.pauseUntil !== null && new Date(config.pauseUntil) > new Date();

  return {
    running: config.enabled && !isPaused,
    tenantId,
    config,
    lastCycleAt: null,
    lastError: null,
  };
}

export async function getExchangeConfig(
  tenantId: number,
  exchange: BotExchange,
  label = "ONZE"
): Promise<P2PBotExchangeConfigData | null> {
  const config = await prisma.p2PBotExchangeConfig.findUnique({
    where: { tenantId_exchange_label: { tenantId, exchange, label } },
  });
  if (!config) return null;
  return {
    id: config.id,
    tenantId: config.tenantId,
    exchange: config.exchange as BotExchange,
    enabled: config.enabled,
    strategy: config.strategy as "top1" | "spread",
    top1Diff: Number(config.top1Diff),
    spreadPct: Number(config.spreadPct),
    priceFloorPct: Number(config.priceFloorPct),
    priceSource: (config as any).priceSource || "capacity",
    dailyVolumeCapUsdt: config.dailyVolumeCapUsdt ? Number(config.dailyVolumeCapUsdt) : null,
    circuitBreakPct: Number(config.circuitBreakPct),
    cycleInterval: Number(config.cycleInterval) || 10,
    minCompetitorCapital: config.minCompetitorCapital ? Number(config.minCompetitorCapital) : null,
    pauseUntil: config.pauseUntil?.toISOString() || null,
    lastStartedAt: config.lastStartedAt?.toISOString() || null,
    lastStoppedAt: config.lastStoppedAt?.toISOString() || null,
    adUpdateCount: config.adUpdateCount,
    competePayTypes: config.competePayTypes as string[] | null,
    commissionPct: Number(config.commissionPct) || 0.14,
    safeMarginPct: Number(config.safeMarginPct) || 0,
    minAdPriceDiffPct: config.minAdPriceDiffPct != null ? Number(config.minAdPriceDiffPct) : 0.1,
    chatBotEnabled: config.chatBotEnabled ?? false,
    chatCookies: config.chatCookies as string | null,
  };
}

export async function saveExchangeConfig(
  tenantId: number,
  exchange: BotExchange,
  data: Partial<P2PBotExchangeConfigData>,
  label = "ONZE"
) {
  const update: any = {};
  if (data.enabled !== undefined) update.enabled = data.enabled;
  if (data.strategy !== undefined) update.strategy = data.strategy;
  if (data.top1Diff !== undefined) update.top1Diff = data.top1Diff;
  if (data.spreadPct !== undefined) update.spreadPct = data.spreadPct;
  if (data.priceFloorPct !== undefined) update.priceFloorPct = data.priceFloorPct;
  if (data.priceSource !== undefined) update.priceSource = data.priceSource;
  if (data.dailyVolumeCapUsdt !== undefined) update.dailyVolumeCapUsdt = data.dailyVolumeCapUsdt;
  if (data.circuitBreakPct !== undefined) update.circuitBreakPct = data.circuitBreakPct;
  if (data.cycleInterval !== undefined) update.cycleInterval = data.cycleInterval;
  if (data.minCompetitorCapital !== undefined) update.minCompetitorCapital = data.minCompetitorCapital;
  if (data.competePayTypes !== undefined) update.competePayTypes = data.competePayTypes;
  if (data.commissionPct !== undefined) update.commissionPct = data.commissionPct;
  if (data.safeMarginPct !== undefined) update.safeMarginPct = data.safeMarginPct;
  if (data.minAdPriceDiffPct !== undefined) update.minAdPriceDiffPct = data.minAdPriceDiffPct;
  if (data.adUpdateCount !== undefined) update.adUpdateCount = data.adUpdateCount;
  if (data.chatBotEnabled !== undefined) update.chatBotEnabled = data.chatBotEnabled;
  if (data.chatCookies !== undefined) update.chatCookies = data.chatCookies;

  await prisma.p2PBotExchangeConfig.upsert({
    where: { tenantId_exchange_label: { tenantId, exchange, label } },
    update,
    create: {
      tenantId,
      label,
      exchange,
      enabled: data.enabled ?? false,
      strategy: data.strategy ?? "top1",
      top1Diff: data.top1Diff ?? 0.1,
      spreadPct: data.spreadPct ?? 0.5,
      priceFloorPct: data.priceFloorPct ?? 0,
      priceSource: data.priceSource ?? "capacity",
      circuitBreakPct: data.circuitBreakPct ?? 3,
      cycleInterval: data.cycleInterval ?? 10,
      minCompetitorCapital: data.minCompetitorCapital ?? null,
      competePayTypes: (data.competePayTypes ?? null) as any,
      commissionPct: data.commissionPct ?? (exchange === "binance" ? 0.14 : 0),
      safeMarginPct: data.safeMarginPct ?? 0,
      minAdPriceDiffPct: data.minAdPriceDiffPct ?? 0.1,
      adUpdateCount: data.adUpdateCount ?? 0,
    },
  });
}

export async function startExchangeBot(tenantId: number, exchange: BotExchange, label = "ONZE") {
  await saveExchangeConfig(tenantId, exchange, {
    enabled: true,
    pauseUntil: null,
    lastStartedAt: new Date().toISOString(),
  }, label);
  await logBot(tenantId, "info", exchange, `Bot ${exchange} iniciado manualmente`, undefined, label);
  return { ok: true };
}

export async function stopExchangeBot(tenantId: number, exchange: BotExchange, label = "ONZE") {
  await prisma.p2PBotExchangeConfig.update({
    where: { tenantId_exchange_label: { tenantId, exchange, label } },
    data: { enabled: false, lastStoppedAt: new Date() },
  });
  await logBot(tenantId, "info", exchange, `Bot ${exchange} detenido manualmente`, undefined, label);
  return { ok: true };
}

export async function getExchangeBotStatus(tenantId: number, exchange: BotExchange) {
  const config = await getExchangeConfig(tenantId, exchange);
  if (!config) return { configured: false, enabled: false, running: false };
  const isPaused = config.pauseUntil !== null && new Date(config.pauseUntil) > new Date();
  return {
    configured: true,
    enabled: config.enabled,
    running: config.enabled && !isPaused,
    config,
  };
}

export async function getBotLogs(
  tenantId: number,
  limit = 50,
  level?: string,
  exchange?: string,
  label?: string
) {
  const where: any = { tenantId };
  if (level) where.level = level;
  if (exchange) where.exchange = exchange;
  if (label) where.label = label;

  const logs = await prisma.p2PBotLog.findMany({
    where,
    orderBy: { createdAt: "desc" },
    take: limit,
  });

  return logs.map((l) => ({
    ...l,
    createdAt: l.createdAt.toISOString(),
  }));
}

export async function getBotOrders(
  tenantId: number,
  limit = 50,
  exchange?: string,
  label?: string
) {
  const where: any = { tenantId };
  if (exchange) where.exchange = exchange;
  if (label) where.label = label;

  const orders = await prisma.p2PBotOrder.findMany({
    where,
    orderBy: { createdAt: "desc" },
    take: limit,
  });

  return orders.map((o) => ({
    ...o,
    amount: Number(o.amount),
    totalPrice: Number(o.totalPrice),
    unitPrice: Number(o.unitPrice),
    commission: o.commission ? Number(o.commission) : null,
    createdAt: o.createdAt.toISOString(),
    executedAt: o.executedAt.toISOString(),
  }));
}

export async function logBot(
  tenantId: number,
  level: string,
  exchange: string | null,
  message: string,
  details?: any,
  label?: string
) {
  try {
    await prisma.p2PBotLog.create({
      data: { tenantId, level, exchange, message, details: details || undefined, label: label || "ONZE" },
    });
  } catch (e: any) {
    console.error("[logBot] Error al escribir log:", e.message);
  }
}

export async function executeBotCycle(tenantId: number, label = "ONZE", force = false) {
  const l = (level: string, exchange: string | null, message: string, details?: any) => logBot(tenantId, level, exchange, message, details, label);
  const config = await getBotConfig(tenantId);
  const isGloballyDisabled = !config || !config.enabled;
  const isPaused =
    !isGloballyDisabled && config.pauseUntil !== null && new Date(config.pauseUntil) > new Date();

  const actions: BotAction[] = [];
  const cycleState: any = {};
  const exchanges = config?.exchanges ?? ["binance", "bybit"];
  let anyEnabled = false;

  for (const exchange of exchanges) {
    try {
      const exchangeConfig = await getExchangeConfig(tenantId, exchange, label);
      const activeConfig = (exchangeConfig || config) as P2PBotExchangeConfigData | P2PBotConfigData;

      // Check if chat should run independently of bot enabled state
      const chatEnabled = exchangeConfig?.chatBotEnabled === true;

      const exPaused =
        !isGloballyDisabled && activeConfig?.pauseUntil !== null &&
        activeConfig?.pauseUntil && new Date(activeConfig.pauseUntil) > new Date();

      const isDisabled = !activeConfig?.enabled || exPaused;
      if (!isDisabled) anyEnabled = true;

      // Pedido explícito del usuario (sep 2026): sincronizar el historial de
      // órdenes es una lectura por API (getOrders), no tiene nada que ver
      // con el manejo de precio -- una venta real tiene que reflejarse en
      // capacitys/ventas SIEMPRE, esté o no prendido el bot de precio. Antes
      // esto vivía solo dentro del ciclo de precio (runBinanceCycle), así
      // que con el bot apagado (ej. mientras se investiga un error, o de
      // noche) ninguna venta se sincronizaba aunque el usuario siguiera
      // operando a mano en la app de Binance. Corre acá, ANTES del corte de
      // "bot deshabilitado" de abajo, con su propio freno de 10s (no hace
      // falta la cadencia de 300ms del precio para esto).
      if (exchange === "binance" && isDisabled && !force) {
        const syncKey = `${tenantId}:${label}`;
        const lastSync = lastOrderSyncOnlyAt.get(syncKey) || 0;
        if (Date.now() - lastSync >= ORDER_SYNC_ONLY_GAP_MS) {
          const creds = await prisma.binanceCredentials.findFirst({ where: { tenantId, isActive: true, label } });
          if (creds) {
            lastOrderSyncOnlyAt.set(syncKey, Date.now());
            const client = new BinanceP2PClient(creds.apiKey, creds.secretKey);
            await syncBinanceOrdersOnly(tenantId, client, label, l);
          }
        }
      }

      if (isDisabled && !chatEnabled && !force) {
        await l( "info", exchange, `Bot ${exchange} deshabilitado en su sesión`);
        if (exchange === "binance") cycleState.binance = await buildBinanceState(getBinanceState(tenantId, label), `${tenantId}:${label}`);
        continue;
      }

      // Freno real entre ciclos completos (ago 2026): el timer del panel
      // pedía este endpoint cada 300ms sin que nada de acá adentro lo
      // frenara de verdad -- cada tick hacía llamadas reales a Binance/Bybit
      // (getMyAds, competidores) sin ningún límite, disparando el uso de CPU
      // en Vercel muy por encima de lo necesario (y probablemente parte de
      // por qué la cuenta chocaba tan seguido con el límite de velocidad no
      // revelado de Binance). MIN_CYCLE_GAP_MS ignora ticks de más dentro de
      // esa ventana y reusa el último estado ya calculado -- "force" (botón
      // de sync manual) siempre lo salta.
      const cycleGateKey = `${tenantId}:${label}:${exchange}`;
      const lastFullCycleAtMs = lastFullCycleAt.get(cycleGateKey) || 0;
      if (!force && Date.now() - lastFullCycleAtMs < MIN_CYCLE_GAP_MS) {
        if (exchange === "binance") cycleState.binance = await buildBinanceState(getBinanceState(tenantId, label), `${tenantId}:${label}`);
        continue;
      }

      // Freno cruzado entre procesos (sep 2026, hecho atómico dic 2026): el
      // freno de arriba (lastFullCycleAt, solo 300ms) vive en memoria del
      // PROCESO -- no protege si hay 2 pestañas del navegador abiertas para
      // la MISMA cuenta, porque cada una corre en una función serverless
      // distinta de Vercel, cada una con su propia memoria. Confirmado en
      // vivo (sep 2026): esto duplicaba trabajo real (llamadas a
      // Binance/OKX, cálculo de precio) sin ninguna ganancia, cuando el
      // usuario y Hector tenían el panel abierto al mismo tiempo.
      //
      // Bug real encontrado en vivo (dic 2026, investigando choques de ciclo
      // en OKX -- rechazos esporádicos 55147/55730 justo después de un
      // update exitoso): el freno original LEÍA lastCycleAt y recién más
      // abajo lo escribía -- dos pedidos casi simultáneos (el timer de
      // precio del panel, cada 1s, y el timer de chat, cada 2s, que con el
      // tiempo se desfasan y a veces caen juntos) podían leer "ya pasó el
      // tiempo" los DOS antes de que ninguno llegara a escribir, y los dos
      // entraban a ciclar el mismo anuncio a la vez -- justo la causa de esos
      // choques. Ahora el chequeo y el aviso son UNA sola operación atómica
      // (`updateMany` condicional, el propio motor de Neon decide quién
      // gana): solo sigue el pedido que la base de datos deja pasar: el
      // resto se salta esta vuelta sin tocar nada, nunca los dos a la vez.
      const CROSS_TAB_CYCLE_GAP_MS = 1200;
      let wonCycleClaim = true;
      if (!force) {
        if (exchangeConfig) {
          const claim = await prisma.p2PBotExchangeConfig
            .updateMany({
              where: {
                tenantId,
                exchange,
                label,
                OR: [{ lastCycleAt: null }, { lastCycleAt: { lt: new Date(Date.now() - CROSS_TAB_CYCLE_GAP_MS) } }],
              },
              data: { lastCycleAt: new Date() },
            })
            .catch(() => ({ count: 1 })); // si falla la consulta, no bloquear el ciclo por esto
          wonCycleClaim = claim.count > 0;
        } else {
          const dbLastCycle = await prisma.p2PBotExchangeConfig
            .findUnique({
              where: { tenantId_exchange_label: { tenantId, exchange, label } },
              select: { lastCycleAt: true },
            })
            .catch(() => null);
          wonCycleClaim = !(
            dbLastCycle?.lastCycleAt && Date.now() - dbLastCycle.lastCycleAt.getTime() < CROSS_TAB_CYCLE_GAP_MS
          );
        }
      }
      if (!wonCycleClaim) {
        if (exchange === "binance") cycleState.binance = await buildBinanceState(getBinanceState(tenantId, label), `${tenantId}:${label}`);
        continue;
      }

      lastFullCycleAt.set(cycleGateKey, Date.now());

      if (exchange === "binance") {
        const creds = await prisma.binanceCredentials.findFirst({
          where: { tenantId, isActive: true, label },
        });
        if (!creds) {
          await l("warn", "binance", "Sin credenciales Binance configuradas");
          cycleState.binance = await buildBinanceState(getBinanceState(tenantId, label), `${tenantId}:${label}`);
          continue;
        }

        const binancePromises: Promise<void>[] = [];

        // Run main cycle if bot is enabled, or if force mode (sync button)
        if (!isDisabled || force) {
          binancePromises.push((async () => {
            try {
              const result = await runBinanceCycle(tenantId, activeConfig, creds.apiKey, creds.secretKey, label);
              cycleState.binance = await buildBinanceState(getBinanceState(tenantId, label), `${tenantId}:${label}`);
              if (result.actions.length > 0) {
                actions.push(...result.actions);
                await l( "info", "binance", `${result.actions.length} acción(es) ejecutada(s)`, { actions: result.actions });
              }
            } catch (e: any) {
              cycleState.binance = await buildBinanceState(getBinanceState(tenantId, label), `${tenantId}:${label}`);
              await l( "error", "binance", `Error en ciclo Binance: ${e.message}`);
            }
          })());
        }

        // Run chat processing if enabled (even when main bot is disabled)
        if (chatEnabled) {
          binancePromises.push((async () => {
            await l( "info", "binance", "Iniciando processChats...");
            const client = new BinanceP2PClient(creds.apiKey, creds.secretKey);
            try {
              // Anuncios reales de ESTA cuenta (ONZE o ZINPLE) para que el chat
              // sepa a qué anuncio pertenece cada orden (advNo) y use su
              // paymentPeriod real, no el default de 15 min.
              let chatActiveAds: any[] = [];
              try {
                chatActiveAds = await fetchMyBinanceAds(client);
              } catch (e: any) {
                await l( "warn", "binance", `Chat: error al leer anuncios para matchear orden: ${e.message}`);
              }
              await processChats(tenantId, "binance", async () => ({ client }), chatActiveAds, label);
            } catch (e: any) {
              await l( "warn", "binance", `Chat process: ${e.message}`);
            }
            // Chat automático de ventas en VES (dic 2026) -- función propia,
            // separada por completo de processChats/chat-agent.ts (pedido
            // explícito del usuario: no tocar nada del chat de CLP). Solo
            // hace algo para la cuenta ONZE (VES es ONZE-only por ahora, ver
            // AGENTS.md) -- para ZINPLE retorna sin hacer nada.
            try {
              await processVesKycAutoSend(tenantId, client, label);
            } catch (e: any) {
              await l( "warn", "binance", `Chat VES: ${e.message}`);
            }
            try {
              await processVesPaymentAck(tenantId, client, label);
            } catch (e: any) {
              await l( "warn", "binance", `Chat VES (pago): ${e.message}`);
            }
            try {
              await processVesClosingMessage(tenantId, client, label);
            } catch (e: any) {
              await l( "warn", "binance", `Chat VES (cierre): ${e.message}`);
            }
            try {
              await processVesBuyClosingMessage(tenantId, client, label);
            } catch (e: any) {
              await l( "warn", "binance", `Chat VES (cierre Compra): ${e.message}`);
            }
          })());
        }

        if (binancePromises.length > 0) await Promise.all(binancePromises);
        if (cycleState.binance === undefined) cycleState.binance = await buildBinanceState(getBinanceState(tenantId, label), `${tenantId}:${label}`);
      } else if (exchange === "bybit") {
        // Pedido explícito del usuario (dic 2026): "todos los exchange se
        // van a usar pero con distintas cuentas... lo que entre por bybit
        // que sea por zinple no se puede reflejar en onze y viceversa".
        // Antes esto forzaba "ONZE" sin importar bajo qué label corriera
        // este ciclo -- funcionaba por coincidencia mientras solo existían
        // credenciales de Bybit bajo ONZE, pero habría mezclado cuentas en
        // cuanto ZINPLE tuviera las suyas propias. Ahora usa el mismo label
        // con el que se llamó a executeBotCycle, igual que ya hace Binance.
        const bybitLabel = label;
        const creds = await prisma.bybitCredentials.findFirst({
          where: { tenantId, isActive: true, label: bybitLabel },
        });
        if (!creds) {
          await l("warn", "bybit", "Sin credenciales Bybit configuradas");
          continue;
        }

        const bybitPromises: Promise<void>[] = [];

        // Run main cycle if bot is enabled
        if (!isDisabled) {
          bybitPromises.push((async () => {
            try {
              const result = await runBybitCycle(tenantId, activeConfig, creds.apiKey, creds.secretKey, bybitLabel);
              if (result.actions.length > 0) {
                actions.push(...result.actions);
                await l( "info", "bybit", `${result.actions.length} acción(es) ejecutada(s)`, { actions: result.actions });
              }
            } catch (e: any) {
              await l( "error", "bybit", e.message || "Error en ciclo Bybit");
            }
          })());
        }

        // Run chat processing if enabled (even when main bot is disabled)
        if (chatEnabled) {
          bybitPromises.push((async () => {
            try {
              const client = new BybitP2PClient(creds.apiKey, creds.secretKey);
              await processChats(tenantId, "bybit", async () => ({ client }), [], bybitLabel);
            } catch (e: any) {
              await l( "warn", "bybit", `Chat process: ${e.message}`);
            }
          })());
        }

        if (bybitPromises.length > 0) await Promise.all(bybitPromises);
      } else if (exchange === "okx") {
        // OKX SÍ separa ONZE/ZINPLE (credenciales por label, igual que
        // Binance/Bybit) -- usa el mismo label con el que se llamó a
        // executeBotCycle.
        const okxLabel = label;
        const creds = await prisma.okxCredentials.findFirst({
          where: { tenantId, isActive: true, label: okxLabel },
        });
        if (!creds || !creds.passphrase) {
          await l("warn", "okx", "Sin credenciales OKX configuradas (falta Passphrase)");
          continue;
        }
        // TS no deja que el narrowing de creds.passphrase (ya validado
        // arriba) sobreviva dentro de los closures async de abajo -- se
        // saca a una constante aparte, ya segura como string.
        const okxPassphrase: string = creds.passphrase;

        const okxPromises: Promise<void>[] = [];

        // Motor de precio real (dic 2026) -- ver runOkxCycle.
        if (!isDisabled) {
          okxPromises.push((async () => {
            try {
              const result = await runOkxCycle(tenantId, activeConfig, creds.apiKey, creds.secretKey, okxPassphrase, okxLabel);
              if (result.actions.length > 0) {
                actions.push(...result.actions);
                await l( "info", "okx", `${result.actions.length} acción(es) ejecutada(s)`, { actions: result.actions });
              }
            } catch (e: any) {
              await l( "error", "okx", e.message || "Error en ciclo OKX");
            }
          })());
        }

        // Chat automático OKX (dic 2026) -- mismo mecanismo que Bybit
        // (processChats en chat-agent.ts), OKX comparte la misma rama de
        // exchange (ver normalizeOrder/fetchMessages/sendAndTrack ahí,
        // extendidos con "okx" junto con "binance"/"bybit"). No hace falta
        // pasar activeAds (igual que Bybit) -- el bot de precios de OKX
        // actualiza el advNo directo en las órdenes, no por adId/paymentPeriod
        // como Binance.
        if (chatEnabled) {
          okxPromises.push((async () => {
            try {
              const client = new OkxP2PClient(creds.apiKey, creds.secretKey, okxPassphrase);
              await processChats(tenantId, "okx", async () => ({ client }), [], okxLabel);
            } catch (e: any) {
              await l( "warn", "okx", `Chat process: ${e.message}`);
            }
          })());
        }

        if (okxPromises.length > 0) await Promise.all(okxPromises);
      }
    } catch (e: any) {
      await l( "error", exchange, e.message || "Error en ciclo");
    }
  }

  return { ok: true, actions, state: cycleState, running: anyEnabled };
}

export function normalizeBinanceAd(ad: any): any {
  const adv = ad.adv ?? ad;
  const advertiser = ad.advertiser ?? {};
  const rawTradeType = adv.tradeType;
  const side = rawTradeType === "SELL" ? 1
    : rawTradeType === "BUY" ? 0
    : rawTradeType === 1 ? 1
    : rawTradeType === 0 ? 0
    : (adv.side ?? 1);
  const rawStatus = adv.status ?? adv.advStatus ?? adv.adStatus;
  const status = rawStatus === "ONLINE" || rawStatus === 1 || rawStatus === 10 || rawStatus === "online" ? "online" : "offline";
  return {
    id: adv.advNo ?? adv.adNo ?? adv.id ?? "",
    tokenId: adv.asset ?? "USDT",
    currencyId: adv.fiatUnit ?? adv.fiat ?? "CLP",
    side,
    price: Number(adv.price) || 0,
    lastQuantity: Number(adv.surplusAmount ?? adv.tradableQuantity ?? adv.lastQuantity ?? adv.quantity ?? 0),
    quantity: Number(adv.surplusAmount ?? adv.tradableQuantity ?? adv.lastQuantity ?? adv.quantity ?? 0),
    minAmount: Number(adv.minSingleTransAmount ?? adv.minAmount ?? 0),
    maxAmount: Number(adv.maxSingleTransAmount ?? adv.maxAmount ?? 0),
    paymentMethods: (adv.tradeMethods ?? adv.paymentMethods ?? []).map((pm: any) => pm.tradeMethodName ?? pm.paymentMethodName ?? pm.name ?? String(pm)),
    payments: (adv.tradeMethods ?? adv.paymentMethods ?? []).map((pm: any) =>
      pm.paymentMethodId ?? pm.identifier ?? pm.payType ?? String(pm)
    ),
    paymentPeriod: Number(adv.payTimeLimit ?? adv.paymentPeriod ?? adv.payTime ?? 15),
    status,
    priceType: adv.priceType === "FIXED" ? "0" : adv.priceType === "DYNAMIC" ? "1" : String(adv.priceType ?? "0"),
    orderCount: Number(advertiser.monthOrderCount ?? adv.orderCount ?? 0),
    completionRate: Number(advertiser.monthFinishRate ?? adv.completionRate ?? adv.completedOrderRate ?? 0),
    nickName: advertiser.nickName ?? adv.nickName ?? "",
    userType: advertiser.userType ?? "",
    monthOrderCount: Number(advertiser.monthOrderCount ?? adv.monthOrderCount ?? 0),
    monthExecuteRate: Number(advertiser.monthFinishRate ?? adv.monthExecuteRate ?? 0),
    recentOrderCount: Number(adv.recentOrderCount ?? 0),
    recentExecuteRate: Number(adv.recentExecuteRate ?? 0),
    remark: adv.remark ?? "",
    premium: adv.premium ?? "0",
    itemType: adv.itemType ?? "ORIGIN",
    tradingPreferenceSet: adv.tradingPreferenceSet ?? {},
  };
}

// Pedido explícito del usuario (oct 2026): un capacity puede quedarse
// "active" un ratico después de que el motor de Capacity ya lo vio en $0 de
// saldo (candado ocupado, o la vuelta todavía no corrió) -- mientras tanto,
// el precio del bot no debe seguir usando SU buyPrice. `livePendingClp` es
// la última foto que ese motor dejó (ver processTenantCapacityEngineLocked
// en p2p-capacity-engine.ts); si ya está en $0 o menos, se salta al próximo
// capacity activo aunque el status en Neon todavía no se haya volteado a
// "finished". Si nunca corrió el motor para este capacity (livePendingClp
// null, ej. recién creado), se usa igual -- mismo comportamiento de siempre.
async function getActiveCapacity(prisma: any, tenantId: number, fiat: string = "CLP") {
  const candidates = await prisma.p2PCapacity.findMany({
    where: { tenantId, fiat, status: "active", finishedAt: null },
    orderBy: { createdAt: "asc" },
    take: 5,
  });
  for (const cap of candidates) {
    const exhausted = cap.livePendingClp != null && Number(cap.livePendingClp) <= 1;
    if (!exhausted) return cap;
  }
  return candidates[0] ?? null;
}

async function fetchMyBinanceAds(client: BinanceP2PClient): Promise<any[]> {
  const myAdsRes = await client.getMyAds(1, 50);
  let raw: any[] = [];
  if (Array.isArray(myAdsRes?.data)) raw = myAdsRes.data;
  else if (myAdsRes?.data?.items && Array.isArray(myAdsRes.data.items)) raw = myAdsRes.data.items;
  else if (myAdsRes?.data?.list && Array.isArray(myAdsRes.data.list)) raw = myAdsRes.data.list;
  else if (myAdsRes?.data?.records && Array.isArray(myAdsRes.data.records)) raw = myAdsRes.data.records;
  else if (myAdsRes?.data?.result && Array.isArray(myAdsRes.data.result)) raw = myAdsRes.data.result;
  else if (myAdsRes?.result && Array.isArray(myAdsRes.result)) raw = myAdsRes.result;
  else if (myAdsRes?.list && Array.isArray(myAdsRes.list)) raw = myAdsRes.list;
  return raw.map(normalizeBinanceAd);
}

function chileDayKeyEngine(d: Date): string {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: "America/Santiago",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).formatToParts(d);
  const y = parts.find((p) => p.type === "year")?.value || "";
  const m = parts.find((p) => p.type === "month")?.value || "";
  const day = parts.find((p) => p.type === "day")?.value || "";
  return y && m && day ? `${y}-${m}-${day}` : "";
}

// Soporte Venezuela (dic 2026), pedido explícito del usuario: a diferencia de
// CLP (donde un capacity SIEMPRE se crea a mano, cuando se compra un lote a
// un proveedor), en VES cada venta completada en Binance genera SU PROPIO
// capacity nuevo automáticamente -- "activo", con el mismo precio al que se
// vendió (buyPrice) y la cantidad neta de USDT (ya restando la comisión de
// Binance) como tamaño. Así el bot siempre tiene un capacity activo del cual
// leer su precio de competencia para Venezuela, sin que el usuario tenga que
// entrar nada a mano cada vez (aunque la opción de crear uno a mano sigue
// disponible igual que en CLP, vía el botón "+ Agregar capacity").
//
// id determinístico (cap_ves_auto_<orderNumber>) para que llamar esto 2
// veces por la misma orden (ej. una carrera entre 2 syncs casi simultáneos)
// nunca duplique el capacity -- upsert es un no-op si ya existe.
async function createVesAutoCapacity(tenantId: number, orderId: string, order: {
  amount: number;
  commission: number;
  unitPrice: number;
  executedAt: Date;
  totalPrice: number;
}) {
  // Pedido explícito del usuario (dic 2026, plata real -- confirmado contra
  // su banco real): la comisión de Binance al VENDER se cobra en USDT, NUNCA
  // le quita VES al monto que de verdad entra al banco. Antes acá se restaba
  // la comisión del USDT (netUsdt) y ESE usdt neto se usaba para calcular el
  // tamaño en VES del capacity (capacityClp = netUsdt * buyPrice) -- eso
  // inflaba el "gasto" en VES por una comisión que en realidad nunca salió
  // de VES, dejando el "Saldo de cuenta" (vendido - comprado) más bajo que
  // el saldo real del banco. Ahora el capacity usa el monto COMPLETO (bruto)
  // tanto en VES (order.totalPrice, lo que el comprador pagó de verdad) como
  // en USDT (order.amount) -- la comisión sigue intacta y disponible en
  // P2PBotOrder.commission (en USDT) para cualquier cálculo de ganancia que
  // la necesite, solo deja de restarse del tamaño del capacity.
  const grossUsdt = order.amount;
  const buyPrice = order.unitPrice;
  if (grossUsdt <= 0 || buyPrice <= 0) return;
  const capacityClp = order.totalPrice > 0 ? order.totalPrice : grossUsdt * buyPrice;
  const id = `cap_ves_auto_${orderId}`;
  const date = chileDayKeyEngine(order.executedAt) || chileDayKeyEngine(new Date());
  const data = {
    tenantId,
    fiat: "VES",
    provider: "Auto (venta Binance)",
    capacityClp,
    buyPrice,
    usdtAmount: grossUsdt,
    date,
    status: "active",
  };
  await prisma.p2PCapacity.upsert({ where: { id }, create: { id, ...data }, update: data });
}

// Sincroniza el historial de órdenes de Binance a P2PBotOrder -- pedido
// explícito del usuario (sep 2026): esto es una lectura por API (getOrders),
// no tiene nada que ver con manejo de precio, así que las ventas reales
// tienen que reflejarse en capacitys/ventas SIEMPRE, este o no encendido el
// bot de precio. Antes vivía como el paso "5. Sync orders" DENTRO de
// runBinanceCycle, que solo corre si el bot está enabled -- con el bot
// apagado (ej. mientras se investiga un error, o simplemente de noche),
// ninguna venta real se sincronizaba aunque el usuario siguiera operando a
// mano en la app de Binance. Ver el llamado independiente en executeBotCycle,
// antes del chequeo de "bot deshabilitado".
async function syncBinanceOrdersOnly(
  tenantId: number,
  client: BinanceP2PClient,
  label: string,
  log: (level: string, exchange: string | null, message: string, details?: any) => Promise<void>
) {
  // Pedido explícito del usuario (oct 2026): un capacity que se completa al
  // 100% con una venta REAL no puede quedar "Activo" esperando hasta 30 min
  // al próximo cron del motor de capacity -- se dispara en caliente apenas
  // una orden SELL/CLP pasa a COMPLETED acá (nueva o recién completada), una
  // sola vez por corrida de sync, nunca por cada orden individual ni en cada
  // llamada sin cambios reales (evita pagar el cálculo completo de FIFO en
  // cada ciclo de precio, que corre cada pocos segundos).
  let shouldTriggerCapacityEngine = false;
  try {
    const ordersRes = await client.getOrders({ page: 1, rows: 30 });
    let buyOrders: any[] = [];
    // Soporte Venezuela (dic 2026), pedido explícito del usuario ("solo VES,
    // no tocar nada de CLP"): este fetch SIEMPRE pidió únicamente ventas --
    // cualquier orden de COMPRA (ej. el anuncio BUY de ONZE recomprando USDT
    // con los VES recibidos) nunca se guardaba en P2PBotOrder. Se agrega acá,
    // SOLO para label="ONZE" (ZINPLE sigue exactamente igual, sin tocarlo).
    // Bug real confirmado en vivo (dic 2026): al pedir ambas con Promise.all,
    // un error -9000/-1000 del lado de COMPRAS (de los que ya se ignoran a
    // propósito, ver abajo) tiraba abajo TODA la promesa combinada -- las
    // ventas (que sí venían funcionando bien) dejaban de guardarse también,
    // silenciosamente, cada vez que pasaba esto. Ahora van en su propio
    // try/catch, totalmente independiente: si falla compras, ventas sigue
    // guardándose igual que siempre.
    if (label === "ONZE") {
      try {
        const buyRes = await client.getOrders({ page: 1, rows: 30, tradeType: "BUY" });
        buyOrders = buyRes?.data ?? [];
      } catch (e: any) {
        if (!e.message?.includes("-9000") && !e.message?.includes("-1000")) {
          await log("warn", "binance", `Error órdenes de compra: ${e.message}`);
        }
      }
    }
    const binanceOrders = [...(ordersRes?.data ?? []), ...buyOrders];
    for (const o of binanceOrders) {
      const orderId = o.orderNumber ?? o.orderNo ?? o.id;
      const newStatus = String(o.orderStatus ?? o.status ?? "unknown");
      const commissionUsdt = Number(o.commission ?? 0);
      const orderFiat = String(o.fiat || "CLP").toUpperCase();
      // Generalizado (dic 2026, soporte Venezuela): antes solo disparaba el
      // motor de Capacity para ventas CLP -- el motor ya recorre CLP y VES
      // (ver p2p-capacity-engine.ts), pero nunca se activaba para VES porque
      // este chequeo lo excluía a propósito. Ahora dispara para CUALQUIER
      // venta recién completada, sin importar la moneda.
      const isSellCompleted = newStatus === "COMPLETED" && o.tradeType === "SELL";
      const amountUsdt = Number(o.amount ?? o.totalQuantity ?? 0);
      const unitPrice = Number(o.unitPrice ?? o.price ?? 0);
      const executedAt = o.createTime ? new Date(o.createTime) : new Date();
      const existing = await prisma.p2PBotOrder.findFirst({
        where: { tenantId, orderNumber: orderId, exchange: "binance" },
      });
      // Soporte Venezuela (dic 2026), pedido explícito del usuario: cada
      // venta VES recién completada genera su propio capacity nuevo (ver
      // createVesAutoCapacity más arriba) y se marca selfFundedCapacity=true
      // para que el motor de Capacity no la vuelva a repartir como si fuera
      // plata disponible para cerrar OTRO capacity -- ya "se gastó" sola
      // creando el suyo. Nunca se activa para CLP (orderFiat !== "VES").
      //
      // Bug real confirmado en vivo (dic 2026): la cuenta ZINPLE tiene
      // ventas reales PROPIAS en VES en Binance (ajenas a este negocio) --
      // sin este chequeo de label, una de esas al completarse crearía un
      // capacity VES atribuido a la operación de Venezuela, que el usuario
      // explícitamente dijo que debe leer SOLO de la sesión ONZE ("la sesión
      // ZINPLE no conecta con nada que tenga que ver con Vzla").
      const becameCompletedNow = isSellCompleted && orderFiat === "VES" && label === "ONZE" && existing?.status !== "COMPLETED";
      if (existing) {
        const needsUpdate = existing.status !== newStatus || existing.label !== label || (existing.commission == null && commissionUsdt > 0);
        if (needsUpdate) {
          await prisma.p2PBotOrder.update({
            where: { id: existing.id },
            data: {
              status: newStatus,
              label,
              ...(existing.commission == null && commissionUsdt > 0 ? { commission: commissionUsdt } : {}),
              ...(becameCompletedNow ? { selfFundedCapacity: true } : {}),
            },
          });
          if (isSellCompleted && existing.status !== "COMPLETED") shouldTriggerCapacityEngine = true;
        }
      } else {
        await prisma.p2PBotOrder.create({
          data: {
            tenantId, label, exchange: "binance", orderNumber: orderId,
            tradeType: o.tradeType === "SELL" ? "SELL" : "BUY",
            asset: o.asset || "USDT", fiat: orderFiat,
            amount: amountUsdt,
            totalPrice: Number(o.totalPrice ?? o.totalAmount ?? 0),
            unitPrice,
            commission: commissionUsdt,
            status: newStatus,
            counterparty: o.counterPartNickName ?? o.counterpartyNickName ?? o.publisherName ?? "",
            executedAt,
            ...(becameCompletedNow ? { selfFundedCapacity: true } : {}),
          },
        });
        if (isSellCompleted) shouldTriggerCapacityEngine = true;
      }
      if (becameCompletedNow) {
        try {
          await createVesAutoCapacity(tenantId, orderId, { amount: amountUsdt, commission: commissionUsdt, unitPrice, executedAt, totalPrice: Number(o.totalPrice ?? o.totalAmount ?? 0) });
        } catch (e: any) {
          await log("warn", "binance", `Orden ${orderId}: no se pudo crear el capacity automático de VES (${e.message})`);
        }
      }
    }
  } catch (e: any) {
    if (!e.message?.includes("-9000") && !e.message?.includes("-1000")) {
      await log( "warn", "binance", `Error órdenes: ${e.message}`);
    }
  }
  if (shouldTriggerCapacityEngine) {
    await triggerCapacityEngineNow(tenantId);
  }
}

async function runBinanceCycle(
  tenantId: number,
  config: P2PBotConfigData | P2PBotExchangeConfigData,
  apiKey: string,
  secretKey: string,
  label = "ONZE"
): Promise<{ actions: BotAction[] }> {
  const actions: BotAction[] = [];
  const client = new BinanceP2PClient(apiKey, secretKey);
  const bs = getBinanceState(tenantId, label);
  const rateLimitKey = `${tenantId}:${label}`;
  const log = (level: string, exchange: string | null, message: string, details?: any): Promise<void> =>
    logBot(tenantId, level, exchange, message, details, label);

  try {
    // 1. Get our current ads from Binance
    let myAds: any[] = [];
    try {
      myAds = await fetchMyBinanceAds(client);
      bs.cachedMyAds = myAds;
      if (myAds.length === 0) {
        await log( "debug", "binance", `Respuesta getMyAds vacía`);
      }
    } catch (e: any) {
      await log( "error", "binance", `Error getMyAds: ${e.message}`);
      return { actions };
    }

    // 2. Get managed ads from DB
    let managedAds: any[] = [];
    try {
      managedAds = await prisma.p2PBotAd.findMany({
        where: { tenantId, exchange: "binance", botEnabled: true, label },
      });
      managedAds = managedAds.filter(ma => ma.adId);
      if (managedAds.length === 0) {
        await log( "info", "binance", "Sin anuncios con bot activado");
        return { actions };
      }
    } catch (e: any) {
      await log( "warn", "binance", `Error al leer anuncios: ${e.message}`);
      return { actions };
    }

    // ── Quantity sync: en cada ciclo, compara el saldo real de la wallet contra
    //    la cantidad publicada de cada anuncio gestionado. Si difieren, replica
    //    el botón "TODO" (updateAdQuantity, que ya aplica la fórmula correcta
    //    de initAmount confirmada por soporte de Binance) con el SALDO COMPLETO,
    //    no repartido ni escalonado — así lo confirmó soporte de Binance y así
    //    quedó funcionando (jul 2026). Si falla por 187049 (límite de velocidad
    //    de la cuenta no revelado por Binance), ese anuncio entra en cooldown
    //    para no martillar el mismo salto cada ciclo — solo como red de
    //    seguridad, no cambia el tamaño del salto en sí. Aplica a AMBAS
    //    direcciones: se confirmó que también las bajadas pueden chocar con
    //    187049 (no solo las subidas, como se asumía al principio).
    const QTY_SYNC_COOLDOWN_MS = 5 * 60 * 1000; // tras un 187049, esperar 5 min antes de reintentar ese anuncio
    try {
      if (managedAds.length < 2) {
        await log( "info", "binance", `Sync skip: solo ${managedAds.length} anuncio(s) gestionado(s)`);
      } else {
        let balance = 0;
        try {
          const balanceRes = await client.getBalance("USDT");
          balance = Number(balanceRes?.balance ?? 0);
        } catch (eBal: any) {
          await log( "warn", "binance", `Error leyendo balance USDT para sync de cantidad: ${eBal.message}`);
        }
        let anyNeeded = false;
        let syncedAny = false;
        for (const ma of managedAds) {
          if (!ma.adId) continue;
          // Pedido explícito del usuario (dic 2026): este sync existe para
          // que un anuncio de VENTA siempre pueda ofrecer el saldo REAL
          // disponible (no puede vender USDT que no tiene) -- pero para un
          // anuncio de COMPRA (hoy solo existe en VES) esta misma lógica no
          // tiene sentido: la "Cantidad a comprar (USDT)" que el usuario
          // configura a mano debe ir BAJANDO SOLA a medida que entran
          // órdenes (igual que se ve en vivo en la app de Binance), nunca
          // volver a subir sola al número configurado. El push de esa
          // cantidad a Binance pasa UNA SOLA VEZ, al guardar el campo en el
          // panel (ver PUT /api/p2p/bot/ads) -- nunca en este ciclo
          // periódico, que de otro modo pelearía cada pocos segundos contra
          // la baja natural de Binance y la cantidad jamás bajaría de
          // verdad.
          if (String(ma.tradeType || "SELL").toUpperCase() === "BUY") continue;
          if (balance <= 0) continue;
          // dic 2026, pedido explícito del usuario: "Cantidad a vender
          // (USDT)" con botón Max en el panel -- botón Max = vacío (este
          // campo queda null, comportamiento de siempre: repone al 100%
          // del saldo real); un número propio queda como TECHO FIJO que
          // este mismo sync mantiene solo (nunca más del saldo real
          // disponible, por si el techo configurado quedó más alto que la
          // plata que hay de verdad).
          const manualTarget = ma.botQtyManualTarget != null ? Number(ma.botQtyManualTarget) : null;
          const targetQty = manualTarget != null ? Math.min(manualTarget, balance) : balance;
          const adInAds = myAds.find((a: any) => a?.id === ma.adId);
          const currQty = Number(adInAds?.lastQuantity ?? adInAds?.quantity ?? 0);
          const needed = targetQty - currQty;
          if (Math.abs(needed) <= 0.5) continue;
          anyNeeded = true;
          const as = getAdState(bs, ma.adId);
          if (as.qtySyncCooldownUntil > Date.now()) {
            const remainingS = Math.round((as.qtySyncCooldownUntil - Date.now()) / 1000);
            await log( "info", "binance", `Ad ${ma.adId}: sync de cantidad en cooldown (${remainingS}s más) tras 187049 — saltando`);
            continue;
          }
          // Autolímite propio (36/min real de Binance por cuenta, confirmado
          // por soporte jul 2026) — el sync de cantidad es prioritario (no es
          // una "persecución" de precio hacia abajo), así que solo se frena si
          // de verdad no queda ningún cupo.
          if (!(await canCallPriority(rateLimitKey))) {
            const u0 = await getUsage(rateLimitKey);
            await log( "info", "binance", `Ad ${ma.adId}: sync de cantidad esperando cupo (autolímite ${u0.used}/${u0.cap} por minuto) — saltando este ciclo`);
            continue;
          }
          // 5s de separación entre intentos de sync de cantidad de distintos
          // anuncios en el mismo ciclo (igual que ya existe para precio) —
          // evita mandar varias llamadas de escritura a Binance en ráfaga
          // cuando el saldo cambia de golpe (ej. una orden grande), que es
          // justo el patrón que más choca con el límite de velocidad de
          // cuenta no revelado por Binance (confirmado en vivo: fallo de
          // cantidad y fallo de precio del otro anuncio a 5s de distancia).
          if (syncedAny) {
            await new Promise(r => setTimeout(r, 5000));
          }
          try {
            await recordCall(rateLimitKey);
            await client.updateAdQuantity(ma.adId, targetQty);
            as.qtySyncCooldownUntil = 0;
            await log( "info", "binance", `Ad ${ma.adId}: quantity sync → surplusAmount=${targetQty} (${manualTarget != null ? `techo manual ${manualTarget}` : "wallet balance"}, antes ${currQty})`);
          } catch (e2: any) {
            if (String(e2.message).includes("187049")) {
              as.qtySyncCooldownUntil = Date.now() + QTY_SYNC_COOLDOWN_MS;
            }
            await log( "warn", "binance", `Sync fallo ad ${ma.adId}: ${e2.message}`);
          }
          syncedAny = true;
        }
        if (!anyNeeded) {
          await log( "info", "binance", `Quantity sync: sin cambios necesarios`);
        }
      }
    } catch (e: any) {
      await log( "warn", "binance", `Error sync cantidad: ${e.message}`);
    }

    // Exchange config fallback values
    const exchangeTop1Diff = Number(config.top1Diff) || 0.1;
    const exchangeCommissionPct = Number((config as any).commissionPct) || 0.14;
    const exchangeSafeMarginPct = Number((config as any).safeMarginPct) || 0;
    const exchangeMinCapital = Number((config as any).minCompetitorCapital) || 0;
    const exchangeCompetePayTypes = (config as any).competePayTypes as string[] | null | undefined;
    const exchangeCircuitBreakPct = Number((config as any).circuitBreakPct) || 3;
    const exchangeDailyVolumeCapUsdt = (config as any).dailyVolumeCapUsdt ? Number((config as any).dailyVolumeCapUsdt) : null;
    // Binance exige (confirmado por soporte, jul 2026): "Para los anuncios
    // publicados con un precio fijo, la diferencia de precio entre anuncios en
    // la misma direccion debe ser ≥ 0.1%." Si dos anuncios propios (mismo lado)
    // quedan mas cerca que esto, Binance restringe la cuenta para cambiar
    // precios — por eso nunca se deja en 0 salvo que el usuario lo pida.
    const exchangeMinAdPriceDiffPct = (config as any).minAdPriceDiffPct != null ? Number((config as any).minAdPriceDiffPct) : 0.1;
    const exchangePriceSource = (config as any).priceSource || "capacity";
    const exchangePriceFloorPct = (config as any).priceFloorPct ? Number((config as any).priceFloorPct) : 0;

    // 3. Refresh competitors cache if stale
    //
    // Pedido explícito del usuario (dic 2026, soporte VES): antes esto
    // SIEMPRE pedía competidores en fiat:"CLP" sin importar la moneda real
    // de los anuncios gestionados -- un anuncio VES habría terminado
    // comparándose contra precios de CLP (números sin relación, riesgo real
    // de fijar un precio sin sentido con dinero real). Ahora se pide un
    // fetch por cada moneda que de verdad tenga al menos un anuncio de venta
    // gestionado este ciclo -- en el caso normal (solo CLP) esto es
    // exactamente 1 fetch, igual que antes.
    const now = Date.now();
    const neededSellFiats = new Set(
      managedAds
        .filter((ma: any) => (ma.tradeType || "SELL") === "SELL")
        .map((ma: any) => String(ma.fiat || "CLP").toUpperCase())
    );
    for (const fiat of neededSellFiats) {
      const cc = getCompetitorCache(bs, fiat);
      if (now - cc.lastFetch > 300 && !cc.isFetching) {
        cc.isFetching = true;
        try {
          // Binance limita este endpoint a 20 filas por página (rechaza más), así
          // que se piden 2 páginas para no perder competidores que queden justo
          // en el borde de la primera — mismo fix aplicado antes al modo
          // "igualar métodos de pago", ahora también acá para el modo general.
          let allRaw: any[] = [];
          const [page1, page2] = await Promise.all([
            client.getOnlineAds({ asset: "USDT", fiat, tradeType: "BUY", rows: 20, page: 1, payTypes: [] }),
            client.getOnlineAds({ asset: "USDT", fiat, tradeType: "BUY", rows: 20, page: 2, payTypes: [] }),
          ]);
          allRaw = [...(page1?.data ?? []), ...(page2?.data ?? [])];
          await log( "debug", "binance", `Fetch (${fiat}): ${allRaw.length} competidores`);
          if (allRaw.length > 0 || cc.cached.length === 0) {
            cc.cached = allRaw.map(normalizeBinanceAd);
          } else {
            await log( "warn", "binance", `API (${fiat}) devolvió 0 competidores, preservando cache anterior (${cc.cached.length} items)`);
          }
          cc.lastFetch = Date.now();
          cc.lastCount = cc.cached.length;
        } catch (e: any) {
          await log( "warn", "binance", `Fetch competidores (${fiat}): ${e.message}`);
        } finally {
          cc.isFetching = false;
        }
      }
    }

    // Our sell ads
    //
    // Pedido explícito del usuario (dic 2026, soporte VES): este filtro
    // exigía currencyId==="CLP", así que un anuncio de venta en otra moneda
    // (VES) nunca entraba acá -- el loop principal por anuncio lo trataba
    // como "no encontrado (se saltó)" cada ciclo. Ahora que la búsqueda de
    // competidores de más abajo usa la moneda real de cada anuncio (cache
    // por fiat, ver competitorCacheByFiat), ya no hace falta filtrar por
    // moneda acá: cada anuncio gestionado se busca por su propio adId real
    // más abajo, así que esto solo necesita identificar "mis anuncios de
    // venta de USDT", en cualquier moneda.
    const ourSellAds = myAds.filter(
      (a: any) => a.side === 1 && a.tokenId === "USDT"
    );

    // ── Chequeo de límites duplicados entre anuncios propios ──
    // Binance cierra anuncios si el "límite de orden" (mínimo-máximo) de dos
    // anuncios propios en la misma dirección coincide EXACTO, sin importar
    // que el precio sea distinto (confirmado contra la documentación oficial
    // de Merchant Guidelines, jul 2026: "If the price, total order amount,
    // or order limit of the second ad is the same as the first ad, your ads
    // will be closed"). Pedido explícito del usuario: si esto pasa (ej. tras
    // editar un anuncio a mano en la app y olvidar cambiar el límite), el
    // bot se desactiva a sí mismo en esos anuncios puntuales -- no todo el
    // bot -- y avisa bien fuerte en los logs. La reactivación es siempre
    // manual desde el panel, nunca automática.
    {
      const duplicateLimitAdIds = new Set<number>();
      const duplicateLimitBinanceAdIds = new Set<string>();
      for (let i = 0; i < managedAds.length; i++) {
        for (let j = i + 1; j < managedAds.length; j++) {
          const adA = managedAds[i];
          const adB = managedAds[j];
          // Bug real confirmado en vivo (jul 2026): una fila duplicada en
          // P2PBotAd (misma adId real, dos filas distintas por un problema de
          // registro -- ver comentario en app/api/p2p/bot/ads/route.ts) hacía
          // que este chequeo comparara un anuncio CONSIGO MISMO ("mismo
          // límite" siempre va a dar true si es literalmente el mismo
          // anuncio) y lo desactivara sin ningún motivo real. Si las dos filas
          // apuntan al mismo anuncio real, no hay ningún riesgo de duplicado
          // que reportar -- se salta.
          if (String(adA.adId) === String(adB.adId)) continue;
          const sellA = ourSellAds.find((a: any) => String(a.id) === String(adA.adId));
          const sellB = ourSellAds.find((a: any) => String(a.id) === String(adB.adId));
          if (!sellA || !sellB) continue;
          const sameLimit = Number(sellA.minAmount) > 0
            && Number(sellA.minAmount) === Number(sellB.minAmount)
            && Number(sellA.maxAmount) === Number(sellB.maxAmount);
          if (!sameLimit) continue;
          duplicateLimitAdIds.add(adA.id);
          duplicateLimitAdIds.add(adB.id);
          duplicateLimitBinanceAdIds.add(String(adA.adId));
          duplicateLimitBinanceAdIds.add(String(adB.adId));
          await log("error", "binance",
            `🚫 Anuncios ${adA.adId} y ${adB.adId} tienen el MISMO límite (${sellA.minAmount}-${sellA.maxAmount} CLP) -- Binance puede cerrarlos por esto (ver Merchant Guidelines: "order limit" duplicado). Se desactivó el bot en ambos automáticamente. Corrige el límite en la app de Binance y vuelve a activarlos manualmente desde el panel cuando el límite sea distinto.`
          );
        }
      }
      if (duplicateLimitAdIds.size > 0) {
        await prisma.p2PBotAd.updateMany({
          where: { id: { in: [...duplicateLimitAdIds] } },
          data: { botEnabled: false },
        });
        // Pedido explícito del usuario (ago 2026): apagar el bot de NUESTRO
        // lado no alcanza -- el anuncio seguía visible/operativo EN BINANCE,
        // que es justo lo que Binance vigila para cerrar cuentas por límites
        // duplicados. Se oculta el anuncio directo en Binance (visible: 0,
        // mismo mecanismo ya probado como freno de emergencia más abajo en
        // este archivo) sin borrarlo -- se reactiva manual desde el panel,
        // nunca solo, a diferencia del freno de emergencia por precio.
        for (const binanceAdId of duplicateLimitBinanceAdIds) {
          try {
            await client.updateAd({ adId: binanceAdId, visible: 0 });
            await log("warn", "binance", `🔒 Ad ${binanceAdId}: ocultado en Binance (visible: 0) por límite duplicado.`);
          } catch (e: any) {
            await log("warn", "binance", `Ad ${binanceAdId}: no se pudo ocultar en Binance (${e.message}) -- igual quedó apagado de nuestro lado.`);
          }
        }
        managedAds = managedAds.filter(ma => !duplicateLimitAdIds.has(ma.id));
        if (managedAds.length === 0) {
          await log("warn", "binance", "Todos los anuncios gestionados quedaron desactivados por límites duplicados.");
          return { actions };
        }
      }
    }

    // Get active capacity (initial read) -- soporte Venezuela (dic 2026): se
    // lee CLP y VES por separado, cada anuncio usa la de SU PROPIA moneda
    // más abajo (activeCapacityBuyPriceByFiat[adFiat]). Antes esto leía
    // SIEMPRE CLP sin importar la moneda del anuncio -- un futuro anuncio
    // VES habría quedado con el precio de costo de Chile pisado encima.
    let activeCapacityBuyPriceByFiat: Record<string, number | null> = { CLP: null, VES: null };
    try {
      const [activeCapClp, activeCapVes] = await Promise.all([
        getActiveCapacity(prisma, tenantId, "CLP"),
        getActiveCapacity(prisma, tenantId, "VES"),
      ]);
      activeCapacityBuyPriceByFiat.CLP = activeCapClp?.buyPrice ? Number(activeCapClp.buyPrice) : null;
      activeCapacityBuyPriceByFiat.VES = activeCapVes?.buyPrice ? Number(activeCapVes.buyPrice) : null;
    } catch (e) {}

    // Re-read capacity and update ads with correct price
    try {
      const [activeCapClp, activeCapVes] = await Promise.all([
        getActiveCapacity(prisma, tenantId, "CLP"),
        getActiveCapacity(prisma, tenantId, "VES"),
      ]);
      activeCapacityBuyPriceByFiat = {
        CLP: activeCapClp?.buyPrice ? Number(activeCapClp.buyPrice) : null,
        VES: activeCapVes?.buyPrice ? Number(activeCapVes.buyPrice) : null,
      };
      for (const fiat of ["CLP", "VES"] as const) {
        const price = activeCapacityBuyPriceByFiat[fiat];
        if (!price || price <= 0) continue;
        // Bug real confirmado en vivo (dic 2026): P2PCapacity.buyPrice admite
        // hasta 4 decimales (Decimal(18,4)), pero el campo "Precio fuente" del
        // panel es un <input type="number" step="0.01"> -- si un capacity se
        // cargó con 3 o 4 decimales (ej. 1035.8934), este guardado sin
        // redondear lo copiaba tal cual a botPriceFloorPct, y el navegador
        // mostraba ese campo con un borde de advertencia (número que no
        // calza con el paso de 0.01) hasta que algo lo volvía a dejar en 2
        // decimales. Es solo un problema de visualización (el motor de
        // precio de abajo sigue funcionando igual, lee el número completo sin
        // problema) pero redondear acá antes de guardar evita el susto visual.
        //
        // Bug real confirmado en vivo (dic 2026, reportado por el usuario:
        // "Margen de ganancia" siempre volvía a 1102 -> clamp a 50 solo):
        // este updateMany fue escrito para anuncios de VENTA, donde
        // botPriceFloorPct es el precio piso crudo. En los anuncios de
        // COMPRA (feature "Techo máximo" de dic 2026) el MISMO campo se
        // reusa para guardar el "Margen de ganancia (%)" -- un número chico
        // (0-50), no un precio. Sin el filtro `tradeType: "SELL"` de abajo,
        // este ciclo (corre cada 10-30s en el servidor) sobreescribía SIN
        // PARAR el margen del anuncio de Compra con el precio crudo del
        // Capacity (ej. 1101.998 -> redondeado 1102), sin importar lo que el
        // usuario configurara -- el panel solo mostraba el resultado ya
        // recortado por el clamp de seguridad [0,50] a los pocos segundos.
        //
        // Bug real confirmado en vivo DE NUEVO (dic 2026, reportado por el
        // usuario: "me di cuenta que en la subida no subió el ancla"): el
        // mismo problema de arriba, pero con "Precio fuente: Competidor"
        // (ver isCompetitorPriceSource más abajo) -- ahí botPriceFloorPct
        // ya NO es un precio piso crudo de Capacity, es el ANCLA ratchet
        // (precio de arranque que el motor sube solo, nunca baja). Este
        // updateMany corría igual para esos anuncios (botPriceSource
        // "competitor" no es "manual", pasaba el filtro) y les pisaba la
        // ancla con el precio de Capacity en CADA ciclo -- si Capacity daba
        // un número más bajo que la ancla ya subida, la hacía RETROCEDER,
        // rompiendo la garantía de "nunca baja". Competidor se excluye acá
        // también -- no tiene nada que ver con Capacity.
        await prisma.p2PBotAd.updateMany({
          where: { tenantId, exchange: "binance", tradeType: "SELL", botEnabled: true, botPriceSource: { notIn: ["manual", "competitor"] }, fiat },
          data: { botPriceFloorPct: Math.round(price * 100) / 100 },
        });
      }
    } catch (e) {}

    // Precio "efectivo" de cada anuncio propio gestionado, para chequear la
    // distancia minima entre anuncios de la misma cuenta y lado (Binance exige
    // ≥0.1% o restringe la cuenta). Arranca con el precio real vigente en
    // Binance, y se va actualizando con el precio objetivo de cada anuncio a
    // medida que el ciclo avanza — asi el siguiente anuncio de este mismo
    // ciclo ya lo tiene en cuenta y no vuelven a chocar entre si.
    // Dic 2026 (paralelización CLP/VES, pedido explícito del usuario: que
    // VES deje de esperar atrás de CLP en el mismo ciclo): antes era un Map
    // chato (adId -> precio) comparado SIN mirar la moneda -- un anuncio de
    // Venta CLP (precios ~900-1050) podía terminar comparado contra uno de
    // Venta VES (precios en rangos parecidos, ~1090-1100) como si fueran el
    // mismo par, cuando la regla real de Binance ("≥0.1% entre anuncios
    // propios en la misma dirección") es por PAR de moneda, no de cuenta
    // completa. Ahora cada entrada guarda también su moneda, y el chequeo de
    // más abajo solo compara contra otros anuncios de la MISMA moneda --
    // necesario además para que correr el grupo CLP y el grupo VES en
    // paralelo (dos loops a la vez) no dependa de en qué orden termine cada
    // red, que antes no importaba porque todo corría en un único loop
    // estrictamente secuencial.
    const ownAdPrices = new Map<string, { fiat: string; price: number }>();
    for (const ma of managedAds) {
      const sellAd = ourSellAds.find((a: any) => String(a.id) === String(ma.adId));
      if (sellAd) ownAdPrices.set(String(ma.adId), { fiat: String((ma as any).fiat || "CLP").toUpperCase(), price: Number(sellAd.price) });
    }

    // 4. Process each managed ad
    // Bug real confirmado en vivo (dic 2026): `managedAds` (arriba) se
    // comparte sin filtrar entre este loop de VENTA y processBuyAds (loop de
    // COMPRA) -- un anuncio de Compra VES con bot activado (tradeType:"BUY")
    // pasaba por ESTE loop igual, nunca aparecía entre `ourSellAds` (porque
    // es de compra, no de venta) y quedaba logueando "no encontrado (se
    // saltó)" EN CADA CICLO para siempre -- puro ruido, no llegaba a tocar
    // su precio mal (el `continue` lo salta sin acción), pero inundaba los
    // logs y hacía más difícil encontrar un problema real en el medio.
    const managedSellAds = managedAds.filter((ma: any) => ma.tradeType !== "BUY");
    let firstAdPrice = 0;
    let firstAdTarget = 0;
    // Dic 2026 (pedido explícito del usuario): separar Venta CLP de Venta
    // VES (o cualquier otra moneda) para correrlas EN PARALELO más abajo --
    // hoy un ciclo entero procesa todos los anuncios de venta uno por uno,
    // con 1s de pausa entre cada uno, así que un anuncio VES que viene
    // después de los de CLP en este array tiene que esperar a que TODOS los
    // de CLP terminen antes de que el bot lo mire. Convertir el loop en una
    // función que recibe el grupo de anuncios permite correr "CLP" y
    // "todo lo demás" (VES) como dos loops independientes al mismo tiempo,
    // sin tocar en nada la lógica de cada anuncio individual (el cuerpo del
    // loop queda exactamente igual, solo cambia la fuente de iteración).
    async function processSellAdsGroup(sellAdsGroup: any[]) {
    for (const managedAd of sellAdsGroup) {
      const adId = managedAd.adId;
      const ourSellAd = ourSellAds.find((a: any) => String(a.id) === String(adId));
      if (!ourSellAd) {
        await log( "warn", "binance", `Ad ${adId}: no encontrado (se saltó)`);
        continue;
      }
      const currAdQty = Number(ourSellAd.lastQuantity ?? ourSellAd.quantity ?? 0);
      await log( "debug", "binance", `Ad ${adId}: DETALLE ANUNCIO=${JSON.stringify(ourSellAd)}`);
      const currentPrice = Number(ourSellAd.price);
      const as = getAdState(bs, adId);
      if (currAdQty > as.lastQty) as.lastQty = currAdQty;
      if (firstAdPrice === 0) firstAdPrice = currentPrice;

      // Per-ad config — CON herencia del exchange config
      const adTop1Diff = managedAd.botTop1Diff != null ? Number(managedAd.botTop1Diff) : exchangeTop1Diff;
      const adCommissionPct = managedAd.botCommissionPct != null ? Number(managedAd.botCommissionPct) : exchangeCommissionPct;
      const adSafeMarginPct = managedAd.botSafeMarginPct != null ? Number(managedAd.botSafeMarginPct) : exchangeSafeMarginPct;
      await log("debug", "binance", `Ad ${adId}: adSafeMarginPct=${adSafeMarginPct} (ad=${managedAd.botSafeMarginPct} exchange=${exchangeSafeMarginPct})`);
      const adMinCapital = managedAd.botMinCompetitorCapital != null ? Number(managedAd.botMinCompetitorCapital) : exchangeMinCapital;
      let adCompetePayTypes = managedAd.botCompetePayTypes != null ? (managedAd.botCompetePayTypes as string[] | null | undefined) : exchangeCompetePayTypes;
      if (adCompetePayTypes && adCompetePayTypes[0] === 'all') {
        adCompetePayTypes = null;
      } else if (!adCompetePayTypes || !adCompetePayTypes.length) {
        adCompetePayTypes = null;
      }
      // Comerciantes que este anuncio nunca debe seguir/competir, elegidos
      // manualmente por nickname de Binance (ago 2026, pedido explícito del
      // usuario). Vacío por defecto -- no cambia nada si no se configura.
      const adExcludedMerchants = new Set(
        ((managedAd.botExcludedMerchants as string[] | null) || [])
          .map((n) => String(n).trim().toLowerCase())
          .filter(Boolean)
      );
      // Nicknames con los que este anuncio puede EMPATAR precio exacto (sin
      // restar top1Diff) en vez de tener que ir más barato -- sep 2026,
      // pedido explícito del usuario.
      const adMatchAllowedMerchants = new Set(
        ((managedAd as any).botMatchAllowedMerchants as string[] | null || [])
          .map((n) => String(n).trim().toLowerCase())
          .filter(Boolean)
      );
      const matchDiff = (c: any) =>
        adMatchAllowedMerchants.has(String(c.nickName || "").trim().toLowerCase()) ? 0 : adTop1Diff;
      // "Posicionar el precio ahora mismo contra ese competidor" (dic 2026,
      // pedido explícito del usuario desde el Top 5 del monitor en vivo).
      // Se lee UNA sola vez acá y se borra de inmediato (fire-and-forget) --
      // es un empujón de un solo ciclo, no una preferencia permanente: si el
      // nick elegido ya no aparece en el mercado este ciclo, simplemente no
      // hace nada especial (cae en la selección automática de siempre), en
      // vez de quedar reintentando para siempre.
      const forcedTargetNick = (managedAd as any).forcedTargetNick
        ? String((managedAd as any).forcedTargetNick).trim().toLowerCase()
        : null;
      if (forcedTargetNick) {
        prisma.p2PBotAd.updateMany({
          where: { id: managedAd.id },
          data: { forcedTargetNick: null, forcedTargetPrice: null },
        }).catch(() => {});
      }
      const adPriceSource = managedAd.botPriceSource || exchangePriceSource;
      // "competidor" (dic 2026, pedido explícito del usuario, confirmado
      // para el anuncio de Venta ONZE/VES): en VES no existe un costo real
      // de referencia para Venta -- el precio de venta ES lo que se logra
      // vender, y de ahí nace el Capacity que luego usa Compra. En este
      // modo el piso de seguridad NO se calcula desde un costo
      // (Capacity/Manual) sino desde el precio del competidor ELEGIDO (el
      // que corresponda según los parámetros ya configurados -- método de
      // pago, capital mínimo, top1/top2/top3 -- no necesariamente el #1),
      // restándole comisión + "Margen seguridad (%)". Ningún otro anuncio
      // (ZINPLE/CLP incluido) usa este modo salvo que se elija a propósito
      // en "Precio fuente" -- cero cambio de comportamiento para ellos.
      const isCompetitorPriceSource = adPriceSource === "competitor";
      const adPriceFloorPct = managedAd.botPriceFloorPct != null ? Number(managedAd.botPriceFloorPct) : (exchangePriceFloorPct > 0 ? exchangePriceFloorPct : null);
      const adCircuitBreakPct = managedAd.botCircuitBreakPct != null ? Number(managedAd.botCircuitBreakPct) : exchangeCircuitBreakPct;
      const adDailyVolumeCapUsdt = managedAd.botDailyVolumeCapUsdt != null ? Number(managedAd.botDailyVolumeCapUsdt) : exchangeDailyVolumeCapUsdt;
      const adMinAdPriceDiffPct = (managedAd as any).botMinAdPriceDiffPct != null ? Number((managedAd as any).botMinAdPriceDiffPct) : exchangeMinAdPriceDiffPct;

      let minSellPrice = 0;
      // 1) Per-ad price floor override (solo si source es manual). Usa
      // botManualRefPrice -- el mismo campo que ya guarda el input "Capacity
      // - Manual" del panel (ver botManualRefPrice en schema.prisma, y su uso
      // ya correcto del lado de Compra más abajo en este archivo) -- NO
      // adPriceFloorPct/botPriceFloorPct, que es un campo distinto usado
      // como "Precio inicial" del modo "competidor" y puede quedar con un
      // valor viejo de cuando el anuncio estuvo en ese otro modo (bug real
      // confirmado en vivo, dic 2026: el panel mostraba el costo calculado
      // con el valor nuevo de "Capacity - Manual", pero el bot competía
      // con el valor viejo de botPriceFloorPct, mucho más alto -- rechazaba
      // competidores viables de verdad).
      const adManualRefPrice = (managedAd as any).botManualRefPrice != null ? Number((managedAd as any).botManualRefPrice) : null;
      if (adPriceSource === "manual" && adManualRefPrice != null && adManualRefPrice > 0) minSellPrice = adManualRefPrice;
      // 2) Si no hay manual, usar la capacity activa de LA MONEDA DE ESTE
      // ANUNCIO (soporte Venezuela, dic 2026) -- antes siempre usaba la de
      // CLP sin mirar managedAd.fiat.
      const adFiatForCapacity = String((managedAd as any).fiat || "CLP").toUpperCase();
      // Competidores de la MONEDA REAL de este anuncio (soporte Venezuela,
      // dic 2026) -- antes esto era un único cache fijo en CLP para todos
      // los anuncios del ciclo, sin importar su moneda real.
      const rawCompetitors = getCompetitorCache(bs, adFiatForCapacity).cached;
      if (!isCompetitorPriceSource) {
        // "competidor" no necesita ningún costo de referencia -- se salta
        // por completo este requisito (si no, nunca podría arrancar sin un
        // Capacity activo, que en Venta VES no tiene por qué existir).
        if (minSellPrice <= 0 && activeCapacityBuyPriceByFiat[adFiatForCapacity]) minSellPrice = activeCapacityBuyPriceByFiat[adFiatForCapacity]!;
        if (minSellPrice <= 0) {
          await log( "warn", "binance", `Ad ${adId}: sin precio mínimo`);
          continue;
        }
      }
      const priceFloor = minSellPrice * (1 + adCommissionPct / 100);

      // Estrategia del anuncio (ago 2026, pedido explícito del usuario):
      // "top1" (default, comportamiento de siempre) sigue al competidor de
      // arriba. "spread" es un precio FIJO sobre el costo real -- costo +
      // comisión + spread, sin mirar competidores para nada. Confirmado con
      // el usuario: los frenos de seguridad que siguen después (circuit
      // breaker, distancia mínima entre anuncios propios, límite de
      // velocidad de Binance) aplican igual en los dos modos -- por eso
      // "spread" solo reemplaza CÓMO se calcula targetPrice, todo lo que
      // viene después de este bloque queda intacto sin importar el modo.
      // "top2"/"top3" (sep 2026, pedido explícito del usuario): misma
      // lógica de siempre pero saltándose a propósito 1 o 2 competidores más
      // baratos -- el anuncio se acomoda en el puesto 2º/3º del mercado en
      // vez de pelear siempre por ser el más barato de todos.
      const adStrategy = managedAd.botStrategy === "spread" ? "spread"
        : managedAd.botStrategy === "top2" ? "top2"
        : managedAd.botStrategy === "top3" ? "top3"
        : "top1";
      const adRankOffset = adStrategy === "top2" ? 1 : adStrategy === "top3" ? 2 : 0;
      const adSpreadPct = managedAd.botSpreadPct != null ? Number(managedAd.botSpreadPct) : 0;

      let targetPrice: number;
      let safeFloor: number;

      if (adStrategy === "spread") {
        targetPrice = minSellPrice * (1 + (adCommissionPct + adSpreadPct) / 100);
        safeFloor = targetPrice;
        await log("debug", "binance", `Ad ${adId}: estrategia spread fijo — minSellPrice=${minSellPrice} adCommissionPct=${adCommissionPct} adSpreadPct=${adSpreadPct} targetPrice=${targetPrice.toFixed(4)}`);
      } else {

      // Filter competitors for this ad
      let competitors: any[];
      let needsPaymentFilter = true;

      // "Competir en la lista de X monto" (pedido explícito del usuario, sep
      // 2026) -- imita el buscador "monto" que ve un comprador real en
      // Binance (parámetro transAmount de la API, confirmado en vivo: solo
      // trae anuncios donde minSingleTransAmount <= transAmount <=
      // maxSingleTransAmount). Null/vacío = sin cambios de comportamiento,
      // se compite contra la lista completa como siempre.
      const adTransAmount = managedAd.botCompeteTransAmount ? Number(managedAd.botCompeteTransAmount) : null;

      // For __match_ad__, fetch directly from API with payTypes filter (fast, 5 páginas).
      // Binance rechaza rows > 20 por página ("illegal parameter") — no se puede pedir
      // más de una vez, hay que pedir cada página aparte y combinar, para no perder
      // competidores que queden justo en el borde de una página.
      if (adCompetePayTypes?.[0] === "__match_ad__") {
        const ids = (ourSellAd?.payments || []).map((p: any) => String(p));
        const names = (ourSellAd?.paymentMethods || []).map((p: any) => String(p));
        const payTypes = [...new Set([...ids, ...names])];
        if (payTypes.length > 0) {
          // Mismo arreglo y misma causa que el lado de Compra (ver ese
          // comentario para el detalle completo): pedirle a la API el
          // filtro por payTypes puede devolver 0 de forma consistente desde
          // producción aunque haya competidores reales -- se pide la lista
          // SIN filtrar (confiable) y se filtra localmente con el
          // post-filtro de abajo (needsPaymentFilter queda en true).
          //
          // Bug real confirmado en vivo (dic 2026): con solo 2 páginas (40
          // competidores del mercado COMPLETO, sin importar el banco), un
          // método de pago poco común (ej. Banco Estado) podía tener un
          // competidor real, viable y mejor que el piso de seguridad (ej.
          // "cambiosk" a $1.049, bien arriba del piso) que quedaba FUERA de
          // esos 40 simplemente porque 40+ vendedores de OTROS bancos eran
          // más baratos -- el filtro local de payType nunca llegaba a verlo,
          // y el anuncio caía al piso de seguridad en vez de seguirlo. Se
          // suben a 5 páginas (100 competidores) para que un banco menos
          // común tenga margen real de aparecer antes del filtro local.
          try {
            const pages = await Promise.all(
              [1, 2, 3, 4, 5].map((page) =>
                client.getOnlineAds({ asset: "USDT", fiat: adFiatForCapacity, tradeType: "BUY", rows: 20, page, payTypes: [], ...(adTransAmount ? { transAmount: adTransAmount } : {}) })
              )
            );
            const combined = pages.flatMap((p) => p?.data ?? []);
            competitors = combined.map(normalizeBinanceAd);
            await log( "debug", "binance", `Ad ${adId}: fetch sin filtro devolvió ${competitors.length} competidores (se filtra localmente por payTypes=${JSON.stringify(payTypes)})${adTransAmount ? ` transAmount=${adTransAmount}` : ""}`);
          } catch (e: any) {
            await log( "warn", "binance", `Ad ${adId}: error en fetch, usando cache: ${e.message}`);
            competitors = [...rawCompetitors];
          }
        } else {
          competitors = [...rawCompetitors];
        }
      } else if (adTransAmount) {
        // Se pide fresco (no se puede compartir el cache general de arriba
        // porque cada anuncio puede tener un monto distinto configurado) --
        // el filtro de método de pago, si corresponde, se sigue aplicando
        // después con el post-filtro de siempre (needsPaymentFilter queda
        // true), así se pueden combinar los dos filtros sin duplicar lógica.
        try {
          const [page1, page2] = await Promise.all([
            client.getOnlineAds({ asset: "USDT", fiat: adFiatForCapacity, tradeType: "BUY", rows: 20, page: 1, payTypes: [], transAmount: adTransAmount }),
            client.getOnlineAds({ asset: "USDT", fiat: adFiatForCapacity, tradeType: "BUY", rows: 20, page: 2, payTypes: [], transAmount: adTransAmount }),
          ]);
          const combined = [...(page1?.data ?? []), ...(page2?.data ?? [])];
          competitors = combined.map(normalizeBinanceAd);
          await log( "debug", "binance", `Ad ${adId}: API filtrada por transAmount=${adTransAmount} devolvió ${competitors.length} competidores`);
        } catch (e: any) {
          await log( "warn", "binance", `Ad ${adId}: error API filtrada por transAmount, usando cache: ${e.message}`);
          competitors = [...rawCompetitors];
        }
      } else {
        competitors = [...rawCompetitors];
      }

      // Post-filter payment methods (only if not already filtered at API level)
      if (needsPaymentFilter) {
        let ourPayMethods: string[] | undefined;
        let rawPayTypes = adCompetePayTypes;
        if (typeof rawPayTypes === "string") {
          if (rawPayTypes === "all" || rawPayTypes === "*") rawPayTypes = null;
        }
        if (rawPayTypes && rawPayTypes.length > 0 && rawPayTypes[0] !== "*") {
          if (rawPayTypes[0] === "__match_ad__") {
            const ids = (ourSellAd?.payments || []).map((p: any) => String(p));
            const names = (ourSellAd?.paymentMethods || []).map((p: any) => String(p));
            ourPayMethods = [...new Set([...ids, ...names])];
          } else if (Array.isArray(rawPayTypes)) {
            ourPayMethods = rawPayTypes;
          }
          if (ourPayMethods && ourPayMethods.length > 0) {
            const beforeCount = competitors.length;
            const paySamples = competitors.slice(0, 5).map((c: any) => ({ id: c.id?.slice(-4), price: c.price, pay: c.payments, pm: c.paymentMethods }));
            competitors = competitors.filter((c: any) => {
              const cmpAll = [
                ...(c.payments || []).map((p: any) => String(p)),
                ...(c.paymentMethods || []).map((p: any) => String(p)),
              ];
              return cmpAll.some((p: string) => ourPayMethods!.includes(p));
            });
            const afterCount = competitors.length;
            if (afterCount === 0) {
              await log( "warn", "binance", `Ad ${adId}: filtro pago eliminó ${beforeCount} competidores. ourPayMethods=${JSON.stringify(ourPayMethods)} samples=${JSON.stringify(paySamples)}`);
            }
          }
        }
      }
      if (adExcludedMerchants.size > 0) {
        const beforeExclude = competitors.length;
        competitors = competitors.filter((c: any) => !adExcludedMerchants.has(String(c.nickName || "").trim().toLowerCase()));
        if (competitors.length < beforeExclude) {
          await log("debug", "binance", `Ad ${adId}: excluidos ${beforeExclude - competitors.length} competidor(es) por lista de comerciantes bloqueados`);
        }
      }
      // Bug real confirmado en vivo (dic 2026): este "continue" cortaba el
      // ciclo ANTES de llegar a la lógica de "viable vacío -> piso de
      // seguridad" de más abajo -- si el filtro de pago ("Mismos del
      // anuncio") dejaba la lista en 0 competidores, el anuncio quedaba
      // congelado para siempre en el último precio, violando la misma regla
      // de negocio ya confirmada ("el anuncio NUNCA puede quedarse fijo").
      // Se saca el "continue": al quedar `competitors` vacío, `viable`
      // también queda vacío de forma natural, y el cálculo de más abajo cae
      // solo en el default (safeFloor).
      if (competitors.length === 0) {
        await log( "warn", "binance", `Ad ${adId}: sin competidores tras filtro — cayendo al piso de seguridad`);
      }

      // Viability filters
      const myAdIds = new Set(myAds.map((a: any) => a.id));
      let targetCompetitor: any = null;
      let targetIndex = -1;
      let targetDiff = adTop1Diff;

      if (isCompetitorPriceSource) {
        // Piso en puntos fijos (dic 2026, rediseño pedido explícito por el
        // usuario -- reemplaza la versión anterior en %). botPriceFloorPct
        // es "Precio inicial" y botSafeMarginPct es "Diferencia de puntos"
        // (puntos fijos, ya NO un %). "Precio inicial" (la ancla) SOLO
        // SUBE: cada ciclo se compara contra el precio que el bot termina
        // fijando (targetPrice, más abajo) y se queda con el más alto de
        // los dos -- igual que la ancla vieja, pero ahora ratcheando contra
        // el precio que el BOT decide (no el precio en vivo del anuncio,
        // que podía quedar pisado por una intervención externa). El piso
        // real que se usa para competir es siempre (ancla - diferencia),
        // recalculado en el momento -- no hace falta guardar el piso por
        // separado, con tal de que la ancla (botPriceFloorPct) sí se
        // persista en Neon cada vez que sube. Nunca baja solo -- si el
        // mercado baja de verdad, el usuario resetea escribiendo un
        // "Precio inicial" nuevo a mano.
        const diferenciaPuntos = adSafeMarginPct != null && adSafeMarginPct > 0 ? Number(adSafeMarginPct) : 0;
        let anchorPrice = adPriceFloorPct != null && adPriceFloorPct > 0 ? Number(adPriceFloorPct) : 0;
        if (anchorPrice <= 0 || diferenciaPuntos <= 0) {
          await log("warn", "binance", `Ad ${adId} (fuente=competidor): falta "Precio inicial" o "Diferencia de puntos" -- configuralos antes de activar el bot`);
          continue;
        }
        safeFloor = anchorPrice - diferenciaPuntos;

        // Selección del competidor a perseguir para el precio REAL del
        // anuncio -- sin filtro de costo (no aplica acá), mismo mecanismo
        // top1/top2/top3 de siempre. Esto es independiente del piso de
        // arriba: perseguir al mercado sigue funcionando igual, el piso
        // solo lo frena si se pasa de la raya.
        const viable = competitors.filter((c: any) => {
          if (c.userType && c.userType !== "merchant") return false;
          if (adMinCapital > 0) {
            const cap = Number(c.lastQuantity ?? c.surplusAmount ?? c.tradableQuantity ?? c.quantity ?? 0);
            if (cap < adMinCapital) return false;
          }
          return true;
        });
        viable.sort((a: any, b: any) => Number(a.price) - Number(b.price));
        const sortedCompetitors = viable.filter((c: any) => !myAdIds.has(c.id));
        if (sortedCompetitors.length === 0) {
          // Sin ningún competidor no hay a quién seguir -- a diferencia de
          // Capacity/Manual, acá NO se cae al piso (el piso es relativo al
          // propio precio actual -- caer ahí sin que nadie compita haría
          // que el anuncio se fuera bajando solo, ciclo tras ciclo, sin
          // ningún motivo real). Se deja el precio como está.
          await log("debug", "binance", `Ad ${adId} (fuente=competidor): sin competidores tras filtros -- se mantiene el precio actual`);
          continue;
        }
        // Pedido explícito del usuario (dic 2026): si el competidor que le
        // toca por rango (top1/top2/top3) queda por debajo del piso, el
        // bot NO se queda clavado ahí sin hacer nada más -- sigue probando,
        // uno por uno hacia arriba en la lista (los más caros), hasta
        // encontrar el PRIMERO que sí deje precio por encima del piso. Solo
        // si NINGUNO de toda la lista alcanza, recién ahí cae al piso (ver
        // "ningún competidor..." más abajo) -- igual que ya hacía el modo
        // Capacity/Manual para este mismo caso.
        const forcedMatch = forcedTargetNick
          ? sortedCompetitors.find((c: any) => String(c.nickName || "").trim().toLowerCase() === forcedTargetNick)
          : null;
        // dic 2026, pedido explícito del usuario: "si aún no estoy
        // compitiendo [anuncio apagado/oculto en Binance] debería permitir
        // poner el precio... en el momento donde ya el bot esté compitiendo
        // [anuncio prendido] debe respetar ese parámetro [el piso]". Con el
        // anuncio OFF nadie puede operar contra él todavía, así que el piso
        // no protege nada real -- se le permite a "Aplicar" (el forceTarget
        // del Top 5 Venta) reposicionar el piso libremente, incluso hacia
        // abajo. Con el anuncio ON, cero cambio de comportamiento: el piso
        // sigue protegiendo como siempre.
        const forcedWhileOffline = !!forcedMatch && ourSellAd?.status === "offline";
        if (forcedMatch) {
          targetCompetitor = forcedMatch;
          targetIndex = sortedCompetitors.indexOf(forcedMatch);
          targetDiff = matchDiff(forcedMatch);
          await log("info", "binance", `Ad ${adId} (fuente=competidor): competidor forzado manualmente desde el panel -> ${forcedMatch.nickName || forcedMatch.id}@${forcedMatch.price}${forcedWhileOffline ? " (anuncio apagado -- piso se reposiciona libremente)" : ""}`);
        } else {
        const startIdx = Math.min(adRankOffset, sortedCompetitors.length - 1);
        for (let i = startIdx; i < sortedCompetitors.length; i++) {
          const comp = sortedCompetitors[i];
          const diff = matchDiff(comp);
          const testPrice = Number(comp.price) - diff;
          if (testPrice > safeFloor) { targetCompetitor = comp; targetIndex = i; targetDiff = diff; break; }
        }
        }
        if (!targetCompetitor) {
          const detail = sortedCompetitors.map((c: any) => `${c.nickName || c.id}@${c.price}`).join(" | ");
          await log("debug", "binance", `Ad ${adId} (fuente=competidor): ningún competidor deja margen sobre el piso (${safeFloor.toFixed(4)}) -- cayendo al piso. Detalle: ${detail}`);
          targetPrice = safeFloor;
        } else {
          targetPrice = Number(targetCompetitor.price) - targetDiff;
          if (targetPrice < safeFloor && !forcedWhileOffline) targetPrice = safeFloor;
          await log("debug", "binance", `Ad ${adId} (fuente=competidor): inicial=${anchorPrice} diferencia=${diferenciaPuntos} piso=${safeFloor.toFixed(4)} competidor=${targetCompetitor.nickName || targetCompetitor.id}@${targetCompetitor.price} targetPrice=${targetPrice.toFixed(4)}`);
        }

        // Ratchet de la ancla ("Precio inicial"): si el precio que vamos a
        // fijar ahora es más alto que la ancla guardada, la ancla sube a
        // ese valor y se persiste en Neon -- si no se guarda acá, el
        // próximo ciclo "olvida" la subida y vuelve a comparar contra la
        // ancla vieja. El piso (safeFloor) sube con ella en el mismo
        // instante, ya que siempre es (ancla - diferencia). Con
        // forcedWhileOffline también se permite BAJAR la ancla (único caso
        // -- fuera de esto la ancla nunca baja sola).
        if (targetPrice > anchorPrice || (forcedWhileOffline && targetPrice !== anchorPrice)) {
          const movingDown = targetPrice < anchorPrice;
          anchorPrice = targetPrice;
          safeFloor = anchorPrice - diferenciaPuntos;
          await prisma.p2PBotAd.updateMany({ where: { id: managedAd.id }, data: { botPriceFloorPct: anchorPrice } }).catch(() => {});
          await log("debug", "binance", `Ad ${adId} (fuente=competidor): precio inicial ${movingDown ? "se reposicionó manualmente (anuncio apagado) a" : "subió a"} ${anchorPrice.toFixed(4)} -- piso ahora en ${safeFloor.toFixed(4)}`);
        }
      } else {
      const viable = competitors.filter((c: any) => {
        if (Number(c.price) < minSellPrice) return false;
        if (c.userType && c.userType !== "merchant") return false;
        if (adMinCapital > 0) {
          const cap = Number(c.lastQuantity ?? c.surplusAmount ?? c.tradableQuantity ?? c.quantity ?? 0);
          if (cap < adMinCapital) return false;
        }
        return true;
      });
      // Si no hay ningún competidor viable (ej: todo el mercado está por debajo de
      // nuestro costo real), el anuncio NUNCA debe quedarse fijo en el precio que
      // tenía — debe caer directo al piso de seguridad (el precio más competitivo
      // posible sin vender bajo costo). No hay "continue" acá: se deja que el
      // cálculo de más abajo caiga en el default (safeFloor) al no encontrar
      // targetCompetitor.
      if (viable.length === 0) {
        await log( "debug", "binance", `Ad ${adId}: viable vacío — ${competitors.length} competidores tras filtro pago, minSellPrice=${minSellPrice}, adMinCapital=${adMinCapital} — cayendo al piso de seguridad`);
      }

      viable.sort((a: any, b: any) => Number(a.price) - Number(b.price));
      const sortedCompetitors = viable.filter((c: any) => !myAdIds.has(c.id));
      if (sortedCompetitors.length === 0 && viable.length > 0) {
        await log( "debug", "binance", `Ad ${adId}: sortedCompetitors vacío — ${viable.length} viables, todos eran propios — cayendo al piso de seguridad`);
      }

      // Safe margin floor (basado en costo real + margen de seguridad) --
      // se calcula ANTES del filtro de abajo a propósito (antes se calculaba
      // después, pero el diagnóstico nuevo de "safe-margin filter vacío"
      // necesita mostrarlo).
      safeFloor = minSellPrice * (1 + (adCommissionPct + adSafeMarginPct) / 100);

      const forcedMatch = forcedTargetNick
        ? sortedCompetitors.find((c: any) => String(c.nickName || "").trim().toLowerCase() === forcedTargetNick)
        : null;
      if (forcedMatch) {
        targetCompetitor = forcedMatch;
        targetIndex = sortedCompetitors.indexOf(forcedMatch);
        targetDiff = matchDiff(forcedMatch);
        await log("info", "binance", `Ad ${adId}: competidor forzado manualmente desde el panel -> ${forcedMatch.nickName || forcedMatch.id}@${forcedMatch.price}`);
      } else {
      // Safe margin filter
      const viableCompetitors: any[] = [];
      for (let i = 0; i < sortedCompetitors.length; i++) {
        const comp = sortedCompetitors[i];
        const marginPct = priceFloor > 0 ? ((Number(comp.price) - priceFloor) / priceFloor) * 100 : 999;
        if (marginPct >= adSafeMarginPct) viableCompetitors.push(comp);
      }
      // Diagnóstico pedido por el usuario (dic 2026, mismo patrón que se
      // agregó para el anuncio de Compra VES): cuando este filtro deja la
      // lista en 0 pero SÍ había competidores reales tras el filtro de pago,
      // mostrar el precio y el % de margen real de cada uno contra lo que
      // pedía adSafeMarginPct -- para confirmar si de verdad están todos por
      // debajo de nuestro piso de seguridad (no hay margen para competir sin
      // perder plata) o si el % pedido es más estricto de lo necesario.
      if (viableCompetitors.length === 0 && sortedCompetitors.length > 0) {
        const detail = sortedCompetitors.map((c: any) => {
          const marginPct = priceFloor > 0 ? ((Number(c.price) - priceFloor) / priceFloor) * 100 : 999;
          return `${c.nickName || c.id}: precio=${c.price} margen=${marginPct.toFixed(3)}% (pedido ${adSafeMarginPct}%)`;
        }).join(" | ");
        await log("debug", "binance", `Ad ${adId}: safe-margin filter vacío — priceFloor=${priceFloor.toFixed(4)} safeFloor=${safeFloor.toFixed(4)}. Detalle: ${detail}`);
      }
      // Target calculation -- arranca en adRankOffset (0 para top1) para
      // que top2/top3 dejen a propósito 1 o 2 competidores más baratos.
      if (viableCompetitors.length === 0 && sortedCompetitors.length > 0) {
        let closestAboveIdx = -1;
        for (let i = 0; i < sortedCompetitors.length; i++) {
          const comp = sortedCompetitors[i];
          if (Number(comp.price) > currentPrice) { closestAboveIdx = i; break; }
        }
        if (closestAboveIdx !== -1) {
          const idx = Math.min(closestAboveIdx + adRankOffset, sortedCompetitors.length - 1);
          const closestAbove = sortedCompetitors[idx];
          const diff = matchDiff(closestAbove);
          const testPrice = Number(closestAbove.price) - diff;
          if (testPrice > safeFloor) { targetCompetitor = closestAbove; targetIndex = idx; targetDiff = diff; }
        }
      } else if (viableCompetitors.length > 0) {
        const startIdx = Math.min(adRankOffset, viableCompetitors.length - 1);
        const firstComp = viableCompetitors[startIdx];
        const firstDiff = matchDiff(firstComp);
        const firstTargetRaw = Number(firstComp.price) - firstDiff;
        if (firstTargetRaw > safeFloor) {
          targetCompetitor = firstComp; targetIndex = startIdx; targetDiff = firstDiff;
        } else {
          for (let i = startIdx + 1; i < viableCompetitors.length; i++) {
            const comp = viableCompetitors[i];
            const diff = matchDiff(comp);
            const testPrice = Number(comp.price) - diff;
            if (testPrice > safeFloor) { targetCompetitor = comp; targetIndex = i; targetDiff = diff; break; }
          }
        }
        if (!targetCompetitor) {
          const highest = viableCompetitors[viableCompetitors.length - 1];
          const diff = matchDiff(highest);
          const testPrice = Number(highest.price) - diff;
          if (testPrice > safeFloor) { targetCompetitor = highest; targetIndex = viableCompetitors.length - 1; targetDiff = diff; }
        }
      }
      } // fin else (sin competidor forzado)

      // Sin competidor objetivo (nadie viable, ej: mercado completo por debajo de
      // nuestro costo) → el anuncio cae al piso de seguridad, nunca se queda fijo
      // en el precio anterior.
      targetPrice = targetCompetitor ? Number(targetCompetitor.price) - targetDiff : safeFloor;
      // Nunca quedarse debajo del precio mínimo de seguridad
      if (targetPrice < safeFloor) { targetPrice = safeFloor; }
      } // fin del bloque "no es fuente competidor"

      // Guarda qué competidor se está siguiendo AHORA MISMO para competir y
      // cuál es el piso de seguridad real usado este ciclo -- dic 2026,
      // pedido explícito del usuario: antes esto solo quedaba en el LOG
      // (ver los logs de debug "competidor=..." más arriba), el panel no
      // tenía forma de mostrarlo en vivo. Se guarda SIEMPRE lo que el motor
      // acaba de calcular acá, independiente de si el update de precio real
      // a Binance termina haciéndose este ciclo (rate limit, etc. más abajo)
      // -- es "a qué apunta el bot ahora", no "la última vez que se confirmó
      // con éxito". Fire-and-forget (no bloquea el ciclo si falla).
      prisma.p2PBotAd.updateMany({
        where: { id: managedAd.id },
        data: {
          lastTargetNick: targetCompetitor ? String(targetCompetitor.nickName || targetCompetitor.id || "").slice(0, 100) : null,
          lastTargetPrice: targetCompetitor ? Number(targetCompetitor.price) : null,
          lastSafeFloor: safeFloor,
        },
      }).catch(() => {});

      } // fin del bloque "top1" (adStrategy !== "spread")

      // ── "Apagado por margen estipulado" (dic 2026, pedido explícito del
      // usuario) ── Configurado desde el monitor en vivo del panel (NO
      // desde la Configuración técnica del anuncio): si el precio del mejor
      // comerciante de Compra al límite marginGuardLimit deja, contra el
      // precio de Venta REAL actual (currentPrice, no el targetPrice que se
      // está por fijar), un margen por debajo de marginGuardPct, el anuncio
      // se oculta en Binance -- mismo mecanismo ya usado para otros frenos
      // automáticos de este motor (client.updateAd({ visible: 0 }), ver
      // duplicateLimitAdIds y el freno de rate-limit más abajo). Aplica
      // sin importar la estrategia de precio (top1/top2/top3/spread/
      // competidor) -- es una protección aparte, no reemplaza ninguna.
      // Una vez disparado (marginGuardTriggered=true) NO se vuelve a
      // chequear ni a re-disparar solo -- queda apagado hasta que el
      // usuario presione "Reactivar anuncio" en el panel.
      if (managedAd.marginGuardPct != null && managedAd.marginGuardLimit != null && !managedAd.marginGuardTriggered) {
        try {
          const guardPct = Number(managedAd.marginGuardPct);
          const guardAmount = Number(managedAd.marginGuardLimit);
          const guardIds = (ourSellAd?.payments || []).map((p: any) => String(p));
          const guardNames = (ourSellAd?.paymentMethods || []).map((p: any) => String(p));
          const guardPayMethods = [...new Set([...guardIds, ...guardNames])];
          // tradeType="SELL" trae los anuncios de COMPRA reales de otros
          // usuarios (mismo quirk documentado y usado en todo este archivo
          // y en market-explore/route.ts) -- el precio relevante para
          // competir como comprador es el MÁS ALTO de la lista filtrada,
          // exactamente el mismo cálculo que ya ve el usuario como "Top 5
          // Compra"/"Compitiendo (compra)" en el monitor en vivo.
          const [guardPage1, guardPage2] = await Promise.all([
            client.getOnlineAds({ asset: "USDT", fiat: adFiatForCapacity, tradeType: "SELL", rows: 20, page: 1, payTypes: [], transAmount: guardAmount }),
            client.getOnlineAds({ asset: "USDT", fiat: adFiatForCapacity, tradeType: "SELL", rows: 20, page: 2, payTypes: [], transAmount: guardAmount }),
          ]);
          let guardCandidates = [...(guardPage1?.data ?? []), ...(guardPage2?.data ?? [])].map(normalizeBinanceAd);
          if (guardPayMethods.length > 0) {
            guardCandidates = guardCandidates.filter((c: any) => {
              const cmpAll = [...(c.payments || []).map((p: any) => String(p)), ...(c.paymentMethods || []).map((p: any) => String(p))];
              return cmpAll.some((p: string) => guardPayMethods.includes(p));
            });
          }
          guardCandidates = guardCandidates.filter((c: any) => !c.userType || c.userType === "merchant");
          guardCandidates.sort((a: any, b: any) => Number(b.price) - Number(a.price));
          const guardTop = guardCandidates[0];
          if (guardTop) {
            const guardCompraPrice = Number(guardTop.price);
            const guardMargin = guardCompraPrice > 0 ? ((currentPrice - guardCompraPrice) / guardCompraPrice) * 100 : null;
            if (guardMargin != null && guardMargin < guardPct) {
              await log("warn", "binance", `Ad ${adId}: margen estipulado (${guardPct}%) superado -- comprador ${guardTop.nickName || guardTop.id} a ${guardCompraPrice} (límite ${guardAmount}) deja margen ${guardMargin.toFixed(3)}% vs. venta actual ${currentPrice} -- apagando anuncio`);
              try {
                await client.updateAd({ adId: String(adId), visible: 0 });
              } catch (e: any) {
                await log("warn", "binance", `Ad ${adId}: no se pudo ocultar el anuncio tras disparar el margen estipulado: ${e.message}`);
              }
              await prisma.p2PBotAd.updateMany({
                where: { id: managedAd.id },
                data: {
                  marginGuardTriggered: true,
                  marginGuardTriggeredAt: new Date(),
                  marginGuardTriggeredPrice: guardCompraPrice,
                  marginGuardTriggeredNick: String(guardTop.nickName || guardTop.id || "").slice(0, 100),
                },
              }).catch(() => {});
            }
          }
        } catch (e: any) {
          await log("warn", "binance", `Ad ${adId}: error consultando margen estipulado: ${e.message}`);
        }
      }

      // ── Distancia mínima con nuestros otros anuncios del mismo lado ──
      // Binance exige ≥0.1% de diferencia entre anuncios propios en la misma
      // dirección (confirmado por soporte, jul 2026) — si no se respeta,
      // restringe la cuenta para cambiar precios (ya pasó una vez). Si el
      // precio objetivo queda demasiado cerca de otro anuncio propio, se aleja
      // lo mínimo necesario, sin bajar nunca del piso de seguridad.
      if (adMinAdPriceDiffPct > 0) {
        for (const [otherId, otherEntry] of ownAdPrices) {
          if (otherId === String(adId) || !otherEntry.price || otherEntry.fiat !== adFiatForCapacity) continue;
          const otherPrice = otherEntry.price;
          const gapPct = (Math.abs(targetPrice - otherPrice) / otherPrice) * 100;
          if (gapPct < adMinAdPriceDiffPct) {
            const requiredGap = otherPrice * (adMinAdPriceDiffPct / 100);
            let adjusted = targetPrice <= otherPrice ? otherPrice - requiredGap : otherPrice + requiredGap;
            if (adjusted < safeFloor) adjusted = otherPrice + requiredGap;
            await log( "info", "binance",
              `Ad ${adId}: precio ${targetPrice.toFixed(2)} muy cerca del anuncio ${otherId} (${otherPrice}) — ajustado a ${adjusted.toFixed(2)} para respetar el ${adMinAdPriceDiffPct}% mínimo que exige Binance entre anuncios propios`);
            targetPrice = adjusted;
          }
        }
      }
      ownAdPrices.set(String(adId), { fiat: adFiatForCapacity, price: targetPrice });

      if (firstAdTarget === 0) firstAdTarget = targetPrice;

      const diff = Math.abs(currentPrice - targetPrice);
      await log( "debug", "binance", `Ad ${adId}: currentPrice=${currentPrice} targetPrice=${targetPrice} diff=${diff} isPriceUp=${targetPrice > currentPrice} minSellPrice=${minSellPrice} priceFloor=${priceFloor} safeFloor=${safeFloor} adMinCapital=${adMinCapital}`);
      if (diff < 0.005) {
        await log( "debug", "binance", `Ad ${adId}: diff ${diff} < 0.005, saltando`);
        continue;
      }

      // ── Price recovery check (targetPrice > currentPrice) ──
      const isPriceUp = targetPrice > currentPrice;
      if (isPriceUp) {
        const oneHourAgo = Date.now() - 3600000;
        as.priceUpTimestamps = as.priceUpTimestamps.filter(t => t > oneHourAgo);
        as.currentWeight = Math.max(as.currentWeight, client.latestWeight);

        if (as.currentWeight >= 4000) {
          await log( "warn", "binance", `Ad ${adId}: weight ${as.currentWeight} ≥ 4000, pausando subida`);
          continue;
        }
        if (as.priceUpTimestamps.length >= 80) {
          await log( "warn", "binance", `Ad ${adId}: límite 80 subidas/hora alcanzado, saltando`);
          continue;
        }
        if (as.lastPriceUpAt > 0 && (Date.now() - as.lastPriceUpAt < 300)) {
          await log( "debug", "binance", `Ad ${adId}: gap subida <300ms, esperando`);
          continue;
        }
      } else {
        as.currentWeight = Math.max(as.currentWeight, client.latestWeight);
        const oneHourAgo = Date.now() - 3600000;
        as.updateTimestamps = as.updateTimestamps.filter(t => t > oneHourAgo);

        if (as.updateTimestamps.length >= 3600) {
          await log( "warn", "binance", `Ad ${adId}: límite 3600/hr alcanzado (${as.updateTimestamps.length}), saltando`);
          continue;
        }
        if (as.lastUpdateAt > 0 && (Date.now() - as.lastUpdateAt < 300)) {
          await log( "debug", "binance", `Ad ${adId}: gap <300ms desde último update, esperando`);
          continue;
        }
        if (as.currentWeight >= 4000) {
          await log( "warn", "binance", `Ad ${adId}: weight ${as.currentWeight} ≥ 4000, pausando`);
          continue;
        }
      }

      // ── Autolímite propio: 36 llamadas/min reales de Binance por cuenta
      // (confirmado por soporte jul 2026), self-throttle a 32 con margen.
      // Subir precio (o recuperar un anuncio oculto) es prioritario — casi
      // siempre tiene cupo. Bajar persiguiendo competencia es "no urgente":
      // se reservan 4 cupos exclusivos para las prioritarias, así que una
      // bajada se salta antes de tocar ese margen (vuelve a intentar el
      // próximo ciclo, no pasa nada por esperar un poco para bajar).
      const rateOk = isPriceUp ? await canCallPriority(rateLimitKey) : await canCallNonUrgent(rateLimitKey);
      if (!rateOk) {
        const u = await getUsage(rateLimitKey);
        await log( "info", "binance",
          `Ad ${adId}: autolímite (${u.used}/${u.cap} por minuto) — ${isPriceUp ? "esperando cupo para subir" : "bajada no urgente, se salta este ciclo"}`);
        continue;
      }
      // Espacio mínimo entre reintentos del MISMO anuncio tras un fallo
      // reciente, para no martillar en el mismo ciclo/timer.
      if (as.lastRetryAttemptAt > 0 && Date.now() - as.lastRetryAttemptAt < 8000) {
        continue;
      }

      // ── Execute price-only update ──
      // updateAd() reads the ad's full config and resends it unchanged except
      // for price — required so Binance's full-config validation doesn't 187049.
      try {
        // Se manda el número sin redondear a 2 decimales fijos -- updateAd()
        // ya lee el priceScale REAL del anuncio (2 para CLP, 3 para VES,
        // confirmado en vivo dic 2026 contra la API de Binance) y formatea
        // el precio con esa precisión exacta. Antes, truncar acá siempre a
        // 2 decimales le quitaba a VES el 3er decimal que su mercado sí
        // soporta y que los competidores sí usan.
        const payload: any = { adId, price: targetPrice };
        if (as.hiddenAt > 0) payload.visible = 1; // restaurar visibilidad junto con el precio corregido
        // Pedido explícito del usuario (dic 2026, Venta VES): mismo
        // mecanismo ya usado en Compra VES -- el límite mínimo/máximo que
        // se configura en el panel ("Límite mínimo/máximo") se manda
        // SIEMPRE que se actualiza el precio, para que el límite real del
        // anuncio en Binance sea siempre el que el usuario eligió. Alcance
        // acotado a VES (no toca CLP ni otros fiat).
        if (String(managedAd.fiat || "CLP").toUpperCase() === "VES") {
          const cfgMin = Number((managedAd as any).minAmount || 0);
          const cfgMax = Number((managedAd as any).maxAmount || 0);
          if (cfgMin > 0) payload.minSingleTransAmount = cfgMin;
          if (cfgMax > 0) payload.maxSingleTransAmount = cfgMax;
        }
        await recordCall(rateLimitKey);
        as.lastRetryAttemptAt = Date.now();
        await log( "info", "binance",
          `Ad ${adId}: price update → price=${targetPrice.toFixed(2)}${as.hiddenAt > 0 ? " (restaurando visibilidad)" : ""}`);
        await client.updateAd(payload);
        as.lastUpdateAt = Date.now();
        as.correctionFailSince = 0;
        if (as.hiddenAt > 0) {
          const hiddenForS = Math.round((Date.now() - as.hiddenAt) / 1000);
          await log( "info", "binance", `Ad ${adId}: reactivado — estuvo oculto ${hiddenForS}s`);
          as.hiddenAt = 0;
        }
        if (isPriceUp) {
          as.priceUpTimestamps.push(Date.now());
          as.lastPriceUpAt = Date.now();
        } else {
          as.updateTimestamps.push(Date.now());
        }
        actions.push({ action: "update_price", exchange: "binance", adId, currentPrice, suggestedPrice: targetPrice, reason: `Precio: ${currentPrice} → ${targetPrice.toFixed(2)}`, timestamp: Date.now() });
        if (isPriceUp) {
          await log( "info", "binance", `Ad ${adId}: ${currentPrice} → ${targetPrice.toFixed(2)} (${as.priceUpTimestamps.length}/80 subidas esta hora)`);
        } else {
          await log( "info", "binance", `Ad ${adId}: ${currentPrice} → ${targetPrice.toFixed(2)} (${as.updateTimestamps.length}/30 esta hora)`);
        }
      } catch (e: any) {
        if (e.message?.includes("187049") || e.message?.includes("187040")) {
          if (as.correctionFailSince === 0) as.correctionFailSince = Date.now();
          const failingForMs = Date.now() - as.correctionFailSince;
          const u2 = await getUsage(rateLimitKey);
          await log( "warn", "binance",
            `Ad ${adId}: 187049/187040 (autolímite en ${u2.used}/${u2.cap}/min) — lleva ${Math.round(failingForMs / 1000)}s sin poder corregir, reintenta el próximo ciclo`);
          // Freno de emergencia: si no se logra corregir el precio en 25s
          // seguidos, ocultar el anuncio (sin borrarlo) para que no siga
          // tomando órdenes a un precio desactualizado — se reactiva solo
          // apenas haya cupo (ver bloque de éxito arriba).
          if (failingForMs > 25000 && as.hiddenAt === 0 && await canCallPriority(rateLimitKey)) {
            try {
              await recordCall(rateLimitKey);
              await client.updateAd({ adId, visible: 0 });
              as.hiddenAt = Date.now();
              await log( "warn", "binance",
                `🔒 Ad ${adId}: oculto automáticamente tras ${Math.round(failingForMs / 1000)}s sin poder corregir el precio — se reactivará solo en cuanto haya cupo`);
            } catch (e3: any) {
              await log( "warn", "binance", `Ad ${adId}: intento de ocultar también falló: ${e3.message}`);
            }
          }
        } else if (e.message?.includes("187055")) {
          const rangeMatch = e.message.match(/\[([\d.]+)\s*-\s*([\d.]+)\]/);
          if (rangeMatch) {
            const rangeMin = parseFloat(rangeMatch[1]);
            const rangeMax = parseFloat(rangeMatch[2]);
            const belowRange = rangeMin - 0.01;
            const aboveRange = rangeMax + 0.01;
            let candidates = [];
            if (belowRange >= safeFloor) candidates.push(belowRange);
            if (aboveRange > currentPrice) candidates.push(aboveRange);
            candidates.sort((a, b) => Math.abs(a - targetPrice) - Math.abs(b - targetPrice));
            let fallbackPrice: number | null = null;
            for (const c of candidates) {
              if (Math.abs(c - currentPrice) >= 0.005) { fallbackPrice = c; break; }
            }
            if (fallbackPrice !== null) {
              await log( "warn", "binance", `Ad ${adId}: rango ocupado [${rangeMin}-${rangeMax}], intentando ${fallbackPrice.toFixed(2)}`);
              try {
                const pf: any = { adId, price: fallbackPrice };
                await log( "info", "binance",
                  `Ad ${adId}: price update → price=${fallbackPrice.toFixed(2)}`);
                await client.updateAd(pf);
                as.lastUpdateAt = Date.now();
                actions.push({ action: "update_price", exchange: "binance", adId, currentPrice, suggestedPrice: fallbackPrice, reason: `Rango避开 [${rangeMin}-${rangeMax}] → ${fallbackPrice.toFixed(2)}`, timestamp: Date.now() });
                await log( "info", "binance", `Ad ${adId}: ${currentPrice} → ${fallbackPrice.toFixed(2)} (rango evitado)`);
              } catch (e2: any) {
                await log( "warn", "binance", `Ad ${adId}: fallback también falló: ${e2.message}`);
              }
            } else {
              await log( "warn", "binance", `Ad ${adId}: rango ocupado [${rangeMin}-${rangeMax}], sin precio alternativo viable, saltando`);
            }
          } else {
            await log( "warn", "binance", `Ad ${adId}: error 187055 (rango ocupado), no se pudo parsear rango, saltando`);
          }
        } else if (e.message?.includes("83229") || e.message?.includes("83230")) {
          await log( "warn", "binance", `Ad ${adId}: ad offline (${e.message}), saltando`);
        } else {
          await log( "warn", "binance",
            `Ad ${adId}: error update — reintentando próximo ciclo: ${e.message}`);
        }
      }

      // Separación entre anuncios de PRECIO (bajado de 5s a 2s y luego a 1s,
      // ago 2026 — pedido explícito del usuario: necesita que el precio
      // reaccione lo más rápido posible, y ya tiene el contador de
      // rate-limit propio en el panel para saber si se está acercando al
      // límite real de Binance). Ojo: esto es SOLO el freno de precio -- el
      // de sync de cantidad (más arriba, "5s de separación entre intentos de
      // sync de cantidad") queda intacto a propósito, el usuario pidió
      // explícitamente no tocar nada de lectura/actualización de saldo.
      if (sellAdsGroup.length > 1 && sellAdsGroup.indexOf(managedAd) < sellAdsGroup.length - 1) {
        await new Promise(r => setTimeout(r, 1000));
      }
    }
    } // fin de processSellAdsGroup

    // Dic 2026 (pedido explícito del usuario): CLP y "otra moneda" (hoy
    // VES) se separan en dos grupos y corren AL MISMO TIEMPO (Promise.all),
    // en vez de un único loop secuencial donde VES tenía que esperar a que
    // TODOS los anuncios de CLP terminaran (red + el 1s de pausa de cada
    // uno) antes de que el bot lo mirara. Importante: esto NO cambia en
    // absolutamente nada el comportamiento de CLP -- sigue procesando sus
    // propios anuncios uno por uno, en el mismo orden, con la misma pausa de
    // 1s entre ellos, exactamente igual que antes; solo deja de esperar a
    // VES (ni VES a CLP). El límite real de velocidad de cuenta de Binance
    // (no revelado, ver AGENTS.md) sigue compartido entre los dos a través
    // del mismo rate limiter (canCallPriority/canCallNonUrgent), así que
    // esto no hace que el bot le pida más a Binance en total -- solo deja de
    // perder tiempo esperando una moneda a la otra sin ninguna razón real.
    const managedSellAdsClp = managedSellAds.filter((ma: any) => String((ma as any).fiat || "CLP").toUpperCase() === "CLP");
    const managedSellAdsOtherFiat = managedSellAds.filter((ma: any) => String((ma as any).fiat || "CLP").toUpperCase() !== "CLP");

    // ── Anuncios de Compra (Parte 2, sep 2026) ──
    // Espejo del bloque de Venta de arriba, en función aparte
    // (processBuyAds) para que un bug ahí nunca pueda tocar una sola línea
    // de la lógica de Venta ya probada. Usa managedAds (el mismo query de
    // arriba, sin filtrar por lado) y cruza contra myAds/ourBuyAds en vivo --
    // así funciona sin importar si la columna tradeType de un anuncio
    // guardado quedó desactualizada. Ahora corre EN PARALELO con los dos
    // grupos de Venta (antes esperaba a que el loop de Venta completo --
    // CLP + VES -- terminara primero), por el mismo pedido de arriba: la
    // Compra VES no tiene por qué esperar a la Venta de ningún lado.
    await Promise.all([
      (async () => {
        try {
          await processSellAdsGroup(managedSellAdsClp);
        } catch (e: any) {
          await log("error", "binance", `Error en ciclo de Venta (CLP): ${e.message}`);
        }
      })(),
      (async () => {
        try {
          await processSellAdsGroup(managedSellAdsOtherFiat);
        } catch (e: any) {
          await log("error", "binance", `Error en ciclo de Venta (otra moneda): ${e.message}`);
        }
      })(),
      (async () => {
        try {
          await processBuyAds(tenantId, config, client, myAds, managedAds, bs, rateLimitKey, label, log, actions, activeCapacityBuyPriceByFiat);
        } catch (e: any) {
          await log("error", "binance", `Error en ciclo de Compra: ${e.message}`);
        }
      })(),
    ]);

    // 5. Sync orders -- extraída a syncBinanceOrdersOnly() (también se llama
    // de forma independiente desde executeBotCycle, sin importar si el bot
    // de precio está prendido o no, ver el comentario ahí).
    await syncBinanceOrdersOnly(tenantId, client, label, log);

    // Update stored price/target for UI
    await log( "info", "binance", `Ciclo completado: managedAds: ${managedAds.length}`);

    try {
      await autoCloseCycle(prisma, tenantId, label, client, log, "binance", "SELL");
    } catch (e: any) {
      await log( "warn", "binance", `Auto-close cycle check: ${e.message}`);
    }

    try {
      await autoCloseCycle(prisma, tenantId, label, client, log, "binance", "BUY", myAds);
    } catch (e: any) {
      await log( "warn", "binance", `Auto-close cycle Compra check: ${e.message}`);
    }
  } catch (e: any) {
    await log( "error", "binance", `Error en ciclo: ${e.message}`);
  }

  return { actions };
}

// ═══════════════ Motor de precio de Anuncios de Compra (Parte 2, sep 2026) ═══════════════
// Espejo del bloque de Venta de runBinanceCycle de arriba, pero persiguiendo
// el precio hacia ARRIBA con un TECHO en vez de hacia abajo con un piso.
// Reglas de negocio confirmadas explícitamente con el usuario:
//   - No existe "capacity" para Compra -- el techo es un precio fijo en CLP
//     que el usuario escribe a mano por anuncio (reusa la columna
//     botSafeMarginPct, reinterpretada: para Venta es un %, para Compra es
//     un precio absoluto -- ver botRenderAdPill en part-04.js).
//   - El precio máximo REAL que el anuncio puede ofrecer descuenta la
//     comisión de Binance: ceiling = techo × (1 - comisión% / 100).
//   - Misma estrategia top1/spread que Venta, misma familia de filtros de
//     competencia (capital mínimo, monto, método de pago, comerciantes
//     excluidos, distancia mínima entre anuncios propios).
//   - Dirección de urgencia invertida: para Compra, BAJAR precio (recuperar
//     margen) es prioritario; SUBIR (perseguir competencia por ganar la
//     venta) no es urgente -- espejo exacto del razonamiento ya usado en
//     Venta ("subir precio es prioritario, bajar persiguiendo competencia no
//     es urgente").
// managedAds llega ya calculado por runBinanceCycle (mismo query, sin
// filtrar por lado) -- acá se cruza contra ourBuyAds (derivado de myAds, la
// lectura EN VIVO de Binance) para encontrar cuáles son de Compra, en vez de
// confiar en la columna tradeType guardada (que puede haber quedado
// desactualizada para anuncios creados antes de este arreglo).
async function processBuyAds(
  tenantId: number,
  config: P2PBotConfigData | P2PBotExchangeConfigData,
  client: BinanceP2PClient,
  myAds: any[],
  managedAds: any[],
  bs: BinanceState,
  rateLimitKey: string,
  label: string,
  log: (level: string, exchange: string | null, message: string, details?: any) => Promise<void>,
  actions: BotAction[],
  activeCapacityBuyPriceByFiat: Record<string, number | null> = {}
): Promise<void> {
  // Pedido explícito del usuario (dic 2026, soporte VES): este filtro exigía
  // currencyId==="CLP", así que un anuncio de Compra en VES nunca entraba
  // acá -- quedaba completamente sin gestionar. Ahora acepta cualquier
  // moneda; el fetch de competidores de más abajo usa la moneda real de
  // cada anuncio (cache por fiat, ver buyCompetitorCacheByFiat).
  const ourBuyAds = myAds.filter(
    (a: any) => a.side === 0 && a.tokenId === "USDT"
  );
  let managedBuyAds = managedAds.filter(
    (ma: any) => ma.adId && ourBuyAds.some((a: any) => String(a.id) === String(ma.adId))
  );
  if (managedBuyAds.length === 0) return;

  const exchangeTop1Diff = Number(config.top1Diff) || 0.1;
  const exchangeCommissionPct = Number((config as any).commissionPct) || 0.14;
  const exchangeMinCapital = Number((config as any).minCompetitorCapital) || 0;
  const exchangeCompetePayTypes = (config as any).competePayTypes as string[] | null | undefined;
  const exchangeMinAdPriceDiffPct = (config as any).minAdPriceDiffPct != null ? Number((config as any).minAdPriceDiffPct) : 0.1;

  // ── Chequeo de límites duplicados entre anuncios de Compra propios ──
  // Mismo criterio que el bloque de Venta (Binance cierra anuncios con
  // mismo límite en la misma dirección) -- acá solo compara Compra contra
  // Compra, nunca contra un anuncio de Venta.
  {
    const duplicateLimitAdIds = new Set<number>();
    const duplicateLimitBinanceAdIds = new Set<string>();
    for (let i = 0; i < managedBuyAds.length; i++) {
      for (let j = i + 1; j < managedBuyAds.length; j++) {
        const adA = managedBuyAds[i];
        const adB = managedBuyAds[j];
        if (String(adA.adId) === String(adB.adId)) continue;
        const buyA = ourBuyAds.find((a: any) => String(a.id) === String(adA.adId));
        const buyB = ourBuyAds.find((a: any) => String(a.id) === String(adB.adId));
        if (!buyA || !buyB) continue;
        const sameLimit = Number(buyA.minAmount) > 0
          && Number(buyA.minAmount) === Number(buyB.minAmount)
          && Number(buyA.maxAmount) === Number(buyB.maxAmount);
        if (!sameLimit) continue;
        duplicateLimitAdIds.add(adA.id);
        duplicateLimitAdIds.add(adB.id);
        duplicateLimitBinanceAdIds.add(String(adA.adId));
        duplicateLimitBinanceAdIds.add(String(adB.adId));
        await log("error", "binance",
          `🚫 Anuncios de Compra ${adA.adId} y ${adB.adId} tienen el MISMO límite (${buyA.minAmount}-${buyA.maxAmount} CLP) -- Binance puede cerrarlos por esto. Se desactivó el bot en ambos automáticamente. Corrige el límite en la app de Binance y vuelve a activarlos manualmente desde el panel cuando el límite sea distinto.`);
      }
    }
    if (duplicateLimitAdIds.size > 0) {
      await prisma.p2PBotAd.updateMany({ where: { id: { in: [...duplicateLimitAdIds] } }, data: { botEnabled: false } });
      for (const binanceAdId of duplicateLimitBinanceAdIds) {
        try {
          await client.updateAd({ adId: binanceAdId, visible: 0 });
          await log("warn", "binance", `🔒 Ad ${binanceAdId}: ocultado en Binance (visible: 0) por límite duplicado.`);
        } catch (e: any) {
          await log("warn", "binance", `Ad ${binanceAdId}: no se pudo ocultar en Binance (${e.message}) -- igual quedó apagado de nuestro lado.`);
        }
      }
      managedBuyAds = managedBuyAds.filter((ma: any) => !duplicateLimitAdIds.has(ma.id));
      if (managedBuyAds.length === 0) return;
    }
  }

  // ── Competidores de Compra (cache propia POR MONEDA, separada de la de
  // Venta) ── Mismo quirk de Binance ya documentado: tradeType invertido --
  // pedir "SELL" es lo que trae los anuncios de COMPRA reales de otros
  // usuarios (confirmado en vivo antes de escribir este código). Pedido
  // explícito del usuario (dic 2026, soporte VES): antes este fetch era
  // fijo en CLP -- ahora se pide un fetch por cada moneda que de verdad
  // tenga al menos un anuncio de Compra gestionado este ciclo, igual que ya
  // se hace para Venta.
  const now = Date.now();
  const neededBuyFiats = new Set(
    managedBuyAds.map((ma: any) => String(ma.fiat || "CLP").toUpperCase())
  );
  for (const fiat of neededBuyFiats) {
    const cc = getBuyCompetitorCache(bs, fiat);
    if (now - cc.lastFetch > 300 && !cc.isFetching) {
      cc.isFetching = true;
      try {
        const [page1, page2] = await Promise.all([
          client.getOnlineAds({ asset: "USDT", fiat, tradeType: "SELL", rows: 20, page: 1, payTypes: [] }),
          client.getOnlineAds({ asset: "USDT", fiat, tradeType: "SELL", rows: 20, page: 2, payTypes: [] }),
        ]);
        const allRaw = [...(page1?.data ?? []), ...(page2?.data ?? [])];
        await log("debug", "binance", `Fetch Compra (${fiat}): ${allRaw.length} competidores`);
        if (allRaw.length > 0 || cc.cached.length === 0) {
          cc.cached = allRaw.map(normalizeBinanceAd);
        } else {
          await log("warn", "binance", `API Compra (${fiat}) devolvió 0 competidores, preservando cache anterior (${cc.cached.length} items)`);
        }
        cc.lastFetch = Date.now();
        cc.lastCount = cc.cached.length;
      } catch (e: any) {
        await log("warn", "binance", `Fetch competidores Compra (${fiat}): ${e.message}`);
      } finally {
        cc.isFetching = false;
      }
    }
  }

  const ownBuyAdPrices = new Map<string, number>();
  for (const ma of managedBuyAds) {
    const buyAd = ourBuyAds.find((a: any) => String(a.id) === String(ma.adId));
    if (buyAd) ownBuyAdPrices.set(String(ma.adId), Number(buyAd.price));
  }

  for (const managedAd of managedBuyAds) {
    const adId = managedAd.adId;
    const ourBuyAd = ourBuyAds.find((a: any) => String(a.id) === String(adId));
    if (!ourBuyAd) {
      await log("warn", "binance", `Ad Compra ${adId}: no encontrado (se saltó)`);
      continue;
    }
    const currentPrice = Number(ourBuyAd.price);
    const as = getAdState(bs, adId);
    const adFiat = String(managedAd.fiat || "CLP").toUpperCase();
    const rawBuyCompetitors = getBuyCompetitorCache(bs, adFiat).cached;

    // "Aplicar" por fila del Top 5 de Compra (dic 2026, pedido explícito del
    // usuario, mismo mecanismo ya usado en Venta) -- se lee UNA sola vez y se
    // borra de inmediato (fire-and-forget): es un empujón de un solo ciclo,
    // no una preferencia permanente. Si el nick elegido ya no aparece en el
    // mercado este ciclo, simplemente no hace nada especial (cae en la
    // selección automática de siempre).
    const forcedBuyTargetNick = (managedAd as any).forcedTargetNick
      ? String((managedAd as any).forcedTargetNick).trim().toLowerCase()
      : null;
    if (forcedBuyTargetNick) {
      prisma.p2PBotAd.updateMany({
        where: { id: managedAd.id },
        data: { forcedTargetNick: null, forcedTargetPrice: null },
      }).catch(() => {});
    }

    const adTop1Diff = managedAd.botTop1Diff != null ? Number(managedAd.botTop1Diff) : exchangeTop1Diff;
    const adCommissionPct = managedAd.botCommissionPct != null ? Number(managedAd.botCommissionPct) : exchangeCommissionPct;
    const adMinCapital = managedAd.botMinCompetitorCapital != null ? Number(managedAd.botMinCompetitorCapital) : exchangeMinCapital;
    let adCompetePayTypes = managedAd.botCompetePayTypes != null ? (managedAd.botCompetePayTypes as string[] | null | undefined) : exchangeCompetePayTypes;
    if (adCompetePayTypes && adCompetePayTypes[0] === "all") {
      adCompetePayTypes = null;
    } else if (!adCompetePayTypes || !adCompetePayTypes.length) {
      adCompetePayTypes = null;
    }
    const adExcludedMerchants = new Set(
      ((managedAd.botExcludedMerchants as string[] | null) || [])
        .map((n) => String(n).trim().toLowerCase())
        .filter(Boolean)
    );
    const adMinAdPriceDiffPct = (managedAd as any).botMinAdPriceDiffPct != null ? Number((managedAd as any).botMinAdPriceDiffPct) : exchangeMinAdPriceDiffPct;

    // Techo real -- dic 2026, pedido explícito del usuario: "quiero que el
    // bot de VES funcione como funciona el de CLP". Antes, este techo era un
    // PRECIO ABSOLUTO guardado (botSafeMarginPct), calculado UNA SOLA VEZ por
    // el panel (precio del Capacity × (1 − margen%)) cuando se abría/editaba
    // el anuncio -- si el Capacity activo cambiaba después (nueva venta con
    // otro precio) sin que nadie volviera a abrir esa tarjeta, el techo
    // quedaba viejo, y al no haber competidor el anuncio caía a ese número
    // desactualizado (podía quedar muy cerca del costo real, sin tu margen).
    // Ahora el SERVIDOR recalcula el techo en caliente cada ciclo, en los DOS
    // modos de "Precio fuente":
    //   - Capacity: precio base = precio real del Capacity activo
    //     (activeCapacityBuyPriceByFiat), igual que ya hace Venta.
    //   - Manual: precio base = botManualRefPrice, el precio que el usuario
    //     escribe a mano en el panel ("Precio de referencia") -- pedido
    //     explícito del usuario (dic 2026): "el precio de referencia que yo
    //     ponga ahí es el que se va a usar como referencia", NO el Capacity
    //     (antes Manual no tenía ningún precio propio y terminaba quedando
    //     fuera de este recálculo en caliente).
    // En los dos casos: techo = precio base × (1 − margen%) × (1 − comisión%).
    // botSafeMarginPct queda solo como último respaldo (anuncios viejos sin
    // ninguno de los dos precios configurado todavía) -- dic 2026, pedido
    // explícito del usuario: "lo q no tiene q salir es el valor de precio
    // maximo real... con el precio q nos este dando el techo maximo es
    // suficiente es el unico q necesitamos". Antes el panel guardaba en
    // botSafeMarginPct el techo SIN comisión (la comisión se restaba recién
    // acá), y mostraba el número final aparte en un hint separado. Ahora el
    // panel guarda directamente el techo YA FINAL (margen y comisión ya
    // aplicados) en ese mismo campo -- así que el respaldo de acá, a
    // diferencia de antes, NO debe volver a restarle la comisión (se contaría
    // dos veces).
    const adPriceSource = managedAd.botPriceSource || "capacity";
    let priceBase = 0;
    if (adPriceSource === "capacity") {
      priceBase = activeCapacityBuyPriceByFiat[adFiat] || 0;
    } else {
      priceBase = managedAd.botManualRefPrice != null ? Number(managedAd.botManualRefPrice) : 0;
    }
    let ceiling = 0;
    if (priceBase > 0) {
      const adMarginPct = managedAd.botPriceFloorPct != null ? Number(managedAd.botPriceFloorPct) : 0;
      const techoBase = priceBase * (1 - adMarginPct / 100);
      ceiling = techoBase * (1 - adCommissionPct / 100);
      await log("debug", "binance", `Ad Compra ${adId}: techo recalculado en caliente desde ${adPriceSource === "capacity" ? "Capacity" : "precio de referencia manual"} (${priceBase}) con margen ${adMarginPct}% y comisión ${adCommissionPct}% → ${ceiling.toFixed(4)}`);
    }
    if (ceiling <= 0) {
      // Respaldo: ni Capacity activo ni precio de referencia manual
      // configurado -- este valor ya viene con margen y comisión aplicados
      // desde el panel, no hay que volver a tocarlo.
      ceiling = managedAd.botSafeMarginPct != null ? Number(managedAd.botSafeMarginPct) : 0;
    }
    if (ceiling <= 0) {
      await log("warn", "binance", `Ad Compra ${adId}: sin techo máximo configurado (ni Capacity activo ni valor manual), saltando`);
      continue;
    }

    const adStrategy = managedAd.botStrategy === "spread" ? "spread" : "top1";
    let targetPrice: number;

    if (adStrategy === "spread") {
      // Precio fijo que el usuario escribe directamente (sin traducción a %
      // -- a diferencia de Venta, acá no hay "costo" del cual calcular un %).
      const fixedPrice = managedAd.botSpreadPct != null ? Number(managedAd.botSpreadPct) : ceiling;
      targetPrice = Math.min(fixedPrice, ceiling);
      await log("debug", "binance", `Ad Compra ${adId}: estrategia precio fijo — fixedPrice=${fixedPrice} ceiling=${ceiling.toFixed(4)} targetPrice=${targetPrice.toFixed(4)}`);
    } else {
      let competitors: any[] = [];
      let needsPaymentFilter = true;
      const adTransAmount = managedAd.botCompeteTransAmount ? Number(managedAd.botCompeteTransAmount) : null;

      if (adCompetePayTypes?.[0] === "__match_ad__") {
        const ids = (ourBuyAd?.payments || []).map((p: any) => String(p));
        const names = (ourBuyAd?.paymentMethods || []).map((p: any) => String(p));
        const payTypes = [...new Set([...ids, ...names])];
        if (payTypes.length > 0) {
          // Bug real confirmado en vivo (dic 2026): pedirle a la API de
          // Binance que filtre por payTypes acá devolvía 0 competidores de
          // forma consistente desde el servidor de producción, SIEMPRE,
          // mientras un script de prueba manual con los MISMOS parámetros
          // exactos (mismo payType "Mercantil", misma cuenta) sí encontraba
          // competidores reales (uno a 1097.45, bien por debajo del techo).
          // El fetch SIN filtro de payType (el que ya usa el resto del
          // código, "Fetch (VES): 40 competidores") nunca falló en el mismo
          // período -- todo apunta a que Binance aplica algún límite/filtro
          // propio específico al parámetro payTypes de este endpoint cuando
          // se repite muy seguido desde la misma cuenta (no es un error, es
          // una respuesta "válida" con 0 resultados). Arreglo: se deja de
          // pedirle el filtro a la API (se pide la lista completa, igual que
          // el resto del código, que sí es confiable) y se aplica el MISMO
          // filtro de payType LOCALMENTE con el post-filtro de más abajo
          // (needsPaymentFilter se deja en true a propósito).
          //
          // Bug real confirmado en vivo (dic 2026): con solo 2 páginas (40
          // competidores del mercado COMPLETO, sin importar el método de
          // pago), un método poco común podía tener un competidor real y
          // viable que quedaba FUERA de esos 40 simplemente porque 40+
          // vendedores con otros métodos de pago eran más baratos -- el
          // filtro local de payType nunca llegaba a verlo. Se suben a 5
          // páginas (100 competidores) para que un método menos común tenga
          // margen real de aparecer antes del filtro local (mismo arreglo
          // que el lado de Venta).
          // Dic 2026 (pedido explícito del usuario, caso real: anuncio
          // "Mercantil" pegado en el techo durante horas mientras DIOSESBUENO
          // y Criptochela competían a mejor precio en vivo en la app). Se
          // probó en vivo, 2 veces, pedirle el filtro directo a Binance con
          // estos mismos parámetros -- al revés de lo que decía el hallazgo
          // anterior (devolvía 0 siempre), esta vez devolvió resultados
          // reales y correctos las 2 veces (coincidiendo con la app real,
          // nombre por nombre). Como esa investigación anterior fue
          // específicamente desde el SERVIDOR de producción (acá se probó
          // desde otro entorno), no se puede descartar del todo que Binance
          // trate distinto esa llamada según de dónde venga -- por eso esto
          // NO reemplaza el fetch sin filtro de abajo, se intenta PRIMERO y
          // si no trae nada (0 resultados o error), se cae exactamente al
          // mismo camino de siempre (fetch sin filtro + filtro local), sin
          // perder nada si el hallazgo viejo resulta ser cierto desde Vercel.
          let filteredByApi = false;
          try {
            const pagesFiltered = await Promise.all(
              [1, 2, 3, 4, 5].map((page) =>
                client.getOnlineAds({ asset: "USDT", fiat: adFiat, tradeType: "SELL", rows: 20, page, payTypes, ...(adTransAmount ? { transAmount: adTransAmount } : {}) })
              )
            );
            const combinedFiltered = pagesFiltered.flatMap((p) => p?.data ?? []);
            if (combinedFiltered.length > 0) {
              competitors = combinedFiltered.map(normalizeBinanceAd);
              needsPaymentFilter = false;
              filteredByApi = true;
              await log("debug", "binance", `Ad Compra ${adId}: fetch CON filtro payTypes=${JSON.stringify(payTypes)} devolvió ${competitors.length} competidores`);
            }
          } catch (e: any) {
            await log("debug", "binance", `Ad Compra ${adId}: fetch con filtro payTypes falló (${e.message}), probando sin filtro`);
          }
          if (!filteredByApi) {
            try {
              const pages = await Promise.all(
                [1, 2, 3, 4, 5].map((page) =>
                  client.getOnlineAds({ asset: "USDT", fiat: adFiat, tradeType: "SELL", rows: 20, page, payTypes: [], ...(adTransAmount ? { transAmount: adTransAmount } : {}) })
                )
              );
              const combined = pages.flatMap((p) => p?.data ?? []);
              competitors = combined.map(normalizeBinanceAd);
              await log("debug", "binance", `Ad Compra ${adId}: fetch sin filtro devolvió ${competitors.length} competidores (se filtra localmente por payTypes=${JSON.stringify(payTypes)})${adTransAmount ? ` transAmount=${adTransAmount}` : ""}`);
            } catch (e: any) {
              await log("warn", "binance", `Ad Compra ${adId}: error en fetch, usando cache: ${e.message}`);
              competitors = [...rawBuyCompetitors];
            }
          }
        } else {
          competitors = [...rawBuyCompetitors];
        }
      } else if (adTransAmount) {
        try {
          const [page1, page2] = await Promise.all([
            client.getOnlineAds({ asset: "USDT", fiat: adFiat, tradeType: "SELL", rows: 20, page: 1, payTypes: [], transAmount: adTransAmount }),
            client.getOnlineAds({ asset: "USDT", fiat: adFiat, tradeType: "SELL", rows: 20, page: 2, payTypes: [], transAmount: adTransAmount }),
          ]);
          const combined = [...(page1?.data ?? []), ...(page2?.data ?? [])];
          competitors = combined.map(normalizeBinanceAd);
          await log("debug", "binance", `Ad Compra ${adId}: API filtrada por transAmount=${adTransAmount} devolvió ${competitors.length} competidores`);
        } catch (e: any) {
          await log("warn", "binance", `Ad Compra ${adId}: error API filtrada por transAmount, usando cache: ${e.message}`);
          competitors = [...rawBuyCompetitors];
        }
      } else {
        competitors = [...rawBuyCompetitors];
      }

      if (needsPaymentFilter) {
        let ourPayMethods: string[] | undefined;
        let rawPayTypes = adCompetePayTypes;
        if (typeof rawPayTypes === "string") {
          if (rawPayTypes === "all" || rawPayTypes === "*") rawPayTypes = null;
        }
        if (rawPayTypes && rawPayTypes.length > 0 && rawPayTypes[0] !== "*") {
          if (rawPayTypes[0] === "__match_ad__") {
            const ids = (ourBuyAd?.payments || []).map((p: any) => String(p));
            const names = (ourBuyAd?.paymentMethods || []).map((p: any) => String(p));
            ourPayMethods = [...new Set([...ids, ...names])];
          } else if (Array.isArray(rawPayTypes)) {
            ourPayMethods = rawPayTypes;
          }
          if (ourPayMethods && ourPayMethods.length > 0) {
            const beforeCount = competitors.length;
            competitors = competitors.filter((c: any) => {
              const cmpAll = [
                ...(c.payments || []).map((p: any) => String(p)),
                ...(c.paymentMethods || []).map((p: any) => String(p)),
              ];
              return cmpAll.some((p: string) => ourPayMethods!.includes(p));
            });
            if (competitors.length === 0 && beforeCount > 0) {
              await log("warn", "binance", `Ad Compra ${adId}: filtro pago eliminó ${beforeCount} competidores.`);
            }
          }
        }
      }
      if (adExcludedMerchants.size > 0) {
        competitors = competitors.filter((c: any) => !adExcludedMerchants.has(String(c.nickName || "").trim().toLowerCase()));
      }
      // Mismo bug y mismo arreglo que el lado de Venta (dic 2026): este
      // "continue" cortaba el ciclo antes de llegar a la lógica de "viable
      // vacío -> cae al techo" de más abajo. Reportado en vivo por el
      // usuario con este anuncio exacto (filtro de pago "Mercantil" dejaba
      // 0 competidores) -- el techo subía (1096,879) pero el precio real
      // quedaba congelado en 1096,001 para siempre, sin ningún "continue"
      // más abajo que lo salvara.
      if (competitors.length === 0) {
        await log("warn", "binance", `Ad Compra ${adId}: sin competidores tras filtro — cayendo al techo`);
      }

      // Viabilidad: nunca seguir a un competidor que YA pide más de nuestro
      // techo (lo contrario del piso de Venta) -- el usuario confirmó que no
      // hay una sub-capa extra de margen, el techo ya cumple ese rol.
      const viable = competitors.filter((c: any) => {
        if (Number(c.price) > ceiling) return false;
        if (c.userType && c.userType !== "merchant") return false;
        if (adMinCapital > 0) {
          const cap = Number(c.lastQuantity ?? c.surplusAmount ?? c.tradableQuantity ?? c.quantity ?? 0);
          if (cap < adMinCapital) return false;
        }
        return true;
      });
      if (viable.length === 0 && competitors.length > 0) {
        // Diagnóstico pedido por el usuario (dic 2026): antes esto solo decía
        // "viable vacío", sin decir POR QUÉ cada competidor con el mismo
        // método de pago quedó afuera -- el usuario confirmó la regla "SIEMPRE
        // tiene que competir con los comerciantes de Mercantil, nunca irse al
        // techo si hay alguno por debajo" -- con esto, la próxima vez que pase
        // se puede ver exactamente si fue precio > techo, no-merchant o poco
        // capital, en vez de adivinar.
        const detail = competitors.map((c: any) => {
          const cap = Number(c.lastQuantity ?? c.surplusAmount ?? c.tradableQuantity ?? c.quantity ?? 0);
          const reasons: string[] = [];
          if (Number(c.price) > ceiling) reasons.push(`precio ${c.price} > techo ${ceiling.toFixed(4)}`);
          if (c.userType && c.userType !== "merchant") reasons.push(`userType=${c.userType}`);
          if (adMinCapital > 0 && cap < adMinCapital) reasons.push(`capital ${cap} < mínimo ${adMinCapital}`);
          return `${c.nickName || c.id}: precio=${c.price} cap=${cap} userType=${c.userType || "?"} → ${reasons.join(", ") || "sin razón clara"}`;
        }).join(" | ");
        await log("debug", "binance", `Ad Compra ${adId}: viable vacío — ${competitors.length} competidores tras filtro, ceiling=${ceiling.toFixed(4)} — cayendo al techo. Detalle: ${detail}`);
      }

      // Orden DESCENDENTE (el competidor más caro primero -- el más
      // atractivo para un vendedor real, al revés que Venta).
      viable.sort((a: any, b: any) => Number(b.price) - Number(a.price));
      const myAdIds = new Set(myAds.map((a: any) => a.id));
      const sortedCompetitors = viable.filter((c: any) => !myAdIds.has(c.id));

      // Pedido explícito del usuario (dic 2026): "no obligatoriamente se
      // tiene que ir a costo porque si dentro de la lista hay otro
      // comerciante con el que pueda competir eso es lo que debe hacer" --
      // antes esto tomaba SOLO al competidor más caro (el primero de la
      // lista) y, si sumarle la diferencia (adTop1Diff) se pasaba del techo,
      // recortaba directo al techo (costo real) -- aunque hubiera otro
      // competidor más abajo en la lista al que sí le podía ganar sin
      // pasarse. Ahora recorre la lista (ya ordenada de más caro a más
      // barato, todos ya <= techo por el filtro de "viable" de arriba)
      // buscando al PRIMERO al que de verdad le gane sin pasarse del techo
      // (precio + diff <= techo); si ese en particular está demasiado pegado
      // al techo, prueba con el siguiente, siempre hacia abajo. Solo si
      // NINGÚN competidor deja margen por debajo del techo (ej: todos están
      // pegados justo en el techo, o no hay ninguno viable) recién ahí cae
      // al techo mismo -- mismo principio ya validado para Venta: el techo
      // es un LÍMITE, nunca un valor de reposo.
      let matchedCompetitor: any = null;
      targetPrice = ceiling;
      // "Aplicar" por fila del Top 5 de Compra (dic 2026, pedido explícito
      // del usuario) -- mismo mecanismo que forcedMatch en Venta: si el
      // operador eligió un competidor puntual desde el panel, se sigue A ESE
      // (sin pasarse del techo), saltando la selección automática de abajo.
      const forcedBuyMatch = forcedBuyTargetNick
        ? sortedCompetitors.find((c: any) => String(c.nickName || "").trim().toLowerCase() === forcedBuyTargetNick)
        : null;
      if (forcedBuyMatch) {
        matchedCompetitor = forcedBuyMatch;
        targetPrice = Math.min(Number(forcedBuyMatch.price) + adTop1Diff, ceiling);
        await log("info", "binance", `Ad Compra ${adId}: competidor forzado manualmente desde el panel -> ${forcedBuyMatch.nickName || forcedBuyMatch.id}@${forcedBuyMatch.price}`);
      } else {
        for (const c of sortedCompetitors) {
          const candidate = Number(c.price) + adTop1Diff;
          if (candidate <= ceiling) { matchedCompetitor = c; targetPrice = candidate; break; }
        }
        if (!matchedCompetitor) {
          if (sortedCompetitors.length > 0) {
            await log("debug", "binance", `Ad Compra ${adId}: ningún competidor de la lista deja margen por debajo del techo (${ceiling.toFixed(4)}) tras sumarle la diferencia — cayendo al techo`);
          }
        }
      }

      // Guarda qué competidor se está siguiendo AHORA MISMO y el techo real
      // usado este ciclo -- dic 2026, pedido explícito del usuario, mismo
      // patrón ya usado en Venta (lastTargetNick/lastTargetPrice/lastSafeFloor)
      // para que el panel pueda mostrar "Competidor compra"/"Hasta dónde
      // puede subir" en vivo. No cambia en nada cómo se decide el precio.
      prisma.p2PBotAd.updateMany({
        where: { id: managedAd.id },
        data: {
          lastBuyTargetNick: matchedCompetitor ? String(matchedCompetitor.nickName || matchedCompetitor.id || "").slice(0, 100) : null,
          lastBuyTargetPrice: matchedCompetitor ? Number(matchedCompetitor.price) : null,
          lastBuyCeiling: ceiling,
        },
      }).catch(() => {});
    }

    // ── Distancia mínima con nuestros otros anuncios de Compra ──
    if (adMinAdPriceDiffPct > 0) {
      for (const [otherId, otherPrice] of ownBuyAdPrices) {
        if (otherId === String(adId) || !otherPrice) continue;
        const gapPct = (Math.abs(targetPrice - otherPrice) / otherPrice) * 100;
        if (gapPct < adMinAdPriceDiffPct) {
          const requiredGap = otherPrice * (adMinAdPriceDiffPct / 100);
          let adjusted = targetPrice <= otherPrice ? otherPrice - requiredGap : otherPrice + requiredGap;
          if (adjusted > ceiling) adjusted = otherPrice - requiredGap;
          await log("info", "binance",
            `Ad Compra ${adId}: precio ${targetPrice.toFixed(2)} muy cerca del anuncio ${otherId} (${otherPrice}) — ajustado a ${adjusted.toFixed(2)} para respetar el ${adMinAdPriceDiffPct}% mínimo que exige Binance entre anuncios propios`);
          targetPrice = adjusted;
        }
      }
    }
    ownBuyAdPrices.set(String(adId), targetPrice);

    const diff = Math.abs(currentPrice - targetPrice);
    await log("debug", "binance", `Ad Compra ${adId}: currentPrice=${currentPrice} targetPrice=${targetPrice} diff=${diff} ceiling=${ceiling.toFixed(4)}`);
    if (diff < 0.005) {
      continue;
    }

    // Espejo invertido de la lógica de urgencia de Venta: para Compra, BAJAR
    // precio (recuperar margen) es prioritario; SUBIR (perseguir competencia
    // por ganar la venta) no es urgente. Reusa los mismos contadores de
    // AdState que Venta (priceUpTimestamps/updateTimestamps) -- cada anuncio
    // tiene su propio AdState por adId, así que un anuncio de Compra nunca
    // comparte contador con uno de Venta.
    const isPriceDown = targetPrice < currentPrice;
    if (isPriceDown) {
      const oneHourAgo = Date.now() - 3600000;
      as.priceUpTimestamps = as.priceUpTimestamps.filter(t => t > oneHourAgo);
      as.currentWeight = Math.max(as.currentWeight, client.latestWeight);
      if (as.currentWeight >= 4000) { await log("warn", "binance", `Ad Compra ${adId}: weight ${as.currentWeight} ≥ 4000, pausando bajada`); continue; }
      if (as.priceUpTimestamps.length >= 80) { await log("warn", "binance", `Ad Compra ${adId}: límite 80 movimientos prioritarios/hora alcanzado, saltando`); continue; }
      if (as.lastPriceUpAt > 0 && (Date.now() - as.lastPriceUpAt < 300)) { continue; }
    } else {
      as.currentWeight = Math.max(as.currentWeight, client.latestWeight);
      const oneHourAgo = Date.now() - 3600000;
      as.updateTimestamps = as.updateTimestamps.filter(t => t > oneHourAgo);
      if (as.updateTimestamps.length >= 3600) { await log("warn", "binance", `Ad Compra ${adId}: límite 3600/hr alcanzado, saltando`); continue; }
      if (as.lastUpdateAt > 0 && (Date.now() - as.lastUpdateAt < 300)) { continue; }
      if (as.currentWeight >= 4000) { await log("warn", "binance", `Ad Compra ${adId}: weight ${as.currentWeight} ≥ 4000, pausando`); continue; }
    }

    const rateOk = isPriceDown ? await canCallPriority(rateLimitKey) : await canCallNonUrgent(rateLimitKey);
    if (!rateOk) {
      const u = await getUsage(rateLimitKey);
      await log("info", "binance",
        `Ad Compra ${adId}: autolímite (${u.used}/${u.cap} por minuto) — ${isPriceDown ? "esperando cupo para bajar" : "subida no urgente, se salta este ciclo"}`);
      continue;
    }
    if (as.lastRetryAttemptAt > 0 && Date.now() - as.lastRetryAttemptAt < 8000) {
      continue;
    }

    try {
      const payload: any = { adId, price: targetPrice };
      if (as.hiddenAt > 0) payload.visible = 1;
      // Pedido explícito del usuario (dic 2026, Compra VES): el límite
      // mínimo/máximo que se configura en el panel ("Límite mínimo/máximo")
      // se manda SIEMPRE que se actualiza el anuncio, para que el límite
      // real en Binance sea el que el usuario eligió, no el que quedó de
      // antes. Alcance acotado a pedido explícito del usuario: solo Compra
      // VES, no Venta ni otros fiat.
      if (adFiat === "VES") {
        const cfgMin = Number(managedAd.minAmount || 0);
        const cfgMax = Number(managedAd.maxAmount || 0);
        if (cfgMin > 0) payload.minSingleTransAmount = cfgMin;
        if (cfgMax > 0) payload.maxSingleTransAmount = cfgMax;
      }
      await recordCall(rateLimitKey);
      as.lastRetryAttemptAt = Date.now();
      await log("info", "binance",
        `Ad Compra ${adId}: price update → price=${targetPrice.toFixed(2)}${as.hiddenAt > 0 ? " (restaurando visibilidad)" : ""}`);
      await client.updateAd(payload);
      as.lastUpdateAt = Date.now();
      as.correctionFailSince = 0;
      if (as.hiddenAt > 0) {
        const hiddenForS = Math.round((Date.now() - as.hiddenAt) / 1000);
        await log("info", "binance", `Ad Compra ${adId}: reactivado — estuvo oculto ${hiddenForS}s`);
        as.hiddenAt = 0;
      }
      if (isPriceDown) { as.priceUpTimestamps.push(Date.now()); as.lastPriceUpAt = Date.now(); }
      else { as.updateTimestamps.push(Date.now()); }
      actions.push({ action: "update_price", exchange: "binance", adId, currentPrice, suggestedPrice: targetPrice, reason: `Precio Compra: ${currentPrice} → ${targetPrice.toFixed(2)}`, timestamp: Date.now() });
      await log("info", "binance", `Ad Compra ${adId}: ${currentPrice} → ${targetPrice.toFixed(2)}`);
    } catch (e: any) {
      if (e.message?.includes("187049") || e.message?.includes("187040")) {
        if (as.correctionFailSince === 0) as.correctionFailSince = Date.now();
        const failingForMs = Date.now() - as.correctionFailSince;
        const u2 = await getUsage(rateLimitKey);
        await log("warn", "binance",
          `Ad Compra ${adId}: 187049/187040 (autolímite en ${u2.used}/${u2.cap}/min) — lleva ${Math.round(failingForMs / 1000)}s sin poder corregir, reintenta el próximo ciclo`);
        if (failingForMs > 25000 && as.hiddenAt === 0 && await canCallPriority(rateLimitKey)) {
          try {
            await recordCall(rateLimitKey);
            await client.updateAd({ adId, visible: 0 });
            as.hiddenAt = Date.now();
            await log("warn", "binance",
              `🔒 Ad Compra ${adId}: oculto automáticamente tras ${Math.round(failingForMs / 1000)}s sin poder corregir el precio — se reactivará solo en cuanto haya cupo`);
          } catch (e3: any) {
            await log("warn", "binance", `Ad Compra ${adId}: intento de ocultar también falló: ${e3.message}`);
          }
        }
      } else if (e.message?.includes("83229") || e.message?.includes("83230")) {
        await log("warn", "binance", `Ad Compra ${adId}: ad offline (${e.message}), saltando`);
      } else {
        await log("warn", "binance", `Ad Compra ${adId}: error update — reintentando próximo ciclo: ${e.message}`);
      }
    }

    if (managedBuyAds.length > 1 && managedBuyAds.indexOf(managedAd) < managedBuyAds.length - 1) {
      await new Promise(r => setTimeout(r, 1000));
    }
  }
}

const bybitLastUpdateAt = new Map<string, number>();
const bybitModCount = new Map<string, number>();
const bybitAdCache = new Map<string, any>();

// OKX: a diferencia de Bybit (que recrea solo cada 10 mods, o si Bybit
// rechaza con rate limit), CADA update en OKX ya recrea el anuncio -- no
// hace falta modCount. okxAdCache cubre la misma ventana de carrera que
// bybitAdCache: justo después de recrear, active-list todavía puede no
// reflejar el adId nuevo por uno o dos ciclos.
const okxAdCache = new Map<string, any>();
// Límite real descubierto en vivo (dic 2026, código 55723): la cuenta tiene
// un tope de valor TOTAL del anuncio en fiat (probablemente atado al nivel
// de verificación/KYC de OKX) -- mandar el saldo completo de la wallet como
// cryptoAmount puede superarlo por poco. No viene documentado en ningún
// endpoint (ni ad/config lo expone) -- se aprende del propio mensaje de
// rechazo de OKX la primera vez que pasa. Persistido en Neon
// (P2PBotAd.okxOrderCapFiat/okxCooldownUntil), NO en un Map en RAM -- varias
// copias del servidor (Vercel) no comparten memoria entre sí, así que un Map
// acá se "olvida" apenas el siguiente ciclo cae en otra copia (confirmado en
// vivo dic 2026: el cooldown funcionaba 2-3 ciclos y después se reiniciaba
// solo, justo el patrón de memoria no compartida).

// "Estrategia Relevo" (oct 2026, rediseñada tras feedback explícito del
// usuario -- la primera versión hacía que wing3 copiara el precio del leader
// todo el tiempo, que NO es lo que pidió). El diseño real es un RELEVO: de
// los 2 anuncios leader/wing3, solo UNO está "activo" (bajando de precio) en
// cada momento -- el otro está "de respaldo", quieto, sin tocarse. Cuando al
// activo le toca recrearse (cada ~9 cambios, límite real de Bybit para
// cualquier cuenta, no solo cuentas nuevas -- se confirmó que esto no
// cambia), el de respaldo toma el relevo: pasa a ser el nuevo activo y
// sigue bajando el precio exactamente donde se había quedado el anterior, y
// el que se acaba de recrear pasa a ser el nuevo respaldo. `activeRole` es
// el puntero que se mueve -- la etiqueta fija de cada anuncio
// (botRelevoRole: "leader"/"wing3") nunca cambia, solo cambia CUÁL de los 2
// está jugando el rol activo en este momento.
//
// `wing2Price` lo escribe el anuncio wing2 cada ciclo (se procesa primero,
// ver el orden más abajo) para que el activo sepa si ya aseguró el 2do
// puesto y puede dejar de bajar agresivo.
//
// En memoria, mismo patrón que los mapas de arriba -- si el servidor
// reinicia, se pierde el estado del relevo (quién estaba activo, en qué
// precio) pero NUNCA se pierde seguridad: el activo siempre respeta el piso
// de seguridad real, y si el estado se resetea simplemente se vuelve a
// arrancar con "leader" activo desde su precio real actual.
// `aggressive` = true significa que el activo detectó que el competidor
// real bajó su precio DE VERDAD (comparando contra `lastCompetitorPrice`,
// el precio del ciclo anterior) y por eso entró en modo "segundero" (baja
// 0,01 por ciclo sin parar). Mientras `aggressive` sea false, el activo
// simplemente se posiciona 1 paso por debajo del competidor real, SIN
// seguir bajando solo -- pedido explícito del usuario: no tiene sentido
// gastar margen bajando continuo si el rival no se está moviendo de
// verdad. `lastCompetitorPrice` es el precio del competidor real tal como
// se vio en el ciclo ANTERIOR -- se compara contra el de este ciclo para
// detectar ese movimiento.
const bybitRelevoState = new Map<string, {
  activeRole: "leader" | "wing3";
  ladderPrice: number;
  anchorPrice: number;
  aggressive: boolean;
  lastCompetitorPrice: number | null;
  wing2Price: number | null;
}>();

// Lock a nivel de base de datos (no solo en memoria) para "recrear anuncio"
// -- confirmado en vivo: dos ejecuciones del ciclo corriendo al mismo tiempo
// (ej. dos pestañas/servidores del panel abiertos) recreaban el MISMO
// anuncio en paralelo, dejando dos anuncios duplicados y la base de datos
// apuntando al que quedaba eliminado. Un lock en memoria no alcanza porque
// cada proceso de servidor tiene su propia memoria -- por eso el lock se
// guarda en la fila de P2PBotAd, visible para cualquier proceso.
async function claimBybitRecreateLock(managedAdDbId: number): Promise<boolean> {
  // Bug real confirmado en vivo (jul 2026): con 25s, dos ejecuciones
  // concurrentes (ej. el Mac local y Vercel corriendo el mismo ciclo al
  // mismo tiempo) lograron recrear el MISMO anuncio en paralelo -- cada una
  // borró/creó el suyo, dejando 2 anuncios reales vivos en Bybit mientras
  // la base de datos solo alcanzaba a registrar uno. La secuencia completa
  // (apagar viejo, borrar con hasta 3 reintentos, esperas fijas, crear
  // nuevo, activarlo, reintento por 90043) puede tardar bastante más de
  // 25s en la práctica -- se sube a 90s para cubrir el peor caso con
  // margen real, en vez de "casi alcanzar".
  const lockMs = 90000;
  const result = await prisma.p2PBotAd.updateMany({
    where: {
      id: managedAdDbId,
      OR: [{ recreateLockUntil: null }, { recreateLockUntil: { lt: new Date() } }],
    },
    data: { recreateLockUntil: new Date(Date.now() + lockMs) },
  });
  return result.count > 0;
}

// Bug real confirmado en vivo (oct 2026, "Estrategia Relevo"): postAd() a
// veces SÍ crea el anuncio de verdad en Bybit pero la respuesta no trae el
// id en ninguno de los lugares que ya se revisan (extractAdId devuelve
// undefined) -- el código entonces asumía "falló" y reintentaba con OTRO
// postAd(), creando un SEGUNDO anuncio real duplicado sin darse cuenta, o
// chocando con el límite de cuenta (912120060, "máx 2 anuncios") porque el
// primero SÍ seguía ahí sin que lo supiéramos. Resultado real observado:
// un wing2 recreado terminó con botEnabled:false (el código creyó que los
// 2 intentos fallaron) mientras el anuncio real sí existía, publicado y
// vivo, sin ningún rol asignado -- el panel de GET lo auto-detectó después
// como "anuncio nuevo" genérico, pero sin su botRelevoRole.
//
// Esta función intenta RECUPERAR el id real en vez de asumir que no se
// creó: si postAd() no tiró excepción pero no se pudo leer el id de la
// respuesta, se vuelve a consultar getMyAds() buscando un anuncio online,
// del mismo lado/moneda/precio que el que se acaba de publicar, que no sea
// ninguno de los ids que ya conocíamos de antes -- si aparece uno, es casi
// seguro el que se acaba de crear.
// dic 2026, bug real confirmado en vivo (pedido explícito del usuario: "no
// quiero que me aparezcan anuncios que no tengo activos"): client.removeAd()
// (POST /v5/p2p/item/cancel) puede responder {"retCode":0,"retMsg":"SUCCESS"}
// SIN borrar de verdad un anuncio que está offline -- confirmado probando 9
// veces seguidas contra la cuenta real (ningún error, pero el anuncio seguía
// ahí, sin cambios, incluso 8+ segundos después). Las dos recreaciones de
// abajo (tras 912300077 y tras rate-limit 912120050) confiaban en que la
// AUSENCIA de excepción de removeAd() probaba que el anuncio ya no existía
// -- con esa confianza rota, cada vez que removeAd() no-opeaba en silencio
// se creaba un anuncio nuevo AL LADO del viejo (que nunca se fue), en vez de
// reemplazarlo. Así se acumularon, durante meses, los anuncios "fantasma"
// que el usuario reportó. Esta función verifica contra la lista REAL de
// Bybit si el id sigue existiendo, en vez de confiar en la respuesta de
// removeAd().
async function bybitAdStillExists(client: BybitP2PClient, adId: string): Promise<boolean> {
  try {
    const myAdsRes = await client.getMyAds(1, 50);
    const items: any[] = myAdsRes?.result?.items || [];
    const match = items.find((a: any) => String(a.id) === String(adId));
    // dic 2026, bug real confirmado en vivo (plata real afectada): Bybit
    // NUNCA borra un anuncio de /v5/p2p/item/personal/list -- cancelar solo
    // lo pasa a status 20 (offline), pero el id se queda ahí para siempre.
    // Confirmado contra la cuenta real: tiene 1017 anuncios históricos, y los
    // 3 que el bot creía que "no se pudo eliminar" en los últimos 2 días
    // estaban los tres con status:20/isOnline:false -- es decir, la
    // cancelación SÍ había funcionado, pero este chequeo preguntaba "¿el id
    // sigue en la lista?" en vez de "¿sigue online?", y esa primera pregunta
    // jamás puede dar que no -- Bybit no borra nada de esa lista. Resultado
    // real: 24 de 24 intentos de recrear abortaron (ver logs), el bot se
    // desactivó solo cada vez. Lo que de verdad hay que confirmar es si
    // quedó offline (cancelación exitosa), no si desapareció (eso no pasa).
    if (!match) return false;
    return Number(match.status) === 10 || match.isOnline === true;
  } catch {
    // Si ni siquiera se pudo consultar, no hay forma de confirmar el estado
    // -- más seguro asumir que SIGUE online (evita crear un duplicado).
    return true;
  }
}

async function postAdRecoveringId(
  client: BybitP2PClient,
  postFields: any,
  knownAdIds: Set<string>,
  log: (level: string, exchange: string | null, message: string, details?: any) => Promise<void>
): Promise<string | null> {
  const res = await client.postAd(postFields);
  let id: string | null = res?.result?.itemId ?? res?.result?.item?.id ?? res?.result?.id ?? null;
  if (id) return String(id);

  await log("warn", "bybit", `postAd OK pero no se pudo extraer el id de la respuesta (${JSON.stringify(res).slice(0, 300)}) -- buscando el anuncio recién creado en getMyAds antes de asumir que falló`);
  try {
    await new Promise((r) => setTimeout(r, 2000));
    const myAdsRes = await client.getMyAds(1, 50);
    const items: any[] = myAdsRes?.result?.items || [];
    const match = items.find(
      (a: any) =>
        Number(a.status) === 10 &&
        a.side === 1 &&
        String(a.tokenId).toUpperCase() === "USDT" &&
        String(a.currencyId).toUpperCase() === "CLP" &&
        String(a.price) === String(postFields.price) &&
        !knownAdIds.has(String(a.id))
    );
    if (match) {
      await log("info", "bybit", `Recuperado: el anuncio sí se había creado (${match.id}), no hacía falta reintentar`);
      return String(match.id);
    }
  } catch (e: any) {
    await log("warn", "bybit", `Error buscando el anuncio recién creado para recuperar su id: ${e.message}`);
  }
  return null;
}

// Extraído de adentro de runBybitCycle (dic 2026): antes este sync SOLO corría
// si había al menos un anuncio de Bybit con botEnabled=true (el ciclo
// retornaba antes de llegar a este paso si managedAds.length === 0). El chat
// automático (chat-agent.ts) SÍ sigue viendo y procesando órdenes de Bybit
// aunque el bot de precio esté apagado -- pero chat-agent.ts nunca escribe en
// P2PBotOrder, solo en su propia tabla de estado de conversación. Resultado
// real confirmado en vivo: con el bot de Bybit apagado, una orden de 187.000
// CLP se completó de verdad (confirmado por los logs de chat: "status=completed
// group=completed") pero quedó guardada en P2PBotOrder como "pending" para
// siempre, así que nunca apareció en "Ciclo de Ventas" ni en "Resumen
// Combinado" (ambos solo cuentan status === "completed"). Se extrae esta
// función para poder llamarla SIEMPRE que tengamos un client de Bybit, sin
// importar si hay anuncios gestionados por el bot o no.
// Bug de rendimiento confirmado (dic 2026): esta función corre en CADA
// vuelta del ciclo de Bybit (cada ~1s, ver cycleInterval en la config del
// exchange) y antes hacía 1 findFirst + 1 update/create POR CADA orden de la
// página (hasta 30), uno detrás del otro, esperando cada respuesta antes de
// mandar la siguiente -- hasta 60 ida-y-vueltas seguidas a la base de datos
// por segundo. Se agrupa en: 1 sola consulta para traer el estado actual de
// TODAS las órdenes de la página de una vez, y las creaciones/actualizaciones
// que hagan falta se mandan juntas en una sola transacción (createMany para
// las nuevas, un update por cada cambio de estado real) -- en el caso más
// común (nada cambió desde la última vuelta) esto queda en 1 sola consulta
// en vez de hasta 60.
async function syncBybitOrdersToDb(tenantId: number, client: BybitP2PClient, label = "ONZE"): Promise<any[]> {
  let bybitOrders: any[] = [];
  try {
    const ordersRes = await client.getOrders({ page: 1, size: 30 });
    bybitOrders = ordersRes?.result?.items || [];
    if (bybitOrders.length === 0) return bybitOrders;

    // Bug real confirmado en vivo (dic 2026): esta función nunca guardaba
    // `label`, así que toda orden de Bybit sincronizada quedaba con el
    // default "ONZE" sin importar de qué cuenta fuera el `client` real --
    // pedido explícito del usuario: separar ONZE/ZINPLE también en Bybit.
    const orderNumbers = bybitOrders.map((o) => String(o.id));
    const existingRows = await prisma.p2PBotOrder.findMany({
      where: { tenantId, exchange: "bybit", label, orderNumber: { in: orderNumbers } },
      select: { id: true, orderNumber: true, status: true },
    });
    const existingByOrderNumber = new Map(existingRows.map((r) => [r.orderNumber, r]));

    const toCreate: any[] = [];
    const toUpdate: { id: number; status: string }[] = [];
    for (const o of bybitOrders) {
      const data = {
        tenantId, exchange: "bybit", label, orderNumber: String(o.id),
        tradeType: o.side === 0 ? "BUY" : "SELL",
        asset: o.tokenId || "USDT", fiat: o.currencyId || "CLP",
        amount: Number(o.notifyTokenQuantity) || 0,
        totalPrice: Number(o.amount) || 0,
        unitPrice: Number(o.price) || 0,
        status: bybitOrderStatusLabel(Number(o.status)),
        counterparty: o.targetNickName || "",
        executedAt: new Date(Number(o.createDate)),
      };
      const existing = existingByOrderNumber.get(data.orderNumber);
      if (existing) {
        if (existing.status !== data.status) toUpdate.push({ id: existing.id, status: data.status });
      } else {
        toCreate.push(data);
      }
    }

    const ops: any[] = [];
    if (toCreate.length) ops.push(prisma.p2PBotOrder.createMany({ data: toCreate }));
    for (const u of toUpdate) ops.push(prisma.p2PBotOrder.update({ where: { id: u.id }, data: { status: u.status } }));
    if (ops.length) await prisma.$transaction(ops);
  } catch (e: any) {}
  return bybitOrders;
}

async function runBybitCycle(
  tenantId: number,
  config: P2PBotConfigData | P2PBotExchangeConfigData,
  apiKey: string,
  secretKey: string,
  label = "ONZE"
): Promise<{ actions: BotAction[] }> {
  const actions: BotAction[] = [];
  const client = new BybitP2PClient(apiKey, secretKey);
  const log = (level: string, exchange: string | null, message: string, details?: any): Promise<void> =>
    logBot(tenantId, level, exchange, message, details, label);

  try {
    // 1. Get our current balance (non-critical, continue if fails)
    let bybitBalance = 0;
    try {
      const balanceRes = await client.getBalance("USDT");
      const usdtCoin = balanceRes?.result?.balance?.find((c: any) => c.coin === "USDT");
      bybitBalance = usdtCoin ? Number(usdtCoin.walletBalance) : 0;
      await log( "info", "bybit", `Saldo USDT: ${bybitBalance}`);
    } catch (e: any) {
      await log( "warn", "bybit", `Balance no disponible: ${e.message}`);
    }

    // 2. Get our current ads from Bybit
    let myAds: any[] = [];
    try {
      const myAdsRes = await client.getMyAds(1, 50);
      myAds = myAdsRes?.result?.items || [];
    } catch (e: any) {
      await log( "error", "bybit", `Error getMyAds: ${e.message}`);
      throw e;
    }

    // 3. Get all bot-enabled ads from DB
    let managedAds: any[] = [];
    try {
      managedAds = await prisma.p2PBotAd.findMany({
        where: { tenantId, exchange: "bybit", botEnabled: true, label },
      });
      managedAds = managedAds.filter(ma => ma.adId);
      if (managedAds.length === 0) {
        await log( "info", "bybit", "Sin anuncios con bot activado. Actívalo en cada anuncio desde el panel.");
        // Aunque no haya anuncios gestionados por el bot de precio, igual hay
        // que reflejar el estado real de las órdenes (puede haber ventas
        // reales entrando por anuncios que el usuario maneja a mano) y
        // revisar si el ciclo de ventas debe cerrarse -- ver comentario de
        // syncBybitOrdersToDb.
        await syncBybitOrdersToDb(tenantId, client, label);
        try {
          await autoCloseCycle(prisma, tenantId, label, client, log, "bybit", "SELL");
        } catch (e: any) {
          await log( "warn", "bybit", `Auto-close cycle check: ${e.message}`);
        }
        return { actions };
      }
    } catch (e: any) {
      await log( "warn", "bybit", `Error al leer anuncios gestionados: ${e.message}`);
      return { actions };
    }

    // Bybit exchange config fallbacks
    const exchangeTop1Diff = Number(config.top1Diff) || 0.1;
    const exchangeSafeMarginPct = Number((config as any).safeMarginPct) || 0;
    const exchangeMinCapital = Number((config as any).minCompetitorCapital) || 0;
    const exchangePriceSource = (config as any).priceSource || "capacity";
    const exchangePriceFloorPct = (config as any).priceFloorPct ? Number((config as any).priceFloorPct) : 0;

    // Our sell ads
    const ourSellAds = myAds.filter(
      (a: any) => a.side === 1 && a.tokenId === "USDT" && a.currencyId === "CLP"
    );

    // NOTA (sep 2026): el chequeo de "límite duplicado entre anuncios
    // propios" que existía aquí se copió del ciclo de Binance, pero esa es
    // una restricción específica de las Merchant Guidelines de BINANCE
    // ("order limit" duplicado entre anuncios propios) -- Bybit no tiene esa
    // normativa. Se quitó por completo de este ciclo para no desactivar
    // anuncios de Bybit sanos por una regla que no le aplica (confirmado
    // por el usuario). NO reintroducir este chequeo aquí sin confirmar
    // primero con soporte/documentación de Bybit que existe una regla
    // equivalente real.

    // 4. Get online competitor ads (once, with pagination)
    let rawCompetitors: any[] = [];
    try {
      for (let page = 1; page <= 1; page++) {
        const pageRes = await client.getOnlineAds({
          tokenId: "USDT",
          currencyId: "CLP",
          side: "1",
          page: String(page),
          size: "100",
        });
        const pageData = pageRes?.result?.items || [];
        if (pageData.length > 0) rawCompetitors = rawCompetitors.concat(pageData);
      }
    } catch (e: any) {
      await log( "error", "bybit", `Error getOnlineAds: ${e.message}`);
      throw e;
    }
    await log( "info", "bybit", `OnlineAds: ${rawCompetitors.length} items`);

    // "Libro de ventas" -- foto del mercado completo (no solo lo que
    // compite con nuestros anuncios), para el ranking de quién vende y
    // cuánto. No agrega llamadas nuevas a Bybit, reusa rawCompetitors.
    {
      const ourAdIds = new Set(ourSellAds.map((a: any) => String(a.id)));
      recordSellerSnapshot(
        tenantId,
        label,
        "bybit",
        "CLP",
        rawCompetitors.map((c: any) => ({
          // dic 2026, bug real confirmado en vivo: Bybit devuelve userId=0
          // para TODOS los anuncios en este listado público (no lo expone
          // por privacidad) -- usar eso como clave mezclaba a TODOS los
          // vendedores en un solo "vendedor" fantasma. El nickName SÍ es
          // único por cuenta en Bybit -- se usa como clave en su lugar.
          sellerKey: String(c.nickName ?? c.id ?? "").trim().toLowerCase(),
          nickName: String(c.nickName ?? ""),
          orderCount: Number(c.finishNum ?? c.orderNum ?? 0),
          availableUsdt: Number(c.lastQuantity ?? c.quantity ?? 0),
          price: Number(c.price ?? 0),
          isOwner: ourAdIds.has(String(c.id)),
        }))
      ).catch(() => {});
    }

    // Get active capacity (initial read)
    let activeCapacityBuyPrice: number | null = null;
    try {
      const activeCap = await getActiveCapacity(prisma, tenantId);
      if (activeCap?.buyPrice) activeCapacityBuyPrice = Number(activeCap.buyPrice);
    } catch (e) {}

    // Re-read capacity and update ads with correct price
    try {
      const activeCap = await getActiveCapacity(prisma, tenantId);
      activeCapacityBuyPrice = activeCap?.buyPrice ? Number(activeCap.buyPrice) : null;
      if (activeCapacityBuyPrice && activeCapacityBuyPrice > 0) {
        // Mismo redondeo que en runBinanceCycle -- ver ese comentario, y
        // mismo filtro tradeType:"SELL" (mismo bug real de dic 2026: este
        // campo significa otra cosa en anuncios de Compra).
        await prisma.p2PBotAd.updateMany({
          where: { tenantId, exchange: "bybit", tradeType: "SELL", botEnabled: true, botPriceSource: { not: "manual" } },
          data: { botPriceFloorPct: Math.round(activeCapacityBuyPrice * 100) / 100 },
        });
      }
    } catch (e) {}

    // "Estrategia Relevo": wing2 se procesa SIEMPRE primero, para que el
    // anuncio activo (leader o wing3, el que esté jugando ese rol este
    // ciclo) pueda leer el precio de wing2 recién calculado -- lo necesita
    // para saber si ya aseguró el 2do puesto y puede dejar de bajar
    // agresivo. Un anuncio sin rol no se ve afectado por este orden.
    const relevoOrder: Record<string, number> = { wing2: 0, leader: 1, wing3: 1 };
    managedAds = [...managedAds].sort(
      (a: any, b: any) => (relevoOrder[a.botRelevoRole ?? ""] ?? 1) - (relevoOrder[b.botRelevoRole ?? ""] ?? 1)
    );

    // 5. Process each managed ad independently
    for (const managedAd of managedAds) {
      const adId = managedAd.adId;
      let ourSellAd = ourSellAds.find((a: any) => String(a.id) === String(adId));
      if (!ourSellAd) {
        const cached = bybitAdCache.get(adId);
        if (cached) {
          ourSellAd = cached;
          await log( "info", "bybit", `Ad ${adId}: usando datos cacheados (recreación reciente)`);
        } else {
          await log( "warn", "bybit", `Ad ${adId}: no encontrado en myAds`);
          continue;
        }
      } else {
        bybitAdCache.delete(adId);
      }
      const currentPrice = Number(ourSellAd.price);

      // Per-ad config — CON herencia del exchange config
      const adTop1Diff = managedAd.botTop1Diff != null ? Number(managedAd.botTop1Diff) : exchangeTop1Diff;
      const adSafeMarginPct = managedAd.botSafeMarginPct != null ? Number(managedAd.botSafeMarginPct) : exchangeSafeMarginPct;
      const adMinCapital = managedAd.botMinCompetitorCapital != null ? Number(managedAd.botMinCompetitorCapital) : exchangeMinCapital;
      const adPriceSource = managedAd.botPriceSource || exchangePriceSource;
      const adPriceFloorPct = managedAd.botPriceFloorPct != null ? Number(managedAd.botPriceFloorPct) : (exchangePriceFloorPct > 0 ? exchangePriceFloorPct : null);
      // Bug real corregido (sep 2026, confirmado en vivo por el usuario: "ya
      // seleccioné un comerciante y sigue compitiendo con él"): este ciclo
      // nunca leía botExcludedMerchants -- el campo se guardaba bien desde
      // el panel (mismo camino que Binance), pero acá nunca se aplicaba.
      // Mismo criterio que runBinanceCycle: nickName normalizado a
      // minúsculas sin espacios en los extremos.
      const adExcludedMerchants = new Set(
        ((managedAd.botExcludedMerchants as string[] | null) || [])
          .map((n) => String(n).trim().toLowerCase())
          .filter(Boolean)
      );
      // Nicknames con los que este anuncio puede EMPATAR precio exacto (sin
      // restar top1Diff) en vez de tener que ir más barato -- sep 2026,
      // pedido explícito del usuario, mismo criterio que runBinanceCycle.
      const adMatchAllowedMerchants = new Set(
        ((managedAd as any).botMatchAllowedMerchants as string[] | null || [])
          .map((n) => String(n).trim().toLowerCase())
          .filter(Boolean)
      );
      const matchDiff = (c: any) =>
        adMatchAllowedMerchants.has(String(c.nickName || "").trim().toLowerCase()) ? 0 : adTop1Diff;
      // Estrategia (sep 2026, pedido explícito del usuario): antes Bybit
      // ignoraba por completo el selector "Estrategia" del panel (compartido
      // con Binance desde que el anuncio de Bybit reusa la misma tarjeta,
      // ver botRenderAdPill) -- siempre corría como si fuera "top1" sin
      // importar lo que estuviera guardado. Ahora sí lo respeta:
      // "top1"/"top2"/"top3" corren la misma lógica de siempre pero
      // saltándose 0/1/2 competidores más baratos a propósito (para que el
      // anuncio se acomode en el puesto 2º/3º en vez de pelear siempre por
      // ser el más barato); "spread" es precio fijo, sin mirar competidores
      // -- misma idea que Binance, sin comisión (Bybit no cobra).
      const adStrategy = managedAd.botStrategy === "spread" ? "spread"
        : managedAd.botStrategy === "top2" ? "top2"
        : managedAd.botStrategy === "top3" ? "top3"
        : "top1";
      const adRankOffset = adStrategy === "top2" ? 1 : adStrategy === "top3" ? 2 : 0;
      const adSpreadPct = managedAd.botSpreadPct != null ? Number(managedAd.botSpreadPct) : 0;

      // Min sell price
      let minSellPrice = 0;
      // dic 2026: mismo bug y mismo arreglo que runBinanceCycle -- "manual"
      // debe leer botManualRefPrice (el campo que guarda el input "Capacity
      // - Manual" del panel), no botPriceFloorPct (que es el "Precio
      // inicial" del modo "competidor" y puede quedar con un valor viejo).
      const adManualRefPrice = (managedAd as any).botManualRefPrice != null ? Number((managedAd as any).botManualRefPrice) : null;
      if (adPriceSource === "manual" && adManualRefPrice != null && adManualRefPrice > 0) minSellPrice = adManualRefPrice;
      if (minSellPrice <= 0 && activeCapacityBuyPrice) minSellPrice = activeCapacityBuyPrice;
      if (minSellPrice <= 0) {
        await log( "warn", "bybit", `Ad ${adId}: sin precio mínimo`);
        continue;
      }
      await log( "info", "bybit", `Ad ${adId}: minSell=${minSellPrice}, top1Diff=${adTop1Diff}, safeMargin=${adSafeMarginPct}%`);

      let targetPrice: number;
      let safeFloor: number;

      const adRelevoRole = (managedAd as any).botRelevoRole as string | null;
      const relevoKey = `${tenantId}:${label}`;

      // dic 2026, pedido explícito del usuario: "3 anuncios de zinple
      // peleando según la configuración que yo tengo agregada" -- se sacó
      // el diseño anterior de "relevo" (solo 1 de leader/wing3 activo, el
      // otro quieto de respaldo) porque dejaba a uno de los 3 sin competir
      // de verdad. Ahora leader/wing3/wing2 NO tienen ninguna lógica de
      // precio especial -- los 3 caen al mismo bloque de abajo (top1/top2/
      // top3 normal) y cada uno usa su PROPIA configuración guardada
      // (Dif. Top 1, margen, capital mínimo, etc.), exactamente como
      // cualquier anuncio sin Estrategia Relevo. Para que los 3 queden
      // SIEMPRE escalonados (y no empatados en el mismo precio, lo que no
      // garantizaría que aparezcan 3 seguidos en Bybit), cada uno debe
      // tener su propio Dif. Top 1 distinto -- confirmado con el usuario.
      // El traspaso de "activeRole" al recrear (más abajo, en el bloque de
      // recreación) queda sin efecto real ahora -- no se borró porque es
      // inofensivo (nada vuelve a leer `activeRole` para fijar precio), no
      // porque todavía haga falta.
      if (adStrategy === "spread") {
        // Precio fijo sobre el costo real, sin comisión (Bybit no cobra) --
        // no mira competidores para nada.
        targetPrice = minSellPrice * (1 + adSpreadPct / 100);
        safeFloor = targetPrice;
        await log("debug", "bybit", `Ad ${adId}: estrategia spread fijo — minSellPrice=${minSellPrice} adSpreadPct=${adSpreadPct} targetPrice=${targetPrice.toFixed(4)}`);
      } else {

      // Filter & sort competitors. Bug real ya corregido para Binance hace
      // meses, nunca corregido acá en Bybit (oct 2026, encontrado mientras se
      // armaba la Estrategia Relevo): antes, sin competidores viables, el
      // anuncio se saltaba ENTERO con "continue" y se quedaba congelado en su
      // precio anterior para siempre. Ahora solo se loguea y se sigue -- la
      // lista de competidores simplemente queda vacía y el target-selection
      // de abajo ya sabe caer al piso de seguridad cuando no encuentra nada.
      let competitors = rawCompetitors.filter((c: any) => {
        if (Number(c.price) < minSellPrice) return false;
        if (adMinCapital > 0) {
          const cap = Number(c.lastQuantity ?? c.surplusAmount ?? c.tradableQuantity ?? c.quantity ?? 0);
          if (cap < adMinCapital) return false;
        }
        if (adExcludedMerchants.size > 0 && adExcludedMerchants.has(String(c.nickName || "").trim().toLowerCase())) return false;
        return true;
      });
      if (competitors.length === 0) {
        await log( "info", "bybit", `Ad ${adId}: sin competidores viables -- cayendo al piso de seguridad`);
      }
      competitors.sort((a: any, b: any) => Number(a.price) - Number(b.price));

      const myAdIds = new Set(myAds.map((a: any) => a.id));
      const sortedCompetitors = competitors.filter((c: any) => !myAdIds.has(c.id));
      if (sortedCompetitors.length === 0 && competitors.length > 0) {
        await log( "info", "bybit", `Ad ${adId}: solo nuestros anuncios -- cayendo al piso de seguridad`);
      }

      // Safe margin floor (incluye margen de seguridad)
      safeFloor = minSellPrice * (1 + adSafeMarginPct / 100);

      // Safe margin filter — solo competidores sobre safeFloor. Arranca en
      // adRankOffset (0 para top1) para que top2/top3 dejen a propósito 1 o
      // 2 competidores más baratos sin pelear por ellos.
      let targetCompetitor: any = null;
      let targetIndex = adRankOffset;
      let targetDiff = adTop1Diff;
      for (let i = adRankOffset; i < sortedCompetitors.length; i++) {
        const comp = sortedCompetitors[i];
        const marginPct = minSellPrice > 0 ? ((Number(comp.price) - minSellPrice) / minSellPrice) * 100 : 999;
        if (marginPct >= adSafeMarginPct) {
          const diff = matchDiff(comp);
          const testPrice = Number(comp.price) - diff;
          if (testPrice > safeFloor) {
            targetCompetitor = comp;
            targetIndex = i;
            targetDiff = diff;
            break;
          }
        }
      }

      // Fallback: closest above current price (respetando safeFloor) --
      // mismo salto de adRankOffset para no perder el criterio de top2/top3
      // en este camino tampoco.
      if (!targetCompetitor && sortedCompetitors.length > 0) {
        for (let i = adRankOffset; i < sortedCompetitors.length; i++) {
          const comp = sortedCompetitors[i];
          if (currentPrice > 0 && Number(comp.price) > currentPrice) {
            const diff = matchDiff(comp);
            const testPrice = Number(comp.price) - diff;
            if (testPrice > safeFloor) {
              targetCompetitor = comp;
              targetIndex = i;
              targetDiff = diff;
              await log( "warn", "bybit", `Ad ${adId}: sin margen/piso, usando más cercano sobre precio: ${Number(targetCompetitor.price).toFixed(2)}`);
              break;
            }
          }
        }
      }

      // Bug real ya corregido para Binance hace meses (ver AGENTS.md), nunca
      // corregido acá: sin competidor objetivo, el default era quedarse en
      // currentPrice -- el anuncio se congelaba para siempre. Ahora, igual
      // que Binance, el default es el piso de seguridad.
      if (targetCompetitor) {
        await log( "info", "bybit", `Ad ${adId}: target #${targetIndex + 1}: ${Number(targetCompetitor.price).toFixed(2)}`);
        const targetRaw = Number(targetCompetitor.price) - targetDiff;
        targetPrice = targetRaw > safeFloor ? targetRaw : safeFloor;
      } else {
        await log( "warn", "bybit", `Ad ${adId}: sin competidor objetivo sobre el piso de seguridad -- cayendo al piso`);
        targetPrice = safeFloor;
      }
      // Nunca quedarse debajo del safeFloor -- SIN usar currentPrice acá
      // (Math.max(currentPrice, safeFloor) volvía a congelar en la práctica,
      // ya que currentPrice casi siempre es >= safeFloor en estado estable).
      if (targetPrice < safeFloor) { targetPrice = safeFloor; }

      // "Estrategia Relevo": wing2 publica su precio recién calculado al
      // estado compartido, para que el anuncio activo (leader o wing3, el
      // que le toque este ciclo) sepa si ya aseguró el 2do puesto.
      if (adRelevoRole === "wing2") {
        const relevoState = bybitRelevoState.get(relevoKey) ?? {
          activeRole: "leader" as const, ladderPrice: currentPrice, anchorPrice: currentPrice, aggressive: false, lastCompetitorPrice: null, wing2Price: null,
        };
        relevoState.wing2Price = targetPrice;
        bybitRelevoState.set(relevoKey, relevoState);
      }

      } // fin del bloque "top1/top2/top3" (adStrategy !== "spread" && adRelevoRole !== "leader"/"wing3")

      // Rate limit protection solo tras rate-limit real (recreación), no en updates normales
      const lastUpdateKey = `bybit:${adId}`;
      const cooldownUntil = bybitLastUpdateAt.get(lastUpdateKey);
      if (cooldownUntil && Date.now() < cooldownUntil) {
        await log( "debug", "bybit", `Ad ${adId}: cooldown activo, saltando (${((cooldownUntil - Date.now()) / 1000).toFixed(0)}s restantes)`);
        continue;
      }

      // Update ad
      let fullAd: any = ourSellAd;
      let paymentIds: string[] = [];
      let strTps: any = {};
      const modKey = `bybit:mods:${adId}`;
      const currentMods = bybitModCount.get(modKey) ?? 0;
      let updateFields: any = null;
      try {
          // Use data from getMyAds; getAdDetail is redundant slow API call
          const payObjs = fullAd.paymentTerms ?? fullAd.payments ?? [];
          paymentIds = Array.isArray(payObjs) ? payObjs.map((p: any) => String(p.id ?? p.paymentId ?? p)) : [];
          const tps = fullAd.tradingPreferenceSet ?? {};
          for (const k of Object.keys(tps)) strTps[k] = String(tps[k] ?? "");

          const adQuantity = String(fullAd.lastQuantity ?? fullAd.quantity ?? "0");
          const adMaxAmount = String(fullAd.maxAmount ?? "0");
          const rawMin = String(fullAd.minAmount ?? "0");
          const cappedMin = Number(rawMin) > Number(adMaxAmount) ? adMaxAmount : rawMin;
          const updateQuantity = adQuantity;

          // Bybit exige que precio * cantidad disponible sea >= al monto
          // mínimo por transacción (error 912120023) -- si el saldo se
          // vendió por completo justo en este instante (cantidad 0, o muy
          // baja), no tiene sentido intentar publicar/recrear con esos
          // números: se salta este anuncio hasta que vuelva a tener saldo.
          if (Number(targetPrice.toFixed(2)) * Number(updateQuantity) < Number(cappedMin)) {
            await log( "info", "bybit", `Ad ${adId}: saldo insuficiente para el mínimo (${updateQuantity} USDT × ${targetPrice.toFixed(2)} < ${cappedMin} CLP mín.) -- se salta hasta que haya más saldo`);
            continue;
          }

          updateFields = {
            id: adId,
            price: targetPrice.toFixed(2),
            actionType: "MODIFY",
            priceType: String(fullAd.priceType ?? "0"),
            premium: String(fullAd.premium ?? "0"),
            quantity: updateQuantity,
            minAmount: cappedMin,
            maxAmount: adMaxAmount,
            paymentPeriod: String(fullAd.paymentPeriod ?? "15"),
            paymentIds,
            remark: String(fullAd.remark ?? ""),
            tradingPreferenceSet: strTps,
          };

          // Si el precio objetivo es igual al que ya está publicado, no hay
          // nada que actualizar de verdad -- llamar a Bybit igual gastaba un
          // "mod" del límite de 10 por anuncio (acercándolo a una recreación
          // innecesaria) y una unidad del cupo de velocidad de la cuenta, sin
          // ningún cambio real que justifique el gasto.
          if (targetPrice.toFixed(2) === currentPrice.toFixed(2)) {
            await log( "debug", "bybit", `Ad ${adId}: precio ya está en ${currentPrice.toFixed(2)}, sin cambios`);
            continue;
          }

          // Recreate at mod 9 (before hitting Bybit's 10-mod limit)
          // Pedido explícito del usuario (sep 2026): si no se puede recrear
          // (ej. la cuenta está bloqueada para crear anuncios nuevos por la
          // restricción de "alto riesgo" de Bybit), el anuncio NO debe
          // quedarse congelado sin competir -- debe seguir intentando
          // actualizar su precio normalmente sobre el mismo anuncio viejo
          // mientras Bybit se lo siga permitiendo, hasta que de verdad
          // rechace el cambio (ahí entra el manejo de 912120050 más abajo,
          // que también intenta recrear con el mismo criterio de "crear
          // antes de borrar"). "9" es nuestro propio límite preventivo, no
          // necesariamente el límite real de Bybit en este momento.
          let recreatedThisCycle = false;
          if (currentMods >= 9 && !(await claimBybitRecreateLock(managedAd.id))) {
            await log( "debug", "bybit", `Ad ${adId}: otra ejecución ya está recreando este anuncio -- mientras tanto, se intenta actualizar el precio normalmente`);
          } else if (currentMods >= 9) {
            await log( "info", "bybit", `Ad ${adId}: ${currentMods} modificaciones, recreando...`);
            // Bug real confirmado en vivo (jul 2026): acá se usaba
            // currentPrice + 0.50 -- el precio VIEJO pegado en el anuncio,
            // no el precio recién calculado con el margen de seguridad. Si
            // currentPrice ya estaba por debajo del piso de seguridad
            // vigente (ej. tras un cambio de margen o de capacity que el
            // anuncio no había alcanzado a reflejar), el anuncio se
            // recreaba heredando ese mismo precio inseguro. targetPrice ya
            // viene calculado más arriba respetando safeFloor (nunca baja
            // de ahí) -- es el mismo campo que ya usa correctamente el otro
            // camino de recreación (tras rate limit, más abajo en este
            // archivo). Pedido explícito del usuario: la configuración de
            // seguridad SIEMPRE se respeta, sin excepción.
            const recreatePrice = targetPrice;
            // ORDEN (sep 2026, pedido explícito del usuario tras confirmar
            // a mano en la app de Bybit): se había probado "crear antes de
            // borrar" para nunca perder el anuncio si la creación fallaba,
            // pero el usuario confirmó en vivo -- borrando y creando a mano
            // en la app, con tiempo de sobra entre un paso y otro -- que el
            // rechazo 912300077 ("alto riesgo... 1 moneda fiat a la vez")
            // ocurre porque Bybit no permite 2 anuncios a la vez durante el
            // período de "Trial Advertiser", NO porque bloquee toda
            // creación. El bot solo esperaba 1-3s entre borrar y crear --
            // mucho menos que el tiempo real que toma hacerlo a mano en la
            // app. Se vuelve a borrar primero, pero ahora con una espera de
            // 7s (pedida explícitamente por el usuario) antes de crear el
            // reemplazo, con un segundo intento si el primero falla. Si
            // ambos fallan, el anuncio ya no existe (se borró) -- en vez de
            // quedar en un limbo silencioso, se desactiva el bot en este
            // anuncio puntual (mismo patrón que el freno de límites
            // duplicados) y se avisa fuerte para que se revise a mano.
            const postFields: any = {
              tokenId: "USDT", currencyId: "CLP", side: "1",
              price: recreatePrice.toFixed(2),
              priceType: String(fullAd.priceType ?? "0"),
              premium: String(fullAd.premium ?? "0"),
              quantity: String(fullAd.lastQuantity ?? fullAd.quantity ?? "0"),
              minAmount: String(fullAd.minAmount ?? "0"),
              maxAmount: String(fullAd.maxAmount ?? "0"),
              paymentPeriod: String(fullAd.paymentPeriod ?? "15"),
              paymentIds, remark: String(fullAd.remark ?? ""),
              tradingPreferenceSet: strTps,
              itemType: String(fullAd.itemType ?? "ORIGIN"), status: 10,
            };
            // Ids que ya conocemos de antes (para no confundir el anuncio
            // recién creado con uno que ya existía) -- ver postAdRecoveringId.
            const knownAdIds = new Set<string>([adId, ...managedAds.map((a: any) => String(a.adId))]);

            let removed = false;
            for (let retry = 0; retry < 3; retry++) {
              try {
                await client.removeAd(adId);
              } catch (removeErr: any) {
                await log( "warn", "bybit", `Ad ${adId}: remove intento ${retry + 1}, la llamada de cancelar falló (${removeErr.message}) -- se revisa el estado real de todos modos`);
              }
              // dic 2026: lo que importa es si el anuncio terminó OFFLINE, no
              // si la llamada de cancelar devolvió éxito -- a veces cancela
              // igual aunque la llamada tire un error, y a veces "responde
              // éxito" sin cambiar nada. Se revisa el estado real siempre,
              // haya tirado error o no (ver bybitAdStillExists).
              await new Promise(r => setTimeout(r, 1500));
              const stillOnline = await bybitAdStillExists(client, adId);
              if (!stillOnline) { removed = true; break; }
              await log( "warn", "bybit", `Ad ${adId}: remove intento ${retry + 1}, el anuncio sigue online -- reintentando`);
              if (retry < 2) await new Promise(r => setTimeout(r, 2000));
            }

            if (!removed) {
              await log( "error", "bybit", `Ad ${adId}: no se pudo eliminar, abortando recreación -- el anuncio sigue activo, se intenta actualizar su precio normalmente a continuación.`);
              // "el bot de bybit ahora se apaga solo" (dic 2026, bug real
              // reportado por el usuario): sin esto, el único freno entre un
              // intento de recreación y el siguiente era el lock de 90s de
              // claimBybitRecreateLock (pensado para evitar 2 ejecuciones en
              // paralelo, no para espaciar fallos reales) -- si el borrado
              // seguía fallando, el bot volvía a intentar cada ~90s para
              // siempre, cada intento con remove + hasta 3 reintentos de
              // relectura (ver bybitAdStillExists), sumando llamadas a la
              // cuenta de Bybit sin parar. Confirmado en vivo: eso coincidió
              // con una ráfaga sostenida de "Bybit error 10006: Too many
              // visits" en getOnlineAds, que aborta el CICLO COMPLETO ese
              // tick (nada se actualiza, ni precio ni cantidad) -- percibido
              // por el usuario como "se apaga solo" aunque botEnabled seguía
              // en true. Se extiende el mismo lock a 5 minutos (mismo valor
              // ya probado y confirmado estable del lado de Binance para
              // 187049, ver AGENTS.md) para dejar de insistir mientras la
              // cuenta recupera cupo -- el precio sigue actualizándose
              // normal sobre el anuncio viejo mientras tanto.
              await prisma.p2PBotAd.updateMany({
                where: { id: managedAd.id },
                data: { recreateLockUntil: new Date(Date.now() + 5 * 60 * 1000) },
              });
            } else {
              let createdId: string | null = null;
              for (let attempt = 0; attempt < 2 && !createdId; attempt++) {
                await new Promise(r => setTimeout(r, 7000));
                try {
                  createdId = await postAdRecoveringId(client, postFields, knownAdIds, log);
                } catch (e2: any) {
                  if (e2.message?.includes("90043")) {
                    const retryPrice = Math.max(recreatePrice * 1.005, minSellPrice * 1.005);
                    postFields.price = retryPrice.toFixed(2);
                    try {
                      createdId = await postAdRecoveringId(client, postFields, knownAdIds, log);
                    } catch { /* se cuenta como intento fallido, ver abajo */ }
                  }
                  if (!createdId) {
                    await log( attempt === 0 ? "warn" : "error", "bybit", `Ad ${adId}: intento ${attempt + 1} de crear el reemplazo (tras borrar el viejo) falló: ${e2.message}`);
                  }
                }
              }

              if (createdId) {
                bybitModCount.set(modKey, 0);
                await prisma.p2PBotAd.update({ where: { id: managedAd.id }, data: { adId: String(createdId) } });
                bybitAdCache.set(String(createdId), {
                  id: String(createdId), price: String(recreatePrice),
                  side: 1, tokenId: "USDT", currencyId: "CLP",
                  priceType: fullAd.priceType, premium: fullAd.premium,
                  lastQuantity: fullAd.lastQuantity, quantity: fullAd.quantity,
                  minAmount: fullAd.minAmount, maxAmount: fullAd.maxAmount,
                  paymentPeriod: fullAd.paymentPeriod,
                  payments: fullAd.payments, paymentTerms: fullAd.paymentTerms,
                  remark: fullAd.remark, tradingPreferenceSet: fullAd.tradingPreferenceSet,
                  itemType: fullAd.itemType,
                });
                bybitAdCache.delete(adId);
                await log( "info", "bybit", `Anuncio recreado como ${createdId} (precio: ${recreatePrice.toFixed(2)})`);
                actions.push({ action: "recreate_ad", exchange: "bybit", adId: createdId, suggestedPrice: recreatePrice, reason: `Recreado (${currentMods} mods)`, timestamp: Date.now() });
                // "Estrategia Relevo" (relevo real): si el que se acaba de
                // recrear era el que estaba jugando el rol activo, le pasa
                // el relevo al otro (leader<->wing3) -- desde el ciclo
                // siguiente, el que estaba de respaldo retoma el ladder
                // exactamente donde se quedó, y este pasa a ser el nuevo
                // respaldo. "Modo 2 anuncios" (oct 2026, pedido explícito del
                // usuario -- Bybit lo limita a 2 anuncios de Venta/CLP por
                // ahora, sin wing3): si el otro rol no existe entre los
                // anuncios gestionados, NO se pasa el relevo a nadie --
                // leader se queda siendo el activo para siempre y
                // simplemente se recrea en su lugar cada vez, igual que
                // cualquier anuncio normal sin esta estrategia.
                {
                  const adRole = (managedAd as any).botRelevoRole as string | null;
                  if (adRole === "leader" || adRole === "wing3") {
                    const otherRole = adRole === "leader" ? "wing3" : "leader";
                    const otherExists = managedAds.some((a: any) => a.botRelevoRole === otherRole);
                    if (otherExists) {
                      const rk = `${tenantId}:${label}`;
                      const rs = bybitRelevoState.get(rk);
                      if (rs && rs.activeRole === adRole) {
                        rs.activeRole = otherRole;
                        bybitRelevoState.set(rk, rs);
                        await log("info", "bybit", `Estrategia Relevo: se le pasa el relevo a ${rs.activeRole}`);
                      }
                    }
                  }
                }
                recreatedThisCycle = true;
                // Skip normal update below — ya recreamos
              } else {
                // dic 2026, pedido explícito del usuario: ni el anuncio puede
                // quedar sin reemplazo ni el bot se puede desactivar solo --
                // antes, si los 2 intentos de crear fallaban, se apagaba el
                // bot en este anuncio (botEnabled:false) y había que entrar
                // al panel a mano. Ahora se deja el bot activo, con un
                // cooldown de 5 min (mismo mecanismo ya usado para otros
                // frenos) para que el próximo ciclo intente crear el
                // reemplazo de nuevo en vez de rendirse.
                await prisma.p2PBotAd.updateMany({
                  where: { id: managedAd.id },
                  data: { recreateLockUntil: new Date(Date.now() + 5 * 60 * 1000) },
                });
                await log( "error", "bybit", `Ad ${adId}: se borró para recrearlo pero los 2 intentos de crear el reemplazo fallaron -- el bot sigue activo, va a reintentar crear un anuncio nuevo en ~5 min.`);
                recreatedThisCycle = true; // el ad viejo ya no existe, no intentar el update normal de abajo
              }
            }
          }
          if (!recreatedThisCycle) {
            await client.updateAd(updateFields);
            bybitModCount.set(modKey, currentMods + 1);
            actions.push({ action: "update_price", exchange: "bybit", adId, currentPrice, suggestedPrice: targetPrice, reason: `Ad ${adId} actualizado a ${targetPrice.toFixed(2)}`, timestamp: Date.now() });
            await log( "info", "bybit", `Ad ${adId} precio actualizado: ${currentPrice} → ${targetPrice.toFixed(2)} (mod #${currentMods + 1})`);
          }
        } catch (e: any) {
          if (e.message?.includes("912120050") && !(await claimBybitRecreateLock(managedAd.id))) {
            await log( "debug", "bybit", `Ad ${adId}: otra ejecución ya está recreando este anuncio tras rate limit, se salta`);
          } else if (e.message?.includes("912120050")) {
            await log( "info", "bybit", `Rate limit, recreando anuncio ${adId}...`);
            // ORDEN (sep 2026, mismo cambio y mismo motivo documentado en el
            // otro camino de recreación más arriba en este archivo -- ver
            // ese comentario): se vuelve a borrar primero, con 7s de espera
            // (pedida explícitamente por el usuario, confirmado a mano en
            // la app de Bybit que así SÍ deja crear el reemplazo). Si los 2
            // intentos de crear fallan tras borrar, se desactiva el bot en
            // este anuncio (no queda en un limbo) y se avisa fuerte.
            const recreatePrice = targetPrice;
            const postFields: any = {
              tokenId: "USDT", currencyId: "CLP", side: "1",
              price: recreatePrice.toFixed(2),
              priceType: String(fullAd.priceType ?? "0"),
              premium: String(fullAd.premium ?? "0"),
              quantity: String(fullAd.lastQuantity ?? fullAd.quantity ?? "0"),
              minAmount: String(fullAd.minAmount ?? "0"),
              maxAmount: String(fullAd.maxAmount ?? "0"),
              paymentPeriod: String(fullAd.paymentPeriod ?? "15"),
              paymentIds,
              remark: String(fullAd.remark ?? ""),
              tradingPreferenceSet: strTps,
              itemType: String(fullAd.itemType ?? "ORIGIN"),
              status: 10,
            };

            const knownAdIds = new Set<string>([adId, ...managedAds.map((a: any) => String(a.adId))]);

            let removed = false;
            for (let retry = 0; retry < 3; retry++) {
              try {
                await client.removeAd(adId);
              } catch (removeErr: any) {
                await log( "warn", "bybit", `Ad ${adId}: remove intento ${retry + 1}, la llamada de cancelar falló (${removeErr.message}) -- se revisa el estado real de todos modos`);
              }
              // dic 2026: lo que importa es si el anuncio terminó OFFLINE, no
              // si la llamada de cancelar devolvió éxito -- a veces cancela
              // igual aunque la llamada tire un error, y a veces "responde
              // éxito" sin cambiar nada. Se revisa el estado real siempre,
              // haya tirado error o no (ver bybitAdStillExists).
              await new Promise(r => setTimeout(r, 1500));
              const stillOnline = await bybitAdStillExists(client, adId);
              if (!stillOnline) { removed = true; break; }
              await log( "warn", "bybit", `Ad ${adId}: remove intento ${retry + 1}, el anuncio sigue online -- reintentando`);
              if (retry < 2) await new Promise(r => setTimeout(r, 2000));
            }

            if (!removed) {
              await log( "error", "bybit", `Ad ${adId}: no se pudo eliminar tras rate-limit, abortando recreación.`);
              // dic 2026, bug real reportado por el usuario: removeAd() que
              // "responde éxito" sin borrar de verdad -- visto en el código de
              // arriba -- muy probablemente deja el anuncio OFFLINE en Bybit
              // aunque siga existiendo (confirmado en vivo: tras este aborto,
              // los 10 anuncios de la cuenta terminaron offline, invisibles en
              // la app de Bybit -- que solo muestra ONLINE por defecto --
              // aunque getMyAds() los seguía listando). Antes, acá no se hacía
              // nada más: el anuncio quedaba abandonado hasta que alguien
              // entrara al panel a reactivarlo a mano. Se intenta reactivar
              // ahora mismo, igual que ya hace el otro manejador de abajo
              // (912120031) cuando detecta un anuncio offline por otra vía.
              try {
                await client.reactivateOfflineAd(adId);
                await log( "info", "bybit", `Ad ${adId}: reactivado tras el aborto de recreación.`);
              } catch (e3: any) {
                await log( "warn", "bybit", `Ad ${adId}: no se pudo reactivar tras el aborto (${e3.message}) -- puede que siga online y el aborto haya sido solo cautela.`);
              }
              // Mismo freno que el otro camino de recreación (9 modificaciones,
              // más arriba) -- ver ese comentario para el diagnóstico
              // completo ("el bot de bybit ahora se apaga solo").
              await prisma.p2PBotAd.updateMany({
                where: { id: managedAd.id },
                data: { recreateLockUntil: new Date(Date.now() + 5 * 60 * 1000) },
              });
            } else {
              let newAdId: string | null = null;
              for (let attempt = 0; attempt < 2 && !newAdId; attempt++) {
                await new Promise(r => setTimeout(r, 7000));
                try {
                  newAdId = await postAdRecoveringId(client, postFields, knownAdIds, log);
                } catch (e2: any) {
                  if (e2.message?.includes("90043")) {
                    const retryPrice = Math.max(currentPrice * 1.005, minSellPrice * 1.005);
                    postFields.price = retryPrice.toFixed(2);
                    try {
                      newAdId = await postAdRecoveringId(client, postFields, knownAdIds, log);
                    } catch { /* se cuenta como intento fallido, ver abajo */ }
                  }
                  if (!newAdId) {
                    await log( attempt === 0 ? "warn" : "error", "bybit", `Ad ${adId}: intento ${attempt + 1} de crear el reemplazo tras rate-limit falló: ${e2.message}`);
                  }
                }
              }

              if (newAdId) {
                // No hace falta "activarlo" acá -- postFields ya incluye
                // status:10 en la creación misma (confirmado que Bybit no
                // tiene un actionType para esto de todos modos: "ACTIVE"
                // solo sirve para reactivar un anuncio YA offline, y llamarlo
                // sobre uno recién creado y online fallaría con 912120031
                // "Unable to proceed due to the status of the advertisement").
                bybitModCount.set(modKey, 0);
                bybitLastUpdateAt.set(lastUpdateKey, Date.now() + 120000);
                actions.push({ action: "recreate_ad", exchange: "bybit", adId: newAdId, suggestedPrice: targetPrice, reason: `Nuevo anuncio creado tras rate-limit`, timestamp: Date.now() });
                await prisma.p2PBotAd.update({
                  where: { id: managedAd.id },
                  data: { adId: String(newAdId) },
                });
                await log( "info", "bybit", `Anuncio recreado como ${newAdId}`);
                // "Estrategia Relevo" -- mismo pase de relevo que en el otro
                // camino de recreación (ver comentario detallado ahí arriba,
                // incluido el "modo 2 anuncios" sin wing3).
                {
                  const adRole = (managedAd as any).botRelevoRole as string | null;
                  if (adRole === "leader" || adRole === "wing3") {
                    const otherRole = adRole === "leader" ? "wing3" : "leader";
                    const otherExists = managedAds.some((a: any) => a.botRelevoRole === otherRole);
                    if (otherExists) {
                      const rk = `${tenantId}:${label}`;
                      const rs = bybitRelevoState.get(rk);
                      if (rs && rs.activeRole === adRole) {
                        rs.activeRole = otherRole;
                        bybitRelevoState.set(rk, rs);
                        await log("info", "bybit", `Estrategia Relevo: se le pasa el relevo a ${rs.activeRole}`);
                      }
                    }
                  }
                }
              } else {
                // Mismo cambio y mismo motivo que el otro camino de
                // recreación (mod 9) más arriba: nunca desactivar el bot,
                // solo esperar el cooldown y reintentar crear el reemplazo.
                await prisma.p2PBotAd.updateMany({
                  where: { id: managedAd.id },
                  data: { recreateLockUntil: new Date(Date.now() + 5 * 60 * 1000) },
                });
                await log( "error", "bybit", `Ad ${adId}: se borró para recrearlo tras rate-limit pero los 2 intentos de crear el reemplazo fallaron -- el bot sigue activo, va a reintentar crear un anuncio nuevo en ~5 min.`);
              }
            }
          } else if (e.message?.includes("912120031") || e.message?.includes("912300121")) {
            // "el anuncio se me borra solo" (dic 2026, bug real reportado por
            // el usuario): confirmado en vivo contra la API de Bybit
            // (getAdDetail/getMyAds, lectura directa) que el anuncio seguía
            // existiendo con status 20 / isOnline:false / showStatus
            // "OFFLINE" -- Bybit lo puso offline por su cuenta, igual que ya
            // cubre el caso 912120031 de acá abajo, pero esta vez el update
            // de precio fallaba con un código DISTINTO (912300121, "Ads
            // cannot be modified in the current status") que no estaba
            // reconocido -- caía al manejo genérico (solo loguear) y el
            // anuncio quedaba offline para siempre, fallando cada ~2 min y
            // sin poder ni recrearse (Bybit tampoco deja cancelar un anuncio
            // ya offline, por eso "9 modificaciones, recreando..." también
            // fallaba en loop). Se trata igual que 912120031: reactivar en
            // vez de solo loguear.
            //
            // Bug real confirmado en vivo (dic 2026, plata real afectada): este
            // intento de reactivar no tenía NINGÚN freno -- se repetía cada
            // ciclo (~20s) sin parar, sin importar cuántas veces hubiera
            // fallado antes. Confirmado en vivo: más de 2 horas seguidas
            // insistiendo cada 20s contra Bybit, siempre con "Too many visits",
            // sin un solo respiro -- justo el patrón de ráfaga sostenida que ya
            // se sabe que empeora el límite de velocidad de cuenta de Bybit (no
            // revelado, ver AGENTS.md) en vez de dejarlo recuperarse solo. Se
            // reusa recreateLockUntil (mismo campo y mismo cooldown de 5 min ya
            // usado en los otros caminos de recreación) para que, tras un
            // fallo, el bot deje de insistir en reactivar ESTE anuncio por 5
            // min -- el precio de los demás anuncios y el resto del ciclo
            // siguen corriendo normal mientras tanto.
            const reactivateLockActive = (managedAd as any).recreateLockUntil
              && new Date((managedAd as any).recreateLockUntil) > new Date();
            if (reactivateLockActive) {
              await log( "debug", "bybit", `Ad ${adId}: offline, en cooldown tras un intento reciente de reactivar -- se espera antes de volver a insistir`);
            } else {
              await log( "info", "bybit", `Ad ${adId} offline, reactivando para próximo ciclo...`);
              try {
                // Bug real confirmado en vivo (sep 2026): mandar solo
                // {id, status:10} acá devolvía éxito pero Bybit lo ignoraba en
                // silencio -- el anuncio seguía offline (por eso este mismo
                // log de "reactivando/reactivado" se repetía ciclo tras ciclo
                // sin que nunca volviera a competir). Confirmado contra la
                // documentación oficial: ese endpoint no tiene ningún campo
                // "status" -- reactivar un anuncio offline es actionType
                // "ACTIVE", no un update con status (ver
                // reactivateOfflineAd en bybit-adapter.ts).
                await client.reactivateOfflineAd(adId);
                await log( "info", "bybit", `Ad ${adId} reactivado`);
                await prisma.p2PBotAd.updateMany({ where: { id: managedAd.id }, data: { recreateLockUntil: null } }).catch(() => {});
              } catch(e2: any) {
                await log( "warn", "bybit", `Ad ${adId}: no se pudo reactivar: ${e2.message}`);
                await prisma.p2PBotAd.updateMany({
                  where: { id: managedAd.id },
                  data: { recreateLockUntil: new Date(Date.now() + 5 * 60 * 1000) },
                }).catch(() => {});
              }
            }
          } else if (e.message?.includes("90043")) {
            // Bug real confirmado en vivo (oct 2026, plata real afectada):
            // este ajuste usaba un salto fijo de 0,5% del precio -- varios
            // pesos de un solo golpe, mucho más de lo que hace falta para
            // superar el "0,1% de diferencia mínima" que pide Bybit. Peor
            // aún: solo se comparaba contra minSellPrice (el costo puro, SIN
            // el margen de seguridad configurado) -- un ajuste hacia abajo
            // podía terminar publicando un precio por debajo del piso de
            // seguridad real (confirmado en vivo: wing2 terminó en 993,88
            // con un piso real de ~996,1). Ahora el ajuste es chico (0,15%,
            // apenas lo necesario para despegarse del 0,1% de Bybit) y
            // SIEMPRE respeta el piso de seguridad real (safeFloor, con
            // margen incluido), nunca solo el costo puro.
            const direction = targetPrice >= currentPrice ? 1 : -1;
            let adjustPrice = targetPrice * (1 + direction * 0.0015);
            if (adjustPrice < safeFloor) adjustPrice = safeFloor;
            await log( "info", "bybit", `Ad ${adId}: 90043, reintentando con ajuste chico (${adjustPrice.toFixed(2)})`);
            try {
              await client.updateAd({ ...updateFields, price: adjustPrice.toFixed(2) });
              bybitModCount.set(modKey, currentMods + 1);
              actions.push({ action: "update_price", exchange: "bybit", adId, currentPrice, suggestedPrice: adjustPrice, reason: `Ad ${adId} forzado a ${adjustPrice.toFixed(2)}`, timestamp: Date.now() });
            } catch(e2: any) {
              // dic 2026, bug real confirmado en vivo: este catch no ponía
              // NINGÚN cooldown -- el anuncio volvía a intentar lo mismo en
              // el ciclo siguiente (cada 1-2s), sin parar nunca, manteniendo
              // ocupado el límite de velocidad de la cuenta de forma
              // permanente (confirmado: ni siquiera pausar el bot 10 min
              // alcanzaba, porque al reactivar volvía a martillar al toque).
              // Mismo mecanismo de cooldown que ya usa el resto del archivo
              // (bybitLastUpdateAt + el chequeo que ya existe más arriba,
              // línea ~3598) -- 5 min, igual que el cooldown de cantidad.
              bybitLastUpdateAt.set(lastUpdateKey, Date.now() + 5 * 60 * 1000);
              await log( "warn", "bybit", `Ad ${adId}: error post-90043: ${e2.message} -- en cooldown 5 min`);
            }
          } else {
            await log( "warn", "bybit", `Ad ${adId}: error actualización: ${e.message}`);
          }
        }
      if (managedAds.length > 1 && managedAds.indexOf(managedAd) < managedAds.length - 1) {
        await new Promise(r => setTimeout(r, 500));
      }
    }

    // 6. Sync orders from Bybit to local DB
    // IMPORTANTE: `o.amount` de Bybit es el monto en FIAT (CLP), no la
    // cantidad de USDT -- la cantidad real de cripto viene en
    // `o.notifyTokenQuantity`. Guardar `o.amount` como si fuera USDT y
    // multiplicarlo de nuevo por el precio (bug anterior) inflaba el total en
    // CLP cientos de veces (confirmado en vivo: una orden real de ~100.000
    // CLP quedaba guardada como ~95.000.000 CLP).
    //
    // También se actualiza (no solo crea) cada orden ya conocida: antes solo
    // se guardaba una vez, en el momento en que Bybit la mostraba por primera
    // vez (normalmente "pending"), y nunca se refrescaba su estado real —
    // una orden que se completaba después quedaba congelada como "pending"
    // para siempre en nuestra copia local, aunque en Bybit ya estuviera
    // completada. Esto rompía el Ciclo de Ventas (solo cuenta "completed").
    const bybitOrders = await syncBybitOrdersToDb(tenantId, client, label);

    await log( "info", "bybit", `Ciclo completado: ${bybitOrders.length} órdenes, managedAds: ${managedAds.length}`);

    try {
      await autoCloseCycle(prisma, tenantId, label, client, log, "bybit", "SELL");
    } catch (e: any) {
      await log( "warn", "bybit", `Auto-close cycle check: ${e.message}`);
    }
  } catch (e: any) {
    await log( "error", "bybit", `Error en ciclo: ${e.message}`);
  }

  return { actions };
}

// Exportada (dic 2026) para que app/api/okx/p2p-history/route.ts pueda
// reusar EXACTAMENTE esta misma función en vez de reimplementar el mapeo de
// campos de OKX por separado -- dos copias de esta lógica es justo el tipo
// de "doble fuente de verdad" que ya causó los problemas de Capacity
// documentados arriba en este archivo.
export async function syncOkxOrdersToDb(tenantId: number, client: OkxP2PClient, label = "ONZE"): Promise<any[]> {
  let okxOrders: any[] = [];
  // Igual que Binance/Bybit: dispara el motor de Capacity una sola vez por
  // corrida de sync, solo si alguna venta pasó a "completed" recién acá --
  // antes de este cambio, las ventas de OKX nunca llegaban a
  // loadTenantSales() (lib/p2p-capacity-engine.ts) ni disparaban este motor,
  // así que nunca descontaban ningún capacity -- pedido explícito del
  // usuario (dic 2026): "estas ventas tienen que descontar el capacity y
  // todo lo que hace una venta de bybit o binance tal cual".
  let shouldTriggerCapacityEngine = false;
  try {
    const ordersRes = await client.getOrders({ page: 1, limit: 30, side: "all" });
    okxOrders = ordersRes?.data || [];
    if (okxOrders.length === 0) return okxOrders;

    const orderNumbers = okxOrders.map((o: any) => String(o.orderId));
    const existingRows = await prisma.p2PBotOrder.findMany({
      where: { tenantId, exchange: "okx", label, orderNumber: { in: orderNumbers } },
      select: { id: true, orderNumber: true, status: true },
    });
    const existingByOrderNumber = new Map(existingRows.map((r) => [r.orderNumber, r]));

    const toCreate: any[] = [];
    const toUpdate: { id: number; status: string }[] = [];
    for (const o of okxOrders) {
      const data = {
        tenantId, exchange: "okx", label, orderNumber: String(o.orderId),
        tradeType: String(o.side).toLowerCase() === "buy" ? "BUY" : "SELL",
        asset: String(o.cryptoCurrency || "usdt").toUpperCase(),
        fiat: String(o.fiatCurrency || "").toUpperCase(),
        amount: Number(o.cryptoAmount) || 0,
        totalPrice: Number(o.fiatAmount) || 0,
        unitPrice: Number(o.unitPrice) || 0,
        status: okxOrderStatusLabel(o.orderStatus),
        counterparty: o.counterpartyDetail?.nickName || "",
        executedAt: new Date(Number(o.createdTimestamp)),
      };
      // okxOrderStatusLabel() devuelve en minúscula ("completed") a
      // diferencia de Binance/Bybit ("COMPLETED") -- ver cycle-stats.ts
      // (COMPLETED_STATUSES ya contempla ambos casos) y
      // p2p-capacity-engine.ts (mismo chequeo acá).
      const isSellCompleted = data.status === "completed" && data.tradeType === "SELL";
      const existing = existingByOrderNumber.get(data.orderNumber);
      if (existing) {
        if (existing.status !== data.status) {
          toUpdate.push({ id: existing.id, status: data.status });
          if (isSellCompleted && existing.status !== "completed") shouldTriggerCapacityEngine = true;
        }
      } else {
        toCreate.push(data);
        if (isSellCompleted) shouldTriggerCapacityEngine = true;
      }
    }
    const ops: any[] = [];
    if (toCreate.length) ops.push(prisma.p2PBotOrder.createMany({ data: toCreate }));
    for (const u of toUpdate) ops.push(prisma.p2PBotOrder.update({ where: { id: u.id }, data: { status: u.status } }));
    if (ops.length) await prisma.$transaction(ops);
    if (shouldTriggerCapacityEngine) await triggerCapacityEngineNow(tenantId);
  } catch (e: any) {}
  return okxOrders;
}

// Ciclo de precio para OKX (dic 2026, primera versión real). Reusa el MISMO
// algoritmo de selección de competidor que ya está probado en Binance/Bybit
// (top1/top2/top3/spread, piso de seguridad, comerciantes excluidos/
// permitidos para empate, capital mínimo) -- pero MÁS SIMPLE que Bybit en un
// punto clave: NO existe "Estrategia Relevo" para OKX todavía (el usuario
// solo tiene un anuncio de Venta ahí, no hace falta esa coordinación
// multi-anuncio), y NO hace falta trackear un "mod count" como Bybit (que
// recrea recién al mod 9) porque en OKX CADA update YA recrea el anuncio
// (confirmado en la doc oficial) -- no hay un camino "normal" vs "camino de
// recreación", es siempre el mismo.
//
// Simplificación real importante (no un atajo): a diferencia de Binance
// (que exige la fórmula exacta de initAmount para no chocar con 187040/
// 187049 -- ver AGENTS.md) y de Bybit (que exige actionType:"MODIFY" +
// reenviar TODOS los campos), OKX deja explícito en su doc que `ad/update`
// solo necesita los campos que de verdad cambian -- "si no se pasa un
// parámetro, se usa el valor viejo del anuncio". Por eso precio Y cantidad
// se mandan en la MISMA llamada cuando ambos cambian, en vez de 2 llamadas
// separadas (como hace Binance con updateAd/updateAdQuantity) -- menos
// llamadas de escritura por ciclo, que es justo lo que más importa dado que
// no existe ningún límite de velocidad documentado para esta cuenta.
async function runOkxCycle(
  tenantId: number,
  config: P2PBotConfigData | P2PBotExchangeConfigData,
  apiKey: string,
  secretKey: string,
  passphrase: string,
  label = "ONZE"
): Promise<{ actions: BotAction[] }> {
  const actions: BotAction[] = [];
  const client = new OkxP2PClient(apiKey, secretKey, passphrase);
  const log = (level: string, exchange: string | null, message: string, details?: any): Promise<void> =>
    logBot(tenantId, level, exchange, message, details, label);

  try {
    let managedAds: any[] = [];
    try {
      managedAds = await prisma.p2PBotAd.findMany({
        where: { tenantId, exchange: "okx", botEnabled: true, label },
      });
      // Compra OKX todavía no está armada (solo Venta por ahora) -- un
      // anuncio de Compra gestionado acá se ignora en vez de tratarlo mal.
      managedAds = managedAds.filter((ma) => ma.adId && ma.tradeType === "SELL");
      if (managedAds.length === 0) {
        await log( "info", "okx", "Sin anuncios de Venta OKX con bot activado. Actívalo desde el panel.");
        await syncOkxOrdersToDb(tenantId, client, label);
        try {
          await autoCloseCycle(prisma, tenantId, label, client, log, "okx", "SELL");
        } catch (e: any) {
          await log( "warn", "okx", `Auto-close cycle check: ${e.message}`);
        }
        return { actions };
      }
    } catch (e: any) {
      await log( "warn", "okx", `Error al leer anuncios gestionados: ${e.message}`);
      return { actions };
    }

    const exchangeTop1Diff = Number(config.top1Diff) || 0.1;
    const exchangeSafeMarginPct = Number((config as any).safeMarginPct) || 0;
    const exchangeMinCapital = Number((config as any).minCompetitorCapital) || 0;
    const exchangePriceSource = (config as any).priceSource || "capacity";
    const exchangePriceFloorPct = (config as any).priceFloorPct ? Number((config as any).priceFloorPct) : 0;

    let activeCapacityBuyPrice: number | null = null;
    try {
      const activeCap = await getActiveCapacity(prisma, tenantId, "CLP");
      activeCapacityBuyPrice = activeCap?.buyPrice ? Number(activeCap.buyPrice) : null;
      if (activeCapacityBuyPrice && activeCapacityBuyPrice > 0) {
        await prisma.p2PBotAd.updateMany({
          where: { tenantId, exchange: "okx", tradeType: "SELL", botEnabled: true, botPriceSource: { not: "manual" } },
          data: { botPriceFloorPct: Math.round(activeCapacityBuyPrice * 100) / 100 },
        });
      }
    } catch (e) {}

    // Saldo de la wallet: UNA sola lectura, se reusa para todos los
    // anuncios gestionados en este ciclo -- es saldo de toda la cuenta, no
    // por anuncio (mismo criterio que Binance/Bybit: se manda el saldo
    // COMPLETO, nunca repartido entre anuncios -- ver AGENTS.md).
    let walletBalance = 0;
    try {
      walletBalance = await client.getBalance("USDT");
      await log( "info", "okx", `Saldo USDT: ${walletBalance}`);
    } catch (e: any) {
      await log( "warn", "okx", `Balance no disponible: ${e.message}`);
    }

    const competitorCache = new Map<string, any[]>();
    const getCompetitors = async (fiat: string): Promise<any[]> => {
      const key = fiat.toLowerCase();
      if (competitorCache.has(key)) return competitorCache.get(key)!;
      let all: any[] = [];
      try {
        // dic 2026, bug real reportado por el usuario (Top 5 del monitor en
        // vivo salía con competidores repetidos): getMarketplaceList ya pide
        // limit:100 (ver okx-adapter.ts) -- el mercado real de OKX nunca
        // llega a eso, así que pedir una "página 2" devuelve EXACTAMENTE la
        // misma página 1 de nuevo (confirmado en vivo), no más competidores
        // -- solo duplicaba la lista sin aportar nada. Una sola llamada
        // alcanza.
        const p1 = await client.getMarketplaceList("sell", "USDT", fiat, 1);
        all = p1?.data?.[0]?.sellAds || [];
      } catch (e: any) {
        await log( "error", "okx", `Error marketplace-list: ${e.message}`);
      }
      competitorCache.set(key, all);

      // "Libro de ventas" -- misma idea que en Bybit (ver ese comentario),
      // reusando esta misma llamada.
      recordSellerSnapshot(
        tenantId,
        label,
        "okx",
        fiat,
        all.map((c: any) => {
          // minOrderSize/maxOrderSize vienen en FIAT (confirmado más abajo
          // en este archivo, donde se compara precio*cantidadUSDT contra
          // minOrderSize para saldo insuficiente) -- hay que pasarlos a
          // USDT dividiendo por el precio del anuncio para que el estimado
          // de "Vendido" (en USDT) tenga sentido.
          const price = Number(c.unitPrice ?? 0);
          const minOrder = Number(c.minOrderSize ?? 0);
          const maxOrder = Number(c.maxOrderSize ?? 0);
          const avgOrderFiat = minOrder > 0 && maxOrder > 0 ? (minOrder + maxOrder) / 2 : 0;
          return {
            sellerKey: String(c.creator?.userId ?? c.creator?.nickName ?? ""),
            nickName: String(c.creator?.nickName ?? ""),
            orderCount: Number(c.creator?.completedOrders ?? 0),
            availableUsdt: Number(c.availableAmount ?? 0),
            price,
            isOwner: String(c.isOwner) === "true",
            // Promedio simple min/max del anuncio (ya en USDT) -- usado
            // como piso estimado de "Vendido" para terceros cuando OKX
            // recrea su anuncio y el estimado por fotos queda en 0 (ver
            // seller-ledger.ts).
            orderSizeEstimate: avgOrderFiat > 0 && price > 0 ? avgOrderFiat / price : 0,
          };
        })
      ).catch(() => {});

      return all;
    };

    const myAdsCache = new Map<string, any[]>();
    const getMyAdsFor = async (fiat: string): Promise<any[]> => {
      const key = fiat.toLowerCase();
      if (myAdsCache.has(key)) return myAdsCache.get(key)!;
      let items: any[] = [];
      try {
        const res = await client.getMyAds("sell", "USDT", fiat);
        items = res?.data || [];
      } catch (e: any) {
        await log( "warn", "okx", `Error active-list: ${e.message}`);
      }
      myAdsCache.set(key, items);
      return items;
    };

    // Pista descartada en vivo (dic 2026): se probó leer el tope real desde
    // `GET /api/v5/p2p/ad/config` (`orderLimits.max`), pensando que sería el
    // límite dinámico que rechaza con 55723. Probado en vivo contra la
    // cuenta real: devuelve 1.0E8 (100.000.000 CLP) -- un techo estructural
    // genérico, nada que ver con el ~1.27M que realmente rechaza. Ese
    // endpoint no sirve para este problema -- no usar `orderLimits` de acá
    // para el clamp.

    for (const managedAd of managedAds) {
      let adId = managedAd.adId as string;
      const fiat = (managedAd.fiat || "CLP").toUpperCase();

      // Cooldown persistido en Neon (managedAd.okxCooldownUntil), no en
      // memoria del servidor -- ver comentario en el schema (okxCooldownUntil)
      // sobre por qué un Map en RAM no sirve con varias copias del servidor.
      const cooldownUntil = managedAd.okxCooldownUntil ? new Date(managedAd.okxCooldownUntil).getTime() : null;
      if (cooldownUntil && Date.now() < cooldownUntil) {
        await log( "debug", "okx", `Ad ${adId}: cooldown activo, saltando (${((cooldownUntil - Date.now()) / 1000).toFixed(0)}s restantes)`);
        continue;
      }

      const myAdsForFiat = await getMyAdsFor(fiat);
      let ourAd = myAdsForFiat.find((a: any) => String(a.adId) === String(adId));
      if (!ourAd) {
        const cached = okxAdCache.get(adId);
        if (cached) {
          ourAd = cached;
          await log( "info", "okx", `Ad ${adId}: usando datos cacheados (recreación reciente)`);
        } else {
          // Autocorrección (dic 2026, bug real confirmado en vivo: el
          // anuncio cambió de id en OKX sin que el motor se enterara --
          // ver AGENTS.md). Antes esto dejaba el anuncio sin gestionar
          // para siempre, hasta que el usuario lo notaba "roto" en el
          // panel y, al intentar arreglarlo, el panel terminaba BORRANDO
          // la fila real (con su configuración) y creando un anuncio
          // nuevo con valores por defecto -- la pérdida de configuración
          // que reportó el usuario en vivo. Ahora: si hay EXACTAMENTE un
          // anuncio vivo de este mismo fiat que ningún OTRO anuncio
          // gestionado ya está reclamando, se asume que es el mismo
          // anuncio reencarnado y se adopta -- la configuración (margen,
          // capital mínimo, bancos excluidos, etc.) vive en esta fila de
          // la base, nunca en el id, así que queda intacta.
          const claimedIds = new Set(
            managedAds.filter((ma) => ma.id !== managedAd.id).map((ma) => String(ma.adId))
          );
          const candidates = myAdsForFiat.filter((a: any) => !claimedIds.has(String(a.adId)));
          if (candidates.length === 1) {
            const newAdId = String(candidates[0].adId);
            await prisma.p2PBotAd.update({ where: { id: managedAd.id }, data: { adId: newAdId } });
            await log( "warn", "okx", `Ad ${adId}: no encontrado -- autocorregido a ${newAdId} (mismo anuncio, id nuevo de OKX)`);
            ourAd = candidates[0];
            adId = newAdId;
          } else {
            await log( "warn", "okx", `Ad ${adId}: no encontrado en active-list${candidates.length > 1 ? ` (${candidates.length} candidatos ambiguos, no se autocorrige)` : ""}`);
            continue;
          }
        }
      } else {
        okxAdCache.delete(adId);
      }
      const currentPrice = Number(ourAd.unitPrice);

      const adTop1Diff = managedAd.botTop1Diff != null ? Number(managedAd.botTop1Diff) : exchangeTop1Diff;
      const adSafeMarginPct = managedAd.botSafeMarginPct != null ? Number(managedAd.botSafeMarginPct) : exchangeSafeMarginPct;
      const adMinCapital = managedAd.botMinCompetitorCapital != null ? Number(managedAd.botMinCompetitorCapital) : exchangeMinCapital;
      const adPriceSource = managedAd.botPriceSource || exchangePriceSource;
      const adPriceFloorPct = managedAd.botPriceFloorPct != null ? Number(managedAd.botPriceFloorPct) : (exchangePriceFloorPct > 0 ? exchangePriceFloorPct : null);
      const adExcludedMerchants = new Set(
        ((managedAd.botExcludedMerchants as string[] | null) || [])
          .map((n) => String(n).trim().toLowerCase())
          .filter(Boolean)
      );
      const adMatchAllowedMerchants = new Set(
        ((managedAd as any).botMatchAllowedMerchants as string[] | null || [])
          .map((n) => String(n).trim().toLowerCase())
          .filter(Boolean)
      );
      const matchDiff = (c: any) =>
        adMatchAllowedMerchants.has(String(c.creator?.nickName || "").trim().toLowerCase()) ? 0 : adTop1Diff;
      const adStrategy = managedAd.botStrategy === "spread" ? "spread"
        : managedAd.botStrategy === "top2" ? "top2"
        : managedAd.botStrategy === "top3" ? "top3"
        : "top1";
      const adRankOffset = adStrategy === "top2" ? 1 : adStrategy === "top3" ? 2 : 0;
      const adSpreadPct = managedAd.botSpreadPct != null ? Number(managedAd.botSpreadPct) : 0;

      let minSellPrice = 0;
      // dic 2026: mismo bug y mismo arreglo que runBinanceCycle -- "manual"
      // debe leer botManualRefPrice (el campo que guarda el input "Capacity
      // - Manual" del panel), no botPriceFloorPct (que es el "Precio
      // inicial" del modo "competidor" y puede quedar con un valor viejo).
      const adManualRefPrice = (managedAd as any).botManualRefPrice != null ? Number((managedAd as any).botManualRefPrice) : null;
      if (adPriceSource === "manual" && adManualRefPrice != null && adManualRefPrice > 0) minSellPrice = adManualRefPrice;
      if (minSellPrice <= 0 && activeCapacityBuyPrice) minSellPrice = activeCapacityBuyPrice;
      if (minSellPrice <= 0) {
        await log( "warn", "okx", `Ad ${adId}: sin precio mínimo`);
        continue;
      }

      let targetPrice: number;
      let safeFloor = minSellPrice * (1 + adSafeMarginPct / 100);

      if (adStrategy === "spread") {
        targetPrice = minSellPrice * (1 + adSpreadPct / 100);
        safeFloor = targetPrice;
      } else {
        const rawCompetitors = await getCompetitors(fiat);
        let competitors = rawCompetitors.filter((c: any) => {
          if (String(c.isOwner) === "true") return false; // string, no boolean -- ver OkxP2PClient
          if (Number(c.unitPrice) < minSellPrice) return false;
          if (adMinCapital > 0 && Number(c.availableAmount || 0) < adMinCapital) return false;
          if (adExcludedMerchants.size > 0 && adExcludedMerchants.has(String(c.creator?.nickName || "").trim().toLowerCase())) return false;
          return true;
        });
        if (competitors.length === 0) {
          await log( "info", "okx", `Ad ${adId}: sin competidores viables -- cayendo al piso de seguridad`);
        }
        competitors.sort((a: any, b: any) => Number(a.unitPrice) - Number(b.unitPrice));

        let targetCompetitor: any = null;
        let targetIndex = adRankOffset;
        let targetDiff = adTop1Diff;
        for (let i = adRankOffset; i < competitors.length; i++) {
          const comp = competitors[i];
          const marginPct = minSellPrice > 0 ? ((Number(comp.unitPrice) - minSellPrice) / minSellPrice) * 100 : 999;
          if (marginPct >= adSafeMarginPct) {
            const diff = matchDiff(comp);
            const testPrice = Number(comp.unitPrice) - diff;
            if (testPrice > safeFloor) {
              targetCompetitor = comp; targetIndex = i; targetDiff = diff; break;
            }
          }
        }
        if (!targetCompetitor && competitors.length > 0) {
          for (let i = adRankOffset; i < competitors.length; i++) {
            const comp = competitors[i];
            if (currentPrice > 0 && Number(comp.unitPrice) > currentPrice) {
              const diff = matchDiff(comp);
              const testPrice = Number(comp.unitPrice) - diff;
              if (testPrice > safeFloor) {
                targetCompetitor = comp; targetIndex = i; targetDiff = diff;
                await log( "warn", "okx", `Ad ${adId}: sin margen/piso, usando más cercano sobre precio: ${Number(targetCompetitor.unitPrice).toFixed(2)}`);
                break;
              }
            }
          }
        }

        if (targetCompetitor) {
          await log( "info", "okx", `Ad ${adId}: target #${targetIndex + 1}: ${Number(targetCompetitor.unitPrice).toFixed(2)}`);
          const targetRaw = Number(targetCompetitor.unitPrice) - targetDiff;
          targetPrice = targetRaw > safeFloor ? targetRaw : safeFloor;
        } else {
          await log( "warn", "okx", `Ad ${adId}: sin competidor objetivo sobre el piso de seguridad -- cayendo al piso`);
          targetPrice = safeFloor;
        }
        if (targetPrice < safeFloor) targetPrice = safeFloor;
      }

      const minOrderSize = Number(ourAd.minOrderSize) || 0;
      const roundedPrice = Number(targetPrice.toFixed(2));
      let roundedQty = Number(walletBalance.toFixed(2));
      // Tope aprendido de un rechazo real anterior, persistido en Neon
      // (managedAd.okxOrderCapFiat) -- se probó leer esto de
      // `GET /api/v5/p2p/ad/config` en vez de adivinarlo de un rechazo, pero
      // esa consulta devuelve un techo estructural genérico (100.000.000
      // CLP, ver comentario más arriba), nada que ver con el tope real que
      // rechaza -- no hay atajo, solo aprender del propio rechazo cuando
      // pasa.
      const cachedMaxValue = managedAd.okxOrderCapFiat ? Number(managedAd.okxOrderCapFiat) : null;
      if (cachedMaxValue && roundedPrice * roundedQty > cachedMaxValue) {
        roundedQty = Math.floor((cachedMaxValue * 0.999 / roundedPrice) * 100) / 100;
        await log( "debug", "okx", `Ad ${adId}: cantidad ajustada a ${roundedQty} por el tope de ${cachedMaxValue} ${fiat}`);
      }
      if (roundedPrice * roundedQty < minOrderSize) {
        await log( "info", "okx", `Ad ${adId}: saldo insuficiente para el mínimo (${roundedQty} USDT × ${roundedPrice} < ${minOrderSize} ${fiat} mín.) -- se salta hasta que haya más saldo`);
        continue;
      }

      const priceChanged = roundedPrice.toFixed(2) !== currentPrice.toFixed(2);
      const currentAvailable = Number(ourAd.availableAmount) || 0;
      // Mismo umbral de 0.5 USDT que ya usa el sync de cantidad de Binance
      // para decidir "vale la pena actualizar" -- ver AGENTS.md.
      const qtyChanged = Math.abs(currentAvailable - roundedQty) > 0.5;

      if (!priceChanged && !qtyChanged) {
        await log( "debug", "okx", `Ad ${adId}: sin cambios (precio=${currentPrice}, saldo=${currentAvailable})`);
        continue;
      }

      const doOkxUpdate = async (qtyToSend: number) => {
        const updateFields: any = { adId };
        if (priceChanged) updateFields.unitPrice = roundedPrice.toFixed(2);
        // Antes solo se mandaba `cryptoAmount` cuando NUESTRO propio umbral
        // decía "cambió" -- en un ciclo de solo precio, `cryptoAmount`
        // quedaba sin mandar y, por la regla de OKX ("campo no enviado =
        // valor viejo"), el anuncio recreado heredaba la cantidad VIEJA tal
        // cual. Ahora se manda siempre, ya clampeada contra el tope conocido.
        updateFields.cryptoAmount = qtyToSend.toFixed(2);
        // CAUSA RAÍZ REAL del 55723 persistente (dic 2026, confirmada
        // leyendo docs/okx-p2p-api-reference.md fila 1.3): `ad/update`
        // acepta un campo `maxOrderLimit` (tope FIAT por orden) que nunca se
        // mandaba -- por la misma regla de "no enviado = valor viejo", el
        // anuncio seguía arrastrando el `maxOrderLimit` de cuando se CREÓ
        // (ej. ~1.274.033 CLP, calculado de su cryptoAmount×precio inicial),
        // sin importar cuánto cambiáramos precio/cantidad después. Cuando el
        // precio o el saldo se movían, ese campo viejo quedaba MÁS GRANDE
        // que el nuevo total real, y OKX rechazaba con "the maximum order
        // limit cannot exceed X" -- donde X es el total ACTUAL que estamos
        // pidiendo, no un límite de cuenta. Por eso el "tope" rechazado
        // siempre se parecía sospechosamente a lo que nosotros mismos
        // pedíamos (confirmado en vivo con 3 anuncios/saldos distintos), y
        // por eso ni pausar el bot ni mandar cantidades más chicas ayudaba:
        // el campo desincronizado seguía ahí pase lo que pase. Mandarlo
        // siempre, igual al total nuevo (cryptoAmount × precio, redondeado
        // hacia abajo porque CLP no tiene decimales), corrige la causa de
        // raíz en vez de perseguir el síntoma.
        const maxOrderLimitFiat = Math.floor(qtyToSend * roundedPrice);
        updateFields.maxOrderLimit = String(maxOrderLimitFiat);
        const res = await client.updateAd(updateFields);
        const newAdId = String(res?.data?.[0]?.newAdId || res?.data?.[0]?.oldAdId || adId);

        if (newAdId !== adId) {
          await prisma.p2PBotAd.update({ where: { id: managedAd.id }, data: { adId: newAdId } });
          okxAdCache.set(newAdId, {
            adId: newAdId,
            unitPrice: roundedPrice.toFixed(2),
            availableAmount: qtyToSend.toFixed(2),
            minOrderSize: ourAd.minOrderSize,
            maxOrderSize: ourAd.maxOrderSize,
          });
          okxAdCache.delete(adId);
          // Sin migración de clave acá: el tope/cooldown ahora vive en la
          // fila de managedAd.id (estable), no en un Map por adId -- sigue
          // siendo válido aunque OKX recree el anuncio con un adId nuevo.
        }
        actions.push({ action: "update_price", exchange: "okx", adId: newAdId, currentPrice, suggestedPrice: roundedPrice, reason: `Ad ${adId} actualizado a ${roundedPrice.toFixed(2)}`, timestamp: Date.now() });
        await log( "info", "okx", `Ad ${adId} actualizado${newAdId !== adId ? ` (nuevo id ${newAdId})` : ""}: precio ${currentPrice} → ${roundedPrice.toFixed(2)}${qtyToSend !== currentAvailable ? `, cantidad ${currentAvailable} → ${qtyToSend.toFixed(2)}` : ""}`);
      };

      try {
        await doOkxUpdate(roundedQty);
      } catch (e: any) {
        // Error real descubierto en vivo (dic 2026, código 55723): tope de
        // valor TOTAL del anuncio en fiat, no documentado. Se probó primero
        // reintentar YA MISMO con la cantidad ajustada al número que devuelve
        // el propio rechazo -- confirmado en vivo que esto NO funciona: el
        // tope real es un cupo que se va GASTANDO con cada intento (bajó de
        // 1.272.453 a 1.269.905 a 1.267.355 CLP en menos de un minuto, en
        // decrementos casi idénticos de ~2.550 CLP, aunque el reintento
        // también fue rechazado) -- exactamente el mismo patrón de "límite de
        // velocidad de cuenta no revelado" ya confirmado por soporte de
        // Binance (ver AGENTS.md, punto 1: "no revelan el número exacto ni la
        // ventana de tiempo") -- reintentar en el momento solo gasta MÁS cupo
        // y empeora las chances del próximo intento real. Ahora: se cachea el
        // número para que el PRÓXIMO ciclo (después de esperar el cooldown,
        // cuando el cupo tiene chance real de recuperarse) ya mande una
        // cantidad más conservadora de entrada -- sin un segundo intento en
        // vivo dentro del mismo ciclo.
        const limitMatch = /code":\s*55723|maximum order limit/i.test(e.message)
          ? e.message.match(/([\d,]+)\s*CLP|([\d,]+)\s*VES|exceed\s+([\d,.]+)/i)
          : null;
        const parsedLimit = limitMatch ? Number((limitMatch[1] || limitMatch[2] || limitMatch[3] || "").replace(/,/g, "")) : null;
        // Persistido en Neon (no en un Map en RAM) -- ver comentario en el
        // schema (okxOrderCapFiat/okxCooldownUntil) sobre por qué.
        const dbUpdate: any = { okxCooldownUntil: new Date(Date.now() + 5 * 60 * 1000) };
        if (parsedLimit && parsedLimit > 0) {
          dbUpdate.okxOrderCapFiat = parsedLimit;
          await log( "warn", "okx", `Ad ${adId}: tope de anuncio descubierto (${parsedLimit} ${fiat}) -- se usará de entrada en el próximo intento, cooldown de 5 min`);
        }
        // Sin límite de velocidad documentado para esta cuenta -- cooldown
        // conservador de 5 min tras CUALQUIER rechazo, mismo valor ya
        // probado y confirmado estable para Binance (ver AGENTS.md, "NO
        // BAJAR ESTE VALOR").
        await prisma.p2PBotAd.update({ where: { id: managedAd.id }, data: dbUpdate });
        await log( "warn", "okx", `Ad ${adId}: error actualización, cooldown de 5 min -- ${e.message}`);
      }

      if (managedAds.length > 1 && managedAds.indexOf(managedAd) < managedAds.length - 1) {
        await new Promise(r => setTimeout(r, 1000));
      }
    }

    const okxOrders = await syncOkxOrdersToDb(tenantId, client, label);
    await log( "info", "okx", `Ciclo completado: ${okxOrders.length} órdenes, managedAds: ${managedAds.length}`);

    try {
      await autoCloseCycle(prisma, tenantId, label, client, log, "okx", "SELL");
    } catch (e: any) {
      await log( "warn", "okx", `Auto-close cycle check: ${e.message}`);
    }
  } catch (e: any) {
    await log( "error", "okx", `Error en ciclo: ${e.message}`);
  }

  return { actions };
}

async function autoCloseCycle(
  prisma: any,
  tenantId: number,
  label: string,
  client: any,
  log: (level: string, exchange: string | null, message: string) => Promise<void>,
  exchange: string = "binance",
  side: string = "SELL",
  myAds?: any[]
) {
  const cycle = await prisma.p2PCycle.findFirst({
    where: { tenantId, exchange, label, side, status: "active" },
  });
  if (!cycle) return;

  // ── Ciclo de Compra: auto-cierre por CLP GASTADO, no por saldo USDT ──
  // Regla de negocio confirmada explícitamente con el usuario (sep 2026):
  // este método opera con un límite diario en CLP (ej. un cupo de banco) --
  // al llegar al monto configurado en minCloseBalance (mismo campo que
  // Venta, reinterpretado como CLP en vez de USDT -- ver el panel), el ciclo
  // se cierra Y el anuncio de Compra se apaga (botEnabled=false) y se oculta
  // en Binance (visible:0) para no seguir comprando el resto del día. Rama
  // completamente separada de la lógica de Venta de abajo -- no la toca.
  if (side === "BUY") {
    const minCloseClp = cycle.minCloseBalance ? Number(cycle.minCloseBalance) : 0;
    if (minCloseClp <= 0) return; // sin límite configurado, nunca autocierra

    const throttleKey = `${tenantId}:${label}:${exchange}:BUY`;
    const lastCheck = lastBuyAutoCloseCheckAt.get(throttleKey) || 0;
    if (Date.now() - lastCheck < BUY_AUTO_CLOSE_CHECK_GAP_MS) return;
    lastBuyAutoCloseCheckAt.set(throttleKey, Date.now());

    const startMs = Number(cycle.startTime);
    const endMs = Date.now();
    const stats = exchange === "binance"
      ? await computeCycleOrderStats(client, startMs, endMs, [], "BUY")
      : await computeLocalCycleStats(prisma, tenantId, exchange, startMs, endMs, "BUY", label);
    const { totalUsdt, totalBinanceClp, firstOrder, lastOrder, orders } = stats;

    if (totalBinanceClp < minCloseClp) {
      await log("debug", null, `Ciclo Compra ${cycle.id}: CLP gastado ${totalBinanceClp} / límite ${minCloseClp}`);
      return;
    }

    await log("info", null, `Auto-cerrando ciclo de Compra ${cycle.id}: CLP gastado=${totalBinanceClp} alcanzó el límite de ${minCloseClp}`);

    await prisma.p2PCycle.update({
      where: { id: cycle.id },
      data: {
        status: "closed",
        endTime: new Date(endMs),
        totalUsdt,
        totalBinanceClp,
        totalManualClp: Number(cycle.totalManualClp),
        firstOrderNumber: firstOrder?.orderNumber ?? null,
        firstOrderClp: firstOrder ? Math.round(Number(firstOrder.totalPrice)) || 0 : null,
        firstOrderTime: firstOrder ? new Date(Number(firstOrder.createTime)) : null,
        lastOrderNumber: lastOrder?.orderNumber ?? null,
        lastOrderClp: lastOrder ? Math.round(Number(lastOrder.totalPrice)) || 0 : null,
        lastOrderTime: lastOrder ? new Date(Number(lastOrder.createTime)) : null,
        ordersJson: mapCycleOrdersForDisplay(orders),
      },
    });

    const ourBuyAds = (myAds || []).filter(
      (a: any) => a.side === 0 && a.tokenId === "USDT" && a.currencyId === "CLP"
    );
    if (ourBuyAds.length > 0) {
      const adIds = ourBuyAds.map((a: any) => String(a.id));
      await prisma.p2PBotAd.updateMany({
        where: { tenantId, label, exchange, adId: { in: adIds } },
        data: { botEnabled: false },
      });
      for (const a of ourBuyAds) {
        try {
          await client.updateAd({ adId: a.id, visible: 0 });
          await log("warn", exchange, `🔒 Ad Compra ${a.id}: apagado y ocultado — se alcanzó el límite diario de ${minCloseClp} CLP`);
        } catch (e: any) {
          await log("warn", exchange, `Ad Compra ${a.id}: no se pudo ocultar en Binance (${e.message}) -- igual quedó apagado de nuestro lado`);
        }
      }
    }
    return;
  }

  // OkxP2PClient.getBalance ya devuelve un número plano (no un objeto para
  // destructurar como Binance/Bybit) -- se lee directo, antes de pedirle
  // forma de objeto a lo que no es.
  const balanceRes = exchange === "okx" ? null : await client.getBalance("USDT");
  // Si la consulta de saldo falla o no trae el campo esperado, NO se puede
  // confirmar el saldo real — antes esto caía a `balance = 0`, lo que
  // disparaba un auto-cierre falso (0 < minClose) aunque el saldo real
  // nunca hubiera bajado. Ahora se aborta el chequeo este ciclo en vez de
  // asumir que el saldo es 0.
  let balance: number | null = null;
  if (exchange === "okx") {
    try {
      balance = await client.getBalance("USDT");
    } catch (e: any) {
      await log( "warn", null, `Auto-close OKX: no se pudo leer el saldo (${e.message})`);
    }
  } else if (balanceRes?.balance !== undefined) {
    balance = Number(balanceRes.balance);
  } else if (balanceRes?.result?.balance) {
    const usdtCoin = balanceRes.result.balance?.find((c: any) => c.coin === "USDT");
    balance = usdtCoin ? Number(usdtCoin.walletBalance) : null;
  }
  if (balance === null || Number.isNaN(balance)) {
    await log( "warn", null, `Auto-close: no se pudo leer el saldo real, se salta este chequeo (ciclo ${cycle.id})`);
    return;
  }

  const minClose = cycle.minCloseBalance ? Number(cycle.minCloseBalance) : 0;
  if (balance >= minClose) return;

  // El saldo "libre" de Binance baja mientras hay órdenes pendientes (estado
  // TRADING) — ese USDT queda bloqueado aunque la orden nunca se complete
  // (se cancele por tiempo o la cancele el comprador), y se libera solo poco
  // después. Confirmado en vivo: un ciclo se cerró con saldo=29.67 que en
  // realidad eran varias órdenes pendientes bloqueando fondos, no ventas
  // reales — 3 minutos después el saldo ya había vuelto a ~1.700 USDT solo.
  // Por eso NO se cierra mientras haya alguna orden todavía sin resolver:
  // solo se confía en el saldo bajo cuando no hay nada "en el aire".
  //
  // "Sin resolver" es CUALQUIER estado que no sea final — no solo TRADING.
  // Binance tiene estados intermedios entre TRADING y COMPLETED (ej. el
  // comprador ya pagó, pendiente de liberación) que tampoco son definitivos.
  // Confirmado en vivo (ciclo 13): dos órdenes completadas quedaron fuera del
  // cierre porque en el instante del chequeo ya no estaban en TRADING pero
  // tampoco habían llegado a COMPLETED todavía — el bot las dio por
  // "resueltas" antes de tiempo. Cada orden que entra debe llegar a un
  // estado FINAL (completada o cancelada) antes de poder cerrar el ciclo.
  let hasPending: boolean;
  let recentOrders: any[] = [];
  if (exchange === "binance") {
    const FINAL_ORDER_STATUSES = new Set(["COMPLETED", "CANCELLED", "CANCELLED_BY_SYSTEM"]);
    const recentOrdersRes = await client.getOrders({ page: 1, rows: 20 });
    recentOrders = recentOrdersRes?.data || [];
    hasPending = recentOrders.some((o: any) => !FINAL_ORDER_STATUSES.has(o.orderStatus));
  } else if (exchange === "okx") {
    // okxOrderIsFinal: mismo criterio "cualquier estado no reconocido es NO
    // final" ya documentado en okx-adapter.ts -- ver ese comentario.
    const recentOrdersRes = await client.getOrders({ page: 1, limit: 20, side: "all" });
    recentOrders = recentOrdersRes?.data || [];
    hasPending = recentOrders.some((o: any) => !okxOrderIsFinal(o.orderStatus));
  } else {
    // Bybit (y cualquier otro exchange sin historial propio integrado acá)
    // usa su propio esquema de estados numéricos — bybitOrderGroup ya sabe
    // traducirlos a pending/completed/cancelled.
    const recentOrdersRes = await client.getOrders({ page: 1, size: 20 });
    recentOrders = recentOrdersRes?.result?.items || [];
    hasPending = recentOrders.some((o: any) => bybitOrderGroup(Number(o.status)) === "pending");
  }
  if (hasPending) {
    await log( "info", null, `Auto-close: saldo bajo (${balance}) pero hay orden(es) pendiente(s) sin resolver — se espera a que se resuelvan antes de cerrar el ciclo ${cycle.id}`);
    return;
  }

  await log( "info", null, `Auto-cerrando ciclo ${cycle.id}: balance USDT=${balance}, minClose=${minClose}`);

  const startMs = Number(cycle.startTime);
  const endMs = Date.now();
  let stats: any;
  if (exchange === "binance") {
    // Blindaje (dic 2026): el historial de Binance que usa computeCycleOrderStats
    // puede "perder" una orden ya completada en CUALQUIER punto de la ventana del
    // ciclo, no solo justo al cerrar -- confirmado en vivo: el ciclo 1618 se
    // cerró sin una venta real de 20 minutos antes (1.056,20 USDT / $1.100.000
    // CLP), que Binance nunca dejó de reconocer como completada, simplemente no
    // vino en esa consulta puntual de historial. `recentOrders` (arriba) solo
    // cubre las últimas 20 órdenes, que no alcanza para cubrir ventanas largas.
    // Acá se cruza además con lo que el propio bot ya sincronizó en
    // P2PBotOrder durante todo el ciclo (independiente del historial de
    // Binance) -- esa fuente nunca le erró a esta venta, así que sirve de
    // resguardo real si el historial vuelve a fallar.
    const localOrders = await prisma.p2PBotOrder.findMany({
      where: {
        tenantId,
        exchange,
        label,
        executedAt: { gte: new Date(startMs), lte: new Date(endMs) },
      },
    });
    const localAsExtra = localOrders
      .filter((o: any) => (o.tradeType || "SELL") === side)
      .map((o: any) => ({
        orderNumber: o.orderNumber,
        orderStatus: o.status,
        fiat: o.fiat,
        amount: Number(o.amount),
        totalPrice: Number(o.totalPrice),
        createTime: o.executedAt.getTime(),
      }));
    stats = await computeCycleOrderStats(client, startMs, endMs, [...recentOrders, ...localAsExtra], side);
  } else {
    stats = await computeLocalCycleStats(prisma, tenantId, exchange, startMs, endMs, side, label);
  }

  // Botón "Sacar del ciclo" (ago 2026): mismo criterio que el cierre manual
  // (app/api/p2p/cycle/close/route.ts) -- lo apartado sin reclamar no debe
  // colarse en el auto-cierre.
  const setAsideRows = await prisma.p2PCycleSetAsideOrder.findMany({
    where: { tenantId, exchange, label, side, OR: [{ claimedByCycleId: null }, { claimedByCycleId: cycle.id }] },
  });
  const unclaimed = setAsideRows.filter((o: any) => o.claimedByCycleId === null);
  const claimedByThisCycle = setAsideRows.filter((o: any) => o.claimedByCycleId === cycle.id);
  if (unclaimed.length) {
    stats = excludeOrdersFromStats(stats, new Set(unclaimed.map((o: any) => o.orderNumber)));
  }
  if (claimedByThisCycle.length) {
    stats = mergeExtraOrdersIntoStats(stats, claimedByThisCycle.map((o: any) => ({
      orderNumber: o.orderNumber, amount: o.amount, totalPrice: o.totalPrice, createTime: o.createTime.getTime(),
    })));
  }
  const { totalUsdt, totalBinanceClp, firstOrder, lastOrder, orders } = stats;

  const totalManualClp = Number(cycle.totalManualClp);

  await prisma.p2PCycle.update({
    where: { id: cycle.id },
    data: {
      status: "closed",
      endTime: new Date(endMs),
      totalUsdt,
      totalBinanceClp,
      totalManualClp,
      firstOrderNumber: firstOrder?.orderNumber ?? null,
      firstOrderClp: firstOrder ? Math.round(Number(firstOrder.totalPrice)) || 0 : null,
      firstOrderTime: firstOrder ? new Date(Number(firstOrder.createTime)) : null,
      lastOrderNumber: lastOrder?.orderNumber ?? null,
      lastOrderClp: lastOrder ? Math.round(Number(lastOrder.totalPrice)) || 0 : null,
      lastOrderTime: lastOrder ? new Date(Number(lastOrder.createTime)) : null,
      // Ver mismo comentario en app/api/p2p/cycle/close/route.ts -- guarda la
      // lista exacta que generó los totales de arriba, para que el detalle
      // del ciclo cerrado no dependa de volver a preguntarle a Binance.
      ordersJson: mapCycleOrdersForDisplay(orders),
    },
  });

  await log( "info", null, `Ciclo ${cycle.id} cerrado automáticamente: ${totalUsdt} USDT, ${totalBinanceClp + totalManualClp} CLP`);
}
