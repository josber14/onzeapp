import { NextRequest } from "next/server";
import { cookies } from "next/headers";
import { verifySessionToken } from "@/lib/session";
import { prisma, killStuckIdleTransactions } from "@/lib/prisma";
import { BinanceP2PClient, getBinanceCredentials } from "@/lib/p2p-bot/binance-adapter";
import { BybitP2PClient } from "@/lib/p2p-bot/bybit-adapter";
import { OkxP2PClient, getOkxCredentials } from "@/lib/p2p-bot/okx-adapter";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

async function getSession() {
  const cookieStore = await cookies();
  const token = cookieStore.get("onze_session")?.value;
  return verifySessionToken(token);
}

async function getBybitClient(tenantId: number, label = "ONZE") {
  const creds = await prisma.bybitCredentials.findFirst({
    where: { tenantId, isActive: true, label },
    orderBy: { id: "asc" },
  });
  if (!creds) return null;
  return new BybitP2PClient(creds.apiKey, creds.secretKey);
}

async function getBinanceClient(tenantId: number, label?: string) {
  const creds = await getBinanceCredentials(tenantId, label);
  if (!creds) return null;
  return new BinanceP2PClient(creds.apiKey, creds.secretKey);
}

async function getOkxClient(tenantId: number, label = "ONZE") {
  const creds = await getOkxCredentials(tenantId, label);
  if (!creds || !creds.passphrase) return null;
  return new OkxP2PClient(creds.apiKey, creds.secretKey, creds.passphrase);
}

export async function GET(req: NextRequest) {
  try {
    const session = await getSession();
    if (!session?.tenantId) {
      return Response.json({ ok: false, error: "No autorizado" }, { status: 401 });
    }

    const { searchParams } = new URL(req.url);
    const exchange = searchParams.get("exchange");
    const label = searchParams.get("label") || "ONZE";

    // Fetch from local DB
    const where: any = { tenantId: session.tenantId, label };
    if (exchange) where.exchange = exchange;

    const ads = await prisma.p2PBotAd.findMany({
      where,
      orderBy: { createdAt: "asc" },
    });

    // If Binance, also try fetching live ads from Binance API
    let binanceAds: any[] = [];
    // "no quiero que me aparezcan anuncios que no tengo activos" (dic 2026,
    // pedido explícito del usuario) -- estas 3 banderas (una por exchange)
    // son la pieza que faltaba para que el fallback de más abajo (filas de
    // nuestra base sin datos en vivo) solo se use cuando la llamada en vivo
    // REALMENTE falló (excepción), no simplemente cuando un anuncio viejo
    // no viene en la respuesta porque ya no existe/está offline de verdad.
    // Causa raíz confirmada en vivo: con Bybit teniendo 46 filas viejas
    // marcadas botManaged:true (acumuladas durante meses, ninguna
    // corresponde ya a un anuncio real -- ver el bug de "recrear anuncio"
    // en engine.ts, que confía en que removeAd() borró de verdad sin
    // verificarlo), la llamada en vivo a Bybit SIEMPRE tenía éxito, pero el
    // fallback las seguía agregando a todas igual porque antes no existía
    // ninguna forma de distinguir "la llamada en vivo falló" de "esta fila
    // vieja simplemente ya no aparece en la respuesta real".
    let binanceLiveOk = false;
    if (!exchange || exchange === "binance") {
      try {
        const client = await getBinanceClient(session.tenantId, label);
        if (client) {
          const res = await client.getMyAds(1, 50);
          const raw = Array.isArray(res?.data)
            ? res.data
            : res?.data?.items || res?.data?.list || res?.data?.records || res?.data?.result || res?.result || res?.list || [];
          // Sort ads so most recent comes first (defensive: handle duplicates)
          const sortedAds = [...ads].sort((a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime());
          binanceAds = raw.map((a: any) => {
            // Normalize advNo handling: Binance API returns advNo nested under `adv` sometimes
            const adv = a.adv || a;
            const binanceAdvNo = String(adv.advNo || adv.adNo || adv.id || a.advNo || a.id || a.advId);
            const localAd = sortedAds.find(la => la.adId === binanceAdvNo);
            const methods = (a.tradeMethods || []).map((pm: any) => pm.identifier || pm.paymentMethodId || pm.payType || String(pm));
            const rawLiveStatus = a.status ?? a.advStatus ?? a.adStatus;
            const liveStatus = rawLiveStatus === 1 || rawLiveStatus === 10 || rawLiveStatus === "ONLINE" || rawLiveStatus === "online" ? "online" : "offline";
            return {
              id: localAd?.id || a.advNo || a.id,
              adId: String(a.advNo || a.id || a.advId),
              exchange: "binance",
              nickname: localAd?.nickname || null,
              // Bug real confirmado en vivo (sep 2026): este mapeo asumía un
              // campo numérico `side` (0=BUY) como el que sí devuelve Bybit
              // más abajo -- pero el endpoint real de Binance
              // (listWithPagination) nunca trae `side`, trae `tradeType` como
              // string ("BUY"/"SELL") directo. `a.side === 0` daba siempre
              // `undefined === 0` (false), así que TODOS los anuncios de
              // Binance quedaban marcados "SELL" acá adentro sin importar su
              // lado real -- invisible mientras no existía la vista de
              // Compra, confirmado en vivo al aparecer un anuncio de Compra
              // real (tradeType:"BUY" en la respuesta cruda de Binance)
              // mostrado como Venta en el panel.
              tradeType: a.tradeType === "BUY" ? "BUY" : "SELL",
              // Bug real confirmado en vivo (dic 2026, primer anuncio VES):
              // Binance (listWithPagination/getMyAds) nunca devuelve
              // `tokenId`/`currencyId` -- esos son campos de Bybit. El real
              // es `asset`/`fiatUnit`. `asset` coincidía por casualidad con
              // el default "USDT" (esta cuenta solo opera USDT), pero
              // `fiat: a.currencyId || "CLP"` SIEMPRE caía al default "CLP"
              // sin importar la moneda real -- invisible mientras no existía
              // ningún anuncio VES, pero hacía que el anuncio VES recién
              // creado quedara marcado como CLP y desapareciera del filtro
              // VES del panel (y se colara en el filtro CLP).
              asset: a.asset || "USDT",
              fiat: a.fiatUnit || "CLP",
              priceType: a.priceType === 0 ? "fixed" : "float",
              price: Number(a.price) || 0,
              amount: Number(a.surplusAmount ?? a.tradableQuantity ?? a.lastQuantity ?? a.quantity ?? 0) || 0,
              minAmount: Number(a.minSingleTransAmount ?? a.minAmount) || 0,
              maxAmount: Number(a.maxSingleTransAmount ?? a.maxAmount) || 0,
              paymentMethods: methods,
              payTime: a.paymentPeriod || a.payTime || 15,
              // Bug preexistente (encontrado sep 2026, al probar el botón
              // prender/apagar anuncio): esto priorizaba el status GUARDADO
              // en nuestra base de datos (viejo, de cuando se creó el
              // anuncio) por encima del estado REAL leído de Binance en este
              // mismo request -- por eso el panel podía mostrar "Activo"
              // aunque el anuncio estuviera apagado de verdad en Binance.
              // Binance es la fuente de verdad para esto, no nuestra copia.
              status: liveStatus,
              isActive: a.isOnline ?? true,
              botManaged: localAd?.botManaged || false,
              botEnabled: localAd?.botEnabled || false,
              botStrategy: localAd?.botStrategy || "top1",
              botTop1Diff: localAd?.botTop1Diff ? Number(localAd.botTop1Diff) : null,
              botSpreadPct: localAd?.botSpreadPct ? Number(localAd.botSpreadPct) : null,
              botPriceFloorPct: localAd?.botPriceFloorPct ? Number(localAd.botPriceFloorPct) : null,
              botPriceSource: localAd?.botPriceSource || "capacity",
              botCommissionPct: localAd?.botCommissionPct ? Number(localAd.botCommissionPct) : null,
              botSafeMarginPct: localAd?.botSafeMarginPct ? Number(localAd.botSafeMarginPct) : null,
              botManualRefPrice: localAd?.botManualRefPrice ? Number(localAd.botManualRefPrice) : null,
              botMinCompetitorCapital: localAd?.botMinCompetitorCapital ? Number(localAd.botMinCompetitorCapital) : null,
              botCompeteTransAmount: localAd?.botCompeteTransAmount ? Number(localAd.botCompeteTransAmount) : null,
              botCompetePayTypes: localAd?.botCompetePayTypes as string[] | null || null,
              botExcludedMerchants: localAd?.botExcludedMerchants as string[] | null || null,
              botMatchAllowedMerchants: localAd?.botMatchAllowedMerchants as string[] | null || null,
              botCycleInterval: localAd?.botCycleInterval ? Number(localAd.botCycleInterval) : null,
              botCircuitBreakPct: localAd?.botCircuitBreakPct ? Number(localAd.botCircuitBreakPct) : null,
              botDailyVolumeCapUsdt: localAd?.botDailyVolumeCapUsdt ? Number(localAd.botDailyVolumeCapUsdt) : null,
              botMinAdPriceDiffPct: localAd?.botMinAdPriceDiffPct != null ? Number(localAd.botMinAdPriceDiffPct) : null,
              botQtyManualTarget: localAd?.botQtyManualTarget != null ? Number(localAd.botQtyManualTarget) : null,
              botRelevoRole: localAd?.botRelevoRole || null,
              botRelevoTickStep: localAd?.botRelevoTickStep != null ? Number(localAd.botRelevoTickStep) : null,
              lastTargetNick: localAd?.lastTargetNick || null,
              lastTargetPrice: localAd?.lastTargetPrice != null ? Number(localAd.lastTargetPrice) : null,
              lastSafeFloor: localAd?.lastSafeFloor != null ? Number(localAd.lastSafeFloor) : null,
              lastBuyTargetNick: localAd?.lastBuyTargetNick || null,
              lastBuyTargetPrice: localAd?.lastBuyTargetPrice != null ? Number(localAd.lastBuyTargetPrice) : null,
              lastBuyCeiling: localAd?.lastBuyCeiling != null ? Number(localAd.lastBuyCeiling) : null,
              marginGuardPct: localAd?.marginGuardPct != null ? Number(localAd.marginGuardPct) : null,
              marginGuardLimit: localAd?.marginGuardLimit != null ? Number(localAd.marginGuardLimit) : null,
              marginGuardTriggered: localAd?.marginGuardTriggered || false,
              marginGuardTriggeredAt: localAd?.marginGuardTriggeredAt || null,
              marginGuardTriggeredPrice: localAd?.marginGuardTriggeredPrice != null ? Number(localAd.marginGuardTriggeredPrice) : null,
              marginGuardTriggeredNick: localAd?.marginGuardTriggeredNick || null,
              createdAt: a.createDate || a.createdAt || new Date().toISOString(),
              fromBinance: true,
            };
          });
          binanceLiveOk = true;
        }
      } catch (e) {
        // silent (geo-restricted from some locations)
      }
    }

    // If Bybit, also try fetching live ads from Bybit API
    let bybitAds: any[] = [];
    let bybitLiveOk = false;
    if (!exchange || exchange === "bybit") {
      try {
        const client = await getBybitClient(session.tenantId, label);
        if (client) {
          // Fetch payment method list to map type IDs to names
          const payNameMap: Record<string, string> = {};
          try {
            const payRes = await client.getPaymentMethods();
            const payList: any[] = payRes?.result || [];
            if (Array.isArray(payList)) {
              for (const pm of payList) {
                const typeId = String(pm.paymentConfigVo?.paymentType ?? pm.paymentType ?? '');
                const name = pm.paymentConfigVo?.paymentName || '';
                if (typeId && name) payNameMap[typeId] = name;
              }
            }
          } catch (_) {}
          const res = await client.getMyAds(1, 50);
          const rawItems = res?.result?.items || [];
          // getMyAds devuelve TODO el historial de anuncios de la cuenta,
          // incluidos los ya cancelados hace tiempo (ej. de recreaciones
          // viejas) -- Bybit nunca los borra de esta lista, solo cambia su
          // status. Sin este filtro, el panel mostraba 10 "anuncios" cuando
          // en realidad solo 1 (o ninguno) estaba de verdad activo, y
          // "Borrar" en uno ya cancelado no hacía nada visible porque no
          // hay nada real que cancelar de nuevo -- pedido explícito del
          // usuario: la lista solo debe mostrar anuncios online reales.
          const onlineItems = rawItems.filter((a: any) => Number(a.status) === 10);

          // Bug real confirmado en vivo (dic 2026): cuando un anuncio se
          // reemplaza (Bybit lo cancela y se publica uno nuevo, a mano o por
          // el "recrear" automático del motor que SÍ actualiza la fila en su
          // lugar), la fila local del anuncio VIEJO se quedaba con
          // botEnabled:true para siempre si nada más la tocaba después --
          // nunca se compara contra el estado real de Bybit. Con el tiempo
          // se acumulan decenas de filas "fantasma" (gestionadas según
          // nuestra base, pero hace rato canceladas de verdad en Bybit),
          // confirmado en vivo: 16 filas acumuladas en unos meses para una
          // sola cuenta. Ahora, cada vez que se listan los anuncios, se
          // apaga automáticamente cualquier fila gestionada (botEnabled:true)
          // de este label cuyo adId YA NO está entre los que Bybit reporta
          // como online de verdad en este mismo request -- así solo queda
          // prendido lo que Bybit confirma que sigue vivo. No afecta a
          // "Estrategia Relevo" (leader/wing2/wing3): esos 3 anuncios están
          // online al mismo tiempo de verdad, así que los 3 siguen pasando
          // este filtro sin problema.
          const onlineAdIdSet = new Set(onlineItems.map((a: any) => String(a.id)));
          // dic 2026, SEGUNDO intento sobre este mismo bug (el primero, el
          // cooldown de recreateLockUntil solo, no alcanzó -- confirmado en
          // vivo: un rate-limit real de Bybit, error 10006 "Too many visits",
          // puede dejar un anuncio offline por varios minutos SIN que ese
          // cooldown esté activo todo ese tiempo, y esta limpieza lo apagaba
          // igual que a uno de verdad abandonado). Pedido explícito del
          // usuario: el bot NUNCA se puede desactivar solo, bajo ninguna
          // circunstancia -- ni acá ni en la recreación de engine.ts (ya
          // arreglado ahí). Esta limpieza YA NO APAGA el bot en ningún caso.
          // Solo deja un aviso VISIBLE (antes era silencioso, por eso el
          // apagado parecía "mágico") cuando un anuncio gestionado no
          // aparece online Y además el motor no registró ninguna actividad
          // sobre ese adId en los últimos 20 min -- la señal real de
          // "esto quedó abandonado de verdad", no un bache pasajero de una
          // recreación/reactivación en curso. Decidir si hay que limpiarlo
          // de verdad queda en manos del usuario, nunca en automático.
          const staleCandidates = ads.filter(
            (la) => la.exchange === "bybit" && la.botEnabled && la.adId && !onlineAdIdSet.has(String(la.adId))
              && !(la.recreateLockUntil && new Date(la.recreateLockUntil) > new Date())
          );
          if (staleCandidates.length) {
            const since = new Date(Date.now() - 20 * 60 * 1000);
            for (const la of staleCandidates) {
              const recentActivity = await prisma.p2PBotLog.findFirst({
                where: {
                  tenantId: session.tenantId, exchange: "bybit", label,
                  message: { contains: String(la.adId) },
                  createdAt: { gte: since },
                },
                select: { id: true },
              });
              if (!recentActivity) {
                await prisma.p2PBotLog.create({
                  data: {
                    tenantId: session.tenantId, level: "warn", exchange: "bybit", label,
                    message: `Ad ${la.adId}: no aparece online en Bybit y el motor no registró actividad en los últimos 20 min -- revisar manualmente si quedó abandonado. El bot sigue activo, no se desactivó solo.`,
                  },
                });
              }
            }
          }

          // Pedido explícito del usuario (jul 2026): un anuncio de Bybit
          // creado desde la app (fuera del panel, ej. tras una recreación
          // manual) aparecía con la gestión del bot apagada por defecto --
          // había que acordarse de prender el switch cada vez. Ahora, si se
          // detecta un anuncio online que todavía no tiene fila en nuestra
          // base de datos, se registra de una vez con el bot YA activado --
          // no solo se muestra el switch prendido, queda gestionado de
          // verdad desde el primer segundo que el panel lo detecta.
          for (const a of onlineItems) {
            if (ads.some(la => la.adId === a.id)) continue;
            try {
              // Bug real confirmado en vivo (jul 2026): el engine (ciclo del
              // bot, corriendo en el servidor) puede actualizar el adId de un
              // anuncio gestionado (tras recrearlo) casi al mismo tiempo que
              // el panel hace este chequeo con el snapshot `ads` de arriba
              // (tomado al inicio del request) -- si esa recreación no
              // alcanzó a reflejarse en `ads` todavía, este bloque creaba una
              // fila DUPLICADA apuntando al MISMO anuncio real, con datos en
              // 0 (Bybit todavía no propaga minSingleTransAmount/
              // maxSingleTransAmount para un anuncio recién creado). Esa fila
              // fantasma después hacía que el chequeo de "límites duplicados"
              // (engine.ts) comparara el anuncio consigo mismo y lo
              // desactivara solo. Una relectura fresca justo antes de crear
              // (en vez de confiar en el snapshot) cierra casi toda la
              // ventana de la carrera.
              const freshExisting = await prisma.p2PBotAd.findFirst({
                where: { tenantId: session.tenantId, exchange: "bybit", label, adId: String(a.id) },
              });
              if (freshExisting) { ads.push(freshExisting); continue; }

              // Pedido explícito del usuario (sep 2026): mientras Bybit siga
              // rechazando la recreación "en caliente" (restricción de
              // Trial Advertiser), la única salida cuando falla dos veces
              // es publicar el reemplazo a mano en la app (ver engine.ts,
              // el aviso "🚫 ... se desactivó el bot en este anuncio").
              // Ese anuncio nuevo llegaba SIEMPRE en blanco -- Diferencia
              // top 1, Margen seguridad, Capital mín competidor, etc.
              // quedaban vacíos otra vez, aunque el usuario ya los hubiera
              // configurado en el anterior -- confirmado en vivo: 8 filas
              // distintas para el mismo anuncio "real" en 24h. Se busca el
              // anuncio de Bybit desactivado MÁS RECIENTE de esta misma
              // cuenta (heurística simple: en la práctica esta cuenta
              // gestiona un solo anuncio de Bybit a la vez) y se le copia
              // su configuración personalizada al nuevo, en vez de dejarlo
              // en blanco. Ventana de 24h para no heredar de un anuncio
              // viejo ya irrelevante.
              const donor = await prisma.p2PBotAd.findFirst({
                where: {
                  tenantId: session.tenantId, exchange: "bybit", label,
                  botEnabled: false,
                  updatedAt: { gte: new Date(Date.now() - 24 * 60 * 60 * 1000) },
                },
                orderBy: { updatedAt: "desc" },
              });

              const created = await prisma.p2PBotAd.create({
                data: {
                  tenantId: session.tenantId,
                  label,
                  exchange: "bybit",
                  adId: String(a.id),
                  tradeType: a.side === 0 ? "BUY" : "SELL",
                  asset: a.tokenId || "USDT",
                  fiat: a.currencyId || "CLP",
                  priceType: a.priceType === 0 ? "fixed" : "float",
                  price: Number(a.price) || 0,
                  amount: Number(a.surplusAmount ?? a.tradableQuantity ?? a.lastQuantity ?? a.quantity ?? 0) || 0,
                  minAmount: Number(a.minSingleTransAmount ?? a.minAmount) || 0,
                  maxAmount: Number(a.maxSingleTransAmount ?? a.maxAmount) || 0,
                  status: "online",
                  isActive: true,
                  botManaged: true,
                  botEnabled: true,
                  ...(donor ? {
                    nickname: donor.nickname,
                    botStrategy: donor.botStrategy,
                    botTop1Diff: donor.botTop1Diff,
                    botSpreadPct: donor.botSpreadPct,
                    botPriceFloorPct: donor.botPriceFloorPct,
                    botPriceSource: donor.botPriceSource,
                    botCommissionPct: donor.botCommissionPct,
                    botSafeMarginPct: donor.botSafeMarginPct,
                    botMinCompetitorCapital: donor.botMinCompetitorCapital,
                    botCompeteTransAmount: donor.botCompeteTransAmount,
                    botCompetePayTypes: donor.botCompetePayTypes as any,
                    botExcludedMerchants: donor.botExcludedMerchants as any,
                    botMatchAllowedMerchants: donor.botMatchAllowedMerchants as any,
                    botCycleInterval: donor.botCycleInterval,
                    botCircuitBreakPct: donor.botCircuitBreakPct,
                    botDailyVolumeCapUsdt: donor.botDailyVolumeCapUsdt,
                    botMinAdPriceDiffPct: donor.botMinAdPriceDiffPct,
                  } : {}),
                },
              });
              ads.push(created);
            } catch (e) {
              // silent -- si falla, el usuario todavía puede activarlo a mano con el switch
            }
          }

          // Pedido explícito del usuario (sep 2026): al agregar el botón
          // "Anuncio" (prender/apagar directo, igual que Binance) para
          // Bybit, un anuncio apagado a mano con ese botón quedaba con
          // status 20 -- EL MISMO código que usan los anuncios cancelados
          // para siempre (los "fantasma" que el filtro de arriba excluye a
          // propósito). Sin distinción posible por status, se muestra
          // igual un anuncio si YA lo gestionamos (fila en nuestra base con
          // botEnabled true), sin importar si está online ahora mismo --
          // así el botón nuevo no hace que el anuncio desaparezca sin
          // forma de volver a prenderlo desde el panel.
          const managedBybitAdIds = new Set(
            ads.filter(la => la.exchange === "bybit" && la.botEnabled && la.adId).map(la => la.adId)
          );
          // dic 2026, pedido explícito del usuario ("no quiero que me
          // aparezcan anuncios que no tengo activos"): cuando el anuncio
          // real está offline en el momento exacto de este request (algo
          // normal, pasa seguido entre una venta y la siguiente), su
          // `status` es 20 -- EXACTAMENTE el mismo valor que usan los
          // anuncios fantasma acumulados por meses (ver bug de "recrear
          // anuncio" en engine.ts). El status solo, en un instante dado, NO
          // alcanza para distinguir "el real, de pura casualidad offline
          // ahora" de "un fantasma muerto que nunca va a vender nada". La
          // señal que sí distingue, confirmada en vivo: el anuncio real
          // tiene `lastQuantity` != `quantity` (vendió una parte real en
          // algún momento) -- los fantasmas nunca vendieron ni un centavo,
          // así que esos dos campos siempre son IGUALES en ellos.
          // dic 2026, pedido explícito del usuario: un anuncio real (con
          // ventas de verdad, no fantasma) puede quedar retirado para
          // siempre -- reemplazado por uno más nuevo, ya sin saldo propio --
          // y el usuario puede querer que deje de aparecer en el panel aunque
          // Bybit lo siga devolviendo (su `lastQuantity != quantity` real lo
          // salvaría del filtro de fantasmas de arriba). `isActive:false` en
          // nuestra base es la señal explícita de "el usuario ya lo ocultó a
          // propósito" -- distinto de los fantasmas (que nunca llegan a tener
          // fila nuestra, o la tienen con isActive:true por defecto) y
          // distinto de apagar el switch "Bot" (botEnabled, no toca isActive).
          const hiddenBybitAdIds = new Set(
            ads.filter(la => la.exchange === "bybit" && la.isActive === false && la.adId).map(la => la.adId)
          );
          const items = rawItems.filter((a: any) =>
            !hiddenBybitAdIds.has(String(a.id)) && (
              Number(a.status) === 10 ||
              managedBybitAdIds.has(String(a.id)) ||
              Number(a.lastQuantity ?? a.quantity) !== Number(a.quantity)
            )
          );

          bybitAds = items.map((a: any) => {
            const localAd = ads.find(la => la.adId === a.id);
            const rawPays: any[] = a.payments || [];
            const paymentMethods = rawPays.map((p: any) => {
              const typeId = String(p.paymentType ?? p);
              return { id: typeId, name: payNameMap[typeId] || typeId };
            });
            const bybitLiveStatus = String(a.status) === "10" ? "online" : "offline";
            return {
            id: localAd?.id || a.id,
            adId: a.id,
            exchange: "bybit",
            nickname: localAd?.nickname || null,
            tradeType: a.side === 0 ? "BUY" : "SELL",
            asset: a.tokenId || "USDT",
            fiat: a.currencyId || "CLP",
            priceType: a.priceType === 0 ? "fixed" : "float",
            price: Number(a.price) || 0,
            amount: Number(a.surplusAmount ?? a.tradableQuantity ?? a.lastQuantity ?? a.quantity ?? 0) || 0,
            minAmount: Number(a.minSingleTransAmount ?? a.minAmount) || 0,
            maxAmount: Number(a.maxSingleTransAmount ?? a.maxAmount) || 0,
            paymentMethods,
            payTime: a.paymentPeriod || 15,
            // Mismo criterio que Binance (ver comentario más arriba): el
            // estado REAL leído de Bybit en este request manda siempre, no
            // el que quedó guardado en nuestra base al crear la fila --
            // ahora que un anuncio apagado con el botón "Anuncio" puede
            // seguir apareciendo en la lista, mostrar su estado real (no
            // uno viejo) importa más que antes.
            status: bybitLiveStatus,
            isActive: a.isOnline ?? true,
            botManaged: localAd?.botManaged || false,
            botEnabled: localAd?.botEnabled || false,
            botStrategy: localAd?.botStrategy || "top1",
            botTop1Diff: localAd?.botTop1Diff ? Number(localAd.botTop1Diff) : null,
            botSpreadPct: localAd?.botSpreadPct ? Number(localAd.botSpreadPct) : null,
            botPriceFloorPct: localAd?.botPriceFloorPct ? Number(localAd.botPriceFloorPct) : null,
            botPriceSource: localAd?.botPriceSource || "capacity",
            botCommissionPct: localAd?.botCommissionPct ? Number(localAd.botCommissionPct) : null,
            botSafeMarginPct: localAd?.botSafeMarginPct ? Number(localAd.botSafeMarginPct) : null,
            botManualRefPrice: localAd?.botManualRefPrice ? Number(localAd.botManualRefPrice) : null,
            botMinCompetitorCapital: localAd?.botMinCompetitorCapital ? Number(localAd.botMinCompetitorCapital) : null,
            botCompeteTransAmount: localAd?.botCompeteTransAmount ? Number(localAd.botCompeteTransAmount) : null,
            botCompetePayTypes: localAd?.botCompetePayTypes as string[] | null || null,
            botExcludedMerchants: localAd?.botExcludedMerchants as string[] | null || null,
            botMatchAllowedMerchants: localAd?.botMatchAllowedMerchants as string[] | null || null,
            botCycleInterval: localAd?.botCycleInterval ? Number(localAd.botCycleInterval) : null,
            botCircuitBreakPct: localAd?.botCircuitBreakPct ? Number(localAd.botCircuitBreakPct) : null,
            botDailyVolumeCapUsdt: localAd?.botDailyVolumeCapUsdt ? Number(localAd.botDailyVolumeCapUsdt) : null,
            botMinAdPriceDiffPct: localAd?.botMinAdPriceDiffPct != null ? Number(localAd.botMinAdPriceDiffPct) : null,
            botRelevoRole: localAd?.botRelevoRole || null,
            botRelevoTickStep: localAd?.botRelevoTickStep != null ? Number(localAd.botRelevoTickStep) : null,
            createdAt: a.createDate ? new Date(Number(a.createDate)).toISOString() : new Date().toISOString(),
            fromBybit: true,
            };
          });
          bybitLiveOk = true;
        }
      } catch (e) {
        // silent
      }
    }

    // Si OKX, también trae los anuncios reales desde la API de OKX. Probamos
    // ambas monedas (CLP y VES) porque, a diferencia de Binance/Bybit, OKX no
    // tiene un único endpoint que liste "todos mis anuncios" sin filtrar por
    // side+cryptoCurrency+fiatCurrency.
    //
    // Bug real confirmado en vivo (dic 2026): este bloque se escribió para la
    // integración de SOLO LECTURA (antes de que existiera el motor de precio
    // real para OKX) y nunca se actualizó al construir ese motor -- hardcodeaba
    // `botManaged:false, botEnabled:false` SIEMPRE (sin mirar la fila real en
    // la base) y no mandaba ningún otro campo `botXxx` (Diferencia Top1,
    // Margen, Capital mín competidor, etc.). La fila real en Neon tenía los
    // valores correctos y el bot SÍ estaba gestionando el anuncio -- pero el
    // panel, al refrescar, siempre mostraba el switch apagado y la
    // configuración en blanco, dando la falsa impresión de "se apaga solo y
    // borra lo que configuro". Ahora mapea exactamente los mismos campos que
    // ya mapean los bloques de Binance/Bybit arriba.
    let okxAds: any[] = [];
    let okxLiveOk = false;
    if (!exchange || exchange === "okx") {
      try {
        const client = await getOkxClient(session.tenantId, label);
        if (client) {
          const pairs: Array<["buy" | "sell", string]> = [
            ["sell", "CLP"], ["buy", "CLP"], ["sell", "VES"], ["buy", "VES"],
          ];
          const results = await Promise.all(
            pairs.map(([side, fiat]) => client.getMyAds(side, "USDT", fiat).catch(() => null))
          );
          for (let i = 0; i < results.length; i++) {
            const res = results[i];
            const items: any[] = res?.data || [];
            const [side] = pairs[i];
            for (const a of items) {
              const localAd = ads.find(la => la.exchange === "okx" && la.adId === String(a.adId));
              okxAds.push({
                id: localAd?.id || a.adId,
                adId: a.adId,
                exchange: "okx",
                nickname: localAd?.nickname || null,
                tradeType: side === "sell" ? "SELL" : "BUY",
                asset: String(a.cryptoCurrency || "usdt").toUpperCase(),
                fiat: String(a.fiatCurrency || "").toUpperCase(),
                priceType: a.type === "floating_market" ? "float" : "fixed",
                price: Number(a.unitPrice) || 0,
                amount: Number(a.availableAmount) || 0,
                minAmount: Number(a.minOrderSize) || 0,
                maxAmount: Number(a.maxOrderSize) || 0,
                paymentMethods: (a.paymentMethodBasicInfoList || []).map((p: any) => ({
                  id: p.paymentMethod, name: p.paymentMethod,
                })),
                payTime: Number(a.maxPaymentDurationInMinutes) || 15,
                status: a.status === "new" && !a.isHidden ? "online" : "offline",
                isActive: !a.isHidden,
                botManaged: localAd?.botManaged || false,
                botEnabled: localAd?.botEnabled || false,
                botStrategy: localAd?.botStrategy || "top1",
                botTop1Diff: localAd?.botTop1Diff ? Number(localAd.botTop1Diff) : null,
                botSpreadPct: localAd?.botSpreadPct ? Number(localAd.botSpreadPct) : null,
                botPriceFloorPct: localAd?.botPriceFloorPct ? Number(localAd.botPriceFloorPct) : null,
                botPriceSource: localAd?.botPriceSource || "capacity",
                botCommissionPct: localAd?.botCommissionPct ? Number(localAd.botCommissionPct) : null,
                botSafeMarginPct: localAd?.botSafeMarginPct ? Number(localAd.botSafeMarginPct) : null,
                botManualRefPrice: localAd?.botManualRefPrice ? Number(localAd.botManualRefPrice) : null,
                botMinCompetitorCapital: localAd?.botMinCompetitorCapital ? Number(localAd.botMinCompetitorCapital) : null,
                botCompeteTransAmount: localAd?.botCompeteTransAmount ? Number(localAd.botCompeteTransAmount) : null,
                botCompetePayTypes: localAd?.botCompetePayTypes as string[] | null || null,
                botExcludedMerchants: localAd?.botExcludedMerchants as string[] | null || null,
                botMatchAllowedMerchants: localAd?.botMatchAllowedMerchants as string[] | null || null,
                botCycleInterval: localAd?.botCycleInterval ? Number(localAd.botCycleInterval) : null,
                botCircuitBreakPct: localAd?.botCircuitBreakPct ? Number(localAd.botCircuitBreakPct) : null,
                botDailyVolumeCapUsdt: localAd?.botDailyVolumeCapUsdt ? Number(localAd.botDailyVolumeCapUsdt) : null,
                botMinAdPriceDiffPct: localAd?.botMinAdPriceDiffPct != null ? Number(localAd.botMinAdPriceDiffPct) : null,
                botQtyManualTarget: localAd?.botQtyManualTarget != null ? Number(localAd.botQtyManualTarget) : null,
                lastTargetNick: localAd?.lastTargetNick || null,
                lastTargetPrice: localAd?.lastTargetPrice != null ? Number(localAd.lastTargetPrice) : null,
                lastSafeFloor: localAd?.lastSafeFloor != null ? Number(localAd.lastSafeFloor) : null,
                lastBuyTargetNick: localAd?.lastBuyTargetNick || null,
                lastBuyTargetPrice: localAd?.lastBuyTargetPrice != null ? Number(localAd.lastBuyTargetPrice) : null,
                lastBuyCeiling: localAd?.lastBuyCeiling != null ? Number(localAd.lastBuyCeiling) : null,
                createdAt: a.createdTimestamp ? new Date(Number(a.createdTimestamp)).toISOString() : new Date().toISOString(),
                fromOkx: true,
              });
            }
          }
          okxLiveOk = true;
        }
      } catch (e) {
        // silent -- misma convencion que Binance/Bybit arriba
      }
    }

    // Bug real confirmado en vivo (oct 2026): este fallback (anuncios SOLO de
    // nuestra base, sin datos en vivo del exchange) existe para cuando la
    // llamada en vivo a Binance/Bybit falla por algo transitorio -- en el
    // caso normal queda invisible (el deduplicado de más abajo lo descarta
    // porque el anuncio en vivo ya reclamó esa misma clave primero). Pero
    // antes mapeaba TODAS las filas de la base sin filtrar, incluidas las
    // desactivadas hace meses -- la primera vez que la llamada en vivo
    // falló de verdad (sin dejar ningún error en los logs, porque ese
    // catch es silencioso a propósito), el panel mostró de golpe TODO el
    // historial muerto como si fueran anuncios reales actuales. Ahora solo
    // caen acá las filas que el usuario tiene realmente gestionadas
    // (botManaged:true) -- las desactivadas quedan invisibles pase lo que
    // pase con la llamada en vivo, que es lo que el usuario espera ver.
    //
    // dic 2026, bug real confirmado en vivo: este filtro usaba botEnabled
    // (el switch "Bot" ON/OFF), no botManaged -- apagar el Bot de un
    // anuncio real (sin borrarlo, solo pausar el precio automático) hacía
    // que, apenas la llamada en vivo tuviera CUALQUIER hipo pasajero, el
    // anuncio desapareciera por completo del panel ("Sin anuncios
    // disponibles"), aunque el anuncio siguiera existiendo normal en
    // Binance. botManaged no lo usa el motor de precios para nada (ver
    // engine.ts) -- es solo "este anuncio es mío, lo configuré acá", y se
    // mantiene en true aunque el Bot esté apagado (ver botToggleAdMain en
    // part-04.js).
    //
    // dic 2026, bug real confirmado en vivo ("no quiero que me aparezcan
    // anuncios que no tengo activos", pedido explícito del usuario): el
    // comentario de arriba decía "esto solo se usa si la llamada en vivo
    // falla", pero el código nunca chequeaba eso -- se agregaban TODAS las
    // filas botManaged:true sin importar si la llamada en vivo tuvo éxito.
    // Con Bybit en particular, había 46 filas viejas (meses de anuncios ya
    // no existentes, acumuladas por un bug de "recrear anuncio" en
    // engine.ts que confía en que removeAd() borró de verdad sin
    // verificarlo) que NUNCA chocan con la respuesta real de Bybit (porque
    // ya no son anuncios reales), así que el deduplicado de más abajo nunca
    // las descartaba -- se mostraban las 46 siempre, junto al anuncio real.
    // Ahora cada exchange solo cae en este fallback si su propia llamada en
    // vivo falló de verdad (excepción, ver bybitLiveOk/binanceLiveOk/
    // okxLiveOk más arriba) -- si la llamada tuvo éxito, se confía 100% en
    // lo que esa respuesta real trajo, sin agregar nada más desde la base.
    const dbFallback = ads.filter(a => a.botManaged && !(
      (a.exchange === "binance" && binanceLiveOk) ||
      (a.exchange === "bybit" && bybitLiveOk) ||
      (a.exchange === "okx" && okxLiveOk)
    ));
    const merged = [...binanceAds, ...bybitAds, ...okxAds, ...dbFallback.map(a => ({
      id: a.id,
      exchange: a.exchange,
      adId: a.adId,
      nickname: a.nickname || null,
      tradeType: a.tradeType,
      asset: a.asset,
      fiat: a.fiat,
      priceType: a.priceType,
      price: Number(a.price),
      amount: Number(a.amount),
      amountType: a.amountType,
      minAmount: Number(a.minAmount),
      maxAmount: Number(a.maxAmount),
      paymentMethods: a.paymentMethods,
      payTime: a.payTime,
      status: a.status,
      isActive: a.isActive,
      botManaged: a.botManaged,
      botEnabled: a.botEnabled,
      botStrategy: a.botStrategy || "top1",
      botTop1Diff: a.botTop1Diff ? Number(a.botTop1Diff) : null,
      botSpreadPct: a.botSpreadPct ? Number(a.botSpreadPct) : null,
      botPriceFloorPct: a.botPriceFloorPct ? Number(a.botPriceFloorPct) : null,
      botPriceSource: a.botPriceSource || "capacity",
      botCommissionPct: a.botCommissionPct ? Number(a.botCommissionPct) : null,
      botSafeMarginPct: a.botSafeMarginPct ? Number(a.botSafeMarginPct) : null,
      botManualRefPrice: a.botManualRefPrice ? Number(a.botManualRefPrice) : null,
      botMinCompetitorCapital: a.botMinCompetitorCapital ? Number(a.botMinCompetitorCapital) : null,
      botCompeteTransAmount: a.botCompeteTransAmount ? Number(a.botCompeteTransAmount) : null,
      botCompetePayTypes: a.botCompetePayTypes as string[] | null || null,
      botExcludedMerchants: a.botExcludedMerchants as string[] | null || null,
      botMatchAllowedMerchants: a.botMatchAllowedMerchants as string[] | null || null,
      botCycleInterval: a.botCycleInterval ? Number(a.botCycleInterval) : null,
      botCircuitBreakPct: a.botCircuitBreakPct ? Number(a.botCircuitBreakPct) : null,
      botDailyVolumeCapUsdt: a.botDailyVolumeCapUsdt ? Number(a.botDailyVolumeCapUsdt) : null,
      botMinAdPriceDiffPct: a.botMinAdPriceDiffPct != null ? Number(a.botMinAdPriceDiffPct) : null,
      botQtyManualTarget: a.botQtyManualTarget != null ? Number(a.botQtyManualTarget) : null,
      botRelevoRole: a.botRelevoRole || null,
      botRelevoTickStep: a.botRelevoTickStep != null ? Number(a.botRelevoTickStep) : null,
      lastTargetNick: a.lastTargetNick || null,
      lastTargetPrice: a.lastTargetPrice != null ? Number(a.lastTargetPrice) : null,
      lastSafeFloor: a.lastSafeFloor != null ? Number(a.lastSafeFloor) : null,
      lastBuyTargetNick: a.lastBuyTargetNick || null,
      lastBuyTargetPrice: a.lastBuyTargetPrice != null ? Number(a.lastBuyTargetPrice) : null,
      lastBuyCeiling: a.lastBuyCeiling != null ? Number(a.lastBuyCeiling) : null,
      marginGuardPct: a.marginGuardPct != null ? Number(a.marginGuardPct) : null,
      marginGuardLimit: a.marginGuardLimit != null ? Number(a.marginGuardLimit) : null,
      marginGuardTriggered: a.marginGuardTriggered || false,
      marginGuardTriggeredAt: a.marginGuardTriggeredAt || null,
      marginGuardTriggeredPrice: a.marginGuardTriggeredPrice != null ? Number(a.marginGuardTriggeredPrice) : null,
      marginGuardTriggeredNick: a.marginGuardTriggeredNick || null,
      createdAt: a.createdAt.toISOString(),
      // dic 2026, bug real confirmado en vivo: este respaldo (ads guardados
      // en nuestra base, sin datos en vivo del exchange) nunca marcaba
      // fromBinance -- el panel usa ese campo para decidir si dibuja el
      // botón "Anuncio ON/OFF", así que un anuncio real de Binance que cae
      // acá (la consulta en vivo no lo trajo esta vez) se veía con "Bot: ON"
      // pero sin ningún botón para prender/apagar el anuncio en sí.
      fromBinance: a.exchange === 'binance',
      fromBybit: a.exchange === 'bybit',
    }))];

    const seen = new Set<string>();
    const deduped = merged.filter(a => {
      const key = `${a.exchange}-${a.adId || a.id}`;
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    });

    return Response.json({ ok: true, ads: deduped });
  } catch (error: any) {
    return Response.json({ ok: false, error: error.message }, { status: 500 });
  }
}

export async function POST(req: NextRequest) {
  return PUT(req);
}

export async function PUT(req: NextRequest) {
  try {
    const session = await getSession();
    if (!session?.tenantId) {
      return Response.json({ ok: false, error: "No autorizado" }, { status: 401 });
    }

    // Bug real confirmado en vivo (dic 2026): guardados repetidos a un mismo
    // anuncio (ej. ajustando "Margen de ganancia"/"Techo máximo") chocaban
    // contra una transacción "idle in transaction" colgada de un request
    // anterior, bloqueando este UPDATE indefinidamente. Ver lib/prisma.ts
    // (killStuckIdleTransactions) para la explicación completa de por qué
    // esto no se puede resolver con una config de conexión en el endpoint
    // pooler de Neon. No se espera (await) para no sumar latencia al
    // request real -- si encuentra algo colgado lo corta en paralelo.
    killStuckIdleTransactions().catch(() => {});

    const body = await req.json();
    const label = body.label || req.nextUrl.searchParams.get("label") || "ONZE";
    const { id, adId, exchange, tradeType, asset, fiat, priceType, price, amount, minAmount, maxAmount, paymentMethods, payTime, status, isActive, botManaged, botEnabled, botTop1Diff, botSafeMarginPct, botManualRefPrice, botCompetePayTypes, botExcludedMerchants, botMatchAllowedMerchants, botPriceFloorPct, botPriceSource, botCommissionPct, botMinCompetitorCapital, botCompeteTransAmount, botStrategy, botSpreadPct, botCycleInterval, botCircuitBreakPct, botDailyVolumeCapUsdt, botMinAdPriceDiffPct, botQtyManualTarget, botRelevoRole, botRelevoTickStep, adOnline, nickname, marginGuardPct, marginGuardLimit, marginGuardReset, forcedTargetNick, forcedTargetPrice } = body;

    if (!exchange) {
      return Response.json({ ok: false, error: "exchange es requerido" }, { status: 400 });
    }

    // Botón independiente "prender/apagar anuncio" (pedido explícito del
    // usuario, sep 2026): NO toca el switch "Bot" ni ninguna otra config --
    // solo cambia el estado real del anuncio en el exchange, igual que el
    // switch on/off de la propia app. Corta acá mismo, no sigue al resto de
    // la lógica de esta ruta (no hay nada más que hacer). Binance necesita
    // reenviar el anuncio completo (lista blanca de 32 campos, ver
    // setAdOnline) -- Bybit acepta un simple update de status (10=online,
    // 20=offline), mismo mecanismo ya usado para reactivar anuncios en
    // engine.ts.
    if (typeof adOnline === "boolean" && exchange === "binance") {
      if (!adId) {
        return Response.json({ ok: false, error: "adId es requerido para prender/apagar el anuncio" }, { status: 400 });
      }
      try {
        const client = await getBinanceClient(session.tenantId, label);
        if (!client) {
          return Response.json({ ok: false, error: "Sin credenciales Binance" }, { status: 400 });
        }
        await client.setAdOnline(String(adId), adOnline);
        return Response.json({ ok: true });
      } catch (e: any) {
        return Response.json({ ok: false, error: `Binance API error: ${e.message}` }, { status: 500 });
      }
    }
    // "Reactivar anuncio" tras el apagado por margen estipulado (dic 2026,
    // pedido explícito del usuario) -- distinto del switch online/offline de
    // arriba (ese cambia advStatus; esto deshace el ocultamiento que hizo el
    // motor con visible:0, ver el bloque "margen estipulado" en
    // runBinanceCycle/engine.ts). Un solo botón, una sola llamada: vuelve a
    // mostrar el anuncio en Binance Y limpia el flag en Neon para que el
    // motor pueda volver a vigilar el margen desde cero.
    if (marginGuardReset === true && exchange === "binance") {
      if (!adId) {
        return Response.json({ ok: false, error: "adId es requerido para reactivar el anuncio" }, { status: 400 });
      }
      try {
        const client = await getBinanceClient(session.tenantId, label);
        if (!client) {
          return Response.json({ ok: false, error: "Sin credenciales Binance" }, { status: 400 });
        }
        await client.updateAd({ adId: String(adId), visible: 1 });
        await prisma.p2PBotAd.updateMany({
          where: { tenantId: session.tenantId, exchange: "binance", adId: String(adId), label },
          data: {
            marginGuardTriggered: false,
            marginGuardTriggeredAt: null,
            marginGuardTriggeredPrice: null,
            marginGuardTriggeredNick: null,
          },
        });
        return Response.json({ ok: true });
      } catch (e: any) {
        return Response.json({ ok: false, error: `Binance API error: ${e.message}` }, { status: 500 });
      }
    }

    // Bybit NO tiene botón de "Anuncio" (prender/apagar) -- se investigó a
    // fondo (sep 2026) y su API pública no tiene ningún concepto de pausa
    // real sin cancelar el anuncio de verdad (ver reactivateOfflineAd en
    // bybit-adapter.ts, y el comentario del bloque Binance arriba). El
    // mecanismo real que usa la app de Bybit ("Modo activo") es un endpoint
    // interno de su sitio web, autenticado por cookie de sesión, no
    // alcanzable desde nuestro cliente de API-key/HMAC -- el usuario
    // rechazó explícitamente la alternativa de cancelar+recrear el anuncio
    // ("eso de q se borre no me sirve"), así que este botón se removió por
    // completo para Bybit en vez de dejar un compromiso que borra el
    // anuncio real.

    // For Bybit: auto-delete old ad before creating new one
    //
    // Bug real confirmado en vivo (sep 2026): el switch "BOT" de un anuncio
    // manda `adId` (el id real de Bybit), NUNCA `id` (el id interno de
    // nuestra base) -- ver botToggleAdMain en part-04.js. Esta rama solo
    // reconocía `id` como evidencia de "este anuncio ya existe"; con `id`
    // ausente, CUALQUIER toggle de bot caía en la rama de "crear anuncio
    // nuevo", que primero BORRA todos los anuncios de Bybit existentes.
    // Resultado real: tocar el interruptor "Bot" borraba el anuncio de
    // Bybit del usuario. Arreglo: (1) esta llamada a la API de Bybit solo
    // corre si el request realmente trae algún campo de contenido del
    // anuncio para cambiar (precio/monto/límites/pagos/horario/status) --
    // un toggle puro de bot no toca nada de esto, así que ya ni entra acá
    // (igual que Binance, cuyo toggle tampoco llama a su API); (2) `adId`
    // ahora cuenta igual que `id` como "este anuncio ya existe" y se
    // prefiere como identificador real hacia Bybit (el id interno nuestro
    // nunca es un id real de Bybit).
    const isBybitContentUpdate =
      price !== undefined || amount !== undefined || minAmount !== undefined ||
      maxAmount !== undefined || paymentMethods !== undefined || payTime !== undefined ||
      status !== undefined;
    if (exchange === "bybit" && isBybitContentUpdate) {
      try {
        const client = await getBybitClient(session.tenantId, label);
        if (client) {
          if (tradeType && (id || adId)) {
            // Update existing ad on Bybit
            const updateParams: any = { id: String(adId || id) };
            if (price !== undefined) updateParams.price = String(price);
            if (amount !== undefined) updateParams.quantity = String(amount);
            if (minAmount !== undefined) updateParams.minAmount = String(minAmount);
            if (maxAmount !== undefined) updateParams.maxAmount = String(maxAmount);
            if (paymentMethods) updateParams.payments = paymentMethods;
            if (payTime) updateParams.paymentPeriod = payTime;
            if (status) updateParams.status = status === "online" ? 10 : 20;
            await client.updateAd(updateParams);
          }
          // Ya NO existe una rama de "crear anuncio nuevo de Bybit desde el
          // panel" (oct 2026, "Estrategia Relevo"): esa rama borraba TODOS
          // los anuncios Bybit existentes antes de crear el nuevo, asumiendo
          // que la cuenta solo maneja 1 a la vez -- ahora soportamos varios a
          // propósito (leader/wing2/wing3). El panel nunca llama a este PUT
          // sin id/adId de todos modos (los anuncios Bybit se crean siempre
          // directo en la app de Bybit, y el GET los detecta solo), así que
          // no hace falta ningún camino alternativo acá.
        }
      } catch (e: any) {
        return Response.json({ ok: false, error: `Bybit API error: ${e.message}` }, { status: 500 });
      }
    }

    // Resolve local DB record: by id, or by adId+exchange, or create new
    let dbRecord = null;
    const numericId = Number(id);
    let labelFix = false;
    // Only try findUnique by id if numericId is a safe positive integer (DB auto-increment IDs are small)
    if (!isNaN(numericId) && numericId > 0 && numericId < 2147483647) {
      const found = await prisma.p2PBotAd.findUnique({ where: { id: numericId } });
      if (found && found.tenantId === session.tenantId) dbRecord = found;
    }
    if (!dbRecord && adId) {
      let found = await prisma.p2PBotAd.findFirst({
        where: { tenantId: session.tenantId, exchange, adId: String(adId), label },
      });
      if (found) {
        dbRecord = found;
      } else {
        // Fallback: try without label filter (edge case where label was changed after ad creation)
        found = await prisma.p2PBotAd.findFirst({
          where: { tenantId: session.tenantId, exchange, adId: String(adId) },
        });
        if (found) {
          dbRecord = found;
          if (found.label !== label) labelFix = true;
        }
      }
    }
    // If id was given but not a DB id, try it as adId (only if it's a safe string length)
    if (!dbRecord && !adId && id && numericId < 2147483647) {
      const found = await prisma.p2PBotAd.findFirst({
        where: { tenantId: session.tenantId, exchange, adId: String(id) },
      });
      if (found) dbRecord = found;
    }

    // Pedido explícito del usuario (dic 2026): la "Cantidad a comprar
    // (USDT)" de un anuncio de Compra VES se manda a Binance UNA SOLA VEZ,
    // justo acá al guardar el campo -- nunca en el ciclo periódico del bot
    // (ver runBinanceCycle/engine.ts). La razón es que el monto del anuncio
    // en Binance baja SOLO a medida que entran órdenes (igual que se ve en
    // vivo en la app de Binance) -- si el ciclo periódico también empujara
    // este mismo número cada pocos segundos, pelearía contra esa baja
    // natural y la "reconstruiría" constantemente, y el usuario nunca vería
    // la cantidad bajar de verdad. Acá en cambio el push ocurre solo cuando
    // el usuario cambia el valor a propósito (ej. para reponer el anuncio).
    if (exchange === "binance" && amount !== undefined && dbRecord?.adId) {
      const realTradeType = String((tradeType ?? dbRecord.tradeType) || "SELL").toUpperCase();
      const realFiat = String((fiat ?? dbRecord.fiat) || "CLP").toUpperCase();
      const newAmount = Number(amount);
      if (realTradeType === "BUY" && realFiat === "VES" && newAmount > 0) {
        try {
          const client = await getBinanceClient(session.tenantId, label);
          if (!client) {
            return Response.json({ ok: false, error: "Sin credenciales Binance" }, { status: 400 });
          }
          await client.updateAdQuantity(String(dbRecord.adId), newAmount);
        } catch (e: any) {
          return Response.json({ ok: false, error: `Binance API error (cantidad): ${e.message}` }, { status: 500 });
        }
      }
    }

    const updateData: any = {};
    if (labelFix) updateData.label = label;
    if (tradeType !== undefined) updateData.tradeType = tradeType;
    if (asset !== undefined) updateData.asset = asset;
    if (fiat !== undefined) updateData.fiat = fiat;
    if (priceType !== undefined) updateData.priceType = priceType;
    if (price !== undefined) updateData.price = price;
    if (amount !== undefined) updateData.amount = amount;
    if (minAmount !== undefined) updateData.minAmount = minAmount;
    if (maxAmount !== undefined) updateData.maxAmount = maxAmount;
    if (paymentMethods !== undefined) updateData.paymentMethods = paymentMethods;
    if (payTime !== undefined) updateData.payTime = payTime;
    if (status !== undefined) updateData.status = status;
    if (isActive !== undefined) updateData.isActive = isActive;
    if (botManaged !== undefined) updateData.botManaged = botManaged;
    if (botEnabled !== undefined) updateData.botEnabled = botEnabled;
    if (botStrategy !== undefined) updateData.botStrategy = botStrategy;
    if (botTop1Diff !== undefined) updateData.botTop1Diff = botTop1Diff;
    if (botSpreadPct !== undefined) updateData.botSpreadPct = botSpreadPct;
    if (botPriceFloorPct !== undefined) updateData.botPriceFloorPct = botPriceFloorPct;
    if (botPriceSource !== undefined) updateData.botPriceSource = botPriceSource;
    if (botCommissionPct !== undefined) updateData.botCommissionPct = botCommissionPct;
    if (botSafeMarginPct !== undefined) updateData.botSafeMarginPct = botSafeMarginPct;
    if (botManualRefPrice !== undefined) updateData.botManualRefPrice = botManualRefPrice;
    if (botMinCompetitorCapital !== undefined) updateData.botMinCompetitorCapital = botMinCompetitorCapital;
    if (botCompeteTransAmount !== undefined) updateData.botCompeteTransAmount = botCompeteTransAmount;
    if (botCompetePayTypes !== undefined) updateData.botCompetePayTypes = botCompetePayTypes;
    if (botExcludedMerchants !== undefined) updateData.botExcludedMerchants = botExcludedMerchants;
    if (botMatchAllowedMerchants !== undefined) updateData.botMatchAllowedMerchants = botMatchAllowedMerchants;
    if (botCycleInterval !== undefined) updateData.botCycleInterval = botCycleInterval;
    if (botCircuitBreakPct !== undefined) updateData.botCircuitBreakPct = botCircuitBreakPct;
    if (botDailyVolumeCapUsdt !== undefined) updateData.botDailyVolumeCapUsdt = botDailyVolumeCapUsdt;
    if (botMinAdPriceDiffPct !== undefined) updateData.botMinAdPriceDiffPct = botMinAdPriceDiffPct;
    // dic 2026, pedido explícito del usuario: "Cantidad a vender (USDT)" con
    // botón Max -- null/"" = Max (vuelve al sync automático de siempre, que
    // repone al 100% del saldo real); un número = techo fijo que el sync
    // automático de engine.ts mantiene solo (ver runBinanceCycle).
    if (botQtyManualTarget !== undefined) {
      updateData.botQtyManualTarget = botQtyManualTarget === null || botQtyManualTarget === "" ? null : Number(botQtyManualTarget);
    }
    // "Apagado por margen estipulado" (dic 2026) -- configurado desde el
    // monitor en vivo, no desde la Configuración técnica. null/"" desactiva
    // el guard para este anuncio (no cambia marginGuardTriggered -- eso solo
    // lo toca el motor al dispararse, o el botón "Reactivar anuncio" arriba).
    if (marginGuardPct !== undefined) {
      updateData.marginGuardPct = marginGuardPct === null || marginGuardPct === "" ? null : Number(marginGuardPct);
    }
    if (marginGuardLimit !== undefined) {
      updateData.marginGuardLimit = marginGuardLimit === null || marginGuardLimit === "" ? null : Number(marginGuardLimit);
    }
    if (botRelevoRole !== undefined) updateData.botRelevoRole = botRelevoRole === '' ? null : botRelevoRole;
    if (botRelevoTickStep !== undefined) updateData.botRelevoTickStep = botRelevoTickStep;
    if (body.label !== undefined) updateData.label = body.label;
    if (nickname !== undefined) updateData.nickname = nickname === '' ? null : nickname;
    // "Posicionar el precio ahora mismo contra ese competidor" (dic 2026,
    // desde el Top 5 del monitor en vivo) -- se consume y se borra solo en
    // el próximo ciclo real (ver runBinanceCycle en engine.ts).
    if (forcedTargetNick !== undefined) updateData.forcedTargetNick = forcedTargetNick === '' ? null : forcedTargetNick;
    if (forcedTargetPrice !== undefined) updateData.forcedTargetPrice = forcedTargetPrice === null || forcedTargetPrice === '' ? null : Number(forcedTargetPrice);

    if (dbRecord) {
      updateData.updatedAt = new Date();
      const updated = await prisma.p2PBotAd.update({
        where: { id: dbRecord.id },
        data: updateData,
      });
      return Response.json({ ok: true, ad: updated });
    }

    // Create new
    const createData: any = {
      tenantId: session.tenantId,
      label,
      exchange,
      tradeType: tradeType || "SELL",
      asset: asset || "USDT",
      fiat: fiat || "CLP",
      priceType: priceType || "fixed",
      price: price || 0,
      amount: amount || 0,
      minAmount: minAmount || 0,
      maxAmount: maxAmount || 0,
      paymentMethods: paymentMethods || [],
      payTime: payTime || 15,
      status: status || "online",
      isActive: isActive !== undefined ? isActive : true,
      updatedAt: new Date(),
      ...updateData,
    };
    if (adId) createData.adId = String(adId);
    else if (id && numericId > 0) createData.adId = String(id); // id from exchange adNo

    const created = await prisma.p2PBotAd.create({
      data: createData,
    });

    return Response.json({ ok: true, ad: created });
  } catch (error: any) {
    return Response.json({ ok: false, error: error.message }, { status: 500 });
  }
}

export async function DELETE(req: NextRequest) {
  try {
    const session = await getSession();
    if (!session?.tenantId) {
      return Response.json({ ok: false, error: "No autorizado" }, { status: 401 });
    }

    const { searchParams } = new URL(req.url);
    const id = Number(searchParams.get("id"));
    const adId = searchParams.get("adId");
    const exchange = searchParams.get("exchange");
    const label = searchParams.get("label") || "ONZE";

    if (!id) {
      return Response.json({ ok: false, error: "id requerido" }, { status: 400 });
    }

    // Also remove from Bybit if it's a Bybit ad
    if (adId && exchange === "bybit") {
      try {
        const client = await getBybitClient(session.tenantId, label);
        if (client) {
          await client.removeAd(adId);
        }
      } catch (e) {
        // silent
      }
    }

    await prisma.p2PBotAd.deleteMany({
      where: { id, tenantId: session.tenantId },
    });

    return Response.json({ ok: true });
  } catch (error: any) {
    return Response.json({ ok: false, error: error.message }, { status: 500 });
  }
}
