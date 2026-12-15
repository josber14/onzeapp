// OKX tiene "IP whitelist" obligatoria en la API Key del programa P2P
// Merchant -- igual que Binance y Bybit, Vercel no ofrece una IP de salida
// fija, así que las llamadas autenticadas fallaban con
// {"msg":"...is not included in your API key's ... IP whitelist.","code":"50110"}.
//
// Arreglo: mismo droplet de DigitalOcean (IP fija 178.128.221.72) que ya usan
// Binance (puerto 443) y Bybit (puerto 8443), en su PROPIO puerto dedicado
// (8444) -- ver bybit-proxy.ts para por qué un puerto propio (no SNI
// compartido) es obligatorio: confirmado ahí que undici, al conectar contra
// una IP literal, no manda el SNI esperado y el request cae en el bloque
// equivocado de nginx.
//
// Mismo motivo que bybit-proxy.ts para NO usar variables de entorno: la URL
// del proxy y el certificado (autofirmado, público por definición) no son
// secretos, y Vercel confirmó (en vivo, con Binance/Bybit) que a veces
// arranca procesos del bot sin inyectar variables de entorno custom.
import { Agent, fetch as undiciFetch } from "undici";

const PROXY_URL = "https://178.128.221.72:8444";
const PROXY_SNI = "onze-okx-proxy"; // debe matchear el CN del cert autofirmado del proxy
const PROXY_CA = `-----BEGIN CERTIFICATE-----
MIIDEzCCAfugAwIBAgIUIaXA+aJatydVnCjfqrIxRtvZNZ4wDQYJKoZIhvcNAQEL
BQAwGTEXMBUGA1UEAwwOb256ZS1va3gtcHJveHkwHhcNMjYxMjE1MDYzMTUxWhcN
MzYxMjEyMDYzMTUxWjAZMRcwFQYDVQQDDA5vbnplLW9reC1wcm94eTCCASIwDQYJ
KoZIhvcNAQEBBQADggEPADCCAQoCggEBAKrr4LqwYd5cCsYJOKzBrmmUUGaHMiK6
E3xiNFWoxwD00YRpXas39TKarOChz+Jqyr6fIIqHJAfTTTuuLc/qscT1dChg9hze
aRehwr+YG6njw7xNM9U57ba9Ayy9aOOO8LwUOYEsw6AZdWoKGnQwZSfZHqvyjVFN
/sF/Q94JxbA00o4T2dSnf1urHZaia1UZvvvyOUpbPHBB/fF3WX+UucEUxfBlfH4p
CtF5CVBgdDXorVgcNE09ELchU0uKelzl+7TAotwahkKCsIh9X9h1lCaTi5quYsEI
JjoJTj0BE2lGozuCUfBgryEX5AFAXZ2hl+awBZfxSq8SBAo4bzOKWFUCAwEAAaNT
MFEwHQYDVR0OBBYEFB+IX7MPU+6cpnjHdrea4UBr3qsSMB8GA1UdIwQYMBaAFB+I
X7MPU+6cpnjHdrea4UBr3qsSMA8GA1UdEwEB/wQFMAMBAf8wDQYJKoZIhvcNAQEL
BQADggEBADi/K0uAEHHWLeAwOfJKmYLZLG2sTGrw1EhYcHVQg6tocHYXReHO5IEE
HBhpyCyibA6pHbAPIflvO0Br4pTk75zddmq4KggEQihMwof3YkYCmWqwITViqYCv
xQo8IDUp60RV8/ioqTtvvZLsXxkCljJolJ/t31Zrk9FZ9cNnY9Ly2fdaSbg/sZtP
baWNkbgSzX4ubgmqD9GHDiX2Iq61SOdIMNOzBykYIegSKmearhoyPqQIp7e65FjE
hSe4Ecn27xu4LinOaP2aFNYyrt3wPoUAWl5g6MK+rtsJ9AIj8SV2cWlhslWySKTK
n0jyCT0XZWfDZi/ThBW8LR9qN2rLRiI=
-----END CERTIFICATE-----`;

let cachedAgent: Agent | undefined;
function getProxyAgent(): Agent {
  if (!cachedAgent) {
    cachedAgent = new Agent({ connect: { ca: PROXY_CA, servername: PROXY_SNI } });
  }
  return cachedAgent;
}

// Base URL para armar las URLs de OKX (reemplaza el hardcode de
// "https://www.okx.com" en okx-adapter.ts).
export function okxApiBase(): string {
  return PROXY_URL;
}

// Mismo timeout + reintento único que binanceFetch/bybitFetch, por el mismo
// motivo: un socket muerto del pool del proxy no debe colgar la función
// entera hasta el límite de Vercel.
const DEFAULT_TIMEOUT_MS = 20000;

async function doFetch(url: string, opts: RequestInit): Promise<Response> {
  const signal = opts.signal ?? AbortSignal.timeout(DEFAULT_TIMEOUT_MS);
  return undiciFetch(url, { ...(opts as any), dispatcher: getProxyAgent(), signal }) as unknown as Promise<Response>;
}

export async function okxFetch(url: string, opts: RequestInit = {}): Promise<Response> {
  try {
    return await doFetch(url, opts);
  } catch (err: any) {
    if (err?.name === "TimeoutError" || err?.name === "AbortError") {
      return await doFetch(url, opts);
    }
    throw err;
  }
}
