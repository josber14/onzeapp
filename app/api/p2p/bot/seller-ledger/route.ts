import { NextRequest } from "next/server";
import { cookies } from "next/headers";
import { verifySessionToken } from "@/lib/session";
import { computeSellerLedger } from "@/lib/p2p-bot/seller-ledger";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

async function getSession() {
  const cookieStore = await cookies();
  const token = cookieStore.get("onze_session")?.value;
  return verifySessionToken(token);
}

// "Libro de ventas" -- solo lectura, lee las fotos que el ciclo del bot ya
// viene guardando (ver lib/p2p-bot/seller-ledger.ts). Ventanas soportadas:
// 2h / 12h / 24h / hoy (desde medianoche Chile).
export async function GET(req: NextRequest) {
  try {
    const session = await getSession();
    if (!session?.tenantId) {
      return Response.json({ ok: false, error: "No autorizado" }, { status: 401 });
    }

    const { searchParams } = new URL(req.url);
    const exchange = searchParams.get("exchange");
    if (exchange !== "bybit" && exchange !== "okx") {
      return Response.json({ ok: false, error: "exchange debe ser bybit u okx" }, { status: 400 });
    }
    const label = searchParams.get("label") || "ZINPLE";
    const fiat = (searchParams.get("fiat") || "CLP").toUpperCase();
    const window = searchParams.get("window") || "24h";

    let sinceMs: number;
    if (window === "hoy") {
      const now = new Date();
      const chileNow = new Date(now.toLocaleString("en-US", { timeZone: "America/Santiago" }));
      chileNow.setHours(0, 0, 0, 0);
      const offsetMs = now.getTime() - new Date(now.toLocaleString("en-US", { timeZone: "America/Santiago" })).getTime();
      sinceMs = chileNow.getTime() + offsetMs;
    } else {
      const hours = window === "2h" ? 2 : window === "12h" ? 12 : 24;
      sinceMs = Date.now() - hours * 60 * 60 * 1000;
    }

    const rows = await computeSellerLedger(session.tenantId, label, exchange, fiat, sinceMs);

    return Response.json({ ok: true, window, sinceMs, rows });
  } catch (e: any) {
    return Response.json({ ok: false, error: e.message || String(e) }, { status: 500 });
  }
}
