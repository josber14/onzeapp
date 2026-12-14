// Chat automático para ventas en VES (Venezuela) -- dic 2026, pedido
// explícito del usuario. Completamente SEPARADO del motor de chat de CLP
// (chat-agent.ts): el usuario fue explícito en no tocar absolutamente nada
// de ahí ("con clp del chat no toques absolutamente nada todo esto es para
// ves"). Este archivo nunca importa nada de chat-agent.ts salvo
// normalizeOrder, una función de solo lectura (da forma a los datos crudos
// de Binance) que no decide nada de negocio.
//
// Reglas de negocio confirmadas por el usuario (dic 2026):
// - Aplica solo a Binance, solo a la cuenta ONZE (VES es una operación
//   ONZE-only por ahora, ver AGENTS.md), solo a órdenes donde NOSOTROS
//   vendemos USDT (tradeType SELL) y el comprador paga en VES.
// - Monto >= 300.000 Bs: al crearse la orden, se manda sola (sin que el
//   operador apriete nada) una secuencia de 3 mensajes pidiendo KYC
//   (cédula, selfie, declaración jurada) -- porque en este caso es EL
//   COMPRADOR quien debe mandar información antes de seguir.
// - Monto < 300.000 Bs: no se manda nada automático al crear la orden. El
//   envío de la cuenta bancaria ocurre recién cuando el operador aprieta
//   "Verificar" en el panel (igual que CLP usa ese mismo botón para revelar
//   la cuenta) -- en este caso el operador ya miró la orden y no hace falta
//   pedirle nada al comprador antes.
// - El botón "Verificar" (cualquier monto) manda: un mensaje de saludo +
//   aviso, y LUEGO 3 mensajes separados: nombre del banco, número de
//   cuenta, cédula/RIF del titular -- todo leído de la cuenta VES activa
//   guardada en Bancos (P2PAccount.fiat === "VES"), nunca hardcodeado.
import { prisma } from "@/lib/prisma";
import { normalizeOrder } from "./chat-agent";
import { logBot } from "./engine";

const VES_KYC_THRESHOLD = 300000;

// Corte de fecha (dic 2026, pedido explícito del usuario: "no se puede
// enviar mensaje a nadie viejo. todo debe empezar desde ahora, órdenes
// anteriores no cuentan"). Sin este corte, la primera vez que el bot ciclara
// de verdad leería hasta 50 órdenes recientes de Binance SIN filtro de
// fecha -- si alguna de esas órdenes viejas (de antes de que este flujo
// existiera) ya estaba completada o cancelada, el bot le habría mandado el
// mensaje de cierre/cancelación igual, porque nunca la había "visto" antes.
// Con este corte, cualquier orden creada ANTES de este momento queda
// ignorada para siempre por las 3 funciones de este archivo (KYC
// automático, cuenta al Verificar, y mensaje de cierre/cancelación).
const VES_CHAT_LAUNCH_MS = Date.parse("2026-12-08T23:47:26.000Z");

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

// Pedido explícito del usuario (dic 2026, mismo cambio que humanDelay en
// chat-agent.ts): se prioriza la velocidad de respuesta sobre que "se
// sienta humana" -- bajado a casi instantáneo.
function humanDelay(): Promise<void> {
  return delay(300 + Math.random() * 500);
}

async function send(client: any, orderNumber: string, message: string, tenantId: number): Promise<boolean> {
  try {
    const res = await client.sendChatMessageWS(orderNumber, message);
    if (!res.ok) {
      await logBot(tenantId, "warn", "binance", `[VES chat] ${orderNumber}: error al mandar mensaje: ${res.error}`, undefined, "ONZE");
    }
    return !!res.ok;
  } catch (e: any) {
    await logBot(tenantId, "warn", "binance", `[VES chat] ${orderNumber}: excepción al mandar mensaje: ${e.message}`, undefined, "ONZE");
    return false;
  }
}

function kycMessages(): string[] {
  return [
    "¡Hola! Gracias por tu orden. 👋\n\nAntes de continuar con el trade necesitamos completar una verificación rápida (KYC), como medida de seguridad para ambas partes y para prevenir fraude/lavado de dinero. Por favor enviá lo siguiente por este chat:\n\n1️⃣ Foto de tu cédula de identidad vigente (legible).\n\n2️⃣ Una selfie sosteniendo tu cédula junto a tu rostro (que se vea claramente tanto tu cara como los datos del documento).\n\n3️⃣ Una declaración jurada donde confirmes el origen lícito de los fondos.\n\nTe envío una declaración jurada para que copies y pegues con tus datos.",
    "Yo, [NOMBRE COMPLETO], titular de la cédula de identidad N° [NÚMERO DE CÉDULA], declaro bajo fe de juramento que los fondos utilizados en esta operación de compra/venta de USDT provienen de actividades lícitas y no están relacionados con el lavado de activos, financiamiento al terrorismo ni ninguna otra actividad ilegal. Asumo la responsabilidad legal de esta declaración.",
    "Una vez recibamos estos 3 puntos, procedemos de inmediato con la verificación para que puedas realizar el pago.\n\n⚠️ IMPORTANTE: NO SE ACEPTAN PAGOS DE TERCEROS NI PAGOS DE CUENTA EMPRESA.\n\nSi no deseas continuar con la verificación, por favor cancela la orden. Gracias por tu colaboración. 🙏",
  ];
}

// Revisa las órdenes de venta en VES de ONZE y, para las que recién superan
// el umbral y todavía no recibieron el pedido de KYC, lo manda. Se llama
// desde el mismo ciclo del bot que ya llama a processChats (ver engine.ts),
// pero es una función 100% propia -- nunca toca P2PChatState ni ninguna
// variable de chat-agent.ts.
export async function processVesKycAutoSend(tenantId: number, client: any, label: string): Promise<void> {
  // VES es ONZE-only por ahora (ver AGENTS.md) -- nada que hacer para ZINPLE.
  if (label !== "ONZE") return;

  let liveOrders: any[] = [];
  try {
    const res = await client.getOrders({ page: 1, rows: 50, tradeType: "SELL" });
    liveOrders = res?.data ?? [];
  } catch (e: any) {
    await logBot(tenantId, "warn", "binance", `[VES chat] Error obteniendo órdenes: ${e.message}`, undefined, "ONZE");
    return;
  }

  for (const raw of liveOrders) {
    const order = normalizeOrder(raw, "binance");
    if (!order.orderNumber) continue;
    if (order.tradeType !== "SELL") continue;
    if (order.fiat !== "VES") continue;
    if (new Date(order.createdAt).getTime() < VES_CHAT_LAUNCH_MS) continue; // orden de antes de este flujo -- nunca tocar
    if (Number(order.totalPrice || 0) < VES_KYC_THRESHOLD) continue; // bajo el umbral: nada automático, se manda al Verificar

    try {
      // Reclamo ATÓMICO (dic 2026, bug real confirmado en vivo: los 3
      // mensajes de KYC llegaban repetidos y en desorden). Causa raíz: el
      // "reservar antes de mandar" de antes era un find + upsert -- LEER si
      // ya se había mandado, decidir, y recién DESPUÉS escribir la reserva.
      // Si dos ciclos del bot se solapaban (dos pestañas, el cron de fondo,
      // o nada más que una demora de la base de datos entre el find y el
      // upsert), los dos podían leer "no se mandó todavía" ANTES de que
      // cualquiera guardara su reserva, y los dos mandaban los 3 mensajes a
      // la vez -- dos ejecuciones independientes intercalando sus propios
      // delays humanos es exactamente el patrón de "repetido y desordenado"
      // que se vio en vivo. Un UPDATE condicional SÍ es atómico en
      // Postgres: si dos procesos lo corren casi encima, el segundo espera
      // a que el primero termine, y para entonces el WHERE ya no matchea
      // (kycSentAt quedó recién puesto por el primero) -- gana uno solo,
      // sin la ventana de "leer, decidir, escribir" de antes.
      const kycRetryCutoff = new Date(Date.now() - 60 * 1000);
      const claim = await prisma.p2PVesOrderState.updateMany({
        where: {
          tenantId,
          exchange: "binance",
          orderNumber: order.orderNumber,
          kycConfirmedAt: null, // ya confirmado -- nunca repetir
          OR: [{ kycSentAt: null }, { kycSentAt: { lt: kycRetryCutoff } }], // sin reserva vigente
        },
        data: { kycSentAt: new Date() },
      });
      let claimed = claim.count > 0;
      if (!claimed) {
        // El UPDATE de arriba no crea filas -- si esta orden nunca se vio
        // antes, no hay fila que matchear y count queda en 0 sin que eso
        // signifique "ya reclamado por otro". create() también es atómico:
        // si dos procesos lo intentan a la vez, el constraint único
        // (tenantId+exchange+orderNumber) deja pasar solo al primero.
        try {
          await prisma.p2PVesOrderState.create({
            data: { tenantId, exchange: "binance", orderNumber: order.orderNumber, kycSentAt: new Date() },
          });
          claimed = true;
        } catch {
          claimed = false; // otro proceso ganó la creación -- no reclamado
        }
      }
      if (!claimed) continue; // ya confirmado, en cooldown, o alguien más lo está mandando ahora mismo

      const msgs = kycMessages();
      let allOk = true;
      for (let i = 0; i < msgs.length; i++) {
        if (i > 0) await humanDelay();
        const ok = await send(client, order.orderNumber, msgs[i], tenantId);
        await logBot(tenantId, "debug", "binance", `[VES chat] ${order.orderNumber}: mensaje ${i + 1}/${msgs.length} (KYC) ${ok ? "ok" : "FALLÓ"}`, undefined, "ONZE");
        if (!ok) allOk = false;
      }

      if (allOk) {
        await prisma.p2PVesOrderState.update({
          where: { tenantId_exchange_orderNumber: { tenantId, exchange: "binance", orderNumber: order.orderNumber } },
          data: { kycConfirmedAt: new Date() },
        });
        await logBot(tenantId, "info", "binance", `[VES chat] ${order.orderNumber}: KYC enviado y confirmado (monto ${order.totalPrice} Bs)`, undefined, "ONZE");
      } else {
        await logBot(tenantId, "warn", "binance", `[VES chat] ${order.orderNumber}: KYC incompleto (algún mensaje falló) -- se reintentará solo en unos minutos`, undefined, "ONZE");
      }
    } catch (e: any) {
      await logBot(tenantId, "warn", "binance", `[VES chat] ${order.orderNumber}: error en flujo KYC: ${e.message}`, undefined, "ONZE");
    }
  }
}

// Mensaje de cierre para la PRIMERA orden completada de un comprador --
// única variante, siempre pide calificación (pedido explícito del usuario:
// "solo se pide calificación la primera vez").
function firstTimeClosingMessage(): string {
  return "¡Gracias por tu compra! 🙏 Fue un placer ayudarte.\n\nSi todo estuvo bien, te agradecemos mucho si nos dejas una calificación positiva ⭐.\n\n¡Que tengas un excelente día!";
}

// Mensaje fijo cuando la orden se cancela -- único, sin pedir calificación
// ni contar como compra (pedido explícito del usuario).
function cancelledMessage(): string {
  return "Tu orden fue cancelada. Si fue un error o querés continuar con la compra, no dudes en contactarnos nuevamente. ¡Gracias! 🙏";
}

// Mensajes de cierre para compradores RECURRENTES -- varios, elegidos al
// azar, para que un cliente que compra seguido no vea siempre el mismo
// texto (pedido explícito del usuario). Nunca piden calificación de nuevo.
function repeatClosingMessages(): string[] {
  return [
    "¡Gracias por tu compra! 🙏 Siempre es un gusto atenderte. ¡Nos vemos en la próxima! 🚀",
    "Listo, todo completado. ¡Gracias por confiar en nosotros una vez más! 🙌 Te esperamos en tu próxima compra.",
    "¡Gracias por tu preferencia! 😊 Como siempre, un placer hacer negocios contigo. ¡Hasta la próxima!",
    "Operación completada con éxito ✅ Gracias por ser un cliente frecuente, nos vemos pronto.",
    "¡Gracias! 🙏 Fue un gusto como siempre. Cualquier cosa que necesites, aquí estamos. ¡Hasta la próxima compra!",
  ];
}

// Revisa las órdenes VES de ONZE que ya se completaron y todavía no
// recibieron su mensaje de cierre, y lo manda -- pidiendo calificación solo
// si es la primera vez que ese comprador (nickName) nos compra en VES, o
// agradeciendo con un texto variado si ya es recurrente. Función propia,
// no toca P2PBuyerIdentity (la que usa CLP) para no mezclar el conteo de
// compradores de ambos flujos.
export async function processVesClosingMessage(tenantId: number, client: any, label: string): Promise<void> {
  if (label !== "ONZE") return;

  let liveOrders: any[] = [];
  try {
    const res = await client.getOrders({ page: 1, rows: 50, tradeType: "SELL" });
    liveOrders = res?.data ?? [];
  } catch (e: any) {
    await logBot(tenantId, "warn", "binance", `[VES chat] Error obteniendo órdenes (cierre): ${e.message}`, undefined, "ONZE");
    return;
  }

  for (const raw of liveOrders) {
    const order = normalizeOrder(raw, "binance");
    if (!order.orderNumber) continue;
    if (order.tradeType !== "SELL") continue;
    if (order.fiat !== "VES") continue;
    if (new Date(order.createdAt).getTime() < VES_CHAT_LAUNCH_MS) continue; // orden de antes de este flujo -- nunca tocar
    // Terminal states nada más -- "completed" tiene su mensaje de
    // agradecimiento/calificación, "cancelled" uno fijo avisando que se
    // canceló (pedido explícito del usuario: antes no decía nada y la
    // orden "se quedaba ahí" en silencio).
    if (order.status !== "completed" && order.status !== "cancelled") continue;

    try {
      // Reclamo ATÓMICO -- mismo arreglo y mismo motivo que
      // processVesKycAutoSend más arriba (bug real: find+upsert dejaba una
      // ventana para que dos ciclos solapados mandaran el mismo mensaje dos
      // veces). Acá no hay ventana de reintento (closingSentAt nunca se
      // vuelve a limpiar), así que el reclamo es más simple: solo si todavía
      // está en null.
      const claim = await prisma.p2PVesOrderState.updateMany({
        where: { tenantId, exchange: "binance", orderNumber: order.orderNumber, closingSentAt: null },
        data: { closingSentAt: new Date() },
      });
      let claimed = claim.count > 0;
      if (!claimed) {
        try {
          await prisma.p2PVesOrderState.create({
            data: { tenantId, exchange: "binance", orderNumber: order.orderNumber, closingSentAt: new Date() },
          });
          claimed = true;
        } catch {
          claimed = false;
        }
      }
      if (!claimed) continue; // ya se mandó, o alguien más lo está mandando ahora mismo

      if (order.status === "cancelled") {
        await send(client, order.orderNumber, cancelledMessage(), tenantId);
        await logBot(tenantId, "info", "binance", `[VES chat] ${order.orderNumber}: mensaje de cancelación enviado`, undefined, "ONZE");
        continue;
      }

      // Una orden cancelada nunca cuenta como compra real -- el conteo de
      // "primera vez" solo avanza con órdenes efectivamente completadas.
      const nickName = String(order.counterparty || "").trim() || order.orderNumber;
      const count = await prisma.p2PVesBuyerCount.upsert({
        where: { tenantId_label_nickName: { tenantId, label, nickName } },
        update: { orderCount: { increment: 1 } },
        create: { tenantId, label, nickName, orderCount: 1 },
      });

      const message = count.orderCount <= 1
        ? firstTimeClosingMessage()
        : repeatClosingMessages()[Math.floor(Math.random() * repeatClosingMessages().length)];

      await send(client, order.orderNumber, message, tenantId);
      await logBot(tenantId, "info", "binance", `[VES chat] ${order.orderNumber}: mensaje de cierre enviado (compra #${count.orderCount} de ${nickName})`, undefined, "ONZE");
    } catch (e: any) {
      // dic 2026, diagnóstico temporal: "Cannot read properties of
      // undefined (reading 'findUnique')" apareció en vivo después de
      // funcionar bien un rato -- esto confirma si p2PVesOrderState
      // realmente falta del cliente Prisma en este proceso o si el error
      // viene de otro lado. Quitar una vez diagnosticado.
      const diag = e.message?.includes("findUnique")
        ? ` [diag: prisma.p2PVesOrderState=${typeof (prisma as any).p2PVesOrderState}, keys=${Object.keys(prisma as any).filter((k) => k.toLowerCase().includes("ves")).join(",")}]`
        : "";
      await logBot(tenantId, "warn", "binance", `[VES chat] ${order.orderNumber}: error en mensaje de cierre: ${e.message}${diag}`, undefined, "ONZE");
    }
  }
}

// Se llama desde la acción "verify" de /api/p2p/bot/orders cuando la orden es
// VES -- manda el saludo + aviso, y luego la cuenta bancaria en 3 mensajes
// separados (banco, número, cédula/RIF), leyendo la cuenta VES activa real
// guardada en Bancos. Nunca se repite si ya se mandó para esa orden.
export async function sendVesAccountOnVerify(
  tenantId: number,
  client: any,
  orderNumber: string,
  label: string,
  amountBs: number
): Promise<{ ok: boolean; error?: string }> {
  const existing = await prisma.p2PVesOrderState.findUnique({
    where: { tenantId_exchange_orderNumber: { tenantId, exchange: "binance", orderNumber } },
  });
  if (existing?.accountSentAt) return { ok: true, error: "Ya se había enviado la cuenta para esta orden" };

  const account = await prisma.p2PAccount.findFirst({
    where: { tenantId, exchange: "binance", label, fiat: "VES", isActive: true, unavailable: false },
    orderBy: { sortOrder: "asc" },
  });
  if (!account) {
    return { ok: false, error: `No hay ninguna cuenta VES activa guardada en Bancos para ${label}` };
  }

  const info: any = typeof account.accountInfo === "string" ? JSON.parse(account.accountInfo) : (account.accountInfo || {});
  const bank = String(info.bank || "").trim();
  const accountNumber = String(info.accountNumber || "").trim();
  const cedula = String(info.rut || "").trim();
  if (!bank || !accountNumber || !cedula) {
    return { ok: false, error: "La cuenta VES guardada está incompleta (falta banco, número o cédula)" };
  }

  // Reclamo ATÓMICO antes de mandar -- mismo arreglo y mismo motivo que
  // processVesKycAutoSend más arriba (el find+upsert de antes dejaba una
  // ventana para que dos llamadas solapadas a "Verificar" mandaran la
  // cuenta bancaria dos veces). El chequeo de `existing?.accountSentAt` de
  // arriba queda como atajo rápido (evita validar la cuenta de nuevo si ya
  // se sabe que se mandó); este de acá es el que de verdad decide.
  const claim = await prisma.p2PVesOrderState.updateMany({
    where: { tenantId, exchange: "binance", orderNumber, accountSentAt: null },
    data: { accountSentAt: new Date() },
  });
  let claimed = claim.count > 0;
  if (!claimed) {
    try {
      await prisma.p2PVesOrderState.create({
        data: { tenantId, exchange: "binance", orderNumber, accountSentAt: new Date() },
      });
      claimed = true;
    } catch {
      claimed = false;
    }
  }
  if (!claimed) return { ok: true, error: "Ya se había enviado la cuenta para esta orden" };

  // Pedido explícito del usuario (dic 2026): el aviso de "si no deseas
  // continuar, cancela la orden" va SOLO en el primer mensaje (el pedido de
  // KYC, antes de verificar) -- acá, después de verificar, ya se avanzó en
  // el proceso, así que ese aviso de cancelación no tiene sentido repetirlo
  // en NINGUNA de las dos variantes de abajo. El aviso de "no se aceptan
  // pagos de terceros/empresa" sí se mantiene porque sigue siendo relevante
  // justo antes de que el comprador pague.
  //
  // Dos variantes del saludo según el monto:
  // - >= 300.000 Bs: a esta orden ya se le pidió el KYC solo (cédula,
  //   selfie, declaración jurada) y el operador recién ahora confirma que
  //   está todo bien -- "ya quedaste verificado" tiene sentido acá.
  // - < 300.000 Bs: a esta orden NUNCA se le pidió KYC (no aplica por
  //   monto), así que "verificado" sería engañoso -- es simplemente la
  //   confirmación de la compra.
  // Pedido explícito del usuario (dic 2026): el comprador recibía banco,
  // número de cuenta y cédula, pero nunca el monto exacto a pagar en VES --
  // se agrega como el ÚLTIMO mensaje de la secuencia (después de la cédula),
  // no mezclado en el saludo (pedido explícito: "de ultimo el monto").
  const amountLabel = `${amountBs.toLocaleString("es-VE", { minimumFractionDigits: 2, maximumFractionDigits: 2 })} VES`;
  const greeting = amountBs >= VES_KYC_THRESHOLD
    ? "Ya verificamos tu orden. ✅\n\nTe envío la cuenta para que copies y pegues en tu banco."
    : "¡Hola! Gracias por tu compra. 👋\n\nTe envío la cuenta para que copies y pegues en tu banco.\n\n⚠️ IMPORTANTE: NO SE ACEPTAN PAGOS DE TERCEROS NI PAGOS DE CUENTA EMPRESA.";

  // dic 2026: traza por cada mensaje (no solo el resumen final) -- reportado
  // en vivo un caso donde solo llegaron 2 de los 4 mensajes (saludo + banco,
  // sin número de cuenta ni cédula) y nunca quedó registrado un error ni el
  // "cuenta enviada" final, así que no había forma de saber en qué mensaje
  // se cortó. Con esto, si vuelve a pasar, el log muestra exactamente hasta
  // dónde llegó.
  const okGreeting = await send(client, orderNumber, greeting, tenantId);
  await logBot(tenantId, "debug", "binance", `[VES chat] ${orderNumber}: mensaje 1/5 (saludo) ${okGreeting ? "ok" : "FALLÓ"}`, undefined, label);
  await humanDelay();
  const okBank = await send(client, orderNumber, bank.toUpperCase(), tenantId);
  await logBot(tenantId, "debug", "binance", `[VES chat] ${orderNumber}: mensaje 2/5 (banco) ${okBank ? "ok" : "FALLÓ"}`, undefined, label);
  await humanDelay();
  const okAccount = await send(client, orderNumber, accountNumber, tenantId);
  await logBot(tenantId, "debug", "binance", `[VES chat] ${orderNumber}: mensaje 3/5 (número de cuenta) ${okAccount ? "ok" : "FALLÓ"}`, undefined, label);
  await humanDelay();
  const okCedula = await send(client, orderNumber, cedula, tenantId);
  await logBot(tenantId, "debug", "binance", `[VES chat] ${orderNumber}: mensaje 4/5 (cédula) ${okCedula ? "ok" : "FALLÓ"}`, undefined, label);
  await humanDelay();
  const okAmount = await send(client, orderNumber, amountLabel, tenantId);
  await logBot(tenantId, "debug", "binance", `[VES chat] ${orderNumber}: mensaje 5/5 (monto) ${okAmount ? "ok" : "FALLÓ"}`, undefined, label);

  await logBot(tenantId, "info", "binance", `[VES chat] ${orderNumber}: cuenta enviada (${bank})`, undefined, label);
  return { ok: true };
}

// Pedido explícito del usuario (dic 2026): apenas se verifica una orden de
// Compra VES, mandarle al VENDEDOR un mensaje avisando su posición en la
// fila de pagos pendientes -- "posición" = cuántas órdenes de Compra VES ya
// verificadas (con datos de pago ya pedidos) y todavía ACTIVAS (ni
// completadas ni canceladas) hay, contando esta, ordenadas por el momento
// en que se verificaron. Nunca se repite para la misma orden
// (queueMessageSentAt, mismo patrón "reservar antes de mandar" del resto
// de este archivo). Recibe `liveOrders` ya normalizadas (las mismas que el
// caller en /api/p2p/bot/orders ya trae para encontrar esta orden) para no
// pedirle a Binance la lista de nuevo.
export async function sendVesBuyQueueMessage(
  tenantId: number,
  client: any,
  orderNumber: string,
  label: string,
  liveOrders: { orderNumber: string; status: string }[]
): Promise<void> {
  const existing = await prisma.p2PVesOrderState.findUnique({
    where: { tenantId_exchange_orderNumber: { tenantId, exchange: "binance", orderNumber } },
  });
  if (existing?.queueMessageSentAt) return; // ya se mandó, nunca repetir

  const activeOrderNumbers = liveOrders
    .filter((o) => o.status !== "completed" && o.status !== "cancelled")
    .map((o) => o.orderNumber);
  if (!activeOrderNumbers.includes(orderNumber)) activeOrderNumbers.push(orderNumber);

  const verifiedStates = await prisma.p2PVesOrderState.findMany({
    where: {
      tenantId,
      exchange: "binance",
      orderNumber: { in: activeOrderNumbers },
      buyPaymentDetailsAt: { not: null },
    },
    orderBy: { buyPaymentDetailsAt: "asc" },
    select: { orderNumber: true },
  });

  let position = verifiedStates.findIndex((s) => s.orderNumber === orderNumber) + 1;
  if (position <= 0) position = verifiedStates.length + 1; // por si esta orden todavía no aparece (race), va al final

  // Reclamo ATÓMICO antes de mandar -- mismo arreglo y mismo motivo que el
  // resto del archivo (el find+upsert de antes dejaba una ventana para
  // mandar este mensaje dos veces si dos llamadas se solapaban).
  const claim = await prisma.p2PVesOrderState.updateMany({
    where: { tenantId, exchange: "binance", orderNumber, queueMessageSentAt: null },
    data: { queueMessageSentAt: new Date() },
  });
  let claimed = claim.count > 0;
  if (!claimed) {
    try {
      await prisma.p2PVesOrderState.create({
        data: { tenantId, exchange: "binance", orderNumber, queueMessageSentAt: new Date() },
      });
      claimed = true;
    } catch {
      claimed = false;
    }
  }
  if (!claimed) return; // ya se mandó, o alguien más lo está mandando ahora mismo

  await send(client, orderNumber, `¡Hola! Tu posición en la fila es #${position}, el pago será realizado lo antes posible.`, tenantId);
  await logBot(tenantId, "info", "binance", `[VES chat] ${orderNumber}: mensaje de posición en la fila enviado (#${position})`, undefined, label);
}

// Mensajes de cierre para Compra (nosotros compramos, el VENDEDOR libera) --
// mismo patrón que firstTimeClosingMessage/repeatClosingMessages de arriba,
// pero agradeciendo la VENTA del vendedor en vez de una compra (pedido
// explícito del usuario, dic 2026: "mismo texto, adaptado").
function firstTimeBuyClosingMessage(): string {
  return "¡Gracias por tu venta! 🙏 Fue un placer hacer negocios contigo.\n\nSi todo estuvo bien, te agradecemos mucho si nos dejas una calificación positiva ⭐.\n\n¡Que tengas un excelente día!";
}

function repeatBuyClosingMessages(): string[] {
  return [
    "¡Gracias por tu venta! 🙏 Siempre es un gusto hacer negocios contigo. ¡Nos vemos en la próxima! 🚀",
    "Listo, todo completado. ¡Gracias por confiar en nosotros una vez más! 🙌 Te esperamos en la próxima.",
    "¡Gracias por tu preferencia! 😊 Como siempre, un placer hacer negocios contigo. ¡Hasta la próxima!",
    "Operación completada con éxito ✅ Gracias por ser un vendedor de confianza, nos vemos pronto.",
    "¡Gracias! 🙏 Fue un gusto como siempre. Cualquier cosa que necesites, aquí estamos. ¡Hasta la próxima!",
  ];
}

// Revisa las órdenes de COMPRA VES de ONZE ya completadas/canceladas que
// todavía no recibieron su mensaje de cierre, y lo manda -- mismo patrón que
// processVesClosingMessage (Venta), pero contando por VENDEDOR
// (P2PVesSellerCount) en vez de comprador. Comparte closingSentAt en
// P2PVesOrderState con el lado Venta (un mismo orderNumber nunca es Venta Y
// Compra a la vez, así que no hay colisión posible).
export async function processVesBuyClosingMessage(tenantId: number, client: any, label: string): Promise<void> {
  if (label !== "ONZE") return;

  let liveOrders: any[] = [];
  try {
    const res = await client.getOrders({ page: 1, rows: 50, tradeType: "BUY" });
    liveOrders = res?.data ?? [];
  } catch (e: any) {
    await logBot(tenantId, "warn", "binance", `[VES chat] Error obteniendo órdenes de Compra (cierre): ${e.message}`, undefined, "ONZE");
    return;
  }

  for (const raw of liveOrders) {
    const order = normalizeOrder(raw, "binance");
    if (!order.orderNumber) continue;
    if (order.tradeType !== "BUY") continue;
    if (order.fiat !== "VES") continue;
    if (new Date(order.createdAt).getTime() < VES_CHAT_LAUNCH_MS) continue;
    if (order.status !== "completed" && order.status !== "cancelled") continue;

    try {
      // Reclamo ATÓMICO -- mismo arreglo que processVesClosingMessage (lado
      // Venta) más arriba.
      const claim = await prisma.p2PVesOrderState.updateMany({
        where: { tenantId, exchange: "binance", orderNumber: order.orderNumber, closingSentAt: null },
        data: { closingSentAt: new Date() },
      });
      let claimed = claim.count > 0;
      if (!claimed) {
        try {
          await prisma.p2PVesOrderState.create({
            data: { tenantId, exchange: "binance", orderNumber: order.orderNumber, closingSentAt: new Date() },
          });
          claimed = true;
        } catch {
          claimed = false;
        }
      }
      if (!claimed) continue;

      if (order.status === "cancelled") {
        await send(client, order.orderNumber, cancelledMessage(), tenantId);
        await logBot(tenantId, "info", "binance", `[VES chat] ${order.orderNumber}: mensaje de cancelación enviado (Compra)`, undefined, "ONZE");
        continue;
      }

      const nickName = String(order.counterparty || "").trim() || order.orderNumber;
      const count = await prisma.p2PVesSellerCount.upsert({
        where: { tenantId_label_nickName: { tenantId, label, nickName } },
        update: { orderCount: { increment: 1 } },
        create: { tenantId, label, nickName, orderCount: 1 },
      });

      const message = count.orderCount <= 1
        ? firstTimeBuyClosingMessage()
        : repeatBuyClosingMessages()[Math.floor(Math.random() * repeatBuyClosingMessages().length)];

      await send(client, order.orderNumber, message, tenantId);
      await logBot(tenantId, "info", "binance", `[VES chat] ${order.orderNumber}: mensaje de cierre enviado (Compra #${count.orderCount} a ${nickName})`, undefined, "ONZE");
    } catch (e: any) {
      await logBot(tenantId, "warn", "binance", `[VES chat] ${order.orderNumber}: error en mensaje de cierre (Compra): ${e.message}`, undefined, "ONZE");
    }
  }
}

// Lectura mínima y propia del chat de una orden -- NO reusa fetchMessages de
// chat-agent.ts a propósito (mismo motivo del header de este archivo: VES no
// depende de nada de ahí salvo normalizeOrder). Alcanza con lo que necesita
// hasComprobanteSince: quién mandó cada mensaje, si trae imagen, y cuándo.
async function fetchOrderMessagesVes(client: any, orderNumber: string): Promise<{ self: boolean; content: string; imageUrl: string | null; createTime: number }[]> {
  try {
    const res = await client.getChatMessages(orderNumber);
    const raw = res?.data ?? [];
    return raw.map((m: any) => ({
      self: !!m.self,
      content: String(m.content ?? ""),
      imageUrl: m.imageUrl ?? m.thumbnailUrl ?? null,
      createTime: Number(m.createTime ?? 0),
    }));
  } catch {
    return [];
  }
}

function hasComprobanteSince(msgs: { self: boolean; content: string; imageUrl: string | null; createTime: number }[], sinceMs: number): boolean {
  return msgs.some((m) => !m.self && m.createTime > sinceMs && (!!m.imageUrl || m.content.toLowerCase().includes("comprobant")));
}

// Pedido explícito del usuario (dic 2026): en Venta VES, cuando el comprador
// marca "Pagado" debe llegar un mensaje avisando que estamos validando el
// pago, y si a los 30s no mandó ningún comprobante, pedírselo. Mismo patrón
// de "reservar antes de mandar" que el resto de este archivo -- nunca se
// repite ninguno de los dos mensajes para la misma orden. paidAckSentAt
// sirve doble función: marca que ya se mandó el primer aviso, y es la
// referencia desde la que se cuentan los 30s de espera del comprobante.
export async function processVesPaymentAck(tenantId: number, client: any, label: string): Promise<void> {
  // VES es ONZE-only por ahora (ver AGENTS.md) -- nada que hacer para ZINPLE.
  if (label !== "ONZE") return;

  let liveOrders: any[] = [];
  try {
    const res = await client.getOrders({ page: 1, rows: 50, tradeType: "SELL" });
    liveOrders = res?.data ?? [];
  } catch (e: any) {
    await logBot(tenantId, "warn", "binance", `[VES chat] Error obteniendo órdenes (pago): ${e.message}`, undefined, "ONZE");
    return;
  }

  for (const raw of liveOrders) {
    const order = normalizeOrder(raw, "binance");
    if (!order.orderNumber) continue;
    if (order.tradeType !== "SELL") continue;
    if (order.fiat !== "VES") continue;
    if (new Date(order.createdAt).getTime() < VES_CHAT_LAUNCH_MS) continue; // orden de antes de este flujo -- nunca tocar

    const isPaid = order.status === "paid" || order.group === "paid";

    try {
      const existing = await prisma.p2PVesOrderState.findUnique({
        where: { tenantId_exchange_orderNumber: { tenantId, exchange: "binance", orderNumber: order.orderNumber } },
      });

      if (isPaid && !existing?.paidAckSentAt) {
        // Reclamo ATÓMICO -- mismo arreglo y mismo motivo que el resto del
        // archivo (evita mandar el aviso dos veces si dos ciclos se solapan).
        const claim = await prisma.p2PVesOrderState.updateMany({
          where: { tenantId, exchange: "binance", orderNumber: order.orderNumber, paidAckSentAt: null },
          data: { paidAckSentAt: new Date() },
        });
        let claimed = claim.count > 0;
        if (!claimed) {
          try {
            await prisma.p2PVesOrderState.create({
              data: { tenantId, exchange: "binance", orderNumber: order.orderNumber, paidAckSentAt: new Date() },
            });
            claimed = true;
          } catch {
            claimed = false;
          }
        }
        if (!claimed) continue; // ya se mandó, o alguien más lo está mandando ahora mismo

        await send(client, order.orderNumber, "¡Recibimos tu aviso de pago! ✅ Estamos validando la información.", tenantId);
        await logBot(tenantId, "info", "binance", `[VES chat] ${order.orderNumber}: aviso de pago recibido enviado`, undefined, "ONZE");
        continue;
      }

      if (isPaid && existing?.paidAckSentAt && !existing?.receiptReminderSentAt) {
        const waitUntilMs = new Date(existing.paidAckSentAt).getTime() + 30 * 1000;
        if (Date.now() < waitUntilMs) continue; // todavía no pasaron los 30s

        const msgs = await fetchOrderMessagesVes(client, order.orderNumber);
        if (hasComprobanteSince(msgs, new Date(existing.paidAckSentAt).getTime())) continue; // ya mandó comprobante, nada que pedir

        const claim = await prisma.p2PVesOrderState.updateMany({
          where: { tenantId, exchange: "binance", orderNumber: order.orderNumber, receiptReminderSentAt: null },
          data: { receiptReminderSentAt: new Date() },
        });
        if (claim.count === 0) continue; // alguien más lo está mandando ahora mismo

        await send(client, order.orderNumber, "¿Nos puedes enviar el comprobante del pago para agilizar la validación?", tenantId);
        await logBot(tenantId, "info", "binance", `[VES chat] ${order.orderNumber}: pedido de comprobante enviado (sin comprobante a los 30s)`, undefined, "ONZE");
      }
    } catch (e: any) {
      await logBot(tenantId, "warn", "binance", `[VES chat] ${order.orderNumber}: error en flujo de pago: ${e.message}`, undefined, "ONZE");
    }
  }
}

// Pedido explícito del usuario (dic 2026): en órdenes de COMPRA (nosotros
// pagamos Bs), al verificar quiere ver de una el método de pago que el
// VENDEDOR dejó cargado en Binance para esa orden -- NO su propia cuenta
// (eso es sendVesAccountOnVerify, de arriba, que es solo para Venta). Los
// datos salen directo de getUserOrderDetail (mismo endpoint que ya usa
// releaseAssets en binance-adapter.ts para leer selectedPayId), nunca se
// reescriben ni se interpretan con IA -- se devuelven tal cual los mandó
// Binance, para que un número de cuenta nunca corra riesgo de transcribirse
// mal. Extracción deliberadamente genérica (no se asumen nombres fijos de
// campo) porque un vendedor puede tener pago móvil, transferencia bancaria,
// u otro método -- cada uno trae campos distintos.
export async function getCounterpartyPaymentDetails(
  tenantId: number,
  client: any,
  orderNumber: string
): Promise<{ ok: boolean; details?: { label: string; value: string }[]; error?: string }> {
  const existing = await prisma.p2PVesOrderState.findUnique({
    where: { tenantId_exchange_orderNumber: { tenantId, exchange: "binance", orderNumber } },
  });
  if (existing?.buyPaymentDetails) {
    return { ok: true, details: existing.buyPaymentDetails as any };
  }

  // Reintento corto (dic 2026): reportado en vivo que a veces, justo después
  // de verificar, Binance todavía no tiene el método de pago seleccionado
  // listo para ESTE endpoint puntual (getUserOrderDetail) -- mismo patrón de
  // atraso entre endpoints de Binance ya confirmado antes en este proyecto
  // (ver AGENTS.md, punto 8, el lag entre listUserOrderHistory y la lectura
  // "en vivo"). Sin esto, un solo intento vacío hacía fallar toda la
  // verificación (sin mandar NINGÚN mensaje) aunque el dato estuviera
  // disponible 2 segundos después.
  let data: any = null;
  let payMethods: any[] = [];
  for (let attempt = 0; attempt < 3; attempt++) {
    if (attempt > 0) await new Promise((r) => setTimeout(r, 2000));
    const res = await client.getUserOrderDetail(orderNumber);
    data = res?.data;
    payMethods = Array.isArray(data?.payMethods) ? data.payMethods : [];
    if (payMethods.length > 0) break;
  }
  if (!data) {
    return { ok: false, error: "Binance no devolvió el detalle de la orden" };
  }

  await logBot(
    tenantId,
    "debug",
    "binance",
    `[VES Compra] ${orderNumber}: getUserOrderDetail crudo = ${JSON.stringify(data).slice(0, 2000)}`
  );

  const selectedPayId = data.selectedPayId;
  const selected =
    payMethods.find((m: any) => String(m.id ?? m.identifier ?? "") === String(selectedPayId)) ??
    payMethods[0];

  if (!selected) {
    return { ok: false, error: "La orden no tiene ningún método de pago asociado todavía" };
  }

  // Pedido explícito del usuario (dic 2026): quitar el volcado genérico de
  // TODOS los campos de Binance (incluía basura como "ICONURLCOLOR", una URL
  // de ícono sin ningún uso real) -- ahora es una lista blanca fija de 4
  // datos, en este orden exacto: Número de cuenta, Cédula de identidad,
  // Nombre, Monto a pagar. Binance nombra estos campos distinto según el
  // banco (ej. "ACCOUNT NUMBER", "ID NUMBER", "FULL NAME OF RECEIVER"), así
  // que se buscan por patrón, no por nombre exacto, tanto en `fields` (lista
  // de la UI de Binance) como en los campos planos del método de pago.
  const rawFields: any[] = Array.isArray(selected.fields) ? selected.fields : [];
  const findByPattern = (patterns: RegExp[]): string | null => {
    for (const f of rawFields) {
      const name = String(f.fieldName ?? f.name ?? f.label ?? "");
      const value = f.fieldValue ?? f.value;
      if (value == null || value === "") continue;
      if (patterns.some((p) => p.test(name))) return String(value);
    }
    for (const [key, rawValue] of Object.entries(selected)) {
      if (rawValue == null || rawValue === "" || typeof rawValue === "object") continue;
      if (patterns.some((p) => p.test(key))) return String(rawValue);
    }
    return null;
  };

  const accountNumber = findByPattern([/account\s*number/i, /^accountno$/i, /^payAccount$/i]);
  const idNumber = findByPattern([/id\s*number/i, /c[eé]dula/i, /identity/i]);
  const fullName = findByPattern([/full\s*name/i, /nombre/i, /receiver/i]);

  const details: { label: string; value: string }[] = [];
  if (accountNumber) details.push({ label: "Número de cuenta", value: accountNumber });
  if (idNumber) details.push({ label: "Cédula de identidad", value: idNumber });
  if (fullName) details.push({ label: "Nombre", value: fullName });

  const totalPrice = Number(data.totalPrice ?? 0);
  if (totalPrice > 0) {
    // Pedido explícito del usuario (dic 2026): siempre 2 decimales, TRUNCADO
    // (no redondeado) -- un tercer decimal (ej. "60.812,429") no corresponde
    // a como se paga en Bs reales.
    const totalPriceTruncated = Math.floor(totalPrice * 100) / 100;
    details.push({
      label: "Monto a pagar",
      value: `${totalPriceTruncated.toLocaleString("es-VE", { minimumFractionDigits: 2, maximumFractionDigits: 2 })} ${data.fiatUnit || "VES"}`,
    });
  }

  if (details.length === 0) {
    return { ok: false, error: "No se encontraron datos de pago en el método seleccionado" };
  }

  await prisma.p2PVesOrderState.upsert({
    where: { tenantId_exchange_orderNumber: { tenantId, exchange: "binance", orderNumber } },
    update: { buyPaymentDetails: details, buyPaymentDetailsAt: new Date() },
    create: { tenantId, exchange: "binance", orderNumber, buyPaymentDetails: details, buyPaymentDetailsAt: new Date() },
  });

  return { ok: true, details };
}
