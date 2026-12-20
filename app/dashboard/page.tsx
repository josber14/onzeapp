import { cookies } from "next/headers";
import { verifySessionToken } from "@/lib/session";
import { prisma } from "@/lib/prisma";
import LogoutButton from "@/components/logout-button";

export default async function DashboardPage() {
  const cookieStore = await cookies();
  const token = cookieStore.get("onze_session")?.value || null;
  const session = verifySessionToken(token);

  const isAdmin =
    session?.role === "super_admin_global" ||
    session?.role === "super_admin_cliente";

  let panelSrc = "/onze-panel.html";

  let operatorMode = "";
  let dataSourceMode = "";
  let percentageRate = "";
  let partnerSharePercent = "";
  let tenantId = session?.tenantId ?? "";

  if (session?.userId) {
    const user = await prisma.user.findUnique({
      where: { id: session.userId },
      select: {
        operatorMode: true,
        dataSourceMode: true,
        percentageRate: true,
        partnerSharePercent: true,
      },
    });

    operatorMode = user?.operatorMode || "";
    dataSourceMode = user?.dataSourceMode || "";
    percentageRate =
      user?.percentageRate !== null && user?.percentageRate !== undefined
        ? String(user.percentageRate)
        : "";
    partnerSharePercent =
      user?.partnerSharePercent !== null && user?.partnerSharePercent !== undefined
        ? String(user.partnerSharePercent)
        : "";
  }

  const params = new URLSearchParams();

  if (session?.tenantId) {
    const [settings, tenant] = await Promise.all([
      prisma.tenantSettings.findUnique({
        where: { tenantId: session.tenantId },
        select: { sheetUrl: true },
      }),
      prisma.tenant.findUnique({
        where: { id: session.tenantId },
        select: { p2pMultiAccount: true, skipoEnabled: true, hasOnzeCoreBusiness: true },
      }),
    ]);

    if (settings?.sheetUrl) {
      params.set("sheetUrl", settings.sheetUrl);
    }

    // Pedido explícito del usuario (ago 2026), pensando el sistema como
    // vendible a otros clientes: el selector ONZE/ZINPLE y la pestaña
    // Skipo del panel P2P son específicos del negocio de ONZE -- se
    // muestran solo si el tenant los tiene habilitados.
    params.set("p2pMultiAccount", tenant?.p2pMultiAccount ? "1" : "0");
    params.set("skipoEnabled", tenant?.skipoEnabled ? "1" : "0");
    // Inicio, Noticias, Dashboard/Calculadora ONZE en modo completo, AKI
    // TRANSFERS, Clientes USDT -- el resto de las líneas de negocio de
    // ONZE que no son el bot P2P vendible.
    params.set("hasOnzeCoreBusiness", tenant?.hasOnzeCoreBusiness ? "1" : "0");
  }

  if (session?.role) {
    params.set("role", session.role);
  }

  if (tenantId !== null && tenantId !== undefined && tenantId !== "") {
    params.set("tenantId", String(tenantId));
  }

  if (!isAdmin) {
    params.set("operatorMode", operatorMode || "libre");
  }

  if (dataSourceMode) {
    params.set("dataSourceMode", dataSourceMode);
  }

  if (percentageRate) {
    params.set("percentageRate", percentageRate);
  }

  if (partnerSharePercent) {
    params.set("partnerSharePercent", partnerSharePercent);
  }

  params.set("_v", String(Date.now()));

  const query = params.toString();
  panelSrc = query ? `/api/panel?${query}` : "/api/panel";

  return (
    <main className="min-h-screen" style={{background: "linear-gradient(180deg, #05070c 0%, #0a0d14 100%)"}}>
      <div className="px-6 py-4" style={{background: "radial-gradient(130% 150% at 12% -10%, rgba(45,212,255,.06), transparent 55%), linear-gradient(90deg, rgba(7,9,14,0.95) 0%, rgba(10,13,20,0.95) 100%)", borderBottom: "1px solid rgba(45,212,255,0.14)"}}>
        <div className="mx-auto flex w-full max-w-[1600px] items-center justify-between">
          <div>
            <h1 className="text-xl font-bold" style={{color: "#f8fafc", letterSpacing: "0.5px"}}>
              Panel de control de ONZE
            </h1>
            <p className="text-xs" style={{color: "#8aa0ba"}}>
              Calculadora y panel operativo
            </p>
          </div>

          <div className="flex flex-wrap gap-3">
            {isAdmin && (
              <a
                href="/admin"
                target="_blank"
                rel="noopener noreferrer"
                className="rounded-lg px-4 py-2 text-sm font-semibold transition" style={{background: "rgba(45,212,255,0.1)", border: "1px solid rgba(45,212,255,0.3)", color: "#2dd4ff"}}
              >
                Ir a admin
              </a>
            )}

            <LogoutButton />
          </div>
        </div>
      </div>

      <div className="mx-auto w-full max-w-[1600px] px-0 py-2 sm:px-4 sm:py-4">
        <div className="overflow-hidden rounded-none sm:rounded-2xl" style={{border: "1px solid rgba(45,212,255,0.15)", background: "transparent", boxShadow: "0 10px 40px rgba(0,0,0,0.5)"}}>
          <iframe
            src={panelSrc}
            title="ONZE Panel"
            className="h-[calc(100dvh-120px)] w-full"
          />
        </div>
      </div>
    </main>
  );
}
