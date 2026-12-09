import { PrismaClient } from "@prisma/client";
import { PrismaPg } from "@prisma/adapter-pg";
import { Pool } from "pg";
import { encryptExchangeSecret, decryptExchangeSecret } from "@/lib/exchange-creds-crypto";

// Bug real confirmado en vivo (dic 2026): "Cerrar ciclo" (y otras rutas) se
// quedaban colgadas 300s sin ni siquiera llegar a loguear la primera
// consulta a Prisma -- no era Binance (esas respuestas volvían en 1-2s). La
// conexión de esta app usaba DIRECT_URL (el endpoint SIN "-pooler" de Neon,
// conexión directa al compute), ignorando DATABASE_URL (el endpoint CON
// "-pooler", pensado justo para aguantar muchas conexiones cortas y
// concurrentes como las que genera Vercel) -- el comentario de abajo sobre
// "max: 25" ya asumía que se estaba pasando por el pooler, pero el código
// no lo hacía. Con el cron del bot + 2 cuentas + varias pestañas, es fácil
// agotar el límite de conexiones DIRECTAS de Neon, y ahí la conexión se
// cuelga en vez de fallar con un error. Se invierte la prioridad para usar
// el pooler primero (DIRECT_URL queda de respaldo si DATABASE_URL no está
// definida). Nota histórica: en may 2026 esta app usó "sin pooler" a
// propósito (ver git log de este archivo) sin dejar anotada la razón
// exacta -- si esto reaparece como un error distinto (ej. "prepared
// statement" o similar), revertir este orden es 1 línea.
const rawConnectionString =
  process.env.DATABASE_URL || process.env.DIRECT_URL;

if (!rawConnectionString) {
  throw new Error("No está definida DIRECT_URL ni DATABASE_URL.");
}

// Bug real confirmado en vivo (dic 2026): se probó pasar
// idle_in_transaction_session_timeout como parámetro de ARRANQUE en
// "options" en la connection string (para que sobreviva al cambio de
// backend real que hace PgBouncer entre transacciones) -- Neon lo RECHAZA
// de plano en el endpoint pooler: "unsupported startup parameter in
// options... Please use unpooled connection". No es viable acá. Se
// confirmó además que el `SET` en tiempo de ejecución (ver pool.on
// "connect" más abajo) tampoco alcanza: una transacción quedó "idle in
// transaction" 4+ minutos con ese SET ya desplegado, porque PgBouncer
// (modo "transaction") puede asignar un backend real DISTINTO a cada
// transacción nueva sobre la misma conexión larga de nuestro Pool, y el
// SET solo aplicó al primer backend. La solución real está en
// killStuckIdleTransactions() más abajo -- un watchdog a nivel de
// aplicación, no una config de conexión.
const connectionString = rawConnectionString;

// Neon corta las conexiones que llevan un rato sin usarse. Sin estas
// opciones, node-postgres a veces entrega del pool una conexión que ya está
// muerta del lado de Neon y la consulta se queda esperando una respuesta que
// nunca llega -- bug real confirmado en vivo (ago 2026): el login se quedaba
// pegado en "Verificando..." para siempre en la instancia de dev con más
// tiempo corriendo. keepAlive detecta conexiones muertas más rápido,
// idleTimeoutMillis recicla las que llevan mucho tiempo sin usarse antes de
// que Neon las corte, y query_timeout asegura que si de todos modos cae en
// una conexión mala, la consulta falle en 20s en vez de colgarse para
// siempre (para que la UI muestre un error en vez de girar sin parar).
const pool = new Pool({
  connectionString,
  keepAlive: true,
  connectionTimeoutMillis: 10_000,
  idleTimeoutMillis: 30_000,
  query_timeout: 20_000,
  // Bug real confirmado en vivo (sep 2026): sin este límite explícito,
  // node-postgres usa el default de 10 conexiones por Pool -- con varios
  // crons corriendo (cada 1-5 min) más el tráfico real de 2 cuentas al
  // mismo tiempo, se llegó a agotar ese límite: /api/p2p/capacity tardó
  // 10.8s (justo el connectionTimeoutMillis de arriba) y terminó en un 500
  // por no conseguir una conexión libre a tiempo. Neon (vía el endpoint
  // "-pooler") soporta bastantes más conexiones lógicas que esto -- 25 da
  // margen real sin exagerar.
  max: 25,
});
pool.on("error", (err) => {
  console.error("Postgres pool error (conexión inactiva):", err);
});
// Bug real confirmado en vivo (dic 2026, con pg_stat_activity): varias veces
// una transacción quedó "idle in transaction" (BEGIN + UPDATE ya corrido,
// esperando el COMMIT que nunca llegó -- típicamente porque el cliente que
// la abrió se desconectó a medio camino, ej. una función de Vercel cortada
// o el navegador cerrando el fetch). query_timeout de arriba NO protege
// contra esto: solo corta la espera si el CLIENTE sigue vivo, pero acá el
// cliente ya no existe. Una transacción así se queda colgada sosteniendo el
// lock de una fila de P2PBotAd indefinidamente (minutos, a veces más),
// bloqueando en cadena cualquier otro guardado a esa misma fila -- síntoma
// real: los campos de "Margen de ganancia"/"Techo máximo" del panel se
// quedaban pegados en amarillo/rojo sin motivo aparente. Se necesitó matar
// la sesión a mano con pg_terminate_backend más de una vez. idle_in_
// transaction_session_timeout hace que POSTGRES MISMO corte esa sesión sola
// a los 15s de quedar así -- nunca debería tardar más que eso en condiciones
// normales (es un solo UPDATE), así que no afecta nada legítimo.
pool.on("connect", (client) => {
  client.query("SET idle_in_transaction_session_timeout = 15000").catch((e) => {
    console.error("No se pudo fijar idle_in_transaction_session_timeout:", e);
  });
});
const adapter = new PrismaPg(pool);

// apiKey/secretKey/passphrase de BinanceCredentials/BybitCredentials/OkxCredentials
// se cifran en reposo (ver lib/exchange-creds-crypto.ts). Este extension es el
// único punto donde se cifra/descifra, para no tener que tocar cada uno de los
// ~17 lugares del bot que leen/escriben estas tablas directo con prisma.
const CRED_MODELS = new Set(["BinanceCredentials", "BybitCredentials", "OkxCredentials", "PartnerAccount"]);
const CRED_FIELDS = ["apiKey", "secretKey", "passphrase"] as const;

function encryptDataObject(data: unknown) {
  if (!data || typeof data !== "object") return;
  const obj = data as Record<string, unknown>;
  for (const f of CRED_FIELDS) {
    if (typeof obj[f] === "string" && obj[f]) obj[f] = encryptExchangeSecret(obj[f] as string);
  }
}

function decryptResultObject(row: unknown) {
  if (!row || typeof row !== "object") return;
  const obj = row as Record<string, unknown>;
  for (const f of CRED_FIELDS) {
    if (typeof obj[f] === "string" && obj[f]) obj[f] = decryptExchangeSecret(obj[f] as string);
  }
}

function buildClient() {
  const base = new PrismaClient({ adapter, log: ["error", "warn"] });
  return base.$extends({
    query: {
      $allModels: {
        async $allOperations({ model, operation, args, query }) {
          if (model && CRED_MODELS.has(model)) {
            const a = args as Record<string, unknown>;
            if (operation === "create" || operation === "update") {
              encryptDataObject(a.data);
            } else if (operation === "upsert") {
              encryptDataObject(a.create);
              encryptDataObject(a.update);
            }
          }
          const result = await query(args);
          if (model && CRED_MODELS.has(model)) {
            if (Array.isArray(result)) result.forEach(decryptResultObject);
            else decryptResultObject(result);
          }
          return result;
        },
      },
    },
  });
}

const globalForPrisma = globalThis as unknown as {
  prisma: ReturnType<typeof buildClient> | undefined;
};

export const prisma = globalForPrisma.prisma ?? buildClient();

if (process.env.NODE_ENV !== "production") {
  globalForPrisma.prisma = prisma;
}

// Watchdog real contra "idle in transaction" colgado (dic 2026) -- ver el
// comentario de más arriba sobre por qué un SET/startup-param de conexión no
// alcanza con el endpoint pooler de Neon. Esto corta cualquier sesión que
// lleve más de 20s en ese estado, SIN importar qué la dejó así (un cliente
// desconectado a medio camino, una función de Vercel cortada, etc.) -- un
// UPDATE normal de un solo campo nunca se acerca a ese tiempo, así que esto
// nunca toca una transacción legítima en curso. Se llama desde el handler
// PUT de /api/p2p/bot/ads (el punto real donde se vio la contención en
// vivo), antes de cada guardado -- barato (una consulta a pg_stat_activity)
// y evita que haga falta entrar a mano con pg_terminate_backend cada vez.
let lastWatchdogRun = 0;
export async function killStuckIdleTransactions() {
  const now = Date.now();
  // No más de una vez cada 5s -- no hace falta correrlo en cada request
  // individual si ya corrió hace instantes.
  if (now - lastWatchdogRun < 5_000) return;
  lastWatchdogRun = now;
  try {
    const killed: any[] = await prisma.$queryRawUnsafe(`
      select pg_terminate_backend(pid) as terminated, pid
      from pg_stat_activity
      where datname = current_database()
        and state = 'idle in transaction'
        and now() - state_change > interval '20 seconds'
    `);
    if (killed.length > 0) {
      console.warn("[killStuckIdleTransactions] sesiones colgadas cortadas:", killed);
    }
  } catch (e) {
    console.error("[killStuckIdleTransactions] error:", e);
  }
}