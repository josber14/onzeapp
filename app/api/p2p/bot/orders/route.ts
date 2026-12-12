import { NextRequest } from "next/server";
import { cookies } from "next/headers";
import { verifySessionToken } from "@/lib/session";
import { getBotOrders } from "@/lib/p2p-bot/engine";
import { BybitP2PClient, bybitOrderGroup, bybitOrderStatusLabel } from "@/lib/p2p-bot/bybit-adapter";
import { fetchLiveOrders } from "@/lib/p2p-bot/live";
import { prisma } from "@/lib/prisma";
import { consumeReleaseAuthToken } from "@/lib/security-pin";

async function enrichOrdersWithChatData(orders: any[], tenantId: number, exchange: string) {
  if (!orders.length) return;
  const orderNumbers = orders.map(o => o.orderNumber);
  const chatStates = await prisma.p2PChatState.findMany({
    where: { tenantId, exchange, orderNumber: { in: orderNumbers } },
    select: { orderNumber: true, lastClientMsgAt: true },
  });
  const chatMap = new Map(chatStates.map(c => [c.orderNumber, c.lastClientMsgAt]));
  for (const o of orders) {
    o.lastClientMsgAt = chatMap.get(o.orderNumber)?.toISOString() || null;
  }
}

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

async function getSession() {
  const cookieStore = await cookies();
  const token = cookieStore.get("onze_session")?.value;
  return verifySessionToken(token);
}

export async function GET(req: NextRequest) {
  try {
    const session = await getSession();
    if (!session?.tenantId) {
      return Response.json({ ok: false, error: "No autorizado" }, { status: 401 });
    }
    const { searchParams } = new URL(req.url);

    // Lectura del botón "Detalles" (Compra VES) -- ya se guardaron al
    // verificar (ver getCounterpartyPaymentDetails), así que acá solo se
    // lee de la base, sin volver a llamar a Binance.
    if (searchParams.get("action") === "ves-payment-details") {
      const orderNumber = searchParams.get("orderNumber") || "";
      const state = await prisma.p2PVesOrderState.findUnique({
        where: { tenantId_exchange_orderNumber: { tenantId: session.tenantId, exchange: "binance", orderNumber } },
      });
      if (!state?.buyPaymentDetails) {
        return Response.json({ ok: false, error: "Todavía no hay datos de pago guardados para esta orden — verificala primero" }, { status: 404 });
      }
      return Response.json({ ok: true, paymentDetails: state.buyPaymentDetails });
    }

    const limit = Number(searchParams.get("limit") || 50);
    const exchange = (searchParams.get("exchange") || "binance") as "binance" | "bybit" | "okx";
    const label = searchParams.get("label") || "ONZE";
    const live = searchParams.get("live") === "true";

    if (live) {
      try {
        // Bug real confirmado en vivo (sep 2026): antes, si la llamada en
        // vivo a Binance/Bybit tenía éxito pero justo en ese momento traía
        // 0 órdenes (algo normal y momentáneo -- no es un error), este
        // código lo trataba igual que si la llamada hubiera FALLADO y caía
        // al respaldo de la base de datos local. Ese respaldo guarda el
        // estado tal cual lo manda Binance ("TRADING", "COMPLETED", etc.)
        // sin traducirlo a los que espera la pantalla ("pending", "paid",
        // etc.), así que en ese instante la lista se veía vacía o con
        // datos raros -- y en el siguiente ciclo (8s después), al volver a
        // tener datos en vivo, las órdenes "reaparecían". Ahora se confía
        // en el resultado en vivo SIEMPRE que la llamada no haya lanzado un
        // error de verdad, tenga 0 órdenes o no.
        const result = await fetchLiveOrders(exchange, session.tenantId, limit, label);
        await enrichOrdersWithChatData(result.orders, session.tenantId, exchange);
        return Response.json({ ok: true, orders: result.orders, live: true });
      } catch (e: any) {
        // Live API falló de verdad (ej. Binance/Bybit caído o error real) --
        // recién ahí tiene sentido caer al respaldo de la base de datos.
      }
      // Fallback: return DB orders
      const localOrders = await getBotOrders(session.tenantId, limit, exchange, label);
      await enrichOrdersWithChatData(localOrders, session.tenantId, exchange);
      return Response.json({ ok: true, orders: localOrders, live: false });
    }

    // Fetch from local DB first
    const localOrders = await getBotOrders(session.tenantId, limit, exchange, label);

    // For Bybit, also try to fetch live orders from API
    let bybitOrders: any[] = [];
    if (!exchange || exchange === "bybit") {
      try {
        const creds = await prisma.bybitCredentials.findFirst({
          where: { tenantId: session.tenantId, label, isActive: true },
          orderBy: { id: "asc" },
        });
        if (creds) {
          const client = new BybitP2PClient(creds.apiKey, creds.secretKey);
          const res = await client.getOrders({ page: 1, size: 30 });
          const items = res?.result?.items || [];
          bybitOrders = items.map((o: any) => {
            const status = bybitOrderStatusLabel(Number(o.status));
            const group = bybitOrderGroup(Number(o.status));
            return {
              id: o.id,
              orderNumber: o.id,
              exchange: "bybit",
              tradeType: o.side === 0 ? "BUY" : "SELL",
              asset: o.tokenId || "USDT",
              fiat: o.currencyId || "CLP",
              amount: Number(o.amount) || 0,
              totalPrice: Number(o.amount) * Number(o.price) || 0,
              unitPrice: Number(o.price) || 0,
              status,
              group,
              counterparty: o.targetNickName || "",
              createdAt: o.createDate ? new Date(Number(o.createDate)).toISOString() : new Date().toISOString(),
            };
          });

          // Sync to local DB
          for (const o of items) {
            const existing = await prisma.p2PBotOrder.findFirst({
              where: { tenantId: session.tenantId, orderNumber: o.id, exchange: "bybit" },
            });
            if (!existing) {
              await prisma.p2PBotOrder.create({
                data: {
                  tenantId: session.tenantId,
                  exchange: "bybit",
                  orderNumber: o.id,
                  tradeType: o.side === 0 ? "BUY" : "SELL",
                  asset: o.tokenId || "USDT",
                  fiat: o.currencyId || "CLP",
                  amount: Number(o.amount) || 0,
                  totalPrice: Number(o.amount) * Number(o.price) || 0,
                  unitPrice: Number(o.price) || 0,
                  status: bybitOrderStatusLabel(Number(o.status)),
                  counterparty: o.targetNickName || "",
                  executedAt: new Date(Number(o.createDate)),
                },
              });
            }
          }
        }
      } catch (e) {
        // Silent fail - fallback to local orders
      }
    }

    // Merge: show live Bybit orders + local orders, deduplicated
    const merged = [...bybitOrders, ...localOrders];
    const seen = new Set<string>();
    const deduped = merged.filter(o => {
      const key = `${o.exchange}-${o.orderNumber}`;
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    });

    await enrichOrdersWithChatData(deduped, session.tenantId, exchange);

    return Response.json({ ok: true, orders: deduped });
  } catch (error: any) {
    return Response.json({ ok: false, error: error.message }, { status: 500 });
  }
}

export async function POST(req: NextRequest) {
  try {
    const body = await req.json();
    const { action, orderNumber, exchange, message } = body;
    const label = body.label || req.nextUrl.searchParams.get("label") || "ONZE";

    if (!action || !orderNumber) {
      return Response.json({ ok: false, error: "action y orderNumber requeridos" }, { status: 400 });
    }

    const session = await getSession();
    const tenantId = session?.tenantId || null;
    if (!tenantId) {
      return Response.json({ ok: false, error: "No autorizado" }, { status: 401 });
    }

    // Liberar una orden mueve USDT real de forma irreversible, y marcar una
    // orden como pagada le avisa al vendedor que ya recibió su dinero — ambas
    // exigen el token de un solo uso emitido recién al validar el PIN o la
    // huella (ver lib/security-pin.ts). Sin token válido, no se ejecuta nada.
    if (action === "release" || action === "markPaid") {
      const token = String(body.token || "");
      const authorized = await consumeReleaseAuthToken(tenantId, orderNumber, token);
      if (!authorized) {
        return Response.json({ ok: false, error: "Autorización inválida o expirada. Verifica tu clave o huella de nuevo." }, { status: 401 });
      }
    }

    if (exchange === "binance") {
      // Flujo VES (dic 2026, pedido explícito del usuario: "no toques
      // absolutamente nada" del flujo CLP de abajo). El botón "Verificar" del
      // panel es el mismo para CLP y VES -- acá se chequea PRIMERO, con
      // credenciales propias de ONZE (VES es ONZE-only, ver AGENTS.md), si
      // esta orden puntual es una venta en VES. Si lo es, se resuelve acá
      // mismo (KYC de Binance + mandar la cuenta en 3 mensajes separados) y
      // se corta con return -- el código de abajo (100% CLP, sin tocar)
      // nunca se ejecuta para esta orden. Si no es VES (no se encuentra bajo
      // ONZE, o es VES pero de otra cuenta, o es CLP), cae intacto al
      // comportamiento de siempre.
      //
      // Bug real confirmado en vivo (dic 2026): esto antes solo se intentaba
      // si el panel mandaba label==="ONZE" en el mismo request. Si el usuario
      // verificaba una orden de Compra VES justo cuando el panel tenía otra
      // cuenta seleccionada (botActiveLabel en el navegador, que puede
      // quedar desincronizado -- mismo patrón ya documentado en AGENTS.md
      // punto 7b), este chequeo se saltaba ENTERO y la orden caía al flujo
      // genérico de abajo, que SIEMPRE responde éxito (atrapa el error de
      // verifyOrder y sigue) sin haber guardado ningún dato de pago --
      // el botón quedaba marcado "✓ Verificado" en el panel pero "Detalles"
      // fallaba porque el servidor nunca guardó nada. Se quita la condición
      // de label acá: este bloque ya usa SIEMPRE las credenciales propias de
      // ONZE (ver el `label: "ONZE"` fijo de la consulta de abajo), así que
      // no depende para nada de qué label mandó el panel -- solo decide si
      // intentar, nunca con qué credenciales.
      if (action === "verify") {
        try {
          const vesCreds = await prisma.binanceCredentials.findFirst({
            where: { tenantId, label: "ONZE", isActive: true },
          });
          if (vesCreds) {
            const { BinanceP2PClient } = await import("@/lib/p2p-bot/binance-adapter");
            const { normalizeOrder } = await import("@/lib/p2p-bot/chat-agent");
            const { sendVesAccountOnVerify, getCounterpartyPaymentDetails, sendVesBuyQueueMessage } = await import("@/lib/p2p-bot/ves-kyc-chat");
            const vesClient = new BinanceP2PClient(vesCreds.apiKey, vesCreds.secretKey);
            const [sellRes, buyRes] = await Promise.all([
              vesClient.getOrders({ page: 1, rows: 50, tradeType: "SELL" }),
              vesClient.getOrders({ page: 1, rows: 50, tradeType: "BUY" }),
            ]);
            const allOrders = [...(sellRes?.data ?? []), ...(buyRes?.data ?? [])];
            const rawOrder = allOrders.find((o: any) => (o.orderNumber ?? o.orderNo ?? o.id) === orderNumber);
            const order = rawOrder ? normalizeOrder(rawOrder, "binance") : null;
            if (order?.fiat === "VES" && order.tradeType === "SELL") {
              try {
                await vesClient.verifyOrder(orderNumber);
              } catch (e: any) {
                console.warn("[Verify VES] verifyOrder error (ignored):", e.message);
              }
              const result = await sendVesAccountOnVerify(tenantId, vesClient, orderNumber, "ONZE", Number(order.totalPrice || 0));
              if (!result.ok) {
                return Response.json({ ok: false, error: result.error || "Error al enviar la cuenta VES" }, { status: 400 });
              }
              return Response.json({ ok: true, action, result: "Comprador verificado — cuenta VES enviada" });
            }
            // Compra VES (nosotros pagamos Bs): no se manda nuestra cuenta --
            // se leen los datos de pago que EL VENDEDOR dejó cargados para
            // esta orden, directo de Binance (ver getCounterpartyPaymentDetails).
            if (order?.fiat === "VES" && order.tradeType === "BUY") {
              try {
                await vesClient.verifyOrder(orderNumber);
              } catch (e: any) {
                console.warn("[Verify VES Compra] verifyOrder error (ignored):", e.message);
              }
              const result = await getCounterpartyPaymentDetails(tenantId, vesClient, orderNumber);
              if (!result.ok) {
                return Response.json({ ok: false, error: result.error || "No se pudieron obtener los datos de pago" }, { status: 400 });
              }
              try {
                const vesBuyOrders = buyRes?.data
                  ? (buyRes.data as any[]).map((raw: any) => normalizeOrder(raw, "binance"))
                  : [];
                await sendVesBuyQueueMessage(tenantId, vesClient, orderNumber, "ONZE", vesBuyOrders);
              } catch (e: any) {
                console.warn("[Verify VES Compra] sendVesBuyQueueMessage error (ignored):", e.message);
              }
              return Response.json({ ok: true, action, result: "Comprador verificado — datos de pago listos", paymentDetails: result.details });
            }
          }
        } catch (e: any) {
          console.warn("[Verify VES] error en chequeo VES (se sigue con el flujo normal):", e.message);
        }
      }

      const creds = await prisma.binanceCredentials.findFirst({
        where: { tenantId, isActive: true },
      });
      if (!creds) {
        return Response.json({ ok: false, error: "Sin credenciales Binance" }, { status: 400 });
      }

      if (action === "verify") {
        const { BinanceP2PClient } = await import("@/lib/p2p-bot/binance-adapter");
        const { handleVerified, normalizeOrder } = await import("@/lib/p2p-bot/chat-agent");
        const client = new BinanceP2PClient(creds.apiKey, creds.secretKey);
        const cs = await prisma.p2PChatState.upsert({
          where: { tenantId_exchange_orderNumber: { tenantId, exchange: "binance", orderNumber } },
          update: { verifiedAt: new Date(), state: "awaiting_verification" },
          create: { tenantId, exchange: "binance", orderNumber, state: "awaiting_verification", verifiedAt: new Date() },
        });
        try {
          await client.verifyOrder(orderNumber);
        } catch (e: any) {
          console.warn("[Verify] verifyOrder error (ignored):", e.message);
        }
        // Send welcome message only if chat bot is enabled
        const exchCfg = await prisma.p2PBotExchangeConfig.findFirst({ where: { tenantId, exchange: "binance" } });
        if (exchCfg?.chatBotEnabled && !cs.lastBotMsgAt) {
          try {
            const [sellRes, buyRes] = await Promise.all([
              client.getOrders({ page: 1, rows: 50, tradeType: "SELL" }),
              client.getOrders({ page: 1, rows: 50, tradeType: "BUY" }),
            ]);
            const allOrders = [...(sellRes?.data ?? []), ...(buyRes?.data ?? [])];
            const rawOrder = allOrders.find((o: any) => (o.orderNumber ?? o.orderNo ?? o.id) === orderNumber);
            if (rawOrder) {
              const order = normalizeOrder(rawOrder, "binance");
              await handleVerified(tenantId, "binance", client, cs, order, []);
            }
          } catch (e: any) {
            console.warn("[Verify] sendWelcome error:", e.message);
          }
        }
        return Response.json({ ok: true, action, result: "Comprador verificado — datos bancarios visibles" });
      }

      if (action === "chat") {
        if (!message) {
          return Response.json({ ok: false, error: "Mensaje requerido" }, { status: 400 });
        }
        const { BinanceP2PClient } = await import("@/lib/p2p-bot/binance-adapter");
        const client = new BinanceP2PClient(creds.apiKey, creds.secretKey);
        const wsRes = await client.sendChatMessageWS(orderNumber, message);
        if (wsRes.ok) {
          return Response.json({ ok: true, action, result: "Mensaje enviado" });
        }
        return Response.json({ ok: false, error: wsRes.error || "Error al enviar el mensaje" }, { status: 500 });
      }

      if (action === "release") {
        // Credenciales SIEMPRE por label — la contraseña de fondos se guarda
        // por label (BinanceCredentials.fundPasswordEnc) y debe corresponder
        // EXACTAMENTE a la cuenta cuyas apiKey/secretKey se usan para llamar
        // a Binance, o el releaseCoin se firmaría con una cuenta y la
        // contraseña de fondos sería de otra.
        const releaseCreds = await prisma.binanceCredentials.findUnique({
          where: { tenantId_label: { tenantId, label } },
        });
        if (!releaseCreds) {
          return Response.json({ ok: false, error: `Sin credenciales Binance para ${label}` }, { status: 400 });
        }
        const { BinanceP2PClient } = await import("@/lib/p2p-bot/binance-adapter");
        const { getBinanceFundPassword } = await import("@/lib/binance-fund-password");
        const fundPassword = await getBinanceFundPassword(tenantId, label);
        if (!fundPassword) {
          return Response.json({ ok: false, error: `No has configurado tu contraseña de fondos de Binance para ${label} todavía.` }, { status: 400 });
        }
        const client = new BinanceP2PClient(releaseCreds.apiKey, releaseCreds.secretKey);
        try {
          await client.releaseAssets(orderNumber, fundPassword);
          return Response.json({ ok: true, action, result: "Activos liberados" });
        } catch (e: any) {
          return Response.json({ ok: false, error: e.message || "No se pudo liberar la orden" }, { status: 502 });
        }
      }

      if (action === "markPaid") {
        // Botón "Marcar pagado" (Compra VES: nosotros somos el comprador).
        // No mueve fondos -- solo le avisa a Binance (y al vendedor por
        // chat) que ya pagamos. Credenciales por label, igual que "release".
        const markCreds = await prisma.binanceCredentials.findUnique({
          where: { tenantId_label: { tenantId, label } },
        });
        if (!markCreds) {
          return Response.json({ ok: false, error: `Sin credenciales Binance para ${label}` }, { status: 400 });
        }
        const { BinanceP2PClient } = await import("@/lib/p2p-bot/binance-adapter");
        const client = new BinanceP2PClient(markCreds.apiKey, markCreds.secretKey);
        try {
          await client.markOrderAsPaid(orderNumber);
        } catch (e: any) {
          return Response.json({ ok: false, error: e.message || "No se pudo marcar la orden como pagada" }, { status: 502 });
        }
        try {
          await client.sendChatMessageWS(orderNumber, "Pago realizado con éxito, esperamos tu pronta liberación de los usdt");
        } catch (e: any) {
          console.warn("[MarkPaid] error al enviar mensaje de confirmación (ignorado):", e.message);
        }
        return Response.json({ ok: true, action, result: "Orden marcada como pagada" });
      }

      return Response.json({ ok: false, error: `Acción no soportada para Binance: ${action}` }, { status: 400 });
    }

    if (exchange === "bybit") {
      const creds = await prisma.bybitCredentials.findFirst({
        where: { tenantId: tenantId!, isActive: true, label },
        orderBy: { id: "asc" },
      });
      if (!creds) {
        return Response.json({ ok: false, error: "Sin credenciales Bybit" }, { status: 400 });
      }
      const client = new BybitP2PClient(creds.apiKey, creds.secretKey);

      switch (action) {
        case "accept":
          await client.markAsPaid(orderNumber, body.paymentType || "", body.paymentId || "");
          return Response.json({ ok: true, action, result: "Orden marcada como pagada" });

        case "release":
          await client.releaseAssets(orderNumber);
          return Response.json({ ok: true, action, result: "Activos liberados" });

        case "chat":
          if (!message) {
            return Response.json({ ok: false, error: "Mensaje requerido" }, { status: 400 });
          }
          await client.sendChatMessage(orderNumber, message);
          return Response.json({ ok: true, action, result: "Mensaje enviado" });

        default:
          return Response.json({ ok: false, error: `Acción desconocida: ${action}` }, { status: 400 });
      }
    }

    return Response.json({ ok: false, error: `Exchange ${exchange} no soportado para acciones en vivo` });
  } catch (error: any) {
    return Response.json({ ok: false, error: error.message }, { status: 500 });
  }
}
