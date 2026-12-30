
/* ===== ONZE P2P BOT ===== */
(function(){
  // dic 2026, bug real confirmado en vivo: el usuario reportó que "Margen de
  // ganancia (%)" se puso solo en un número absurdo (1041) "cuando actualicé"
  // -- sin haber tocado nada. Causa real: al recargar la página, el propio
  // NAVEGADOR restaura el valor que tenía cada <input> antes del refresh (es
  // un comportamiento nativo de Chrome/Firefox, independiente del atributo
  // "value" que el servidor manda en el HTML) y dispara un evento "input" al
  // hacerlo. Nuestros campos de "Techo máximo"/"Margen de ganancia" escuchan
  // ESE MISMO evento para recalcularse entre sí (botUpdateMarginFromCeiling)
  // -- si el navegador restaura un valor viejo/distinto de golpe, dispara el
  // cálculo cruzado con datos que todavía no terminaron de sincronizarse,
  // produciendo un % sin sentido, SIN que el usuario haya escrito nada.
  // Mientras esta bandera es true (primer ~1.5s tras cargar el script), esos
  // recálculos automáticos se ignoran -- ningún humano puede hacer un click
  // real tan rápido, así que no afecta el uso normal.
  window.__p2pPanelJustLoaded = true;
  setTimeout(function(){ window.__p2pPanelJustLoaded = false; }, 1500);
  let botSelectedExchange = "binance";
  // Cronómetros del ciclo en vivo, UNO POR CUENTA (label) -- Bybit/OKX
  // siempre corren bajo "ONZE" (cuenta única) mientras Binance puede correr
  // bajo "ONZE" o "ZINPLE". Antes había un solo cronómetro compartido para
  // todo el panel: si Binance corría bajo ZINPLE y el usuario entraba a la
  // pestaña Bybit (que fuerza "ONZE") y tocaba Iniciar/Detener, el código
  // veía una cuenta distinta a la que estaba corriendo y apagaba el único
  // cronómetro que existía -- dejando a Binance/ZINPLE sin nadie pidiéndole
  // ciclos al servidor, aunque en la base de datos siguiera "activo". Bug
  // real confirmado en vivo (ago 2026): "al cambiar a Bybit se para
  // Binance, y al volver a Binance se para Bybit". Con un cronómetro por
  // cuenta, entrar/salir de las pestañas Binance/Bybit nunca toca el
  // cronómetro de la otra cuenta.
  // Forma: { [label]: { active, timer, chatActive, chatTimer } }
  let botCyclesByLabel = {};
  function getBotCycleEntry(label){
    const key = label || "ONZE";
    if(!botCyclesByLabel[key]) botCyclesByLabel[key] = { active: false, timer: null, chatActive: false, chatTimer: null };
    return botCyclesByLabel[key];
  }
  function botStopCycleForLabel(label){
    const entry = botCyclesByLabel[label || "ONZE"];
    if(!entry) return;
    entry.active = false;
    entry.chatActive = false;
    if(entry.timer) clearTimeout(entry.timer);
    entry.timer = null;
    if(entry.chatTimer) clearTimeout(entry.chatTimer);
    entry.chatTimer = null;
  }
  // Cronómetro local del contador "Límite Binance" — el dato real (resetEnMs)
  // solo llega cada vez que responde /api/p2p/bot/cycle (varios segundos entre
  // respuestas, no cada 1s), así que mostrarlo directo se ve "pegado" y salta.
  // Este timer cuenta hacia atrás cada segundo en el navegador, resincronizado
  // con el servidor en cada respuesta nueva (botRateLimitResetAt).
  let botRateLimitResetAt = 0;
  let botRateLimitHidden = false;
  let botRateLimitTickTimer = null;
  function botRateLimitTick(){
    const el = document.getElementById('botKpiRateLimitSub');
    if(!el) return;
    if(botRateLimitHidden){
      el.textContent = '🔒 anuncio oculto (recuperando)';
      el.style.color = '#ef4444';
      return;
    }
    const resetS = Math.max(0, Math.round((botRateLimitResetAt - Date.now()) / 1000));
    el.textContent = resetS > 0 ? 'libera cupo en ' + resetS + 's' : 'con cupo libre';
    el.style.color = '#64748b';
  }
  if(!botRateLimitTickTimer) botRateLimitTickTimer = setInterval(botRateLimitTick, 1000);

function addP2PBotStyles(){
  if(document.getElementById("onze-bot-styles")) return;
  // Fuentes del monitor "En vivo" en modo "controlador DJ físico" (dic 2026,
  // pedido explícito del usuario, mockup aprobado) -- Oswald (condensada,
  // tipo serigrafía de hardware) para etiquetas, Share Tech Mono (carácter
  // de pantalla LCD) para los números en vivo. Igual de reversible que el
  // resto: basta con quitar este <link> y las reglas .dj-* para volver atrás.
  if(document.getElementById("onze-dj-font")) document.getElementById("onze-dj-font").remove();
  if(!document.getElementById("onze-dj-font-2")){
    const fontLink = document.createElement("link");
    fontLink.id = "onze-dj-font-2";
    fontLink.rel = "stylesheet";
    fontLink.href = "https://fonts.googleapis.com/css2?family=Oswald:wght@500;600;700&family=Share+Tech+Mono&display=swap";
    document.head.appendChild(fontLink);
  }
  const style = document.createElement("style");
  style.id = "onze-bot-styles";
  style.textContent = `
    /* ===== TRADING DASHBOARD THEME ===== */
    .bot-view-inner{display:flex;flex-direction:column;gap:16px;}
    /* "esto quiero que vaya uno abajo del otro" (dic 2026, pedido explícito
       del usuario sobre la tarjeta Exchange): antes Binance/Bybit quedaban
       lado a lado y OKX solo abajo (flex-wrap) -- ahora los 3 van siempre
       en columna, uno debajo del otro. */
    .bot-exchange-tabs{display:flex;flex-direction:column;gap:6px;}
    .bot-exchange-btn{display:inline-flex;align-items:center;gap:8px;padding:10px 18px;border-radius:12px;border:1px solid rgba(148,163,184,.12);background:rgba(28,29,36,.5);color:#94a3b8;cursor:pointer;font-weight:700;font-size:13px;transition:all .15s;font-family:inherit;backdrop-filter:blur(8px);}
    .bot-exchange-btn:hover{border-color:rgba(148,163,184,.3);background:rgba(28,29,36,.7);color:#e2e8f0;}
    .bot-exchange-btn.active{border-color:#34d399;background:linear-gradient(145deg,#06200f,#030f08);color:#aef7d4;box-shadow:inset 2px 2px 5px rgba(0,0,0,.7), inset -1px -1px 2px rgba(255,255,255,.03), 0 0 4px rgba(52,211,153,.9), 0 0 16px rgba(52,211,153,.45);text-shadow:0 0 8px rgba(52,211,153,.7);}
    .bot-exchange-btn img,.bot-exchange-btn svg{width:20px;height:20px;flex:0 0 auto;border-radius:3px;}
    .bot-exchange-btn .exchange-label{font-size:12px;}
    .bot-control-row{display:flex;align-items:center;gap:8px;flex-wrap:wrap;padding:12px 16px;background:rgba(28,29,36,.35);border:1px solid rgba(148,163,184,.08);border-radius:14px;backdrop-filter:blur(8px);}
    .bot-control-row .btn{font-size:12px;padding:8px 18px;border-radius:8px;font-weight:700;letter-spacing:.2px;}
    .bot-buyprice-card{display:inline-flex;align-items:center;gap:12px;padding:6px 16px 6px 14px;border-radius:10px;background:linear-gradient(135deg,rgba(16,185,129,.08),rgba(16,185,129,.02));border:1px solid rgba(16,185,129,.15);margin-left:auto;}
    .bot-buyprice-card .ticker{display:flex;flex-direction:column;gap:1px;}
    .bot-buyprice-card .label{font-size:9px;color:#6ee7b7;font-weight:600;text-transform:uppercase;letter-spacing:.5px;}
    .bot-buyprice-card .value{font-size:20px;font-weight:900;color:#34d399;line-height:1.1;font-variant-numeric:tabular-nums;}
    .bot-buyprice-card .unit{font-size:10px;color:#6ee7b7;font-weight:600;margin-left:1px;}
    .bot-buyprice-card .provider{font-size:10px;color:#64748b;}
    @keyframes botTicker{0%{opacity:1;}50%{opacity:.5;}100%{opacity:1;}}
    .bot-buyprice-card .ticker.pulse{animation:botTicker 2s ease-in-out infinite;}
    .bot-section{margin-top:8px;}
    .bot-section-title{font-size:13px;font-weight:700;color:#e2e8f0;margin:0 0 10px;display:flex;align-items:center;gap:8px;letter-spacing:.2px;}
    .bot-section-title .badge{font-size:9px;background:rgba(99,102,241,.15);color:#818cf8;padding:2px 8px;border-radius:8px;font-weight:500;}

    /* KPI Cards -- "todo esto nuevo con el mismo diseño que ya venimos
       haciendo" (dic 2026, pedido explícito del usuario): mismo fondo casi
       negro y tipografía (Oswald/Share Tech Mono) que las celdas DJ
       (.dj-cell más abajo), sin cambiar los ids/clases que usa el JS. */
    .bot-kpi-grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(130px,1fr));gap:8px;background:radial-gradient(135% 160% at 50% -14%, #1b1c22 0%, #0c0c10 55%, #020203 100%);border:1px solid #2b2b35;border-radius:13px;padding:12px;}
    .bot-kpi{display:flex;flex-direction:column;padding:8px 10px;background:rgba(255,255,255,.015);border:1px solid rgba(148,163,184,.08);border-radius:8px;transition:border-color .15s;min-width:0;}
    .bot-kpi:hover{border-color:rgba(148,163,184,.18);}
    .bot-kpi .kpi-label{font-family:'Oswald',sans-serif;font-size:9px;font-weight:700;letter-spacing:1px;text-transform:uppercase;color:#5b6b85;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;}
    .bot-kpi .kpi-value{font-family:'Share Tech Mono','SFMono-Regular',Menlo,monospace;font-weight:700;font-variant-numeric:tabular-nums;font-size:17px;line-height:1.15;color:#cbd5e1;margin-top:3px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;}
    .bot-kpi .kpi-sub{font-family:'Oswald',sans-serif;font-size:10px;color:#5b6b85;margin-top:3px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;}
    .bot-kpi .kpi-trend{font-size:10px;font-weight:600;margin-top:2px;}
    /* Collage de control (Exchange/Control/Cuenta), dic 2026 -- misma
       pantalla DJ (.dj-display) que el resto del panel, con un cuadro por
       función en vez de controles sueltos al lado del título. */
    .dj-header-display{position:relative;background:radial-gradient(135% 160% at 50% -14%, #1b1c22 0%, #0c0c10 55%, #020203 100%);border-radius:16px;padding:14px;border:1px solid #2b2b35;box-shadow:0 0 0 1px rgba(0,0,0,.4), 0 14px 26px -14px rgba(0,0,0,.75), inset 0 0 0 1px rgba(255,255,255,.03);}
    .dj-header-grid{display:grid;grid-template-columns:1.1fr 1fr 0.9fr 0.8fr 1.2fr;gap:10px;align-items:stretch;}
    @media (max-width:860px){ .dj-header-grid{grid-template-columns:1fr;} }
    /* "en el tlfno de mi operadora la parte arriba de cuenta y pais se le
       unen" (dic 2026, bug real reportado por el usuario): en celulares que
       renderizan el panel más ancho que el punto de quiebre de arriba (ej.
       "Solicitar sitio de escritorio" o un viewport grande), las 5 cajas de
       Exchange/Control/Cuenta/País/Estado siguen una al lado de la otra --
       los botones ONZE/ZINPLE y CLP/VES, sin flex-wrap, no entraban en el
       ancho angosto de sus cajas "Cuenta"/"País" y se salían por encima de
       la caja vecina (se veían "unidos"). flex-wrap (en el HTML de
       #botAcctSwitcher/#botPairSwitcher) ya evita que se salgan -- acá se
       encoge el botón para que, aun en una caja angosta, quepan los 2 lado a
       lado en vez de forzar el wrap casi siempre. */
    @media (max-width:860px){ .bot-acct-btn,.bot-pair-btn{padding:5px 9px !important;font-size:11px !important;} }
    .dj-header-box{background:rgba(255,255,255,.015);border:1px solid rgba(148,163,184,.08);border-radius:10px;padding:10px 12px;display:flex;flex-direction:column;gap:8px;min-width:0;}
    /* "para rellenar esos vacios vamos a ponerle como diseño algo de subir
       o bajar volumen o la perrilla q uno le da vuelta para subir o bajar
       el bajo. esto es solo diseño visual" (dic 2026, pedido explícito del
       usuario) -- perilla tipo knob de mezcladora, puramente decorativa
       (no está atada a ningún valor real), para llenar el espacio vacío
       que dejaron las tarjetas Cuenta/País al separarse. Color vía
       --knob-accent/--knob-accent-solid, uno por tarjeta. */
    /* "esta tambien hazle lo mismo mejorala algo mas real" (dic 2026,
       pedido explícito del usuario -- mismo pulido que se le dio al fader):
       más tonos de degradé para simular curvatura real, un aro bisel
       (sombra inset extra) simulando el borde físico del knob, y el
       indicador con punta más brillante (como metal/plástico que agarra
       luz), en vez del plano de antes. */
    .dj-deco-knob{position:relative;width:44px;height:44px;flex:0 0 auto;border-radius:50%;margin-top:auto;margin-bottom:6px;align-self:center;background:radial-gradient(circle at 32% 26%, #6b6f7b 0%, #3a3d48 32%, #17181c 72%, #0b0c0e 100%);box-shadow:0 4px 8px rgba(0,0,0,.65), inset 0 1px 0 rgba(255,255,255,.1), inset 0 -6px 8px rgba(0,0,0,.6), inset 0 0 0 3px rgba(0,0,0,.45);}
    .dj-deco-knob::before{content:"";position:absolute;inset:-4px;border-radius:50%;border:2px solid var(--knob-accent);box-shadow:0 0 10px var(--knob-accent), inset 0 0 6px rgba(0,0,0,.4);}
    .dj-deco-knob::after{content:"";position:absolute;top:7px;left:50%;width:3px;height:13px;border-radius:1.5px 1.5px 50% 50%;background:linear-gradient(180deg, var(--knob-accent-solid), rgba(255,255,255,.85));box-shadow:0 0 6px var(--knob-accent-solid);transform:translateX(-50%) rotate(-30deg);transform-origin:50% 16px;}
    /* "en ese espacio de la derecha vas a poner el dieño q es la perilla
       que sube y baja" (dic 2026, pedido explícito del usuario, foto de
       referencia de un fader real de mixer) -- fader vertical puramente
       decorativo (no controla nada real), para la tarjeta Cuenta. */
    /* "como hacemos para que la visual sea muy igual a q te mando en la
       foto y no asi tan generico" (dic 2026, pedido explícito del usuario,
       segunda vuelta sobre el fader -- la primera versión era muy plana/
       genérica comparada con la foto real de un fader de mixer): más
       groove en el track (ranura oscura, no una simple línea), cap con
       degradé metálico de 3 tonos + borde superior brillante (como una
       pieza de plástico/metal real) + ranuras de agarre + la línea de
       acento movida a near el borde inferior del cap, como en la foto. */
    .dj-deco-fader{position:relative;width:32px;height:72px;flex:0 0 auto;margin-top:auto;margin-bottom:4px;display:flex;justify-content:center;}
    .dj-deco-fader-track{position:relative;width:6px;height:100%;border-radius:3px;background:linear-gradient(90deg,#000 0%,#262832 48%,#000 100%);box-shadow:inset 0 0 3px rgba(0,0,0,.95), inset 1px 0 0 rgba(255,255,255,.05), 0 1px 2px rgba(0,0,0,.4);}
    .dj-deco-fader-cap{position:absolute;top:36%;width:28px;height:17px;border-radius:5px;background:linear-gradient(180deg,#575a64 0%,#34363e 45%,#17181c 100%);border-top:1px solid rgba(255,255,255,.25);box-shadow:0 4px 7px rgba(0,0,0,.65), inset 0 -4px 5px rgba(0,0,0,.5);}
    .dj-deco-fader-cap::before{content:"";position:absolute;left:5px;right:5px;top:4px;height:5px;border-radius:2px;background:repeating-linear-gradient(90deg, rgba(0,0,0,.4) 0px, rgba(0,0,0,.4) 1px, transparent 1px, transparent 3px);}
    /* "q ese puedan mover q tenga efecto real" (dic 2026, pedido explícito
       del usuario): el cap de los faders interactivos (dentro de
       .dj-deco-fader-interactive, ver initDecoFaders más abajo) se puede
       arrastrar de verdad con mouse o dedo -- cursor de agarre + sin
       selección de texto mientras se arrastra. */
    .dj-deco-fader-interactive .dj-deco-fader-cap{cursor:grab;user-select:none;touch-action:none;}
    .dj-deco-fader-interactive .dj-deco-fader-cap:active{cursor:grabbing;}
    .dj-deco-fader-cap::after{content:"";position:absolute;left:50%;bottom:2.5px;width:18px;height:2.5px;border-radius:1px;background:var(--fader-accent);box-shadow:0 0 7px var(--fader-accent), 0 0 2px var(--fader-accent);transform:translateX(-50%);}
    /* "aca igual" (dic 2026, mismo pedido sobre la tarjeta Control): antes
       Iniciar/Detener quedaban lado a lado y Panel P2P solo abajo -- ahora
       los 3 botones van siempre en columna, uno debajo del otro. */
    .dj-header-box .bot-control-row{padding:0;background:none;border:none;backdrop-filter:none;flex-direction:column;align-items:stretch;}
    .dj-header-box .bot-control-row .btn{width:100%;}
    .dj-header-box .bot-control-row .btn{padding:7px 12px;font-size:11px;}
    /* "esta tarjeta que sea tipo como la pantalla que trae el display donde
       se ven los nombres de la musica" (dic 2026, pedido explícito del
       usuario) -- misma idea que .dj-screen (pantalla LCD oscura con brillo
       cian tenue), para que "Estado" se vea como un display real en vez de
       una tarjeta plana con una pastilla adentro. */
    .dj-lcd-screen{position:relative;flex:1;min-height:0;display:flex;flex-direction:column;justify-content:center;background:radial-gradient(130% 150% at 12% -10%, rgba(45,212,255,.08), transparent 55%), #070a10;border:1px solid #1a1d26;border-radius:8px;padding:10px 12px;box-shadow:inset 0 2px 6px rgba(0,0,0,.6), inset 0 0 0 1px rgba(0,0,0,.4);overflow:hidden;}
    .dj-lcd-screen::after{content:"";position:absolute;inset:0;pointer-events:none;background:repeating-linear-gradient(0deg, rgba(255,255,255,.015) 0px, rgba(255,255,255,.015) 1px, transparent 1px, transparent 3px);}
    /* "cambiale el diseño de escrito pues tipo bot activos y salen los 3
       uno abajo del otro. ponle bastante diseño" (dic 2026, pedido
       explícito del usuario) -- título fijo + una fila propia por exchange,
       con su propio punto LED (apagado/gris en reposo, verde y pulsando
       cuando ese exchange puntual tiene el bot corriendo), en vez de un
       párrafo de texto que se cortaba mal. */
    .dj-lcd-title{position:relative;z-index:1;font-family:'Oswald',sans-serif;font-size:9px;font-weight:700;letter-spacing:1.8px;text-transform:uppercase;color:#3d4a60;margin-bottom:7px;}
    .dj-lcd-exchange-list{position:relative;z-index:1;display:flex;flex-direction:column;gap:4px;}
    .dj-lcd-exchange-row{display:flex;align-items:center;gap:8px;padding:3px 7px;border-radius:5px;background:rgba(52,211,153,.09);}
    .dj-lcd-exchange-dot{width:7px;height:7px;border-radius:50%;flex:0 0 auto;background:#22e8a0;box-shadow:0 0 9px 2px rgba(34,232,160,.8);animation:pulse-dot 1.5s infinite;}
    .dj-lcd-exchange-name{font-family:'Share Tech Mono','SFMono-Regular',Menlo,monospace;font-size:12px;font-weight:700;letter-spacing:.4px;color:#4ade80;text-shadow:0 0 7px rgba(74,222,128,.5);}
    .dj-lcd-exchange-empty{display:none;font-family:'Share Tech Mono','SFMono-Regular',Menlo,monospace;font-size:12px;color:#3d4a60;padding:3px 7px;}
    .dj-lcd-exchange-empty.shown{display:block;}

    /* "los botones de esa parte de arriba que sea asi de colores y como con
       efecto 3d q se vea como el boton hacia fuera y si se unde es porque
       estas en esa opcion si estas en otra ese boton sale hacia arriba"
       (dic 2026, pedido explícito del usuario, mockup de controlador DJ
       físico) -- las 3 familias de botones selectores (Exchange, cuenta
       ONZE/ZINPLE, par CLP/VES) ganan relieve: "afuera" (sin seleccionar) =
       sombra que simula un botón saliente; "adentro" (seleccionado) =
       sombra hundida + se corre 1px hacia abajo, como si estuviera
       físicamente presionado. El color de cada familia (azul Exchange,
       cian cuenta, verde par) se mantiene igual que antes, solo se le suma
       el relieve. */
    /* "los botones te pedi q fueran como la foto q te mande" (dic 2026,
       segundo pedido explícito -- el primer intento con solo sombra no
       alcanzó): ahora se parece más a la foto real de los pads del
       controlador -- borde de color brillante + glow hacia afuera cuando
       está encendido/seleccionado (como SYNC/CUE/PLAY en la foto), cara
       oscura con un borde apagado cuando no está seleccionado. El de
       "presionado" (seleccionado) sigue hundiéndose (sombra inset + 1px
       hacia abajo), el de "afuera" (no seleccionado) sigue saliente. */
    .bot-exchange-btn{border:1.5px solid rgba(148,163,184,.18);background:linear-gradient(145deg,#1c1d24,#121318);box-shadow:2px 2px 5px rgba(0,0,0,.5), -1px -1px 3px rgba(255,255,255,.03), inset 0 1px 0 rgba(255,255,255,.05);}
    .bot-exchange-btn.active{border-color:#2dd4ff;background:linear-gradient(145deg,#0a1820,#060d12);color:#baf2ff;box-shadow:inset 2px 2px 6px rgba(0,0,0,.65), inset -1px -1px 3px rgba(255,255,255,.03), 0 0 4px rgba(45,212,255,.9), 0 0 18px rgba(45,212,255,.45);transform:translateY(1px);text-shadow:0 0 8px rgba(45,212,255,.7);}

    /* Status Indicator */
    .bot-status-indicator{display:inline-flex;align-items:center;gap:8px;padding:5px 14px;border-radius:999px;font-size:12px;font-weight:700;letter-spacing:.2px;}
    .bot-status-indicator.running{color:#34d399;background:rgba(52,211,153,.1);border:1px solid rgba(52,211,153,.2);}
    .bot-status-indicator.stopped{color:#94a3b8;background:rgba(148,163,184,.08);border:1px solid rgba(148,163,184,.15);}
    .bot-status-indicator.paused{color:#fbbf24;background:rgba(251,191,36,.1);border:1px solid rgba(251,191,36,.2);}
    .bot-status-dot{width:8px;height:8px;border-radius:50%;display:inline-block;}
    .bot-status-dot.running{background:#34d399;box-shadow:0 0 10px rgba(52,211,153,.5);animation:pulse-dot 1.5s infinite;}
    .bot-status-dot.stopped{background:#64748b;}
    .bot-status-dot.paused{background:#fbbf24;}
    @keyframes pulse-dot{0%,100%{opacity:1;}50%{opacity:.3;}}

    /* Config Grid */
    .bot-config-grid{display:grid;grid-template-columns:1fr 1fr;gap:12px;}
    .bot-config-grid label{display:flex;flex-direction:column;gap:3px;font-size:11px;color:#94a3b8;font-weight:600;letter-spacing:.2px;}
    .bot-config-grid input,.bot-config-grid select{padding:7px 10px;border-radius:8px;border:1px solid rgba(148,163,184,.15);background:rgba(28,29,36,.5);color:#f8fafc;font-size:13px;outline:none;font-family:inherit;transition:border-color .15s;}
    .bot-config-grid input:focus,.bot-config-grid select:focus{border-color:var(--brand);box-shadow:0 0 0 3px rgba(37,99,235,.1);}
    .bot-config-grid input::placeholder{color:#475569;}
    .bot-config-grid .help-text{font-size:9px;color:#475569;margin-top:1px;}
    .bot-explore-panel{margin-top:12px;padding:14px;border-radius:12px;background:rgba(28,29,36,.55);border:1px solid rgba(148,163,184,.12);}
    .bot-explore-sides{display:grid;grid-template-columns:1fr 1fr;gap:12px;}
    .bot-explore-side{border-radius:10px;padding:10px 12px;display:flex;flex-direction:column;gap:8px;}
    .bot-explore-side.venta{background:rgba(52,211,153,.06);border:1px solid rgba(52,211,153,.18);}
    .bot-explore-side.compra{background:rgba(251,113,133,.06);border:1px solid rgba(251,113,133,.18);}
    .bot-explore-side-title{font-size:11px;font-weight:800;letter-spacing:.2px;}
    .bot-explore-side.venta .bot-explore-side-title{color:#34d399;}
    .bot-explore-side.compra .bot-explore-side-title{color:#fb7185;}
    .bot-explore-side-title span{font-weight:500;color:#64748b;font-size:10px;margin-left:4px;}
    .bot-explore-side label{display:flex;flex-direction:column;gap:3px;font-size:11px;color:#94a3b8;font-weight:600;}
    .bot-explore-side input{padding:7px 10px;border-radius:8px;border:1px solid rgba(148,163,184,.15);background:rgba(28,29,36,.5);color:#f8fafc;font-size:13px;outline:none;font-family:inherit;}
    .bot-explore-result{margin-top:12px;padding:12px;border-radius:10px;background:rgba(28,29,36,.6);border:1px solid rgba(148,163,184,.12);}
    .bot-explore-result-grid{display:grid;grid-template-columns:1fr 1fr;gap:10px;}
    .bot-explore-result-box{border-radius:8px;padding:8px 10px;}
    .bot-explore-result-box.venta{background:rgba(52,211,153,.07);border:1px solid rgba(52,211,153,.18);}
    .bot-explore-result-box.compra{background:rgba(251,113,133,.07);border:1px solid rgba(251,113,133,.18);}
    .bot-explore-result-box .label{font-size:10px;font-weight:700;letter-spacing:.3px;text-transform:uppercase;color:#64748b;}
    .bot-explore-result-box.venta .label{color:#34d399;}
    .bot-explore-result-box.compra .label{color:#fb7185;}
    .bot-explore-result-box .price{font-size:18px;font-weight:800;color:#f8fafc;margin-top:2px;}
    .bot-explore-result-box .nick{font-size:10px;color:#64748b;margin-top:1px;}
    .bot-explore-diff{margin-top:10px;padding:8px 10px;border-radius:8px;font-size:13px;font-weight:700;text-align:center;}
    .bot-explore-apply-row{margin-top:10px;display:flex;align-items:center;gap:8px;flex-wrap:wrap;}
    .bot-explore-apply-preview{margin-top:8px;padding:10px;border-radius:8px;background:rgba(96,165,250,.08);border:1px solid rgba(96,165,250,.25);font-size:12px;color:#cbd5e1;line-height:1.6;}
    .bot-explore-apply-row .btn:disabled{opacity:.35;cursor:not-allowed;}

    /* "falta quitar la de donde esta escrito p2p bot bot automatico de p2p
       market making ya no puede ser azul" (dic 2026, pedido explícito del
       usuario) -- esa tarjeta de título usa .section-card, clase GENÉRICA
       compartida por 17 tarjetas en toda la app (Perfil, Historial,
       Noticias, Ajustes, etc.) -- se overridea SOLO dentro de la vista
       P2P Bot (#view-p2p-bot .section-card, único .section-card real
       dentro de esta vista) para no tocar las otras 16. */
    #view-p2p-bot .section-card{background:radial-gradient(130% 150% at 12% -10%, rgba(45,212,255,.06), transparent 55%), #070a10;border-color:rgba(148,163,184,.1);}
    /* Credentials -- "eso tambien vamos a cambiarlo" (dic 2026, pedido
       explícito del usuario sobre la tarjeta "Credenciales"): mismo fondo
       oscuro tipo pantalla que el resto (#botCredentialsSection, único uso
       de esta id, scope seguro), inputs a negro neutro en vez de azul, y
       el botón "Guardar" (class="btn" genérico, compartido por TODO el
       panel) se override SOLO dentro de esta tarjeta via el selector por
       id -- no se toca .btn global. */
    #botCredentialsSection{position:relative;overflow:hidden;background:radial-gradient(130% 150% at 12% -10%, rgba(45,212,255,.08), transparent 55%), #070a10;}
    #botCredentialsSection::after{content:"";position:absolute;inset:0;pointer-events:none;background:repeating-linear-gradient(0deg, rgba(255,255,255,.012) 0px, rgba(255,255,255,.012) 1px, transparent 1px, transparent 3px);}
    #botCredentialsSection > *{position:relative;z-index:1;}
    #botCredentialsSection .btn{background:linear-gradient(180deg, rgba(8,145,178,.5), rgba(6,95,119,.55));border-color:rgba(45,212,255,.3);box-shadow:0 10px 22px rgba(0,0,0,.4), 0 0 0 1px rgba(45,212,255,.08) inset;}
    #botCredentialsSection .btn:hover{border-color:rgba(45,212,255,.55);}
    .bot-cred-fields{display:grid;grid-template-columns:1fr 1fr auto;gap:10px;align-items:end;}
    .bot-cred-fields label{display:flex;flex-direction:column;gap:3px;font-size:11px;color:#94a3b8;font-weight:600;}
    .bot-cred-fields input{padding:7px 10px;border-radius:8px;border:1px solid rgba(148,163,184,.12);background:rgba(2,4,8,.6);color:#f8fafc;font-size:13px;outline:none;font-family:inherit;transition:border-color .15s;}
    .bot-cred-fields input:focus{border-color:#2dd4ff;box-shadow:0 0 0 3px rgba(45,212,255,.12);}

    /* Log Container */
    .bot-log-container{max-height:260px;overflow-y:auto;border:1px solid rgba(148,163,184,.08);border-radius:10px;background:rgba(28,29,36,.25);backdrop-filter:blur(4px);}
    .bot-log-entry{padding:7px 12px;font-size:11px;line-height:1.5;border-bottom:1px solid rgba(148,163,184,.04);display:flex;align-items:flex-start;gap:6px;}
    .bot-log-entry:last-child{border-bottom:none;}
    .bot-log-entry.info{border-left:2px solid var(--brand);}
    .bot-log-entry.warn{border-left:2px solid #fbbf24;}
    .bot-log-entry.error{border-left:2px solid #fb7185;background:rgba(251,113,133,.04);}
    .bot-log-time{color:#475569;font-size:10px;white-space:nowrap;flex:0 0 auto;font-variant-numeric:tabular-nums;}
    .bot-log-msg{color:#cbd5e1;flex:1;overflow-wrap:break-word;word-break:break-word;min-width:0;}
    .bot-log-exchange{display:inline-block;padding:1px 5px;border-radius:3px;font-size:9px;font-weight:700;background:rgba(148,163,184,.08);color:#94a3b8;text-transform:uppercase;flex:0 0 auto;}

    /* Orders Container */
    .bot-orders-container{max-height:300px;overflow-y:auto;}
    .bot-order-card{transition:border-color .15s, box-shadow .15s;}
    .bot-order-card:hover{border-color:rgba(148,163,184,.15) !important;box-shadow:0 2px 12px rgba(0,0,0,.2);}
    /* Chat overlay */
    #botOrderChatOverlay{transition:opacity .15s ease;}
    #botOrderChatOverlay[style*="display: block"]{opacity:1;}
    #botOrderChatMessages::-webkit-scrollbar{width:4px;}
    /* Fondo del chat, 8va vuelta (sep 2026): probando un wallpaper de íconos
       de videojuegos (public/images/chat-bg-gaming.jpg, sin marca de agua,
       confirmado) -- viene diseñado como wallpaper completo de una pantalla
       (no como tile chico), así que va a "cover" igual que el anterior. Un
       velo oscuro semitransparente liviano encima para legibilidad. */
    .bot-chat-canvas{
      background-color:#0b0e11;
      background-image:
        linear-gradient(rgba(11,14,17,.25), rgba(11,14,17,.25)),
        url('/images/chat-bg-gaming.jpg');
      background-repeat:no-repeat, no-repeat;
      background-position:center, center;
      background-size:auto, cover;
    }
    .bot-chat-bubble{box-shadow:0 2px 8px rgba(0,0,0,.22);}
    /* Chat como panel lateral acoplable en escritorio (pedido explícito del
       usuario, sep 2026): poder seguir cambiando precio u otra cosa del
       panel mientras el chat sigue abierto con alguien. Mismo límite de
       700px que ya usa el resto del panel para distinguir escritorio de
       móvil -- en móvil se deja exactamente como estaba (pantalla
       completa). pointer-events:none en el overlay + auto en el chat
       mismo deja pasar los clics al resto de la página en el área que el
       panel lateral no cubre. */
    @media (min-width: 701px){
      #botOrderChatOverlay{
        background:transparent!important;
        backdrop-filter:none!important;
        pointer-events:none;
        transition:none;
      }
      #botOrderChatOverlay > div{
        pointer-events:auto;
        /* Bug real confirmado en vivo (sep 2026): el estilo inline original
           trae "margin:0 auto" (centrado -- margen automático en LOS DOS
           lados). Yo solo había anulado margin-left, dejando margin-right
           todavía en auto -- con los dos lados en auto, el navegador
           reparte el espacio sobrante por igual en ambos, es decir, queda
           CENTRADO en vez de pegado a la derecha ("atravesado en el
           medio", como lo describió el usuario). Hay que anular los DOS. */
        margin-left:auto!important;
        margin-right:0!important;
        max-width:400px!important;
        width:400px!important;
        height:100%!important;
        box-shadow:-10px 0 36px rgba(0,0,0,.5);
        border-left:1px solid rgba(148,163,184,.12);
      }
      /* display:none simple en vez de una animación de deslizamiento -- se
         probó con transform:translateX() y, por alguna razón no resuelta
         (una regla con más especificidad + !important no se aplicaba pese
         a confirmarse el match del selector), no se reflejaba en pantalla.
         display:none es inequívoco y no depende de esa duda. */
      #botOrderChatOverlay.bot-chat-collapsed > div{
        display:none!important;
      }
    }
    /* Lista de chats desplegable a la izquierda del chat acoplado (pedido
       explícito del usuario, sep 2026) -- panel aparte, pegado justo a la
       izquierda del chat de 400px, para cambiar de conversación sin cerrar
       el chat actual. Solo aplica en escritorio (chat acoplado), igual que
       el resto de este bloque. */
    #botChatListPanel{
      display:none;
      position:fixed;
      top:0;
      right:400px;
      bottom:0;
      width:320px;
      background:linear-gradient(180deg,rgba(15,20,32,.99),rgba(9,13,22,.99));
      border-left:1px solid rgba(148,163,184,.12);
      box-shadow:-10px 0 30px rgba(0,0,0,.4);
      z-index:999998;
      flex-direction:column;
    }
    #botChatListPanel.show{display:flex;}
    #botChatListHeader{display:flex;align-items:center;justify-content:space-between;padding:14px 16px;border-bottom:1px solid rgba(148,163,184,.1);}
    #botChatListHeader h3{margin:0;font-size:14px;font-weight:700;color:#f1f5f9;}
    #botChatListItems{flex:1;overflow-y:auto;}
    /* Panel de "Órdenes" desplegable a la izquierda del chat acoplado
       (pedido explícito del usuario, sep 2026) -- misma mecánica que
       #botChatListPanel de arriba, pero muestra la pestaña "Ordenes"
       COMPLETA (filtros, Liberar, etc.) moviendo ese mismo nodo del DOM
       hacia acá en vez de duplicar todo su HTML/JS. Solo uno de los dos
       paneles (chats u órdenes) se muestra a la vez. */
    #botChatOrdersPanel{
      display:none;
      position:fixed;
      top:0;
      right:400px;
      bottom:0;
      width:380px;
      background:linear-gradient(180deg,rgba(15,20,32,.99),rgba(9,13,22,.99));
      border-left:1px solid rgba(148,163,184,.12);
      box-shadow:-10px 0 30px rgba(0,0,0,.4);
      z-index:999998;
      flex-direction:column;
    }
    #botChatOrdersPanel.show{display:flex;}
    #botChatOrdersPanelHeader{display:flex;align-items:center;justify-content:space-between;padding:14px 16px;border-bottom:1px solid rgba(148,163,184,.1);}
    #botChatOrdersPanelHeader h3{margin:0;font-size:14px;font-weight:700;color:#f1f5f9;}
    /* Bug real confirmado en vivo (sep 2026): la lista de órdenes
       (#botPanelOrdersList) trae de fábrica un alto fijo de 350px pensado
       para el modal chiquito original -- acá, adentro de este panel que
       ocupa el alto completo de la pantalla, eso dejaba un hueco vacío
       abajo en vez de estirarse. Se vuelve todo un flex vertical: lo de
       arriba (pestañas, filtros) mantiene su alto normal, y la lista
       ocupa y scrollea sola el resto del espacio disponible. */
    #botChatOrdersPanelBody{flex:1;overflow:hidden;padding:14px 16px;display:flex;flex-direction:column;}
    #botChatOrdersPanelBody #botPanelOrders{position:relative;display:flex;flex-direction:column;flex:1;min-height:0;}
    #botChatOrdersPanelBody #botPanelOrdersList{flex:1;min-height:0;max-height:none!important;}
    /* Círculo con la inicial del nombre, donde iría la foto -- pedido
       explícito del usuario (sep 2026), igual a como Binance lo muestra en
       su propia lista de chats. */
    .bot-chat-list-item{position:relative;display:flex;align-items:flex-start;gap:10px;padding:12px 16px;border-bottom:1px solid rgba(148,163,184,.06);cursor:pointer;transition:background .12s;}
    .bot-chat-list-item:hover{background:rgba(148,163,184,.06);}
    .bot-chat-list-item.active{background:rgba(37,99,235,.12);border-left:2px solid var(--brand);}
    .bot-chat-avatar{position:relative;flex-shrink:0;width:36px;height:36px;border-radius:50%;background:#475569;color:#e2e8f0;display:flex;align-items:center;justify-content:center;font-size:15px;font-weight:700;}
    .bot-chat-list-text{display:flex;flex-direction:column;gap:2px;min-width:0;flex:1;}
    .bot-chat-list-item .name{font-size:13px;font-weight:600;color:#e2e8f0;}
    .bot-chat-list-item .name .realname{font-size:12px;font-weight:500;color:#8fd9c4;}
    .bot-chat-list-item .meta{font-size:11px;color:#8391a8;}
    #botChatReopenTab{
      display:none;
      position:fixed;
      top:50%;
      right:0;
      transform:translateY(-50%);
      z-index:999998;
      background:linear-gradient(135deg,#2f6ff0,#2451c9);
      color:#fff;
      padding:12px 10px;
      border-radius:10px 0 0 10px;
      box-shadow:-4px 0 16px rgba(0,0,0,.35);
      cursor:pointer;
      font-size:13px;
      font-weight:600;
      writing-mode:vertical-rl;
      text-orientation:mixed;
    }
    #botChatReopenTab.show{display:flex;align-items:center;gap:6px;}
    @media (min-width: 701px){
      #botChatCollapseBtn, #botChatListToggleBtn, #botChatOrdersToggleBtn{display:flex!important;}
    }
    /* Orders tabs */
    .bot-orders-main-tab{background:transparent;border:none;color:#64748b;padding:6px 14px;font-size:12px;font-weight:600;cursor:pointer;border-bottom:2px solid transparent;transition:color .15s,border-color .15s;}
    .bot-orders-main-tab:hover{color:#94a3b8;}
    .bot-orders-main-tab.active{color:#e2e8f0;border-bottom-color:var(--brand);}
    .bot-orders-filter{background:transparent;border:1px solid rgba(148,163,184,.1);color:#94a3b8;padding:3px 10px;font-size:11px;border-radius:14px;cursor:pointer;transition:all .12s;}
    .bot-orders-filter:hover{border-color:rgba(148,163,184,.25);color:#cbd5e1;}
    .bot-orders-filter.active{background:linear-gradient(145deg,#06200f,#030f08);border-color:#34d399;color:#aef7d4;box-shadow:0 0 8px rgba(52,211,153,.4);text-shadow:0 0 6px rgba(52,211,153,.6);}
    .bot-orders-icon-btn{width:30px;height:30px;display:inline-flex;align-items:center;justify-content:center;border-radius:8px;border:1px solid rgba(148,163,184,.12);background:rgba(28,29,36,.4);color:#94a3b8;cursor:pointer;transition:all .12s;}
    .bot-orders-icon-btn:hover{border-color:rgba(148,163,184,.25);color:#cbd5e1;background:rgba(28,29,36,.6);}
    .bot-orders-icon-btn svg{width:16px;height:16px;stroke:currentColor;fill:none;stroke-width:2;stroke-linecap:round;stroke-linejoin:round;}
    .bot-orders-filter-dropdown select:focus,.bot-orders-filter-dropdown input:focus{outline:none;border-color:var(--brand);}

    /* Accounts Grid */
    .bot-accounts-grid{display:grid;grid-template-columns:1fr 1fr;gap:10px;}
    .bot-account-card{background:rgba(28,29,36,.35);border:1px solid rgba(148,163,184,.08);border-radius:10px;padding:12px;transition:border-color .15s;}
    .bot-account-card:hover{border-color:rgba(148,163,184,.18);}
    .bot-account-card .acct-label{font-weight:700;color:#f1f5f9;font-size:13px;}
    .bot-account-card .acct-detail{font-size:11px;color:#94a3b8;margin-top:3px;line-height:1.5;}
    .bot-account-card .acct-actions{display:flex;gap:6px;margin-top:8px;justify-content:flex-end;}
    .acct-icon-btn{
      width:26px;height:26px;padding:0;display:inline-flex;align-items:center;justify-content:center;
      border-radius:7px;border:1px solid rgba(148,163,184,.15);background:rgba(148,163,184,.06);
      font-size:12px;line-height:1;cursor:pointer;transition:filter .15s,border-color .15s;
    }
    .acct-icon-btn:hover{filter:brightness(1.25);}
    .acct-icon-btn.is-warn{border-color:rgba(248,113,113,.25);background:rgba(220,38,38,.08);}
    .acct-icon-btn.is-ok{border-color:rgba(74,222,128,.3);background:rgba(22,163,74,.14);}
    .acct-icon-btn.is-danger{border-color:rgba(248,113,113,.2);background:rgba(127,29,29,.12);}
    /* "cuando estoy con el click del mouse arriba del boton se ve asi
       [oscuro con borde] pero cuando quito el mouse se ve asi [azul
       plano]" (dic 2026, hallazgo real, no era hover): el botón "btn"
       genérico del panel (#onze-global-button-polish en onze-panel.html,
       selector "button.btn") tiene MÁS especificidad (0,1,1) que
       ".bot-acct-btn"/".bot-pair-btn" solos (0,1,0) -- le ganaba al estado
       SIN seleccionar (por eso se veía azul plano "normal"), pero el
       estado ".active" (0,2,0) sí le ganaba, por eso solo se veía bien
       seleccionado. Se agrega !important a las propiedades que compiten
       con ese botón genérico para que ambos estados (seleccionado y no)
       respeten SIEMPRE el diseño de pad DJ, sin depender de cuál sea más
       específico. */
    .bot-acct-btn,.bot-pair-btn{border:1.5px solid rgba(148,163,184,.18) !important;background:linear-gradient(145deg,#1c1d24,#121318) !important;color:#94a3b8 !important;cursor:pointer;box-shadow:1px 1px 3px rgba(0,0,0,.5), inset 0 1px 0 rgba(255,255,255,.05) !important;transition:all .15s;border-radius:8px !important;}
    .bot-acct-btn.active{border-color:#00d4ff !important;background:linear-gradient(145deg,#061820,#030d12) !important;color:#9eecff !important;box-shadow:inset 2px 2px 5px rgba(0,0,0,.7), inset -1px -1px 2px rgba(255,255,255,.03), 0 0 4px rgba(0,212,255,.9), 0 0 16px rgba(0,212,255,.45) !important;transform:translateY(1px);text-shadow:0 0 8px rgba(0,212,255,.7);}
    .bot-pair-btn.active{border-color:#34d399 !important;background:linear-gradient(145deg,#06200f,#030f08) !important;color:#aef7d4 !important;box-shadow:inset 2px 2px 5px rgba(0,0,0,.7), inset -1px -1px 2px rgba(255,255,255,.03), 0 0 4px rgba(52,211,153,.9), 0 0 16px rgba(52,211,153,.45) !important;transform:translateY(1px);text-shadow:0 0 8px rgba(52,211,153,.7);}
    .p2p-resumen-tab{border:1.5px solid rgba(148,163,184,.18);background:linear-gradient(145deg,#1c1d24,#121318);color:#94a3b8;cursor:pointer;box-shadow:1px 1px 3px rgba(0,0,0,.5), inset 0 1px 0 rgba(255,255,255,.05);transition:all .15s;border-radius:8px;padding:5px 14px;font-size:12px;font-weight:700;}
    .p2p-resumen-tab.active{border-color:#34d399;background:linear-gradient(145deg,#06200f,#030f08);color:#aef7d4;box-shadow:inset 2px 2px 5px rgba(0,0,0,.7), inset -1px -1px 2px rgba(255,255,255,.03), 0 0 4px rgba(52,211,153,.9), 0 0 16px rgba(52,211,153,.45);transform:translateY(1px);text-shadow:0 0 8px rgba(52,211,153,.7);}
    .ajustes-acct-btn{background:transparent;border:none;color:#94a3b8;cursor:pointer;transition:all .15s;}
    .ajustes-acct-btn.active{background:rgba(0,212,255,.12);color:#00d4ff;}

    /* Chat */
    .bot-chat-box{max-height:200px;overflow-y:auto;border:1px solid rgba(148,163,184,.08);border-radius:8px;padding:8px;background:rgba(28,29,36,.25);}
    .bot-chat-msg{padding:5px 10px;border-radius:6px;margin-bottom:4px;font-size:12px;background:rgba(37,99,235,.08);border-left:2px solid var(--brand);}
    .bot-chat-msg .sender{font-weight:700;color:#cbd5e1;}
    .bot-chat-msg .text{color:#e2e8f0;}
    .bot-chat-msg .time{font-size:10px;color:#64748b;margin-left:8px;}

    /* Panel Tabs */
    .bot-panel-tab{padding:8px 18px;border-radius:8px;border:1px solid rgba(148,163,184,.12);background:rgba(28,29,36,.4);color:#94a3b8;cursor:pointer;font-weight:600;font-size:12px;transition:all .15s;font-family:inherit;}
    .bot-panel-tab:hover{border-color:rgba(148,163,184,.25);color:#e2e8f0;background:rgba(28,29,36,.6);}
    .bot-panel-tab.active{background:linear-gradient(145deg,#06200f,#030f08);border-color:#34d399;color:#aef7d4;box-shadow:inset 2px 2px 5px rgba(0,0,0,.7), inset -1px -1px 2px rgba(255,255,255,.03), 0 0 16px rgba(52,211,153,.45);text-shadow:0 0 8px rgba(52,211,153,.7);}
    .bot-panel-tab-content{animation:fadeIn .2s ease;}

    /* Panel Modal - Full screen */
    #botPanelModal .modal-dialog{max-width:1100px;width:95vw;}
    #botPanelModal .modal-card{max-width:100% !important;background:linear-gradient(145deg,rgba(28,29,36,.97),rgba(28,29,36,.99));border:1px solid rgba(148,163,184,.1);border-radius:16px;backdrop-filter:blur(20px);box-shadow:0 25px 80px rgba(0,0,0,.5);}
    #botPanelModal .modal-head{border-bottom:1px solid rgba(148,163,184,.08);padding:16px 20px;}
    #botPanelModal .modal-head .modal-title{font-size:16px;font-weight:800;color:#f1f5f9;letter-spacing:.2px;}
    #botPanelModal .modal-head .close-btn{width:32px;height:32px;border-radius:8px;border:1px solid rgba(148,163,184,.1);background:rgba(28,29,36,.5);color:#94a3b8;font-size:18px;display:flex;align-items:center;justify-content:center;cursor:pointer;transition:all .15s;}
    #botPanelModal .modal-head .close-btn:hover{border-color:rgba(248,113,113,.3);background:rgba(248,113,113,.1);color:#fb7185;}
    #botPanelModal .modal-content{padding:16px 20px;max-height:75vh;overflow-y:auto;}

    /* Orders */
    .bot-order-actions{display:flex;gap:6px;flex-wrap:wrap;}
    .bot-order-actions .btn{min-height:30px;padding:4px 12px;font-size:11px;border-radius:6px;}

    /* Ads / Accounts Panel */
    .bot-panel-form{display:grid;grid-template-columns:1fr 1fr;gap:8px;padding:14px;background:rgba(28,29,36,.3);border:1px solid rgba(148,163,184,.08);border-radius:12px;margin-bottom:12px;}
    .bot-panel-form .full{grid-column:1/-1;}
    .bot-panel-form label{display:flex;flex-direction:column;gap:3px;font-size:11px;color:#94a3b8;font-weight:600;}
    .bot-panel-form input,.bot-panel-form select{width:100%;padding:7px 10px;border-radius:6px;border:1px solid rgba(148,163,184,.12);background:rgba(28,29,36,.5);color:#f8fafc;font-size:12px;font-family:inherit;box-sizing:border-box;transition:border-color .15s;}
    .bot-panel-form input:focus,.bot-panel-form select:focus{outline:none;border-color:var(--brand);box-shadow:0 0 0 3px rgba(37,99,235,.1);}
    .bot-panel-form .radio-group{display:flex;gap:12px;align-items:center;padding:4px 0;}
    .bot-panel-form .radio-group label{flex-direction:row;align-items:center;gap:4px;cursor:pointer;font-size:12px;color:#cbd5e1;}
    .bot-panel-form .radio-group input[type=radio]{width:auto;}
    .bot-panel-form .form-row{display:flex;gap:8px;align-items:flex-end;}
    .bot-panel-form .form-row > *{flex:1;}
    .bot-panel-form .form-row .btn{flex:0 0 auto;}
    .bot-payment-methods{display:flex;flex-wrap:wrap;gap:4px;padding:4px 0;}
    .bot-payment-methods .pm-chip{display:inline-flex;align-items:center;gap:3px;padding:3px 8px;border-radius:16px;font-size:11px;background:rgba(37,99,235,.12);border:1px solid rgba(37,99,235,.2);color:#93c5fd;cursor:pointer;transition:all .1s;}
    .bot-payment-methods .pm-chip.selected{background:rgba(37,99,235,.3);border-color:var(--brand);color:#fff;}
    .bot-payment-methods .pm-chip .remove{color:#fb7185;font-size:13px;line-height:1;margin-left:2px;}
    .bot-payment-input{display:flex;gap:6px;}
    .bot-payment-input input{flex:1;padding:6px 10px;border-radius:6px;border:1px solid rgba(148,163,184,.12);background:rgba(28,29,36,.5);color:#f8fafc;font-size:12px;font-family:inherit;}
    /* Fondo de la sección "Anuncios" de la vista P2P Bot (la grande, "de
       afuera", NO el modal chico -- pedido explícito, sep 2026,
       corrigiendo un primer intento que lo puso en el lugar equivocado).
       .onze-ads-content necesita position+z-index explícitos para
       pintarse ARRIBA del brillo de fondo (si quedara sin position, un
       descendiente no posicionado se pinta antes que uno posicionado con
       z-index, aunque ese z-index sea 0).

       Primero se probó acá la misma red de nodos animada que tiene la
       pantalla de Inicio (canvas + líneas + pulsos) -- el usuario pidió
       sacarla por completo, en escritorio y en el teléfono: "no me gusta
       como se ve" / "se ve muy sobrecargado". Se reemplazó por un brillo
       ambiental (dos manchas de luz suaves que se mueven lento, sin
       líneas) más los símbolos flotantes (₮/$/₿), ahora bien grandes
       ("casi no se ven... pero mas grande") ya que eran lo único que el
       usuario pidió mantener. Ver los <span class="onze-usdt-glyph"> en
       el markup de #botAdsSection (más abajo en este mismo archivo). */
    /* "el fondo azul debe cambiar tiene que ser un diseño acorde a lo nuevo
       q hicimos" (dic 2026, pedido explícito del usuario): el navy que se
       veía acá era el de .bot-card (hereda el degradé azul del body, ver
       onze-panel.html) -- se reemplaza por el mismo fondo casi negro de la
       pantalla DJ (.dj-display, más abajo en este archivo) para que
       "Anuncios" combine con las tarjetas nuevas en vez de chocar con
       ellas. Las manchas de luz (:before/:after) se recolorean a cian
       (acento del diseño DJ) en vez de azul+verde genérico. */
    .onze-ads-bg{
      position:relative; isolation:isolate; overflow:hidden;
      background:radial-gradient(135% 160% at 50% -14%, #1b1c22 0%, #0c0c10 55%, #020203 100%) !important;
      border:1px solid #2b2b35 !important;
    }
    .onze-ads-content{ position:relative; z-index:1; }
    .onze-ads-bg:before,
    .onze-ads-bg:after{
      content:"";
      position:absolute;
      z-index:0;
      border-radius:50%;
      filter:blur(70px);
      pointer-events:none;
      animation:onzeAdsGlowDrift 16s ease-in-out infinite;
    }
    .onze-ads-bg:before{
      width:360px; height:360px;
      top:-100px; left:-80px;
      background:rgba(45,212,255,.10);
    }
    .onze-ads-bg:after{
      width:300px; height:300px;
      bottom:-90px; right:-60px;
      background:rgba(45,212,255,.07);
      animation-delay:5s;
      animation-direction:reverse;
    }
    @keyframes onzeAdsGlowDrift{
      0%,100%{ transform:translate(0,0) scale(1); }
      50%{ transform:translate(30px,34px) scale(1.12); }
    }
    @media (prefers-reduced-motion: reduce){
      .onze-ads-bg:before, .onze-ads-bg:after{ animation:none !important; }
    }
    .bot-ads-list{display:flex;flex-direction:column;gap:8px;max-height:400px;overflow-y:auto;}
    .bot-ad-card{background:rgba(28,29,36,.35);border:1px solid rgba(148,163,184,.08);border-radius:12px;padding:14px;transition:border-color .15s,box-shadow .15s;}
    /* dic 2026, pedido explícito del usuario: última capa de padding que
       achicaba el panel en celular (ver comentario grande en .content,
       onze-panel.html). */
    @media (max-width:640px){ .bot-ad-card{padding:10px 8px;} }
    .bot-ad-card:hover{border-color:rgba(148,163,184,.16);box-shadow:0 1px 6px rgba(0,0,0,.15);}
    .bot-ad-card .ad-header{display:flex;justify-content:space-between;align-items:center;flex-wrap:wrap;gap:8px;}
    .bot-ad-card .ad-header .ad-type{font-weight:700;font-size:12px;padding:3px 10px;border-radius:6px;}
    .bot-ad-card .ad-header .ad-type.sell{color:#34d399;background:rgba(52,211,153,.1);}
    .bot-ad-card .ad-header .ad-type.buy{color:#fb7185;background:rgba(251,113,133,.1);}
    .bot-ad-card .ad-body{display:grid;grid-template-columns:1fr 1fr 1fr;gap:8px;margin-top:10px;font-size:11px;color:#94a3b8;}
    .bot-ad-card .ad-body span{display:flex;flex-direction:column;}
    .bot-ad-card .ad-body .val{color:#cbd5e1;font-weight:600;font-variant-numeric:tabular-nums;}
    .bot-ad-card .ad-footer{display:flex;justify-content:space-between;align-items:center;margin-top:10px;flex-wrap:wrap;gap:6px;}
    .bot-ad-card .ad-status{font-size:10px;padding:3px 10px;border-radius:6px;font-weight:600;}
    .bot-ad-card .ad-status.online,
    .bot-ad-card .ad-status.active{background:rgba(52,211,139,.12);color:#34d399;}
    .bot-ad-card .ad-status.private{background:rgba(251,191,36,.12);color:#fbbf24;}
    .bot-ad-card .ad-status.offline{background:rgba(148,163,184,.12);color:#94a3b8;}
    .bot-ad-card .ad-actions{display:flex;align-items:center;gap:4px;}
    .bot-ad-card .ad-icon-btn{display:inline-flex;align-items:center;justify-content:center;width:32px;height:32px;border-radius:8px;border:1px solid rgba(148,163,184,.08);background:rgba(28,29,36,.4);color:#94a3b8;cursor:pointer;transition:all .12s;}
    .bot-ad-card .ad-icon-btn:hover{background:rgba(148,163,184,.08);color:#e2e8f0;border-color:rgba(148,163,184,.15);}
    .bot-ad-card .ad-icon-btn.danger:hover{background:rgba(248,113,113,.08);color:#fb7185;border-color:rgba(248,113,113,.15);}
    .bot-ad-card .ad-icon-btn svg{width:16px;height:16px;stroke:currentColor;fill:none;stroke-width:2;stroke-linecap:round;stroke-linejoin:round;}
    /* Mismo look del "ad-icon-btn" de arriba pero sin depender de estar
       dentro de .bot-ad-card -- pedido explícito del usuario (sep 2026): el
       botón de borrar venta manual se veía como un botón grande con borde
       rojo (.btn.small.danger), quería el mismo cuadrito discreto que usan
       los anuncios. */
    .icon-btn-sm{display:inline-flex;align-items:center;justify-content:center;width:26px;height:26px;border-radius:8px;border:1px solid rgba(148,163,184,.08);background:rgba(28,29,36,.4);color:#94a3b8;cursor:pointer;transition:all .12s;flex-shrink:0;}
    .icon-btn-sm:hover{background:rgba(248,113,113,.08);color:#fb7185;border-color:rgba(248,113,113,.15);}
    .icon-btn-sm svg{width:14px;height:14px;stroke:currentColor;fill:none;stroke-width:2;stroke-linecap:round;stroke-linejoin:round;}

    /* Botón "Exportar Compras" -- pedido explícito del usuario (sep 2026):
       solo ícono de descarga, sin texto, estilo botón redondeado teal
       (mandó una captura de referencia exacta). */
    .bot-icon-btn-download{display:inline-flex;align-items:center;justify-content:center;width:34px;height:34px;border-radius:10px;background:linear-gradient(135deg,#2dd4bf,#14b8a6);border:none;cursor:pointer;transition:filter .15s;box-shadow:0 2px 8px -2px rgba(20,184,166,.55);flex-shrink:0;}
    .bot-icon-btn-download:hover{filter:brightness(1.08);}
    .bot-icon-btn-download svg{width:18px;height:18px;stroke:#04241f;stroke-width:2.4;fill:none;stroke-linecap:round;stroke-linejoin:round;}
    .bot-ad-card .ad-actions .toggle-switch{width:36px;height:20px;}
    .bot-ad-card .ad-actions .toggle-switch .slider::before{width:16px;height:16px;}
    .ad-bot-config{margin-top:10px;border-top:1px solid rgba(148,163,184,.1);padding-top:10px;}
    .ad-bot-config-inner{display:grid;grid-template-columns:1fr 1fr;gap:6px;}
    .ad-bot-config-inner label{display:flex;flex-direction:column;font-size:10px;color:#94a3b8;gap:2px;}
    .ad-bot-config-inner label input,.ad-bot-config-inner label select{padding:4px 6px;border-radius:4px;border:1px solid rgba(148,163,184,.12);background:rgba(28,29,36,.5);color:#f8fafc;font-size:11px;outline:none;}
    .bot-panel-form .tag-list{display:flex;flex-wrap:wrap;gap:4px;}
    .bot-panel-form .tag-list .tag{display:inline-flex;align-items:center;gap:3px;padding:2px 7px;border-radius:10px;font-size:10px;background:rgba(37,99,235,.12);color:#93c5fd;}
    .bot-panel-form .tag-list .tag .remove{color:#fb7185;cursor:pointer;font-size:12px;line-height:1;}

    /* Pro Ad Form */
    .bot-panel-form.af-pro{padding:0;background:transparent;border:none;margin:0;display:block;}
    .bot-panel-form.af-pro .af-header{display:flex;justify-content:space-between;align-items:center;margin-bottom:16px;padding-bottom:12px;border-bottom:1px solid rgba(148,163,184,.08);}
    .bot-panel-form.af-pro .af-header h3{margin:0;font-size:16px;font-weight:700;color:#f1f5f9;display:flex;align-items:center;gap:8px;}
    .bot-panel-form.af-pro .af-header h3 .af-badge{font-size:10px;font-weight:500;color:#94a3b8;background:rgba(148,163,184,.08);padding:2px 7px;border-radius:4px;letter-spacing:.3px;}
    .bot-panel-form.af-pro .af-header .af-close{background:none;border:none;color:#64748b;font-size:18px;cursor:pointer;padding:4px 8px;border-radius:6px;transition:all .12s;line-height:1;}
    .bot-panel-form.af-pro .af-header .af-close:hover{background:rgba(248,113,113,.08);color:#fb7185;}
    .bot-panel-form.af-pro .af-grid{display:grid;grid-template-columns:1fr 1fr;gap:10px;}
    .bot-panel-form.af-pro .af-grid .af-full{grid-column:1/-1;}
    .bot-panel-form.af-pro .af-field{display:flex;flex-direction:column;gap:4px;}
    .bot-panel-form.af-pro .af-field label{font-size:10px;font-weight:600;color:#94a3b8;letter-spacing:.3px;text-transform:uppercase;}
    .bot-panel-form.af-pro .af-field input,.bot-panel-form.af-pro .af-field select{width:100%;padding:8px 10px;border-radius:8px;border:1px solid rgba(148,163,184,.12);background:rgba(28,29,36,.5);color:#f8fafc;font-size:13px;font-family:inherit;box-sizing:border-box;transition:border-color .15s,box-shadow .15s;}
    .bot-panel-form.af-pro .af-field input:focus,.bot-panel-form.af-pro .af-field select:focus{outline:none;border-color:#3b82f6;box-shadow:0 0 0 3px rgba(59,130,246,.12);}
    .bot-panel-form.af-pro .af-field input::placeholder{color:#475569;}
    .bot-panel-form.af-pro .af-field .af-input-wrap{position:relative;display:flex;align-items:center;}
    .bot-panel-form.af-pro .af-field .af-input-wrap input{flex:1;padding-right:50px;}
    .bot-panel-form.af-pro .af-field .af-input-wrap .af-suffix{position:absolute;right:10px;font-size:11px;color:#64748b;pointer-events:none;font-weight:500;}
    .bot-panel-form.af-pro .af-field .af-hint{font-size:11px;color:#64748b;margin-top:1px;}
    .bot-panel-form.af-pro .af-max-btn{position:absolute;right:4px;top:4px;bottom:4px;padding:0 10px;border:none;border-radius:5px;background:linear-gradient(135deg,#3b82f6,#2563eb);color:#fff;font-size:10px;font-weight:700;cursor:pointer;letter-spacing:.5px;transition:opacity .12s;text-transform:uppercase;}
    .bot-panel-form.af-pro .af-max-btn:hover{opacity:.85;}
    .bot-panel-form.af-pro .af-toggle{display:flex;gap:4px;padding:2px;background:rgba(28,29,36,.4);border-radius:8px;border:1px solid rgba(148,163,184,.08);}
    .bot-panel-form.af-pro .af-toggle .af-toggle-btn{flex:1;padding:6px 0;border:none;border-radius:6px;cursor:pointer;font-size:12px;font-weight:600;transition:all .15s;text-align:center;background:transparent;color:#64748b;}
    .bot-panel-form.af-pro .af-toggle .af-toggle-btn.active-buy{background:rgba(52,211,153,.15);color:#34d399;}
    .bot-panel-form.af-pro .af-toggle .af-toggle-btn.active-sell{background:rgba(251,113,133,.15);color:#fb7185;}
    .bot-panel-form.af-pro .af-toggle .af-toggle-btn input{display:none;}

    .bot-panel-form.af-pro .af-limits{display:flex;gap:8px;}
    .bot-panel-form.af-pro .af-limits .af-limit{flex:1;display:flex;flex-direction:column;gap:4px;}
    .bot-panel-form.af-pro .af-limits .af-limit input{padding:8px 10px;border-radius:8px;border:1px solid rgba(148,163,184,.12);background:rgba(28,29,36,.5);color:#f8fafc;font-size:13px;font-family:inherit;transition:border-color .15s,box-shadow .15s;}
    .bot-panel-form.af-pro .af-limits .af-limit input:focus{outline:none;border-color:#3b82f6;box-shadow:0 0 0 3px rgba(59,130,246,.12);}
    .bot-panel-form.af-pro .af-limits .af-limit .af-hint{font-size:10px;color:#64748b;}

    .bot-panel-form.af-pro .af-pm-wrap{display:flex;flex-wrap:wrap;gap:5px;}
    .bot-panel-form.af-pro .af-pm-wrap .af-pm-chip{display:inline-flex;align-items:center;gap:4px;padding:5px 10px;border-radius:20px;font-size:11px;font-weight:500;background:rgba(28,29,36,.4);border:1px solid rgba(148,163,184,.1);color:#cbd5e1;cursor:pointer;transition:all .12s;}
    .bot-panel-form.af-pro .af-pm-wrap .af-pm-chip:hover{border-color:rgba(148,163,184,.25);}
    .bot-panel-form.af-pro .af-pm-wrap .af-pm-chip.selected{background:rgba(59,130,246,.15);border-color:#3b82f6;color:#93c5fd;}
    .bot-panel-form.af-pro .af-pm-input{display:flex;gap:6px;margin-top:6px;}
    .bot-panel-form.af-pro .af-pm-input input{flex:1;padding:7px 10px;border-radius:8px;border:1px solid rgba(148,163,184,.12);background:rgba(28,29,36,.5);color:#f8fafc;font-size:12px;font-family:inherit;transition:border-color .15s;}
    .bot-panel-form.af-pro .af-pm-input input:focus{outline:none;border-color:#3b82f6;}
    .bot-panel-form.af-pro .af-pm-input .af-pm-add{padding:7px 14px;border:none;border-radius:8px;background:rgba(59,130,246,.15);color:#93c5fd;font-size:11px;font-weight:600;cursor:pointer;transition:all .12s;white-space:nowrap;}
    .bot-panel-form.af-pro .af-pm-input .af-pm-add:hover{background:rgba(59,130,246,.25);}
    .bot-panel-form.af-pro .af-actions{display:flex;gap:8px;justify-content:flex-end;margin-top:4px;padding-top:14px;border-top:1px solid rgba(148,163,184,.08);}
    .bot-panel-form.af-pro .af-actions .af-btn-save{padding:9px 24px;border:none;border-radius:8px;background:linear-gradient(135deg,#3b82f6,#2563eb);color:#fff;font-size:13px;font-weight:600;cursor:pointer;transition:opacity .12s,transform .12s;}
    .bot-panel-form.af-pro .af-actions .af-btn-save:hover{opacity:.9;transform:translateY(-1px);}
    .bot-panel-form.af-pro .af-actions .af-btn-save:active{transform:translateY(0);}
    .bot-panel-form.af-pro .af-actions .af-btn-cancel{padding:9px 18px;border:none;border-radius:8px;background:rgba(148,163,184,.08);color:#94a3b8;font-size:13px;font-weight:500;cursor:pointer;transition:all .12s;}
    .bot-panel-form.af-pro .af-actions .af-btn-cancel:hover{background:rgba(148,163,184,.14);color:#cbd5e1;}

    /* Chart container */
    .bot-chart-wrap{background:rgba(28,29,36,.3);border:1px solid rgba(148,163,184,.06);border-radius:12px;padding:14px;position:relative;}

    /* Sub-header for panel */
    .bot-panel-sub{padding:0 20px 12px;display:flex;gap:6px;flex-wrap:wrap;border-bottom:1px solid rgba(148,163,184,.06);}

    /* Two-column layout for main view */
    .bot-cols{display:grid;grid-template-columns:1fr 1fr;gap:12px;}
    .bot-cols-full{grid-column:1/-1;}
    .bot-card{background:rgba(28,29,36,.3);border:1px solid rgba(148,163,184,.06);border-radius:12px;padding:14px;}
    /* "vamos a diseñar estas 2 como pantallas de display pero full pro en
       hd 4k que la pantalla tenga un diseño asi como de... ponte unos 40
       grados y tambien pueda acostarse como la opcion de levantar la
       pantalla y acostarla" (dic 2026, pedido explícito del usuario) --
       Actividad/Ordenes (.bot-monitor-screen, dentro de .bot-monitor-wrap)
       se inclinan en 3D real como un monitor reclinado (perspective +
       rotateX), con un botón propio (.bot-monitor-toggle) para levantarla
       (0°, de frente) o volver a acostarla (40°). Solo afecta a estas 2
       tarjetas puntuales -- .bot-card sigue igual para el resto del panel. */
    /* "mi idea es q la visaul sea algo asi como estas 2 fotos" (dic 2026,
       pedido explícito del usuario, fotos de pantallas reales montadas en
       un brazo/soporte sobre un controlador DJ) -- se le suma a la
       inclinación 3D un bisel grueso (como la carcasa física de una
       pantalla real) y un "cuello"/soporte debajo (trapecio oscuro) que
       conecta la pantalla con la base, igual que en las fotos. */
    .bot-monitor-wrap{position:relative;perspective:1500px;padding-bottom:34px;}
    .bot-monitor-wrap::after{content:"";position:absolute;bottom:0;left:50%;width:54px;height:20px;background:linear-gradient(180deg,#2c2e36,#0e0f12);clip-path:polygon(22% 0%, 78% 0%, 100% 100%, 0% 100%);transform:translateX(-50%);box-shadow:0 3px 5px rgba(0,0,0,.5), inset 0 1px 0 rgba(255,255,255,.08);z-index:0;}
    .bot-monitor-screen{transform-origin:bottom center;transform:rotateX(40deg);transition:transform .55s cubic-bezier(.4,0,.2,1), box-shadow .55s ease;border:9px solid #16171b;border-radius:14px;box-shadow:0 36px 36px -22px rgba(0,0,0,.65), inset 0 0 0 2px #060709, 0 0 0 1px rgba(255,255,255,.05);position:relative;will-change:transform;overflow:hidden;
      /* "y el diseño interno ya quita el azul... q sea vea asi como una
         pantalla como lo hemos veniendo haciendo con las otras cosas que
         vaya en el mismo diseño de lo q ya hemos construido" (dic 2026,
         pedido explícito del usuario) -- se reusa EXACTO el degradé de
         .dj-screen (la pantalla de "Configuración") en vez del fondo azul
         marino heredado de .bot-card, para que Actividad/Ordenes luzcan
         como el resto de las pantallas ya construidas esta sesión. */
      background:radial-gradient(130% 150% at 12% -10%, rgba(45,212,255,.08), transparent 55%), #070a10 !important;}
    .bot-monitor-screen.flat{transform:rotateX(0deg);box-shadow:0 10px 24px -14px rgba(0,0,0,.5), inset 0 0 0 2px #060709, 0 0 0 1px rgba(255,255,255,.05);}
    .bot-monitor-screen::before{content:"";position:absolute;inset:0;border-radius:6px;pointer-events:none;background:linear-gradient(135deg, rgba(255,255,255,.05) 0%, transparent 32%, transparent 68%, rgba(255,255,255,.025) 100%);z-index:2;}
    .bot-monitor-screen::after{content:"";position:absolute;inset:0;pointer-events:none;z-index:1;background:repeating-linear-gradient(0deg, rgba(255,255,255,.012) 0px, rgba(255,255,255,.012) 1px, transparent 1px, transparent 3px);}
    .bot-monitor-screen .bot-log-container,.bot-monitor-screen .bot-orders-container{background:transparent;border-color:rgba(45,212,255,.1);position:relative;z-index:1;}
    .bot-monitor-screen .bot-section-title .badge{background:rgba(34,232,160,.12) !important;color:#4ade80 !important;}
    .bot-monitor-toggle{position:absolute;top:10px;right:10px;z-index:5;width:26px;height:26px;border-radius:6px;border:1px solid rgba(148,163,184,.2);background:rgba(28,29,36,.65);color:#94a3b8;cursor:pointer;font-size:13px;line-height:1;display:flex;align-items:center;justify-content:center;transition:all .15s;}
    .bot-monitor-toggle:hover{color:#e2e8f0;border-color:rgba(148,163,184,.4);}
    .bot-monitor-screen.flat ~ .bot-monitor-toggle, .bot-monitor-wrap:has(.bot-monitor-screen.flat) .bot-monitor-toggle{transform:rotate(180deg);}
    @media (max-width:860px){ .bot-monitor-screen{transform:rotateX(0deg) !important;} .bot-monitor-toggle{display:none;} }
    /* "ahora vamos a rediseñar todo esto con el mismo estilo de lo que ya
       venimos haciendo" (dic 2026, pedido explícito del usuario, sobre
       Resumen Combinado y Ciclo de Ventas) -- OJO: .bot-cycle-tile (sin
       el "2") se reusa en MUCHOS otros lugares (modales de Historial,
       Exportar, Contabilidad VES, etc.), así que se deja intacto; solo se
       toca .bot-cycle-tile2 (el usado en el grid principal del ciclo) y
       las tarjetas .bot-combined-card/.bot-cycle-card. */
    .bot-cycle-tile{background:rgba(28,29,36,.5);border:1px solid rgba(148,163,184,.1);border-radius:10px;padding:9px 12px;min-width:0;}
    .bot-cycle-tile-label{font-size:10px;color:#64748b;font-weight:600;text-transform:uppercase;letter-spacing:.3px;margin-bottom:4px;}
    /* Bug visual confirmado (oct 2026): numeros de orden largos (20 digitos)
       se salian del cuadro -- en un hijo flex:1, min-width:auto por defecto
       impide que se achique por debajo del ancho de su contenido. Con
       min-width:0 arriba y word-break aca, el numero se parte de linea en
       vez de desbordar. */
    .bot-cycle-tile-value{font-size:14px;color:#e2e8f0;font-weight:700;overflow-wrap:break-word;word-break:break-all;}

    /* Resumen combinado Binance+Bybit -- pedido explícito del usuario (sep
       2026): tarjeta propia, separada visualmente del detalle de cada
       ciclo individual (que usa .bot-cycle-tile de arriba), para que se
       note de un vistazo que es un total aparte y no otro dato más del
       mismo ciclo. */
    .bot-combined-card{position:relative;overflow:hidden;background:radial-gradient(130% 150% at 12% -10%, rgba(45,212,255,.08), transparent 55%), #070a10;border:1px solid rgba(0,212,255,.22);border-radius:14px;padding:14px 16px;box-shadow:0 0 0 1px rgba(0,212,255,.04) inset;}
    .bot-combined-card::after{content:"";position:absolute;inset:0;pointer-events:none;background:repeating-linear-gradient(0deg, rgba(255,255,255,.012) 0px, rgba(255,255,255,.012) 1px, transparent 1px, transparent 3px);}
    .bot-combined-title{position:relative;z-index:1;display:flex;align-items:center;gap:7px;font-size:11px;font-weight:800;color:#7dd3fc;text-transform:uppercase;letter-spacing:.5px;margin-bottom:10px;}
    .bot-combined-title .dot{width:6px;height:6px;border-radius:50%;background:#00d4ff;box-shadow:0 0 6px 1px rgba(0,212,255,.7);}
    .bot-combined-grid{position:relative;z-index:1;display:grid;grid-template-columns:repeat(auto-fit,minmax(130px,1fr));gap:10px;}
    .bot-combined-tile{background:rgba(2,4,8,.6);border:1px solid rgba(148,163,184,.12);border-radius:10px;padding:10px 12px;}
    .bot-combined-tile-label{display:flex;align-items:center;gap:5px;font-size:10px;color:#94a3b8;font-weight:700;text-transform:uppercase;letter-spacing:.3px;margin-bottom:5px;}
    .bot-combined-tile-value{font-size:17px;font-weight:800;}

    /* Ciclo de Ventas -- pedido explícito del usuario (sep 2026): "está muy
       básico", mismo nivel de cuidado visual que ya se le dio al Resumen
       combinado de arriba, sin tocar NADA de la lógica -- todos los ids que
       actualiza el JS existente (botCycleStartTime, botCycleUsdt, etc.)
       siguen intactos con el mismo comportamiento, solo cambia cómo se ve.
       Los íconos por tile van con ::before (no en el texto real) porque el
       JS reemplaza el textContent completo de algunas labels (CLP
       Binance/Bybit, USDT vendidos/comprados) al refrescar -- un ícono
       metido en el texto real desaparecería en el próximo refresh. */
    .bot-cycle-card{position:relative;overflow:hidden;background:radial-gradient(130% 150% at 12% -10%, rgba(52,211,153,.07), transparent 55%), #070a10;border:1px solid rgba(52,211,153,.14);}
    .bot-cycle-card::after{content:"";position:absolute;inset:0;pointer-events:none;z-index:0;background:repeating-linear-gradient(0deg, rgba(255,255,255,.012) 0px, rgba(255,255,255,.012) 1px, transparent 1px, transparent 3px);}
    .bot-cycle-card > *{position:relative;z-index:1;}
    .bot-cycle-head-icon{display:inline-flex;align-items:center;justify-content:center;width:26px;height:26px;border-radius:8px;background:rgba(52,211,153,.14);border:1px solid rgba(52,211,153,.25);font-size:13px;flex:0 0 auto;}
    .bot-cycle-tile2{position:relative;background:rgba(2,4,8,.65);border:1px solid rgba(148,163,184,.1);border-radius:10px;padding:11px 12px 9px;overflow:hidden;}
    .bot-cycle-tile2::before{content:"";position:absolute;top:0;left:0;right:0;height:2px;background:var(--bct,#475569);}
    .bot-cycle-tile2 .bot-cycle-tile-label{display:flex;align-items:center;gap:5px;}
    .bct-inicio{--bct:#64748b;}
    .bct-usdt{--bct:#34d399;}
    .bct-usdt .bot-cycle-tile-label::before{content:"💱";}
    .bct-clp{--bct:#60a5fa;}
    .bct-clp .bot-cycle-tile-label::before{content:"💰";}
    .bct-manual{--bct:#fbbf24;}
    .bct-manual .bot-cycle-tile-label::before{content:"📝";}
    .bct-total{--bct:#00d4ff;}
    .bct-total .bot-cycle-tile-label::before{content:"💵";}
    .bct-autocierre{--bct:#c084fc;}
    .bct-autocierre .bot-cycle-tile-label::before{content:"⏳";}
    .bot-cycle-empty{margin-top:10px;padding:24px 16px;border:1px dashed rgba(148,163,184,.18);border-radius:12px;text-align:center;background:rgba(2,4,8,.4);}
    .bot-cycle-empty .bce-icon{font-size:22px;margin-bottom:6px;display:block;opacity:.75;}
    .bot-cycle-empty p{margin:0;font-size:12px;color:#64748b;}
    #botCycleOrdersList > div:nth-child(even){background:rgba(148,163,184,.025);}
    #botCycleOrdersList > div:hover{background:rgba(0,212,255,.045);}

    /* Config collapsible */
    .bot-config-toggle{display:flex;align-items:center;gap:8px;cursor:pointer;padding:6px 14px;font-size:11px;color:#64748b;font-weight:600;transition:all .15s;background:none;border:none;font-family:inherit;width:100%;text-align:left;border-top:1px solid rgba(148,163,184,.05);}
    .bot-config-toggle:hover{color:#94a3b8;background:rgba(148,163,184,.03);}
    .bot-config-toggle .arrow{transition:transform .2s;display:inline-flex;font-size:8px;color:#475569;}
    .bot-config-toggle .arrow.open{transform:rotate(180deg);}
    .bot-config-toggle .cfg-label{flex:1;}
    .bot-config-toggle .cfg-count{font-size:9px;background:rgba(148,163,184,.06);color:#64748b;padding:1px 7px;border-radius:4px;font-weight:500;}
    /* Ads row layout */
    .bot-ads-row{display:flex;flex-direction:column;gap:8px;}
    .bot-ad-pill{display:flex;flex-direction:column;border-radius:14px;background:rgba(28,29,36,.45);border:1px solid rgba(148,163,184,.08);transition:all .15s;overflow:hidden;box-shadow:0 1px 3px rgba(0,0,0,.15);}
    .bot-ad-pill:hover{border-color:rgba(148,163,184,.16);background:rgba(28,29,36,.55);box-shadow:0 2px 8px rgba(0,0,0,.2);}
    .bot-ad-pill.selected{border-color:var(--brand);background:rgba(37,99,235,.06);box-shadow:0 0 0 1px rgba(37,99,235,.15);}

    .bot-ad-card-header{display:flex;align-items:center;gap:10px;row-gap:6px;flex-wrap:wrap;padding:12px 14px 0;font-size:12px;font-weight:600;color:#e2e8f0;}

    .bot-ad-card-header .sell-label{display:inline-flex;align-items:center;gap:5px;color:#34d399;font-weight:700;font-size:11px;background:rgba(52,211,153,.08);padding:2px 10px 2px 8px;border-radius:6px;letter-spacing:.3px;text-transform:uppercase;}
    .bot-ad-card-header .sell-label::before{content:'';width:6px;height:6px;border-radius:50%;background:#34d399;}
    /* Pedido explícito del usuario (sep 2026): Venta en verde (arriba, color
       base), Compra en rojo -- para no confundir cuál anuncio es cuál a
       simple vista. */
    .bot-ad-card-header .sell-label.buy-label{color:#fb7185;background:rgba(251,113,133,.08);}
    .bot-ad-card-header .sell-label.buy-label::before{background:#fb7185;}

    .bot-ad-card-header .status-badge{display:inline-flex;align-items:center;gap:5px;font-size:10px;font-weight:600;margin-left:auto;padding:3px 10px;border-radius:6px;white-space:nowrap;letter-spacing:.2px;}

    .bot-ad-card-header .status-badge .dot{width:6px;height:6px;border-radius:50%;background:#34d399;box-shadow:0 0 6px rgba(52,211,153,.4);}
    .bot-ad-card-header .status-badge.offline{background:rgba(100,116,139,.1);color:#94a3b8;}
    .bot-ad-card-header .status-badge.offline .dot{background:#64748b;box-shadow:none;}

    .bot-ad-card-body{padding:6px 14px 2px;display:flex;flex-direction:row;align-items:center;gap:16px;flex-wrap:wrap;}

    .bot-ad-card-price{font-size:24px;font-weight:800;color:#34d399;line-height:1.2;font-variant-numeric:tabular-nums;letter-spacing:-.3px;flex:0 0 auto;}
    .bot-ad-card-price .currency{font-size:12px;font-weight:600;color:#6ee7b7;margin-left:4px;}

    .bot-ad-card-pair{font-size:11px;color:#64748b;font-weight:500;flex:1 1 auto;min-width:0;}

    .bot-ad-card-rows{display:flex;flex-direction:column;gap:3px;padding:0 14px;font-size:11px;color:#94a3b8;min-width:0;}
    .bot-ad-card-rows .row{display:flex;align-items:center;gap:5px;padding:1px 0;}
    .bot-ad-card-rows .row .label{color:#64748b;font-size:10px;}
    .bot-ad-card-rows .row .value{color:#e2e8f0;font-weight:600;font-variant-numeric:tabular-nums;}
    .bot-ad-card-rows .row .sync-btn{display:inline-flex;align-items:center;justify-content:center;width:20px;height:20px;border-radius:6px;background:rgba(148,163,184,.06);color:#64748b;font-size:11px;cursor:pointer;transition:all .12s;flex-shrink:0;border:1px solid transparent;}
    .bot-ad-card-rows .row .sync-btn:hover{background:rgba(52,211,153,.1);color:#34d399;border-color:rgba(52,211,153,.2);}
    .bot-ad-card-rows .row .sync-btn:active{transform:rotate(180deg);}

    .bot-ad-card-methods{display:flex;flex-wrap:wrap;gap:4px;padding:4px 14px 8px;}
    .bot-ad-card-methods .pm-badge{font-size:10px;padding:2px 10px;border-radius:6px;background:rgba(37,99,235,.08);color:#93c5fd;font-weight:500;white-space:nowrap;border:1px solid rgba(37,99,235,.12);}

    .bot-ad-card-header .menu-btn{background:rgba(148,163,184,.06);border:1px solid transparent;color:#64748b;font-size:16px;cursor:pointer;padding:2px 8px;line-height:1;letter-spacing:1px;transition:all .12s;border-radius:6px;height:28px;display:flex;align-items:center;}
    .bot-ad-card-header .menu-btn:hover{background:rgba(148,163,184,.12);color:#e2e8f0;border-color:rgba(148,163,184,.1);}

    .bot-ad-menu-dropdown{position:fixed;background:#1e293b;border:1px solid rgba(148,163,184,.15);border-radius:8px;padding:4px;z-index:9999;min-width:150px;box-shadow:0 8px 24px rgba(0,0,0,.3);opacity:0;visibility:hidden;transition:opacity .12s,visibility .12s;}
    .bot-ad-menu-dropdown.open{opacity:1;visibility:visible;}
    .bot-ad-menu-dropdown .menu-item{display:block;width:100%;text-align:left;padding:8px 12px;background:none;border:none;color:#e2e8f0;font-size:13px;cursor:pointer;border-radius:6px;transition:background .1s;white-space:nowrap;}
    .bot-ad-menu-dropdown .menu-item:hover{background:rgba(148,163,184,.1);}
    .bot-ad-menu-dropdown .menu-item.danger{color:#ef4444;}
    .bot-ad-menu-dropdown .menu-item.danger:hover{background:rgba(239,68,68,.1);}

    /* iOS toggle switch */
    .toggle-switch{position:relative;display:inline-block;width:40px;height:22px;flex-shrink:0;}
    .toggle-switch input{opacity:0;width:0;height:0;}
    .toggle-switch .slider{position:absolute;cursor:pointer;top:0;left:0;right:0;bottom:0;background:#475569;border-radius:22px;transition:.2s;}
    .toggle-switch .slider::before{content:"";position:absolute;height:18px;width:18px;left:2px;bottom:2px;background:#fff;border-radius:50%;transition:.2s;box-shadow:0 1px 3px rgba(0,0,0,.2);}
    .toggle-switch input:checked+.slider{background:#22c55e;}
    .toggle-switch input:checked+.slider::before{transform:translateX(18px);}
    /* Distingue el switch "Anuncio" (prende/apaga en Binance) del switch
       "Bot" -- ambos son toggle-switch idénticos y sin texto, fácil
       confundirlos y apagar el que no era (pedido explícito del usuario). */
    .toggle-switch-ad input:checked+.slider{background:#2563eb;}

    /* Mobile: colapsa a una sola columna las grillas que asumían escritorio.
       Sin esto, columnas con contenido ancho (ej. Ordenes) empujan a las
       angostas (ej. Actividad) a un ancho casi nulo, partiendo el texto
       letra por letra. */
    @media (max-width:700px){
      .bot-cols,
      .bot-config-grid,
      .bot-accounts-grid,
      .bot-panel-form,
      .bot-panel-form.af-pro .af-grid,
      .bot-ad-card .ad-body,
      .ad-bot-config-inner,
      .bot-filter-grid{grid-template-columns:1fr!important;}
      .bot-cred-fields{grid-template-columns:1fr!important;}
      #botFilterDateCustom{grid-template-columns:1fr!important;}
    }

    /* ===== Monitor "En vivo" -- display de DJ (dic 2026, pedido explícito
       del usuario: "quiero que esa pantalla sea tipo una pantalla de
       display de DJ", probando primero acá antes de decidir si se extiende
       al resto del panel) ===== */
    .dj-display{
      position:relative;
      background:radial-gradient(135% 160% at 50% -14%, #262630 0%, #0c0c10 55%, #020203 100%);
      border-radius:16px;
      padding:4px;
      border:1px solid #2b2b35;
      box-shadow:0 0 0 1px rgba(0,0,0,.4), 0 14px 26px -14px rgba(0,0,0,.75), inset 0 0 0 1px rgba(255,255,255,.03);
    }
    /* "panel de metal cepillado" -- línea clara arriba, como el mockup
       aprobado por el usuario (dic 2026). */
    .dj-display::after{
      content:"";
      position:absolute;top:0;left:14%;right:14%;height:1px;pointer-events:none;
      background:linear-gradient(90deg, transparent, rgba(255,255,255,.3), transparent);
    }
    .dj-screen{
      position:relative;
      /* dic 2026, bug real reportado por el usuario: los pads de
         Configuracion (Precio fuente, Margen, Techo maximo, etc.) abren un
         panel absoluto hacia abajo -- cuando el pad quedaba pegado al borde
         inferior de esta pantalla, overflow:hidden lo recortaba a 0 de alto
         y no se veia NADA al tocar el boton. El fondo degradado de abajo ya
         respeta el border-radius solo, asi que no hacia falta overflow
         hidden para eso. */
      background:radial-gradient(130% 150% at 12% -10%, rgba(45,212,255,.08), transparent 55%), #070a10;
      border-radius:13px;
      padding:12px 12px 10px;
    }
    /* "discos" decorativos tipo jog wheel, uno por lado (Venta/Compra) --
       puramente visuales (dic 2026, mockup aprobado por el usuario),
       ningún dato real vive acá. */
    .dj-deck-strip{display:flex;align-items:center;justify-content:space-between;gap:8px;margin:-2px 0 10px;}
    .dj-mini-disc{position:relative;width:34px;height:34px;flex:0 0 auto;border-radius:50%;background:radial-gradient(circle at 35% 30%, #2a2f3d, #0a0c11 72%);border:3px solid #1a1d26;box-shadow:0 4px 10px rgba(0,0,0,.5), inset 0 0 0 1px rgba(255,255,255,.04);}
    .dj-mini-disc::before{content:"";position:absolute;inset:6px;border-radius:50%;border:1px dashed rgba(255,255,255,.12);}
    .dj-mini-disc span{position:absolute;inset:0;display:flex;align-items:center;justify-content:center;font-family:'Oswald',sans-serif;font-size:9px;font-weight:700;letter-spacing:.5px;}
    .dj-mini-disc.dj-disc-venta{box-shadow:0 4px 10px rgba(0,0,0,.5), 0 0 0 2px rgba(45,212,255,.5);}
    .dj-mini-disc.dj-disc-venta span{color:#2dd4ff;}
    .dj-mini-disc.dj-disc-compra{box-shadow:0 4px 10px rgba(0,0,0,.5), 0 0 0 2px rgba(57,255,143,.5);}
    .dj-mini-disc.dj-disc-compra span{color:#39ff8f;}
    .dj-deck-strip-fill{flex:1;height:1px;background:linear-gradient(90deg, rgba(148,163,184,.18), transparent 40%, transparent 60%, rgba(148,163,184,.18));}
    /* dic 2026, pedido explícito del usuario: "estos platos ahora vamos a
       convertirlo en anuncio de compra venta" -- los platos chicos (V/C)
       pasan a ser botones grandes tipo selector; clic en uno muestra su
       pantalla (Venta o Compra) en el cuadro del medio, igual que el mockup
       aprobado (imagen con VENTA/COMPRA a los costados y el cuadro celeste
       con los datos en el medio). */
    .dj-deck-row{display:flex;align-items:stretch;gap:10px;margin:4px 0 12px;}
    .dj-disc-big{flex:0 0 auto;width:96px;height:96px;border-radius:50%;background:radial-gradient(circle at 35% 30%, #262b38, #0a0c11 72%);border:3px solid #1a1d26;display:flex;flex-direction:column;align-items:center;justify-content:center;gap:2px;cursor:pointer;position:relative;box-shadow:0 6px 16px rgba(0,0,0,.5), inset 0 0 0 1px rgba(255,255,255,.04);transition:box-shadow .15s,transform .1s;font-family:'Oswald',sans-serif;}
    .dj-disc-big::before{content:"";position:absolute;inset:9px;border-radius:50%;border:1px dashed rgba(255,255,255,.12);}
    .dj-disc-big:active{transform:scale(.96);}
    .dj-disc-big .dj-disc-big-label{font-size:12px;font-weight:700;letter-spacing:.5px;z-index:1;}
    .dj-disc-big .dj-disc-big-sub{font-size:8.5px;font-weight:600;letter-spacing:1.5px;color:#64748b;z-index:1;}
    .dj-disc-venta-big{box-shadow:0 6px 16px rgba(0,0,0,.5), 0 0 0 2px rgba(57,255,143,.35);}
    .dj-disc-venta-big .dj-disc-big-label{color:#39ff8f;}
    .dj-disc-venta-big.active{box-shadow:0 6px 16px rgba(57,255,143,.3), 0 0 0 3px rgba(57,255,143,.95);}
    .dj-disc-compra-big{box-shadow:0 6px 16px rgba(0,0,0,.5), 0 0 0 2px rgba(248,113,113,.35);}
    .dj-disc-compra-big .dj-disc-big-label{color:#f87171;}
    .dj-disc-compra-big.active{box-shadow:0 6px 16px rgba(248,113,113,.3), 0 0 0 3px rgba(248,113,113,.95);}
    .dj-deck-screen{flex:1;min-width:0;border:1px solid rgba(45,212,255,.3);border-radius:10px;background:rgba(10,14,22,.5);padding:10px 14px;display:flex;flex-direction:column;justify-content:center;gap:8px;}
    .dj-deck-screen-head{display:flex;justify-content:center;}
    @media (max-width:640px){ .dj-disc-big{width:68px;height:68px;} .dj-disc-big .dj-disc-big-label{font-size:10px;} .dj-disc-big .dj-disc-big-sub{font-size:7.5px;} }
    /* dic 2026, pedido explícito del usuario (celular): la pantalla del
       medio (Venta actual/Compitiendo/Hasta dónde bajar/Costo real/Capacity/
       Límite/Cantidad/Margen) quedaba angosta a la fuerza entre los dos
       discos (96px cada uno, o 68px en celular) porque .dj-deck-row es un
       flex row de 3 columnas -- los valores se truncaban ("103...", "102...").
       En celular, los discos pasan a ir uno al lado del otro ARRIBA (su
       propia fila), y la pantalla baja a ocupar el ancho completo DEBAJO,
       pegada al borde inferior de los discos (mismo <div> de fila, flex-wrap
       + order, sin tocar el markup ni el layout de escritorio). */
    @media (max-width:640px){
      .dj-deck-row{flex-wrap:wrap;row-gap:10px;justify-content:center;}
      .dj-deck-row .dj-disc-big{order:1;}
      .dj-deck-row .dj-disc-compra-big{order:2;}
      .dj-deck-row .dj-deck-screen{order:3;flex:1 1 100%;}
    }
    /* dic 2026, pedido explícito del usuario (celular): "Límite mín/Límite
       máx/Cantidad/Margen" vivían en .dj-topmeta-row, una fila horizontal de
       píldoras chicas (fuente 9-12px) que en celular se amontonaba y se
       pisaba sola (Balance quedaba tapado por Límite máx, etc.) -- a
       diferencia de "Venta actual/Compitiendo/etc." (.dj-cell), que ya eran
       tarjetas grandes de una sola columna. En celular, cada ítem de
       .dj-topmeta-row pasa a ser su propia tarjeta de ancho completo, apilada
       una debajo de otra, con el mismo look (fondo/borde/tamaño de letra) que
       .dj-cell -- "Margen" (que YA es un .dj-cell) no necesita cambios, solo
       hereda flex-direction:column del padre. */
    @media (max-width:640px){
      .dj-topmeta-row{flex-direction:column;align-items:stretch;gap:8px;}
      .dj-topmeta-item{width:100%;box-sizing:border-box;background:rgba(255,255,255,.015);border:1px solid rgba(148,163,184,.08);border-radius:8px;padding:8px 10px;}
      .dj-topmeta-item .dj-topmeta-label{font-size:9px;}
      .dj-topmeta-item .dj-topmeta-value{font-size:17px;}
      input.dj-topmeta-edit-input{width:160px !important;max-width:100%;font-size:15px !important;padding:6px 8px !important;}
      .dj-topmeta-balance-inline .dj-topmeta-value{font-size:13px;}
    }
    .dj-screen::before{
      content:"";
      position:absolute;inset:0;
      pointer-events:none;
      background:repeating-linear-gradient(0deg, rgba(125,211,252,.03) 0px, rgba(125,211,252,.03) 1px, transparent 1px, transparent 3px);
    }
    .dj-screen-head{display:flex;align-items:center;gap:7px;margin-bottom:10px;position:relative;}
    .dj-live-dot{width:7px;height:7px;border-radius:50%;background:#ff4d6a;box-shadow:0 0 6px 1px rgba(255,77,106,.9);animation:dj-pulse 1.4s ease-in-out infinite;flex:0 0 auto;}
    @keyframes dj-pulse{0%,100%{opacity:1;transform:scale(1);}50%{opacity:.35;transform:scale(.7);}}
    .dj-screen-label{font-family:'Oswald',sans-serif;font-size:10px;font-weight:700;letter-spacing:2px;text-transform:uppercase;color:#ff8fa3;}
    /* "quiero q los anuncios tengan su nombre" (dic 2026, pedido explícito
       del usuario): nombre propio del anuncio (campo nickname, ya existía
       para la tarjeta vieja de "Anuncios") al lado de "En vivo", para
       identificar de un vistazo cuál anuncio es en la pantalla DJ nueva. */
    .dj-ad-nickname{font-family:'Oswald',sans-serif;font-size:11px;font-weight:700;letter-spacing:1px;text-transform:uppercase;color:#f8fafc;background:rgba(255,255,255,.08);border:1px solid rgba(255,255,255,.14);border-radius:5px;padding:1px 8px;margin-left:2px;}
    /* "Ecualizador" decorativo (dic 2026, pedido explícito del usuario: "que
       se vean como suben y bajan los decibeles", igual que el display real
       de un mixer de DJ) -- puramente visual, no representa ningún dato. */
    .dj-eq{display:flex;align-items:flex-end;gap:2px;height:14px;margin-left:auto;flex:0 0 auto;}
    .dj-eq span{display:block;width:3px;border-radius:1px;background:linear-gradient(180deg,#2dd4ff,#39ff8f);animation:dj-eq-bounce 1s ease-in-out infinite;}
    .dj-eq span:nth-child(1){animation-duration:.78s;animation-delay:-.1s;}
    .dj-eq span:nth-child(2){animation-duration:1.05s;animation-delay:-.5s;}
    .dj-eq span:nth-child(3){animation-duration:.68s;animation-delay:-.32s;}
    .dj-eq span:nth-child(4){animation-duration:.95s;animation-delay:-.68s;}
    .dj-eq span:nth-child(5){animation-duration:.86s;animation-delay:-.22s;}
    @keyframes dj-eq-bounce{0%,100%{height:25%;}50%{height:100%;}}
    @media (prefers-reduced-motion: reduce){
      .dj-eq span{animation:none;height:55%;}
      .dj-live-dot{animation:none;}
    }
    /* dic 2026, pedido explícito del usuario: el ecualizador ahora vive al
       lado del botón "Anuncio" -- se mueve (anima) solo cuando el anuncio
       está ON, queda quieto y apagado cuando está OFF. */
    .dj-eq-paused span{animation:none !important;height:18%;opacity:.35;}
    .dj-grid{display:grid;grid-template-columns:repeat(2,1fr);gap:8px;position:relative;}
    @media (max-width:420px){ .dj-grid, .dj-grid-3{grid-template-columns:1fr;} }
    .dj-grid-3{display:grid;grid-template-columns:repeat(3,1fr);gap:8px;position:relative;}
    .dj-grid-4{display:grid;grid-template-columns:repeat(4,1fr);gap:8px;position:relative;}
    @media (max-width:420px){ .dj-grid-4{grid-template-columns:1fr;} }
    .dj-grid-5{display:grid;grid-template-columns:repeat(5,1fr);gap:8px;position:relative;}
    @media (max-width:640px){ .dj-grid-5{grid-template-columns:repeat(2,1fr);} }
    @media (max-width:420px){ .dj-grid-5{grid-template-columns:1fr;} }
    /* "el diseño nuevo vamos ancharlo a ponerlo del tamaño de la web no
       quiero q se vea recortado" (dic 2026, pedido explícito del usuario):
       #view-p2p-bot vive dentro de <main class="content"> (padding:24px) y
       de su propio <section class="section-card"> (padding:18px) -- ambos
       achicaban el ancho disponible para la tarjeta DJ bastante antes de
       llegar a ella. El margen negativo cancela el padding de main.content
       SOLO para esta vista (no afecta otras pantallas del admin, que no son
       descendientes de #view-p2p-bot), y se reduce el padding de su propio
       section-card para recuperar más ancho real para la tarjeta.
       @media: en pantallas angostas (celular) el padding negativo se
       desactiva -- ahí no sobra ancho que recuperar y solo generaría
       scroll horizontal. */
    #view-p2p-bot{ margin:0 -24px; }
    #view-p2p-bot .section-card{ padding-left:10px; padding-right:10px; }
    @media (max-width:860px){
      #view-p2p-bot{ margin:0; }
      #view-p2p-bot .section-card{ padding-left:18px; padding-right:18px; }
    }
    /* dic 2026, pedido explícito del usuario: achicar esta capa más todavía
       en celular (ver comentario grande en .content, onze-panel.html, sobre
       las "varias capas" que achicaban el panel). */
    @media (max-width:640px){
      #view-p2p-bot .section-card{ padding-left:6px; padding-right:6px; }
    }
    .dj-cell{background:rgba(255,255,255,.015);border:1px solid rgba(148,163,184,.08);border-radius:8px;padding:8px 10px;min-width:0;}
    .dj-cell-label{font-family:'Oswald',sans-serif;font-size:9px;font-weight:700;letter-spacing:1px;text-transform:uppercase;color:#5b6b85;margin-bottom:3px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;}
    .dj-cell-value{font-family:'Share Tech Mono','SFMono-Regular',Menlo,monospace;font-weight:700;font-variant-numeric:tabular-nums;font-size:17px;line-height:1.15;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;color:#cbd5e1;}
    .dj-cell-sub{font-family:'Oswald',sans-serif;font-size:10px;color:#5b6b85;margin-top:3px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;}
    .dj-cell-venta .dj-cell-value{color:#2dd4ff;text-shadow:0 0 10px rgba(45,212,255,.45);}
    .dj-cell-competitor .dj-cell-value{color:#ffb627;text-shadow:0 0 10px rgba(255,182,39,.4);}
    .dj-cell-margin.dj-pos .dj-cell-value{color:#39ff8f;text-shadow:0 0 12px rgba(57,255,143,.5);}
    .dj-cell-margin.dj-neg .dj-cell-value{color:#ff4d6a;text-shadow:0 0 12px rgba(255,77,106,.45);}
    /* dic 2026, pedido explícito del usuario: pantalla de margen + botón de
       límites arriba (junto a "EN VIVO"), y los dos "cuadros" (Venta/Compra)
       agrupando cada lado desde su precio hasta su Top 5. */
    .dj-screen-sub{display:flex;align-items:center;gap:8px;margin:-2px 0 10px;flex-wrap:wrap;}
    .dj-margin-badge{display:flex;align-items:center;gap:6px;background:rgba(255,255,255,.02);border:1px solid rgba(148,163,184,.1);border-radius:6px;padding:3px 9px;}
    .dj-margin-badge-label{font-family:'Oswald',sans-serif;font-size:9px;font-weight:700;letter-spacing:1px;text-transform:uppercase;color:#fff;}
    .dj-screen-head .dj-margin-badge{position:absolute;left:50%;transform:translateX(-50%);}
    .dj-margin-badge-value{font-family:'Share Tech Mono','SFMono-Regular',Menlo,monospace;font-weight:700;font-size:12px;color:#cbd5e1;}
    .dj-margin-badge.dj-pos .dj-margin-badge-value{color:#39ff8f;text-shadow:0 0 8px rgba(57,255,143,.4);}
    .dj-margin-badge.dj-neg .dj-margin-badge-value{color:#ff4d6a;text-shadow:0 0 8px rgba(255,77,106,.35);}
    /* dic 2026, pedido explícito del usuario: traspasar Balance/Límite/el
       menú "⋯" de la tarjeta vieja (arriba del todo) a esta pantalla en
       vivo -- mismos campos reales, mismo menú real, solo una lectura más
       del dato (ver botRenderExploreLiveMonitor y botRefreshAdPrices). */
    .dj-topmeta-row{display:flex;align-items:center;gap:8px;margin-bottom:10px;flex-wrap:nowrap;}
    @media (max-width:640px){ .dj-topmeta-row{flex-wrap:wrap;} }
    .dj-topmeta-item{display:flex;align-items:center;gap:6px;background:rgba(255,255,255,.015);border:1px solid rgba(148,163,184,.08);border-radius:7px;padding:3px 7px;flex:0 0 auto;}
    .dj-topmeta-label{font-family:'Oswald',sans-serif;font-size:9px;font-weight:700;letter-spacing:1px;text-transform:uppercase;color:#5b6b85;}
    .dj-topmeta-value{font-family:'Share Tech Mono','SFMono-Regular',Menlo,monospace;font-weight:700;font-size:12px;color:#cbd5e1;}
    .dj-topmeta-sync{cursor:pointer;color:#5b6b85;font-size:13px;line-height:1;}
    .dj-topmeta-sync:hover{color:#2dd4ff;}
    .dj-topmeta-menu{margin-left:auto;background:rgba(255,255,255,.015);border:1px solid rgba(148,163,184,.08);color:#9ca3af;font-size:15px;line-height:1;padding:4px 10px;border-radius:7px;cursor:pointer;}
    .dj-topmeta-menu:hover{border-color:rgba(148,163,184,.25);color:#e2e8f0;}
    /* "esta parte quiero q sea editable" -- Límite mín/máx y Cantidad a
       vender (dic 2026, pedido explícito del usuario): mismos campos reales
       que la Configuración técnica (minAmount/maxAmount/
       botQtyManualTarget), ahora directo en esta fila -- layout de 2 líneas
       (etiqueta arriba, campo abajo) para que quepa cómodo al lado de
       Balance. */
    .dj-topmeta-item.dj-topmeta-edit{flex-direction:column;align-items:flex-start;gap:2px;}
    /* Bug real (dic 2026): la hoja de estilos base del panel trae
       "input[type=text]{width:100%}" -- un selector de tipo+atributo, que
       por especificidad CSS le gana a una sola clase (.dj-topmeta-edit-input)
       sin importar el orden de las reglas. Mismo patrón que ya existía en
       .dj-guard-input más abajo: hay que empatar/ganar esa especificidad a
       propósito (selector input.clase + !important en width), si no el
       input queda forzado a 100% del ancho del contenedor. */
    input.dj-topmeta-edit-input{width:66px !important;max-width:100%;background:rgba(0,0,0,.35);border:1px solid rgba(148,163,184,.2);border-radius:5px;color:#f1f5f9;font-family:'Share Tech Mono','SFMono-Regular',Menlo,monospace;font-weight:700;font-size:11px;padding:3px 5px;box-sizing:border-box;outline:none;}
    .dj-topmeta-edit-input:focus{border-color:rgba(45,212,255,.5);}
    .dj-topmeta-edit-input::placeholder{color:#475569;font-weight:400;}
    .dj-topmeta-max-btn{flex:0 0 auto;background:rgba(45,212,255,.08);border:1px solid rgba(45,212,255,.3);border-radius:5px;color:#2dd4ff;font-family:'Oswald',sans-serif;font-size:9px;font-weight:700;padding:3px 6px;cursor:pointer;}
    .dj-topmeta-balance-inline{display:flex;align-items:center;gap:4px;margin-top:5px;padding-top:4px;border-top:1px solid rgba(148,163,184,.12);}
    .dj-topmeta-balance-inline .dj-topmeta-label{font-size:8px;}
    .dj-topmeta-balance-inline .dj-topmeta-value{font-size:11px;}
    .dj-topmeta-max-btn:hover{background:rgba(45,212,255,.16);}
    .dj-topmeta-margin-cell{flex:1 1 0;min-width:0;margin:0;padding:3px 10px;display:flex;flex-direction:column;justify-content:center;}
    .dj-topmeta-margin-cell .dj-cell-label{margin-bottom:1px;}
    .dj-topmeta-margin-cell .dj-cell-value{font-size:13px;}
    /* "ordena esta parte por favor para q se vea mejor" (dic 2026, pedido
       explícito del usuario, Venta) / "organiza esto por favor compra ves
       onze" (dic 2026, mismo pedido para Compra): los cuadros de esta fila
       (Límite mín con Balance abajo / Límite máx / Cantidad / Margen en
       Venta) quedan todos del mismo ancho y de la misma altura -- antes
       Límite mín salía más alto que el resto. Esta clase vive en las dos
       filas (Venta Y Compra) a pesar del nombre histórico. */
    .dj-topmeta-row-venta{align-items:stretch;}
    .dj-topmeta-row-venta .dj-topmeta-item{flex:1 1 0;min-width:0;justify-content:center;}
    .dj-topmeta-row-venta .dj-topmeta-margin-cell{flex:1 1 0;}
    /* "organiza esto" (dic 2026): el placeholder "Max: 293,94" del campo
       Cantidad se cortaba con el ancho fijo de 66px de siempre -- en esta
       fila pareja (más ancho disponible por cuadro) se ensancha un poco. */
    .dj-topmeta-row-venta input.dj-topmeta-edit-input{width:92px !important;}
    .dj-bank-select option{background:#0b0f18;color:#f1f5f9;}
    /* "pads" físicos tipo MIDI/controlador (dic 2026, pedido explícito del
       usuario: una foto de un Pioneer DJ XDJ-RX3 como referencia de FORMA,
       no de colores -- "no tanto en los colores sino en la forma... no tan
       grandes... que vaya acorde al espacio que tenemos"). Cada botón
       principal (Límite, Capital, Banco, etc.) pasa de pastilla ancha a
       pad cuadrado chico, con un tinte de vidrio (su color real, el mismo
       de siempre) y un brillo superior simulando plástico iluminado -- cero
       cambio de wiring/guardado, solo FORMA. */
    /* "ideal que el tamaño que le pongas entren todos en una misma línea"
       (dic 2026, pedido explícito del usuario): en vez de un ancho fijo por
       pad, cada uno reparte el ancho disponible de la fila a partes iguales
       (flex-grow) -- así los 10 de Venta entran en una sola línea sin
       importar el ancho real de la pantalla, con un tope (max-width) para
       que no se vean gigantes cuando hay pocos (Compra, 3 nomás). Se vuelve
       a permitir que se apilen en 2+ líneas solo en pantallas angostas
       (celular), donde una sola línea ya no entraría ni achicando más. */
    /* dic 2026, pedido explícito del usuario: "como tenemos mas espacio las
       opciones se pueden poner en tarjetas un poco mas grande y se pueden
       hacer 2 filas" -- antes todos los pads se apretaban en 1 sola fila
       (max-width:79px, nowrap), dejando textos como "Filtrar pago" casi
       ilegibles. Ahora envuelve en varias filas siempre (no solo en
       mobile) con tarjetas más anchas. */
    /* dic 2026, pedido explícito del usuario: cuando la última fila no se
       llena entera (ej. Venta con 10 pads en filas de a 7, la 2da fila
       queda con solo 3: Dif. anuncios/Excluir/Igualar precio), esos 3
       quedaban pegados a la izquierda con un hueco vacío a la derecha --
       ahora esa fila sobrante queda centrada en vez de pegada al borde. */
    .dj-pads-grid{display:flex;flex-wrap:wrap;gap:8px;margin-bottom:2px;justify-content:center;}
    .dj-pads-grid .dj-box-limits{margin:0;flex:1 1 110px;min-width:100px;max-width:150px;}
    @media (max-width:640px){
      .dj-pads-grid .dj-box-limits{flex:1 1 auto;max-width:none;}
    }
    .dj-limits-btn{
      display:flex;flex-direction:column;align-items:center;justify-content:center;gap:3px;
      width:100%;min-height:54px;padding:7px 5px;margin-left:0;box-sizing:border-box;
      font-family:'Oswald',sans-serif;text-align:center;word-break:break-word;
      border-radius:6px;border:1px solid rgba(var(--pad-rgb,148,163,184),.55);cursor:pointer;
      position:relative;overflow:hidden;color:#ffffff;
      background:linear-gradient(165deg,rgba(var(--pad-rgb,148,163,184),.2),rgba(10,11,15,.97) 50%);
      box-shadow:0 2px 5px rgba(0,0,0,.5),inset 0 0 0 1px rgba(0,0,0,.35);
      transition:filter .12s,transform .08s;
    }
    /* "la palabra puede ir arriba y el monto abajo" (dic 2026, pedido
       explícito del usuario, ej. Límite/Banco/Estrategia): dos líneas en vez
       de "Etiqueta: valor" corrido -- la etiqueta chica arriba, el valor
       real más grande y más legible abajo. */
    .dj-pad-label{display:block;font-size:9px;font-weight:600;letter-spacing:.4px;text-transform:uppercase;color:rgba(255,255,255,.72);text-shadow:0 1px 2px rgba(0,0,0,.9);}
    .dj-pad-value{display:block;font-size:13px;font-weight:700;line-height:1.2;text-shadow:0 1px 3px rgba(0,0,0,.95),0 0 6px rgba(0,0,0,.6);}
    .dj-limits-btn::before{
      content:"";position:absolute;top:0;left:0;right:0;height:30%;
      background:linear-gradient(180deg,rgba(255,255,255,.12),rgba(255,255,255,0));
      pointer-events:none;
    }
    .dj-limits-btn:hover{filter:brightness(1.25);}
    .dj-limits-btn:active{transform:scale(.95);}
    .dj-limits-panel{margin-bottom:10px;padding:8px;background:rgba(255,255,255,.015);border:1px solid rgba(148,163,184,.08);border-radius:8px;}
    .dj-limits-chips{display:flex;flex-wrap:wrap;gap:6px;margin-bottom:6px;}
    .dj-limit-chip{font-family:'Oswald',sans-serif;background:linear-gradient(145deg,#1b1b21,#131316);border:1px solid rgba(148,163,184,.18);color:#8c9bb5;font-size:11px;font-weight:600;padding:5px 11px;border-radius:8px;cursor:pointer;}
    .dj-limit-chip:hover{border-color:rgba(148,163,184,.4);color:#cbd5e1;}
    .dj-limit-chip.active{background:rgba(45,212,255,.12);border-color:#2dd4ff;color:#2dd4ff;box-shadow:0 0 10px rgba(45,212,255,.25);}
    .dj-pad-limite{--pad-rgb:245,158,11;}
    .dj-pad-limite .dj-limit-chip.active{background:rgba(245,158,11,.14);border-color:#f59e0b;color:#f59e0b;box-shadow:0 0 10px rgba(245,158,11,.3);}
    .dj-pad-capital{--pad-rgb:236,72,153;}
    .dj-pad-capital .dj-limit-chip.active{background:rgba(236,72,153,.14);border-color:#ec4899;color:#ec4899;box-shadow:0 0 10px rgba(236,72,153,.3);}
    .dj-pad-banco{--pad-rgb:34,211,238;}
    .dj-pad-banco .dj-limit-chip.active{background:rgba(34,211,238,.14);border-color:#22d3ee;color:#22d3ee;box-shadow:0 0 10px rgba(34,211,238,.3);}
    .dj-pad-top1diff{--pad-rgb:163,230,53;}
    .dj-pad-top1diff .dj-limit-chip.active{background:rgba(163,230,53,.14);border-color:#a3e635;color:#a3e635;box-shadow:0 0 10px rgba(163,230,53,.3);}
    .dj-pad-estrategia{--pad-rgb:167,139,250;}
    .dj-pad-estrategia .dj-limit-chip.active{background:rgba(167,139,250,.14);border-color:#a78bfa;color:#a78bfa;box-shadow:0 0 10px rgba(167,139,250,.3);}
    .dj-pad-diffpuntos{--pad-rgb:251,146,60;}
    .dj-pad-diffpuntos .dj-limit-chip.active{background:rgba(251,146,60,.14);border-color:#fb923c;color:#fb923c;box-shadow:0 0 10px rgba(251,146,60,.3);}
    .dj-pad-margen{--pad-rgb:74,222,128;}
    .dj-pad-margen .dj-limit-chip.active{background:rgba(74,222,128,.14);border-color:#4ade80;color:#4ade80;box-shadow:0 0 10px rgba(74,222,128,.3);}
    .dj-pad-cycleinterval{--pad-rgb:129,140,248;}
    .dj-pad-cycleinterval .dj-limit-chip.active{background:rgba(129,140,248,.14);border-color:#818cf8;color:#818cf8;box-shadow:0 0 10px rgba(129,140,248,.3);}
    .dj-pad-minaddiff{--pad-rgb:45,217,196;}
    .dj-pad-minaddiff .dj-limit-chip.active{background:rgba(45,217,196,.14);border-color:#2dd9c4;color:#2dd9c4;box-shadow:0 0 10px rgba(45,217,196,.3);}
    .dj-pad-exclude{--pad-rgb:251,113,133;}
    .dj-pad-matchallowed{--pad-rgb:56,189,248;}
    .dj-pad-buymargin{--pad-rgb:74,222,128;}
    .dj-pad-ceiling{--pad-rgb:251,113,133;}
    .dj-pad-commission{--pad-rgb:251,191,36;}
    /* dic 2026, pedido explícito del usuario: "necesito que vayan aparte en
       otro formato donde yo pueda subir y bajar tipo como subirle y bajarle
       el volumen... con el formato de poder bajar y subir como lo tenia en
       la configuración anterior" -- mismo +/- que ya existía en
       Configuración (botMarginStep), ahora en una fila propia de 3 tarjetas
       entre la pantalla en vivo y la grilla de pads de siempre. */
    .dj-stepper-row{display:flex;gap:6px;margin:8px 0;}
    .dj-stepper-card{
      flex:1;min-width:0;box-sizing:border-box;text-align:center;padding:4px 4px;
      border-radius:7px;border:1px solid rgba(var(--pad-rgb,148,163,184),.55);
      background:linear-gradient(165deg,rgba(var(--pad-rgb,148,163,184),.18),rgba(10,11,15,.97) 55%);
      box-shadow:0 2px 6px rgba(0,0,0,.5),inset 0 0 0 1px rgba(0,0,0,.35);
    }
    .dj-stepper-card .dj-pad-label{font-size:10px;}
    .dj-stepper-controls{display:flex;align-items:center;justify-content:center;gap:7px;margin-top:2px;}
    .dj-stepper-btn{
      width:23px;height:23px;flex:0 0 auto;border-radius:50%;cursor:pointer;
      border:1px solid rgba(var(--pad-rgb,148,163,184),.6);color:#fff;
      background:linear-gradient(165deg,rgba(var(--pad-rgb,148,163,184),.3),rgba(10,11,15,.95));
      font-size:14px;font-weight:700;line-height:1;display:flex;align-items:center;justify-content:center;
      transition:filter .1s,transform .08s;font-family:'Oswald',sans-serif;
    }
    .dj-stepper-btn:hover{filter:brightness(1.3);}
    .dj-stepper-btn:active{transform:scale(.9);}
    .dj-stepper-card .dj-pad-value{font-size:15px;min-width:56px;}
    /* ".dj-stepper-card .dj-stepper-text-input" (2 clases) a propósito, igual
       que ".dj-limits-panel .dj-limits-input" más abajo: hay un reset global
       "input[type=text]{width:100%;padding:12px;...}" (en onze-panel.html)
       con la MISMA especificidad que una sola clase -- sin el refuerzo, ese
       reset le ganaba (padding 12px en vez de 2px, font 16px en vez de 15px,
       inflando la tarjeta a 70px de alto). */
    .dj-stepper-card .dj-stepper-text-input{
      width:64px;max-width:100%;text-align:center;background:transparent;border:none;
      border-bottom:1px solid rgba(var(--pad-rgb,148,163,184),.5);color:#f8fafc;
      font-family:'Oswald',sans-serif;font-size:15px;font-weight:700;padding:2px 0;outline:none;
    }
    .dj-stepper-card .dj-stepper-text-input:focus{border-bottom-color:#fff;}
    .dj-pad-unit{font-size:13px;font-weight:700;color:#cbd5e1;margin-left:2px;}
    /* "hacer algo para que se vean como 3 cosas diferentes: pantalla en
       vivo, estas 3 opciones, y luego las otras opciones" (dic 2026,
       pedido explícito del usuario) -- una línea fina tipo "costura de
       panel" entre cada bloque, en vez de que todo quede pegado seguido. */
    .dj-section-divider{height:1px;margin:10px 3px;background:linear-gradient(90deg,transparent,rgba(148,163,184,.3) 15%,rgba(148,163,184,.3) 85%,transparent);}
    /* ".dj-limits-panel .dj-limits-input" (2 clases) en vez de solo
       ".dj-limits-input" (1 clase) a propósito: el panel tiene un reset
       global "input[type=text]{width:100%}" (1 clase-equivalente + 1 tipo)
       con la MISMA especificidad que una sola clase -- sin el refuerzo acá,
       ese reset le ganaba al ancho chico que se pidió para este campo. */
    .dj-limits-panel .dj-limits-input{width:120px;max-width:100%;background:rgba(0,0,0,.3);border:1px solid rgba(148,163,184,.18);border-radius:6px;color:#f1f5f9;font-size:11px;padding:5px 8px;font-family:inherit;box-sizing:border-box;}
    .dj-limits-input::placeholder{color:#475569;}
    .dj-box{margin-top:10px;}
    .dj-box-label{font-family:'Oswald',sans-serif;font-size:10px;font-weight:700;letter-spacing:1px;text-transform:uppercase;color:#8c9bb5;margin-bottom:6px;}
    /* "margen de seguidad ponlo al lado de intervalo de ciclo mejor del
       lado izquierdo" (dic 2026, pedido explícito del usuario, 3er ajuste
       de ubicación): Margen seguridad vuelve a vivir en la grilla de pads
       de siempre -- pero sin esta regla, su .dj-stepper-card base trae
       flex:1 (pensado para su fila ancha original) y se estira para llenar
       todo el resto de la fila dentro del flex-wrap de .dj-pads-grid,
       chocando/superponiéndose con el pad de al lado (mismo bug ya visto
       una vez con "Filtrar pago"). flex:0 0 auto lo deja del ancho de su
       propio contenido, como cualquier otro pad. */
    .dj-pads-grid .dj-stepper-card{flex:0 0 auto;}
    /* dic 2026, pedido explícito del usuario: "Límite"/"Capital
       competidor"/"Margen deseado" deben quedar UNO AL LADO DEL OTRO, no
       apilados -- inline-block hace que se acomoden en fila (y recién
       bajen de línea si no entran) como texto normal. El panel de cada uno
       se vuelve "flotante" (position:absolute) para que, al abrirlo, se
       despliegue hacia abajo SOLO debajo de su propio botón, sin empujar
       a los botones de al lado ni cambiar el ancho de la fila. */
    .dj-box-limits{position:relative;display:inline-block;vertical-align:top;margin:0 8px 8px 0;}
    .dj-box-limits .dj-limits-btn{margin-left:0;}
    /* El panel original tenía un fondo casi transparente (pensado para
       cuando empujaba el contenido hacia abajo, no para flotar encima).
       Ahora que es un flotante (position:absolute), necesita un fondo
       SÓLIDO -- si no, se ve el texto de atrás (Venta actual, Compitiendo,
       etc.) transparentándose a través de los chips, como reportó el
       usuario. */
    .dj-box-limits .dj-limits-panel{position:absolute;top:100%;left:0;z-index:20;min-width:220px;margin-top:4px;margin-bottom:0;background:#0b0f18;box-shadow:0 8px 20px -6px rgba(0,0,0,.6),0 0 0 1px rgba(0,0,0,.3);}
    .dj-btn{display:block;width:100%;margin-top:10px;padding:9px 10px;border-radius:8px;background:rgba(45,212,255,.06);border:1px solid rgba(45,212,255,.3);color:#2dd4ff;font-size:11px;font-weight:800;letter-spacing:.6px;text-transform:uppercase;cursor:pointer;transition:all .15s;font-family:inherit;}
    .dj-btn:hover{background:rgba(45,212,255,.14);border-color:rgba(45,212,255,.55);}
    /* Lista "con quién podría estar compitiendo" -- top 5 Venta y top 5
       Compra (dic 2026, pedido explícito del usuario), misma piel DJ. */
    .dj-top5{background:rgba(255,255,255,.015);border:1px solid rgba(148,163,184,.08);border-radius:8px;padding:8px 10px;min-width:0;}
    .dj-top5-row{display:flex;align-items:center;gap:7px;padding:4px 0;}
    .dj-top5-row + .dj-top5-row{border-top:1px solid rgba(148,163,184,.06);}
    .dj-top5-row.dj-top5-header{padding-bottom:5px;border-bottom:1px solid rgba(148,163,184,.14);}
    .dj-top5-row.dj-top5-header + .dj-top5-row{border-top:none;}
    .dj-top5-row.dj-top5-header span{font-family:'Oswald',sans-serif;font-size:10px;text-transform:uppercase;letter-spacing:.3px;color:#64748b;font-weight:700;}
    /* "Margen deseado" (dic 2026) -- resalta la fila que YA cumple el %
       pedido, sin tocar nada real, solo para que salte a la vista. */
    .dj-top5-row.dj-top5-qualify{background:rgba(57,255,143,.08);border-radius:6px;margin:0 -6px;padding:4px 6px;}
    .dj-top5-row.dj-top5-qualify .dj-top5-rank{width:auto;font-size:11px;}
    /* dic 2026, pedido explícito del usuario: elegir con cuál competidor
       competir, tocando directo la fila. */
    .dj-top5-row.dj-top5-clickable{cursor:pointer;border-radius:6px;margin:0 -6px;padding:4px 6px;transition:background .12s;}
    .dj-top5-row.dj-top5-clickable:hover{background:rgba(45,212,255,.1);}
    .dj-top5-row.dj-top5-clickable:active{background:rgba(45,212,255,.18);}
    .dj-top5-rank{font-family:'Share Tech Mono',monospace;font-size:10.5px;color:#475569;width:16px;flex:0 0 auto;font-variant-numeric:tabular-nums;}
    .dj-top5-nick{flex:0 1 72px;min-width:0;font-family:'Oswald',sans-serif;font-size:12px;color:#f1f5f9;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;}
    /* "separame arriba la cantidad de usdt con minimo y maximo. q la
       palabra cantidad usdt este alineada con el valor" (dic 2026, pedido
       explícito del usuario): "Cantidad USDT" y "Mín - Máx" pasan a ser
       dos columnas propias (antes un solo texto de ancho variable), cada
       una alineada con su encabezado. "estas letras necesito q sean mas
       grandes": todos los tamaños de esta tabla suben un poco. */
    .dj-top5-cap{font-family:'Share Tech Mono',monospace;font-size:11px;color:#fff;flex:0 0 auto;min-width:72px;text-align:center;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;}
    .dj-top5-limits{font-family:'Share Tech Mono',monospace;font-size:10.5px;color:#fff;flex:1;min-width:0;text-align:center;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;}
    .dj-top5-price{font-family:'Share Tech Mono','SFMono-Regular',Menlo,monospace;font-weight:700;font-variant-numeric:tabular-nums;font-size:15px;flex:0 0 auto;min-width:68px;}
    .dj-top5-margin{font-family:'Share Tech Mono','SFMono-Regular',Menlo,monospace;font-weight:700;font-variant-numeric:tabular-nums;font-size:12.5px;flex:0 0 auto;min-width:52px;text-align:right;}
    /* El encabezado "Margen ganancia" es más largo que cualquier valor real
       de esa columna (ej. "+0.356%") -- si no se envuelve, empuja hacia la
       izquierda y queda escrito arriba de Precio en vez de arriba de su
       propia columna. Se parte en 2 líneas (ver botDjTop5Header) y se deja
       envolver, sin tocar el ancho real de las filas de datos. */
    .dj-top5-row.dj-top5-header .dj-top5-margin{white-space:normal;line-height:1.25;}
    .dj-top5-margin.dj-pos{color:#39ff8f;text-shadow:0 0 8px rgba(57,255,143,.35);}
    .dj-top5-margin.dj-neg{color:#ff4d6a;text-shadow:0 0 8px rgba(255,77,106,.3);}
    /* dic 2026, pedido explícito del usuario: botón visible "Aplicar" por
       fila de Top 5 Venta (antes solo la fila entera era clickeable, sin
       ningún indicio visual de que hiciera algo) -- ver botApplyTop5Target. */
    /* botón "Aplicar" como un hot-cue físico -- coral/rojo encendido (dic
       2026, mockup aprobado por el usuario). */
    .dj-top5-apply-btn{flex:0 0 auto;font-family:'Oswald',sans-serif;background:linear-gradient(145deg,#fb7185,#e11d48);border:none;color:#fff;font-size:9px;font-weight:700;letter-spacing:.3px;text-transform:uppercase;padding:4px 9px;border-radius:6px;cursor:pointer;box-shadow:0 0 10px rgba(251,113,133,.45);}
    .dj-top5-apply-btn:hover{box-shadow:0 0 14px rgba(251,113,133,.65);}
    /* dic 2026, pedido explícito del usuario: "Aplicar" se salía de la
       pantalla en celular -- la fila (rank+nombre+cantidad+mín-máx+precio+
       margen+botón) tiene varias columnas con ancho mínimo fijo que sumadas
       superan el ancho real del celular. Se angostan esos mínimos y las
       fuentes en celular, y se deja scroll horizontal DENTRO de la tabla
       como red de seguridad (nunca corta "Aplicar" fuera de alcance, aunque
       algún nombre de competidor sea largo). */
    @media (max-width:640px){
      .dj-top5{overflow-x:auto;}
      .dj-top5-row{gap:5px;}
      .dj-top5-cap{min-width:46px;font-size:9.5px;}
      .dj-top5-price{min-width:50px;font-size:12px;}
      .dj-top5-margin{min-width:36px;font-size:10.5px;}
      .dj-top5-apply-btn{font-size:8px;padding:4px 6px;}
    }
    .dj-ctrl-row{display:flex;gap:10px;margin-bottom:10px;flex-wrap:wrap;}
    /* switches tipo interruptor físico con luz LED (dic 2026, mockup
       aprobado por el usuario) -- el punto de luz es un ::before puramente
       de CSS, no se tocó el markup/onclick real de estos botones. */
    .dj-ctrl-btn{position:relative;font-family:'Oswald',sans-serif;background:linear-gradient(180deg,#17171c,#0e0e11);border:1px solid rgba(255,255,255,.1);color:#9ca3af;font-size:11px;font-weight:600;letter-spacing:.5px;padding:7px 12px 7px 24px;border-radius:9px;cursor:pointer;box-shadow:inset 0 2px 4px rgba(0,0,0,.6);}
    .dj-ctrl-btn::before{content:"";position:absolute;left:10px;top:50%;transform:translateY(-50%);width:9px;height:9px;border-radius:50%;background:#3a3a42;}
    .dj-ctrl-btn.dj-ctrl-on{color:#e5e5ea;}
    .dj-ctrl-btn.dj-ctrl-on::before{background:#34d399;box-shadow:0 0 8px 2px rgba(52,211,153,.75);}
    .dj-ctrl-btn.dj-ctrl-off{color:#e5e5ea;}
    .dj-ctrl-btn.dj-ctrl-off::before{background:#fb7185;box-shadow:0 0 8px 2px rgba(251,113,133,.75);}
    .dj-ctrl-btn:disabled{opacity:.5;cursor:default;}

    /* "Configuración" con el mismo display de DJ (dic 2026, pedido explícito
       del usuario) -- SOLO look & feel: ningún id/onchange/condicional de
       los 12 campos se tocó, esto es puro reskin de .dj-display/.dj-screen
       (mismas clases que ya usa "En vivo") alrededor del .bot-config-grid
       que ya existía. */
    .dj-config-screen{padding:12px 12px 4px;}
    .dj-config-grid{display:grid;grid-template-columns:1fr 1fr;gap:12px;}
    .dj-config-grid label{display:flex;flex-direction:column;gap:3px;font-size:10px;font-weight:700;letter-spacing:.5px;text-transform:uppercase;color:#9db3d6;}
    .dj-config-grid input,.dj-config-grid select{padding:7px 10px;border-radius:7px;border:1px solid rgba(148,163,184,.18);background:rgba(0,0,0,.3);color:#f1f5f9;font-size:13px;font-weight:600;outline:none;font-family:ui-monospace,'SFMono-Regular',Menlo,monospace;transition:border-color .15s;}
    .dj-config-grid select{font-family:inherit;font-weight:600;}
    .dj-config-grid input:focus,.dj-config-grid select:focus{border-color:#2dd4ff;box-shadow:0 0 0 3px rgba(45,212,255,.12);}
    .dj-config-grid input::placeholder{color:#475569;}
    .dj-config-grid input:disabled{opacity:.6;color:#9db3d6;}
    .dj-config-grid .help-text{font-size:9px;color:#64748b;margin-top:1px;text-transform:none;letter-spacing:0;font-weight:500;}
    .dj-config-grid .btn.small.ghost{background:rgba(45,212,255,.06);border:1px solid rgba(45,212,255,.25);color:#2dd4ff;}
    /* "Apagado por margen estipulado" (dic 2026, pedido explícito del
       usuario) -- fila para configurar el % y, si ya se disparó, alerta
       roja con el botón "Reactivar anuncio". */
    .dj-guard-row{display:flex;align-items:center;gap:6px;margin-top:8px;font-size:10px;color:#8c9bb5;}
    .dj-guard-row label{white-space:nowrap;}
    /* width/flex con !important a propósito: hay un reset de ancho (100%)
       en una hoja de estilos de otro origen (ej. chunk de Next con
       "crossorigin") cuyo cssRules tira SecurityError -- no se puede leer
       su selector exacto desde JS para igualar/superar su especificidad a
       mano (ya se intentó con 2 clases, ".dj-limits-input" más arriba, y
       no alcanzó acá). !important es la única forma confiable de ganarle
       a una regla que ni siquiera se puede inspeccionar. */
    .dj-guard-row .dj-guard-input{width:60px !important;flex:0 0 auto !important;background:rgba(0,0,0,.3);border:1px solid rgba(148,163,184,.18);border-radius:6px;color:#f1f5f9;font-size:11px;padding:4px 6px;font-family:inherit;box-sizing:border-box;}
    .dj-guard-alert{display:flex;flex-direction:column;gap:6px;background:rgba(255,77,106,.08);border:1px solid rgba(255,77,106,.4);border-radius:8px;padding:10px;margin:-2px 0 10px;}
    .dj-guard-alert-text{font-size:11px;color:#ff8fa3;line-height:1.4;}
    .dj-guard-alert-text b{color:#ff4d6a;}
    .dj-guard-reactivate-btn{align-self:flex-start;background:rgba(255,77,106,.12);border:1px solid #ff4d6a;color:#ff8fa3;font-size:10px;font-weight:800;letter-spacing:.5px;text-transform:uppercase;padding:6px 12px;border-radius:6px;cursor:pointer;font-family:inherit;}
    .dj-guard-reactivate-btn:hover{background:rgba(255,77,106,.22);}
    .dj-guard-newstrategy-btn{background:rgba(45,212,255,.12);border-color:#2dd4ff;color:#aee9ff;}
    .dj-guard-newstrategy-btn:hover{background:rgba(45,212,255,.22);}
  `;
  document.head.appendChild(style);
}

  function buildP2PBotView(){
    if(document.getElementById("view-p2p-bot")) return;

    const section = document.createElement("section");
    section.className = "view admin-only-view";
    section.id = "view-p2p-bot";
    section.innerHTML = `
    <section class="section-card">
      <div class="section-top">
        <div>
          <h2 class="section-title" style="font-size:18px;">P2P Bot</h2>
          <p class="section-text" style="margin-top:2px;font-size:12px;color:#64748b;">Bot automático de P2P Market Making</p>
        </div>
      </div>

      <div class="bot-view-inner">
        <!-- "quiero que sea al mismo estilo de display de dj pero imaginate
             algo tipo collage que cada cuadro tiene lo que le corresponde"
             (dic 2026, pedido explícito del usuario): Exchange / Control
             (Iniciar-Detener-Panel P2P) / Cuenta (ONZE-ZINPLE, CLP-VES) en
             3 cuadros separados dentro de la misma pantalla DJ oscura. El
             indicador "Ejecutando (...)" que vivía al lado del título se
             sacó por completo ("esto yo considero que no cumple ninguna
             funcion") -- el estado de cada exchange sigue visible en la
             tarjeta "Exchange" del tablero de abajo (En ejecución/Detenido). -->
        <div class="dj-header-display">
          <div class="dj-header-grid">
            <div class="dj-header-box">
              <div class="dj-box-label">Exchange</div>
              <div class="bot-exchange-tabs" id="botExchangeTabs">
                <button class="bot-exchange-btn active" data-exchange="binance" onclick="window.botSelectExchange('binance')">
                  <svg viewBox="0 0 127 127" width="20" height="20"><polygon fill="#F3BA2F" points="38.2,53.2 62.8,28.6 87.4,53.2 101.7,38.9 62.8,0 23.9,38.9"/><rect x="3.6" y="53.2" transform="matrix(0.7071 0.7071 -0.7071 0.7071 48.8 8.8)" fill="#F3BA2F" width="20.2" height="20.2"/><polygon fill="#F3BA2F" points="38.2,73.4 62.8,98 87.4,73.4 101.7,87.7 101.7,87.7 62.8,126.6 23.9,87.7 23.8,87.7"/><rect x="101.6" y="53.2" transform="matrix(-0.7071 0.7071 -0.7071 -0.7071 235.5 29.1)" fill="#F3BA2F" width="20.2" height="20.2"/><polygon fill="#F3BA2F" points="77.3,63.3 77.3,63.3 62.8,48.8 52,59.5 52,59.5 50.8,60.7 48.3,63.3 48.3,63.3 48.2,63.3 48.3,63.3 62.8,77.8 77.3,63.3 77.3,63.3"/></svg>
                  <span class="exchange-label">Binance</span>
                </button>
                <button class="bot-exchange-btn" data-exchange="bybit" onclick="window.botSelectExchange('bybit')">
                  <svg viewBox="0 0 2500 2500" width="20" height="20"><rect y="0" fill="#1B1B2F" width="2500" height="2500"/><polygon fill="#F7A600" points="1622,1408 1622,958 1713,958 1713,1408"/><path fill="#fff" d="M569,1542H375v-450h186c90,0,143,49,143,126c0,50-34,82-57,93c28,13,64,41,64,101c0,84-59,129-142,129V1542z M554,1171h-89v104h89c38,0,60-21,60-52S592,1171,554,1171z M560,1354h-94v111h94c41,0,61-25,61-56c0-30-20-55-60-55H560z"/><polygon fill="#fff" points="986,1357 986,1542 896,1542 896,1357 757,1092 856,1092 942,1273 1027,1092 1125,1092"/><path fill="#fff" d="M1382,1542h-194v-450h186c90,0,143,49,143,126c0,50-34,82-57,93c28,13,64,41,64,101c0,84-59,129-142,129V1542z M1367,1171h-88v104h88c38,0,60-21,60-52S1405,1171,1367,1171z M1373,1354h-94v111h94c41,0,61-25,61-56C1434,1379,1414,1354,1373,1354z"/><polygon fill="#fff" points="2004,1170 2004,1542 1914,1542 1914,1170 1793,1170 1793,1092 2125,1092 2125,1170"/></svg>
                  <span class="exchange-label">Bybit</span>
                </button>
                <button class="bot-exchange-btn" data-exchange="okx" onclick="window.botSelectExchange('okx')">
                  <svg viewBox="0 0 1024 1024" width="20" height="20"><rect width="1024" height="1024" rx="140" fill="#000"/><g transform="translate(512,512)" fill="#fff"><rect x="-320" y="-320" width="160" height="160" rx="28"/><rect x="160" y="-320" width="160" height="160" rx="28"/><rect x="-320" y="160" width="160" height="160" rx="28"/><rect x="160" y="160" width="160" height="160" rx="28"/><rect x="-130" y="-130" width="260" height="260" rx="40"/></g></svg>
                  <span class="exchange-label">OKX</span>
                </button>
              </div>
            </div>
            <div class="dj-header-box">
              <div class="dj-box-label">Control</div>
              <div class="bot-control-row">
                <button class="btn" type="button" id="botStartBtn" onclick="window.botStartExchange()" style="background:linear-gradient(135deg,#059669,#047857);border:none;color:#fff;">▶ Iniciar</button>
                <button class="btn danger" type="button" id="botStopBtn" onclick="window.botStopExchange()">■ Detener</button>
                <button class="btn" type="button" id="botPanelBtn" onclick="window.botOpenPanel()" style="border-color:rgba(59,130,246,.4);background:linear-gradient(145deg,#0a1628,#050d1a);color:#bfdbfe;box-shadow:1px 1px 3px rgba(0,0,0,.5), inset 0 1px 0 rgba(255,255,255,.05), 0 0 10px rgba(59,130,246,.25);text-shadow:0 0 6px rgba(59,130,246,.35);">📊 Panel P2P</button>
                <!-- "esta pantalla ya no es necesaria tenerla" (dic 2026,
                     pedido explícito del usuario): la tarjeta "COSTO REAL
                     (con comisión)"/"PRECIO MINIMO VENTA" (botBuyPriceCard)
                     se sacó del markup -- quedaba duplicada con la tarjeta
                     "Costo real + comisión" que ya muestra cada anuncio en
                     su propia pantalla DJ. botUpdateBuyPrice() sigue
                     corriendo igual (sincroniza el input de Precio fuente en
                     modo Capacity y refresca las insignias de costo por
                     anuncio, botCostBadge_*) -- solo se dejó de pintar esta
                     tarjeta puntual, sin tocar esa lógica real. -->
              </div>
            </div>
            <div class="dj-header-box">
              <div class="dj-box-label">Cuenta</div>
              <!-- "dividir entre cuentas y pais o poner pais en otra
                   tarjeta porque confunde" (dic 2026, pedido explícito del
                   usuario): antes ONZE/ZINPLE y CLP/VES vivían juntos en la
                   misma tarjeta "Cuenta" -- ahora cada switcher tiene su
                   propia tarjeta separada, "Cuenta" (ONZE/ZINPLE) y "País"
                   (CLP/VES), para que no se mezclen dos decisiones
                   distintas en un solo cuadro. -->
              <div id="botAcctSwitcher" style="display:flex;flex-wrap:wrap;gap:6px;justify-content:center;">
                <button class="btn bot-acct-btn active" data-label="ONZE" onclick="window.botSetActiveLabel('ONZE')" style="padding:5px 14px;font-size:12px;font-weight:700;">ONZE</button>
                <button class="btn bot-acct-btn" data-label="ZINPLE" onclick="window.botSetActiveLabel('ZINPLE')" style="padding:5px 14px;font-size:12px;font-weight:700;">ZINPLE</button>
              </div>
              <!-- "de este pon 3 ahi en la misma tarjeta y q ese puedan
                   mover q tenga efecto real" (dic 2026, pedido explícito del
                   usuario): 3 faders, arrastrables de verdad con el mouse/
                   dedo (ver initDecoFaders/los listeners de drag más abajo
                   en este archivo) y la posición se guarda en localStorage
                   para que no "resetee" al recargar. TODAVÍA no están
                   conectados a ningún valor real del bot (margen, comisión,
                   intervalo, etc.) -- eso se preguntó al usuario y no se
                   confirmó qué debía controlar cada uno, así que por ahora
                   son controles de verdad (se mueven, quedan donde los
                   dejás) pero sin efecto sobre la configuración del bot. -->
              <div style="display:flex;gap:8px;justify-content:center;margin-top:auto;margin-bottom:4px;">
                <div class="dj-deco-fader dj-deco-fader-interactive" id="botDecoFader1" style="--fader-accent:#00d4ff;margin:0;" aria-hidden="true">
                  <div class="dj-deco-fader-track"></div>
                  <div class="dj-deco-fader-cap"></div>
                </div>
                <div class="dj-deco-fader dj-deco-fader-interactive" id="botDecoFader2" style="--fader-accent:#00d4ff;margin:0;" aria-hidden="true">
                  <div class="dj-deco-fader-track"></div>
                  <div class="dj-deco-fader-cap"></div>
                </div>
                <div class="dj-deco-fader dj-deco-fader-interactive" id="botDecoFader3" style="--fader-accent:#00d4ff;margin:0;" aria-hidden="true">
                  <div class="dj-deco-fader-track"></div>
                  <div class="dj-deco-fader-cap"></div>
                </div>
              </div>
            </div>
            <div class="dj-header-box">
              <div class="dj-box-label">País</div>
              <!-- "aqui en pais coloca 2 una al lado de la otra centrada"
                   (dic 2026, pedido explícito del usuario): CLP/VES ya
                   estaban lado a lado -- se centran dentro de la tarjeta. La
                   perilla giratoria se deja igual acá (el pedido de
                   quitarla/reemplazarla por el fader era solo para Cuenta). -->
              <div id="botPairSwitcher" style="display:flex;flex-wrap:wrap;gap:6px;justify-content:center;">
                <button class="btn bot-pair-btn active" data-pair="CLP" onclick="window.botSetActivePair('CLP')" style="padding:5px 14px;font-size:12px;font-weight:700;">CLP</button>
                <button class="btn bot-pair-btn" data-pair="VES" onclick="window.botSetActivePair('VES')" style="padding:5px 14px;font-size:12px;font-weight:700;">VES</button>
              </div>
              <!-- "aqui coloca 2 que 1 solo se ve muy vacio" (dic 2026,
                   pedido explícito del usuario sobre País): se agrega una
                   segunda perilla, lado a lado con la primera -- ambas
                   siguen siendo puramente decorativas, solo para que la
                   tarjeta no se vea tan vacía. -->
              <div style="display:flex;gap:10px;justify-content:center;margin-top:auto;margin-bottom:4px;">
                <div class="dj-deco-knob" style="--knob-accent:rgba(52,211,153,.4);--knob-accent-solid:#34d399;margin:0;" aria-hidden="true"></div>
                <div class="dj-deco-knob" style="--knob-accent:rgba(52,211,153,.4);--knob-accent-solid:#34d399;margin:0;" aria-hidden="true"></div>
              </div>
            </div>
            <!-- "me refiero a la tarjeta de color verde q indicaba cuales
                 exchange estaban con el bot activo" (dic 2026, pedido
                 explícito del usuario): vuelve como su propio cuadro
                 "Estado" dentro del collage, en vez del pill chico que
                 vivía al lado del título. Mismos ids de siempre
                 (botStatusIndicator/Dot/Text) -- updateBotUI() ya los
                 actualiza solo si existen, no hizo falta tocar esa función. -->
            <div class="dj-header-box">
              <div class="dj-box-label">Estado</div>
              <!-- "esta tarjeta que sea tipo como la pantalla que trae el
                   display donde se ven los nombres de la musica" (dic 2026,
                   pedido explícito del usuario): pantalla LCD oscura, misma
                   idea que .dj-screen. "cambiale el diseño de escrito pues
                   tipo bot activos y salen los 3 uno abajo del otro" --
                   reemplaza el texto único "Ejecutando (Okx, Binance,
                   Bybit)" por un título fijo + una fila propia por exchange
                   (cada una con su propio punto de estado), en vez de un
                   párrafo que se corta mal. updateBotUI() pinta cada fila
                   según status._allExchanges (ver más abajo en este
                   archivo). -->
              <div class="dj-lcd-screen">
                <div class="dj-lcd-title">Bot Activos</div>
                <!-- "si me cambio de cuenta pero dejo bots prendidos en la
                     otra, debe seguir indicando el nombre de esa cuenta y
                     sus bots activos" (dic 2026, pedido explícito del
                     usuario): antes esta lista mostraba SOLO la cuenta que
                     estás mirando (botActiveLabel) -- si cambiabas de
                     pestaña, perdías de vista lo que seguía corriendo en la
                     otra, sin ningún aviso. Ahora botRefreshBotActivosStatus()
                     (ver más abajo) consulta LAS DOS cuentas en paralelo,
                     sin importar la pestaña activa, y arma una fila por
                     cada "Cuenta: Exchange" que esté realmente encendido --
                     las filas se generan dinámicamente (ya no son 3 fijas),
                     así que no hay límite de cuántas combinaciones cuenta×
                     exchange pueden aparecer a la vez. -->
                <div id="botExchangeStatusList" class="dj-lcd-exchange-list">
                  <div id="botExchangeStatusEmpty" class="dj-lcd-exchange-empty">Sin bots activos</div>
                </div>
              </div>
            </div>
          </div>
        </div>

        <!-- "esto vamos a quitarlo tambien" (dic 2026, pedido explícito del
             usuario): el tablero de 9 estadísticas (Exchange/Ciclos/Ordenes/
             Spread/Competidores/Anuncio propio/Cambios-hora/Weight API/
             Límite Binance) se sacó por completo. Las actualizaciones que
             vivían en scheduleBotCycle() (botKpiCambios/UltimoCambio/Weight/
             Competitors/CompetitorsSub) ahora chequean que el elemento
             exista antes de escribirle -- antes de este cambio esas líneas
             no tenían guard, así que sin la grilla hubieran lanzado un
             TypeError que cortaba en silencio el resto del ciclo
             (window.botRefreshExchange/botCycleRefresh, más abajo en la
             misma función) -- ver el guard nuevo ahí. -->

        <!-- Four cards: Config exchange → Anuncios → Credenciales → Config anuncio -->
        <div class="bot-cols">
          <!-- Exchange-level config (hidden for Binance, visible for Bybit) -->
          <div id="botExchangeConfigSection" class="bot-card bot-cols-full">
            <button class="bot-config-toggle" id="botExConfigToggle" onclick="var c=document.getElementById('botExchangeConfigGrid');var a=this.querySelector('.arrow');c.style.display=c.style.display==='none'?'grid':'none';a.classList.toggle('open');">
              <span class="arrow open">▶</span> Config del exchange <span style="font-size:10px;color:#64748b;font-weight:400;">(default para todos los anuncios)</span>
            </button>
            <div class="bot-config-grid" id="botExchangeConfigGrid">
              <label>
                Estrategia
                <select id="botExStrategy" onchange="window.botSaveExchangeConfig();var g=document.getElementById('botExchangeConfigGrid');var t=g.querySelector('#botExTop1DiffLabel');var s=g.querySelector('#botExSpreadPctLabel');if(t)t.style.display=this.value==='spread'?'none':'';if(s)s.style.display=this.value==='top1'?'none':''">
                  <option value="top1">Top 1</option>
                  <option value="spread">Spread fijo</option>
                </select>
              </label>
              <label id="botExTop1DiffLabel">
                <span style="display:flex;align-items:center;justify-content:space-between;width:100%;"><span>Diferencia top 1 (${window.botActivePair||'CLP'})</span><button class="btn small ghost" type="button" onclick="window.botSaveExchangeConfig()" title="Guardar" style="font-size:12px;padding:2px 6px;">💾</button></span>
                <input id="botExTop1Diff" type="text" inputmode="decimal" value="0.1" onchange="window.botSanitizeDecimalInput(this);window.botSaveExchangeConfig()">
                <span class="help-text">Precio = mejor competidor − este valor</span>
              </label>
              <label id="botExSpreadPctLabel" style="display:none;">
                Spread (%)
                <input id="botExSpreadPct" type="text" inputmode="decimal" value="0.5" onchange="window.botSanitizeDecimalInput(this);window.botSaveExchangeConfig()">
              </label>
              <label>
                Precio fuente
                <div style="display:flex;gap:6px;align-items:center;margin-top:2px;">
                  <select id="botExPriceSource" onchange="window.botSaveExchangeConfig();botUpdateBuyPrice()" style="flex:0 0 100px;padding:7px 10px;border-radius:6px;border:1px solid rgba(148,163,184,.15);background:rgba(28,29,36,.5);color:#f8fafc;font-size:12px;outline:none;font-family:inherit;">
                    <option value="capacity">Capacity</option>
                    <option value="manual">Manual</option>
                  </select>
                  <input id="botExPriceFloorPct" type="text" inputmode="decimal" value="0" placeholder="895.83" onchange="window.botSanitizeDecimalInput(this);botUpdateBuyPrice();window.botSaveExchangeConfig()" style="flex:1;min-width:0;">
                </div>
                <span class="help-text">Precio mínimo de venta en CLP</span>
              </label>
              <label id="botExCommissionPctLabel" style="display:none;">
                Comisión (%)
                <input id="botExCommissionPct" type="text" inputmode="decimal" value="0.14" onchange="window.botSanitizeDecimalInput(this);window.botSaveExchangeConfig()">
              </label>
              <label>
                Margen seguridad (%)
                <div style="display:flex;align-items:center;gap:4px;">
                  <button type="button" class="btn small ghost" onclick="window.botMarginStep('botExSafeMarginPct',${priceDecimalsFor(window.botActivePair) === 3 ? -0.001 : -0.01},${priceDecimalsFor(window.botActivePair)})" style="flex:0 0 auto;padding:6px 12px;font-size:15px;line-height:1;">−</button>
                  <input id="botExSafeMarginPct" type="text" inputmode="decimal" value="0" onchange="window.botSanitizeDecimalInput(this);window.botSaveExchangeConfig();window.botExUpdateSafeMarginHint()" oninput="window.botSanitizeDecimalInput(this);window.botExUpdateSafeMarginHint()" style="flex:1;min-width:0;text-align:center;">
                  <button type="button" class="btn small ghost" onclick="window.botMarginStep('botExSafeMarginPct',${priceDecimalsFor(window.botActivePair) === 3 ? 0.001 : 0.01},${priceDecimalsFor(window.botActivePair)})" style="flex:0 0 auto;padding:6px 12px;font-size:15px;line-height:1;">+</button>
                </div>
                <span id="botExSafeMarginHint" style="font-size:10px;color:#64748b;"></span>
                <span class="help-text">No competir si el #1 está a menos de este % sobre tu costo real</span>
              </label>
              <label>
                Capital min competidor (USDT)
                <input id="botExMinCompetitorCapital" type="text" inputmode="decimal" value="" placeholder="Sin filtro" onchange="window.botSanitizeDecimalInput(this);window.botSaveExchangeConfig()">
              </label>
              <label>
                Filtrar pago
                <select id="botExCompetePayType" onchange="window.botSaveExchangeConfig()">
                  <option value="all">Todos</option>
                  <option value="match">Mismos del anuncio</option>
                </select>
              </label>
              <label>
                Circuit breaker (% caída)
                <input id="botCircuitBreakPct" type="text" inputmode="decimal" value="3" autocomplete="off" onblur="window.botSanitizeDecimalInput(this);window.botSaveExchangeConfig()" onkeydown="if(event.key==='Enter'){event.preventDefault();this.blur();}">
              </label>
              <form autocomplete="off" style="display:contents"><label>
                Límite diferencia anuncios (%)
                <input id="botMinAdPriceDiffPct" type="text" inputmode="decimal" value="0.1" autocomplete="off" onblur="window.botSanitizeDecimalInput(this);window.botSaveExchangeConfig()" onkeydown="if(event.key==='Enter'){event.preventDefault();this.blur();}">
                <span class="help-text">Distancia mínima entre precios de tus propios anuncios (Binance exige ≥0.1%)</span>
              </label></form>
              <label>
                Intervalo ciclo (seg)
                <input id="botCycleInterval" type="text" inputmode="decimal" value="10" min="1" autocomplete="off" onblur="window.botSanitizeDecimalInput(this);window.botSaveExchangeConfig()" onkeydown="if(event.key==='Enter'){event.preventDefault();this.blur();}">
                <span class="help-text">Tiempo entre cada ciclo</span>
              </label>
            </div>
          </div>

          <!-- Anuncios (second) -->
          <div id="botAdsSection" class="bot-card onze-ads-bg" style="grid-column:1/-1;">
            <div class="onze-ads-content">
              <div style="display:flex;align-items:center;gap:10px;margin-bottom:12px;flex-wrap:wrap;">
                <span style="font-size:14px;font-weight:800;color:#f1f5f9;letter-spacing:.2px;">Anuncios</span>
                <span class="bot-section-title" style="margin:0;font-size:12px;font-weight:500;color:#64748b;"><span id="botAdsExchangeLabel">Binance</span></span>
                <span style="font-size:11px;font-weight:600;color:#fbbf24;" id="botCambiosCounter"></span>
                <span style="flex:1;"></span>
                <!-- "estos 3 botones vamos a meterlos al diseño nuevo" (dic
                     2026, pedido explícito del usuario): Fuerza del
                     mercado/Sincronizar/Nuevo anuncio se mudaron de acá
                     (header viejo, estilo claro) a cada tarjeta DJ, como
                     iconos sin texto junto a "⋯" (ver dj-ctrl-end-group en
                     botRenderExploreLiveMonitor/botRenderBuyExploreLiveMonitor
                     más abajo) -- mismas 3 funciones globales de siempre. -->
              </div>
              <!-- Selector Venta/Compra (botSetAdsSideFilter/bot-ads-side-btn)
                   y los símbolos flotantes (₮/$/₿, onze-usdt-glyph) que vivían
                   acá se sacaron por completo (dic 2026, pedido explícito del
                   usuario: "estos iconos que se mueven hay que quitarlos" +
                   "ya estos botones no cumplen ninguna funcion porque ya todo
                   se maneja por el diseño nuevo") -- cada tarjeta DJ dentro de
                   #botAdsList ya muestra Venta y Compra juntas, así que el
                   filtro de lado quedó sin uso real. -->
              <div id="botAdsList" class="bot-ads-row">
                <div style="color:#64748b;font-size:12px;text-align:center;padding:16px 0;">Cargando anuncios...</div>
              </div>
            </div>
          </div>
          <!-- "Fuerza del mercado" (dic 2026, pedido explícito del usuario):
               vista APARTE, no por anuncio -- suma el capital TOTAL ofrecido
               en Venta (oferta) contra el total pedido en Compra (demanda)
               de TODO el mercado (no filtrado por método de pago de ningún
               anuncio puntual), para CLP y VES al mismo tiempo. Es un
               indicador DIRECCIONAL simple (no una garantía): si un lado
               domina claramente, sugiere hacia dónde hay presión de precio.
               Solo lectura -- /api/p2p/bot/market-strength nunca toca ni
               guarda nada de ningún anuncio. -->
          <div id="botMarketStrength" class="bot-card" style="grid-column:1/-1;display:none;">
            <div style="display:flex;align-items:center;gap:10px;margin-bottom:10px;flex-wrap:wrap;">
              <span style="font-size:14px;font-weight:800;color:#f1f5f9;">📊 Fuerza del mercado</span>
              <span class="help-text" style="margin:0;">Capital total de Venta (oferta) vs Compra (demanda) -- indicador de hacia dónde puede ir el precio</span>
              <span style="flex:1;"></span>
              <button class="btn small ghost" type="button" onclick="window.botRunMarketStrength()" style="font-size:10px;padding:5px 10px;border-radius:6px;">↻ Actualizar</button>
            </div>
            <div id="botMarketStrengthResult">
              <div style="color:#64748b;font-size:12px;">Cargando...</div>
            </div>
          </div>
          <div id="botBybitAdSection" class="bot-card onze-ads-bg" style="grid-column:1/-1;display:none;">
            <div class="onze-ads-content">
              <div style="display:flex;align-items:center;gap:8px;margin-bottom:8px;flex-wrap:wrap;">
                <span style="font-size:13px;font-weight:700;color:#e2e8f0;">Anuncio Bybit</span>
                <span style="flex:1;"></span>
                <span id="botRelevoBtnContainer"></span>
                <button class="btn small ghost" type="button" onclick="window.botSyncNow()" style="font-size:10px;">↻</button>
              </div>
              <div id="botBybitAdContent"></div>
            </div>
          </div>

          <!-- Resumen combinado Binance+Bybit+OKX (sep 2026, pedido
               explícito del usuario; OKX agregado oct 2026): tarjeta PROPIA,
               separada de "Ciclo de Ventas" -- antes vivía adentro de esa
               misma tarjeta y se veía como un dato más del ciclo individual,
               lo cual confundía. Es un total aparte (suma de los ciclos
               ACTIVOS de cada exchange, 0 si ese exchange no tiene ninguno
               abierto -- ver app/api/p2p/cycle/combined-totals/route.ts) y
               ahora se ve como tal: su propio recuadro, con su propio
               estilo. Solo aplica a Venta, no a Compra (mismo criterio de
               siempre). OKX no tiene bot (solo ventas manuales), así que su
               total acá viene 100% de "+ Venta Manual"/ventas manuales
               auto-sumadas -- ver syncManualSaleToActiveCycle en
               manual-sale/route.ts. -->
          <div id="botCycleCombinedSummary" class="bot-combined-card" style="grid-column:1/-1;display:none;">
            <div class="bot-combined-title"><span class="dot"></span>Resumen combinado · Binance + Bybit + OKX</div>
            <div class="bot-combined-grid">
              <div class="bot-combined-tile">
                <div class="bot-combined-tile-label">🟡 CLP Binance</div>
                <div class="bot-combined-tile-value" id="botCycleCombinedBinance" style="color:#f0b90b;">—</div>
              </div>
              <div class="bot-combined-tile">
                <div class="bot-combined-tile-label">🟠 CLP Bybit</div>
                <div class="bot-combined-tile-value" id="botCycleCombinedBybit" style="color:#f7a600;">—</div>
              </div>
              <div class="bot-combined-tile">
                <div class="bot-combined-tile-label">⚫ CLP OKX</div>
                <div class="bot-combined-tile-value" id="botCycleCombinedOkx" style="color:#e2e8f0;">—</div>
              </div>
              <div class="bot-combined-tile" style="border-color:rgba(0,212,255,.35);background:rgba(0,212,255,.05);">
                <div class="bot-combined-tile-label">🔗 Total combinado</div>
                <div class="bot-combined-tile-value" id="botCycleCombinedTotal" style="color:#00d4ff;">—</div>
              </div>
            </div>
          </div>

          <!-- Cycle de ventas P2P -->
          <div id="botCycleSection" class="bot-card bot-cycle-card" style="grid-column:1/-1;">
            <div style="display:flex;align-items:center;gap:10px;flex-wrap:wrap;">
              <div style="display:flex;align-items:center;gap:8px;">
                <span class="bot-cycle-head-icon">🔄</span>
                <span id="botCycleSectionTitle" style="font-size:14px;font-weight:800;color:#f1f5f9;letter-spacing:.2px;">Ciclo de Ventas</span>
                <span id="botCycleLabel" style="font-size:10px;font-weight:700;padding:2px 9px;border-radius:999px;background:rgba(148,163,184,.12);color:#94a3b8;">Inactivo</span>
              </div>
              <span style="flex:1;"></span>
              <button class="btn small" id="botCycleStartBtn" onclick="window.botCycleStart()" style="font-size:11px;padding:6px 14px;border-radius:7px;background:linear-gradient(135deg,#059669,#047857);border:none;color:#fff;font-weight:700;box-shadow:0 2px 8px -2px rgba(5,150,105,.5);">▶ Iniciar Ciclo</button>
              <button class="btn small secondary" id="botCycleAddSaleBtn" onclick="window.botCycleAddSale()" style="font-size:11px;padding:6px 14px;border-radius:7px;display:none;font-weight:700;">+ Venta Manual</button>
              <button class="btn small" id="botCycleCloseBtn" onclick="window.botCycleClose()" style="font-size:11px;padding:6px 14px;border-radius:7px;display:none;background:rgba(239,68,68,.14);border:1px solid rgba(239,68,68,.3);color:#fca5a5;font-weight:700;">■ Cerrar Ciclo</button>
              <button class="btn small secondary" onclick="window.botCycleShowHistory()" style="font-size:11px;padding:6px 14px;border-radius:7px;font-weight:700;">📜 Historial</button>
              <!-- "Exportar Compras" (sep 2026, pedido explícito del usuario):
                   solo para Compra -- la trabajadora que factura necesita
                   buscar/descargar por rango de fecha las compras reales
                   (con número de orden) para llevar la contabilidad. Se
                   oculta en Venta a propósito (el usuario pidió esto SOLO
                   para Compra: "la venta como está ya está bien"). -->
              <button class="bot-icon-btn-download" id="botCycleExportBuyBtn" onclick="window.botCycleExportBuy()" title="Exportar Compras" style="display:none;">
                <svg viewBox="0 0 24 24"><path d="M12 3v12"/><path d="m7 10 5 5 5-5"/><path d="M5 21h14"/></svg>
              </button>
              <!-- Contabilidad VES (dic 2026, pedido explícito del usuario):
                   declaración anual de impuestos en Venezuela -- registro de
                   Entradas (ventas reales, "comprando VES") y Salidas
                   (capacitys creados, "vendiendo esos Bs") para armar un
                   excel mensual. Solo se muestra con VES activo (ver
                   botSetActivePair) -- no aplica a CLP. -->
              <button class="btn small secondary" id="botCycleVesAccountingBtn" onclick="window.botCycleVesAccounting()" style="font-size:11px;padding:6px 14px;border-radius:7px;display:none;font-weight:700;">📊 Contabilidad</button>
            </div>
            <!-- Selector Venta/Compra -- mismo patrón que el de "Anuncios" (sep
                 2026): separa el Ciclo de Compra del de Venta sin tocar nada
                 del camino de Venta si nadie toca este selector (default
                 "SELL", ver window.botCycleSideFilter más abajo). -->
            <div style="display:flex;gap:6px;margin-top:10px;">
              <button class="btn small ghost bot-cycle-side-btn active" type="button" data-side="SELL" onclick="window.botSetCycleSideFilter('SELL')" style="font-size:11px;padding:5px 12px;border-radius:6px;background:rgba(52,211,153,.14);border-color:rgba(52,211,153,.4);color:#34d399;">Venta</button>
              <button class="btn small ghost bot-cycle-side-btn" type="button" data-side="BUY" onclick="window.botSetCycleSideFilter('BUY')" style="font-size:11px;padding:5px 12px;border-radius:6px;color:#fb7185;border-color:rgba(251,113,133,.25);">Compra</button>
            </div>
            <div id="botCycleEmptyHint" class="bot-cycle-empty">
              <span class="bce-icon">⏸️</span>
              <p>No hay un ciclo activo. Inicia uno para llevar el conteo automático de ventas de esta cuenta.</p>
            </div>
            <div id="botCycleInfo" style="margin-top:12px;display:none;">
              <div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(120px,1fr));gap:8px;">
                <div class="bot-cycle-tile bot-cycle-tile2 bct-inicio">
                  <div class="bot-cycle-tile-label">Inicio</div>
                  <div class="bot-cycle-tile-value" id="botCycleStartTime" style="font-size:13px;">—</div>
                </div>
                <div class="bot-cycle-tile bot-cycle-tile2 bct-usdt">
                  <div class="bot-cycle-tile-label" id="botCycleUsdtLabel">USDT vendidos</div>
                  <div class="bot-cycle-tile-value" id="botCycleUsdt">0</div>
                </div>
                <div class="bot-cycle-tile bot-cycle-tile2 bct-clp">
                  <div class="bot-cycle-tile-label" id="botCycleClpLabel">CLP Binance</div>
                  <div class="bot-cycle-tile-value" id="botCycleBinanceClp" style="color:#60a5fa;">0</div>
                </div>
                <div class="bot-cycle-tile bot-cycle-tile2 bct-manual" id="botCycleManualClpTile">
                  <div class="bot-cycle-tile-label">CLP manual</div>
                  <div class="bot-cycle-tile-value" id="botCycleManualClp" style="color:#fbbf24;">0</div>
                </div>
                <div class="bot-cycle-tile bot-cycle-tile2 bct-total" style="border-color:rgba(0,212,255,.25);">
                  <div class="bot-cycle-tile-label">Total CLP</div>
                  <div class="bot-cycle-tile-value" id="botCycleTotalClp" style="color:#00d4ff;font-size:16px;">0</div>
                </div>
                <div class="bot-cycle-tile bot-cycle-tile2 bct-autocierre" onclick="window.botCycleEditMinClose()" style="cursor:pointer;" title="Click para editar el monto de auto-cierre">
                  <div class="bot-cycle-tile-label">Auto-cierre en ✏️</div>
                  <div class="bot-cycle-tile-value" id="botCycleMinClose" style="font-size:13px;color:#c084fc;">—</div>
                </div>
              </div>
              <div style="margin-top:10px;">
                <div style="display:flex;align-items:center;gap:8px;margin-bottom:6px;">
                  <div style="font-size:11px;font-weight:700;color:#94a3b8;text-transform:uppercase;letter-spacing:.3px;">🧾 Órdenes de este ciclo</div>
                  <span id="botCycleSetAsideChip" onclick="window.botCycleToggleSetAsideList()" style="display:none;cursor:pointer;font-size:10px;font-weight:700;padding:2px 9px;border-radius:999px;background:rgba(251,191,36,.14);border:1px solid rgba(251,191,36,.3);color:#fbbf24;"></span>
                </div>
                <div id="botCycleOrdersList" style="max-height:220px;overflow-y:auto;border:1px solid rgba(148,163,184,.1);border-radius:8px;background:rgba(2,4,8,.45);">
                  <div style="color:#64748b;font-size:11px;text-align:center;padding:12px 0;">Sin órdenes todavía</div>
                </div>
                <div id="botCycleSetAsideList" style="display:none;margin-top:8px;border:1px solid rgba(251,191,36,.2);border-radius:8px;background:rgba(251,191,36,.04);"></div>
              </div>
            </div>
            <!-- Ciclo de Ventas para VES (dic 2026, pedido explícito del
                 usuario): acá el "ciclo" NO es el P2PCycle de arriba (eso es
                 100% CLP, con botón manual de Iniciar/Cerrar y auto-cierre
                 por monto) -- es la vida de un capacity VES, de que se activa
                 a que se completa solo. Reutiliza el cálculo que ya existe en
                 calculateP2PCapacityStats('VES') (el mismo que alimenta
                 Capacity > Completados), así la ganancia que se ve acá es
                 EXACTAMENTE la misma que la que queda guardada al completarse
                 -- ver botCycleRefreshVes más abajo. -->
            <div id="botCycleVesEmptyHint" class="bot-cycle-empty" style="display:none;">
              <span class="bce-icon">⏸️</span>
              <p>No hay ningún capacity VES activo. Creá uno en la pestaña Capacity (VES) para que el bot empiece a competir y este ciclo arranque solo.</p>
            </div>
            <div id="botCycleVesInfo" style="margin-top:12px;display:none;">
              <div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(120px,1fr));gap:8px;">
                <div class="bot-cycle-tile bot-cycle-tile2 bct-inicio">
                  <div class="bot-cycle-tile-label">Capacity activo</div>
                  <div class="bot-cycle-tile-value" id="botCycleVesProvider" style="font-size:13px;">—</div>
                </div>
                <div class="bot-cycle-tile bot-cycle-tile2 bct-clp">
                  <div class="bot-cycle-tile-label">Comprado</div>
                  <div class="bot-cycle-tile-value" id="botCycleVesBought" style="color:#60a5fa;">0</div>
                </div>
                <div class="bot-cycle-tile bot-cycle-tile2 bct-usdt">
                  <div class="bot-cycle-tile-label">USDT vendido</div>
                  <div class="bot-cycle-tile-value" id="botCycleVesUsdtSold">0</div>
                </div>
                <div class="bot-cycle-tile bot-cycle-tile2 bct-manual">
                  <div class="bot-cycle-tile-label">Vendido hasta ahora</div>
                  <div class="bot-cycle-tile-value" id="botCycleVesSold" style="color:#fbbf24;">0</div>
                </div>
                <div class="bot-cycle-tile bot-cycle-tile2" style="border-color:rgba(148,163,184,.2);">
                  <div class="bot-cycle-tile-label">Restante</div>
                  <div class="bot-cycle-tile-value" id="botCycleVesRemaining" style="font-size:14px;">0</div>
                </div>
                <div class="bot-cycle-tile bot-cycle-tile2 bct-total" style="border-color:rgba(0,212,255,.25);">
                  <div class="bot-cycle-tile-label">Ganancia hasta ahora</div>
                  <div class="bot-cycle-tile-value" id="botCycleVesProfit" style="color:#00d4ff;font-size:16px;">0</div>
                </div>
              </div>
            </div>
            <div id="botCycleManualList" style="margin-top:10px;font-size:11px;color:#94a3b8;display:none;"></div>
          </div>
          <!-- no more separate per-ad config container -- config is inline in each ad pill -->
        </div>

        <!-- "vamos a diseñar estas 2 como pantallas de display pero full
             pro en hd 4k que la pantalla tenga un diseño asi como de...
             ponte unos 40 grados y tambien pueda acostarse como la opcion
             de levantar la pantalla y acostarla" (dic 2026, pedido
             explícito del usuario): Actividad y Ordenes pasan a ser
             "monitores" con perspectiva 3D real (inclinados ~40°, como un
             monitor reclinado) + un botón propio por pantalla para
             levantarla (de frente, 0°) o volver a acostarla (40°). Ver
             CSS .bot-monitor-wrap/.bot-monitor-screen y
             window.botToggleMonitorTilt más abajo en este archivo. -->
        <div class="bot-cols">
          <div class="bot-monitor-wrap">
            <div class="bot-card bot-monitor-screen" id="botActivityScreen">
              <div class="bot-section-title">Actividad <span class="badge">en vivo</span></div>
              <div id="botLogContainer" class="bot-log-container">
                <div style="color:#64748b;font-size:11px;text-align:center;padding:16px 0;">Cargando actividad...</div>
              </div>
            </div>
            <button type="button" class="bot-monitor-toggle" onclick="window.botToggleMonitorTilt('botActivityScreen')" title="Levantar / acostar pantalla">⤒</button>
          </div>
          <div class="bot-monitor-wrap">
            <div class="bot-card bot-monitor-screen" id="botOrdersScreen">
              <div class="bot-section-title">Ordenes <span class="badge">recientes</span></div>
              <div id="botOrdersContainer" class="bot-orders-container">
                <div style="color:#64748b;font-size:11px;text-align:center;padding:16px 0;">Sin ordenes registradas</div>
              </div>
            </div>
            <button type="button" class="bot-monitor-toggle" onclick="window.botToggleMonitorTilt('botOrdersScreen')" title="Levantar / acostar pantalla">⤒</button>
          </div>
        </div>

        <!-- Libro de ventas (dic 2026, pedido explícito del usuario): pantalla
             propia de ancho completo, arriba de Credenciales -- solo visible
             en Bybit/OKX (ver botSelectExchange). -->
        <div class="bot-cols">
          <div id="botSellerLedgerSection" class="bot-card" style="grid-column:1/-1;display:none;">
            <div style="display:flex;align-items:center;justify-content:space-between;gap:8px;flex-wrap:wrap;">
              <div style="display:flex;align-items:center;gap:8px;">
                <span style="font-size:13px;font-weight:700;color:#e2e8f0;">📒 Libro de ventas</span>
                <span class="badge">en vivo</span>
              </div>
              <div style="display:flex;gap:4px;">
                ${["2h","12h","24h","hoy"].map(w => `<button type="button" class="seller-ledger-window-btn" data-window="${w}" onclick="window.botSellerLedgerSetWindow('${w}')" style="padding:3px 9px;border-radius:7px;border:1px solid rgba(168,85,247,.35);background:transparent;color:#e9d5ff;font-size:11px;cursor:pointer;">${w === "hoy" ? "Hoy" : w}</button>`).join("")}
              </div>
            </div>
            <div id="sellerLedgerBody" style="margin-top:10px;max-height:320px;overflow-y:auto;">
              <div style="color:#64748b;font-size:11px;text-align:center;padding:16px 0;">Cargando...</div>
            </div>
          </div>
        </div>

        <!-- Credenciales -- pedido explícito del usuario (sep 2026): que
             vaya de última, debajo de Actividad y Órdenes (antes estaba
             entre Anuncios y Ciclo de Ventas). dic 2026: vuelve a ir sola,
             ancho completo, debajo del Libro de ventas. -->
        <div class="bot-cols">
          <div id="botCredentialsSection" class="bot-card" style="grid-column:1/-1;">
            <div style="display:flex;align-items:center;gap:8px;">
              <span style="font-size:13px;font-weight:700;color:#e2e8f0;">Credenciales</span>
              <span style="font-size:11px;color:#64748b;" id="botCredExchangeLabel">Binance</span>
            </div>
            <div id="botCredFields" class="bot-cred-fields" style="margin-top:10px;"></div>
            <div id="botCredStatus" style="margin-top:8px;font-size:12px;color:#94a3b8;"></div>
          </div>
        </div>
      </div>
    </section>
    <!-- Panel P2P Modal -->
    <div id="botPanelModal" class="modal" style="display:none;" onclick="if(event.target===this)window.botClosePanel()">
      <div class="modal-dialog">
        <div class="modal-card" style="max-width:800px;">
          <div class="modal-head">
            <h3 class="modal-title"><span style="color:var(--brand);">●</span> Panel P2P &mdash; <span id="botPanelExchangeLabel">Binance</span></h3>
            <div style="display:flex;align-items:center;gap:8px;margin-left:auto;">
              <button id="botSoundToggle" class="btn small ghost" type="button" onclick="window.botToggleSound()" style="padding:4px 6px;display:inline-flex;align-items:center;" title="Activar/desactivar sonido de notificaciones">
                <svg id="botSoundIcon" viewBox="0 0 24 24" style="width:14px;height:14px;stroke:currentColor;fill:none;stroke-width:2;stroke-linecap:round;stroke-linejoin:round;"><path d="M11 5L6 9H2v6h4l5 4V5z"/><path d="M19.07 4.93a10 10 0 0 1 0 14.14M15.54 8.46a5 5 0 0 1 0 7.07"/></svg>
              </button>
              <button class="close-btn" type="button" onclick="window.botClosePanel()">&times;</button>
            </div>
          </div>
          <div class="bot-panel-sub">
            <button class="bot-panel-tab active" data-paneltab="orders" onclick="window.botSwitchPanelTab('orders')">📋 Ordenes</button>
            <button class="bot-panel-tab" data-paneltab="ads" onclick="window.botSwitchPanelTab('ads')">📢 Anuncios</button>
            <button class="bot-panel-tab" data-paneltab="accounts" onclick="window.botSwitchPanelTab('accounts')">🏦 Cuentas</button>
            <button class="bot-panel-tab" data-paneltab="security" onclick="window.botSwitchPanelTab('security')">🔐 Seguridad</button>
            <button class="bot-panel-tab" data-paneltab="skipo" onclick="window.botSwitchPanelTab('skipo')">💱 Skipo</button>
          </div>
          <div class="modal-content">
            <!-- Tab: Ordenes activas -->
            <div id="botPanelOrders" class="bot-panel-tab-content" style="position:relative;">
              <!-- Venta / Compra -->
              <div style="display:flex;gap:6px;margin-bottom:10px;">
                <button class="btn small ghost bot-orders-side-btn active" type="button" data-side="SELL" onclick="window.botSetOrdersSideFilter('SELL')" style="font-size:11px;padding:5px 12px;border-radius:6px;background:rgba(52,211,153,.14);border-color:rgba(52,211,153,.4);color:#34d399;">Venta</button>
                <button class="btn small ghost bot-orders-side-btn" type="button" data-side="BUY" onclick="window.botSetOrdersSideFilter('BUY')" style="font-size:11px;padding:5px 12px;border-radius:6px;color:#fb7185;border-color:rgba(251,113,133,.25);">Compra</button>
              </div>
              <!-- Main tabs: En curso / Procesadas -->
              <div style="display:flex;align-items:center;border-bottom:1px solid rgba(148,163,184,.08);margin-bottom:10px;">
                <div style="display:flex;flex:1;">
                  <button class="bot-orders-main-tab active" data-orders-tab="active" onclick="window.botSwitchOrdersTab('active')">🔴 En curso</button>
                  <button class="bot-orders-main-tab" data-orders-tab="history" onclick="window.botSwitchOrdersTab('history')">✅ Procesadas</button>
                </div>
                <div id="botOrdersHistoryIcons" style="display:none;gap:4px;padding-bottom:4px;">
                  <button class="bot-orders-icon-btn" onclick="window.botToggleOrdersSearch()" title="Buscar">
                    <svg viewBox="0 0 24 24"><circle cx="11" cy="11" r="7"/><path d="M20 20l-4.35-4.35"/></svg>
                  </button>
                  <button class="bot-orders-icon-btn" onclick="window.botToggleOrdersFilters()" title="Filtros">
                    <svg viewBox="0 0 24 24"><path d="M4 7h16"/><path d="M7 12h10"/><path d="M10 17h4"/></svg>
                  </button>
                </div>
                <div id="botChatToggleInline" style="display:flex;align-items:center;gap:5px;padding-bottom:4px;padding-left:8px;border-left:1px solid rgba(148,163,184,.15);margin-left:4px;">
                  <input id="botChatBotEnabled" type="checkbox" onchange="window.botSaveExchangeConfig()" style="width:14px;height:14px;accent-color:#22c55e;">
                  <span style="font-size:10px;color:#94a3b8;white-space:nowrap;">Chat 🤖</span>
                </div>
              </div>
              <!-- Sub-filters for "En curso" -->
               <div id="botOrdersActiveFilters" style="display:flex;gap:4px;margin-bottom:8px;flex-wrap:wrap;align-items:center;">
                <button class="bot-orders-filter active" data-filter="unpaid" onclick="window.botSetOrdersFilter('unpaid')">No pagado <span class="bot-filter-count" data-filter="unpaid" style="font-size:9px;background:rgba(251,191,36,.2);color:#fbbf24;padding:0px 4px;border-radius:3px;margin-left:3px;">0</span></button>
                <button class="bot-orders-filter" data-filter="paid" onclick="window.botSetOrdersFilter('paid')">Pagado <span class="bot-filter-count" data-filter="paid" style="font-size:9px;background:rgba(96,165,250,.2);color:#60a5fa;padding:0px 4px;border-radius:3px;margin-left:3px;">0</span></button>
                <button class="bot-orders-filter" data-filter="appealed" onclick="window.botSetOrdersFilter('appealed')">Apelación <span class="bot-filter-count" data-filter="appealed" style="font-size:9px;background:rgba(239,68,68,.2);color:#fb7185;padding:0px 4px;border-radius:3px;margin-left:3px;">0</span></button>
              </div>
              <!-- Sub-filters + search for "Procesadas" -->
              <div id="botOrdersHistoryFilters" style="display:none;margin-bottom:8px;">
                <div id="botOrdersSearchBox" style="display:none;margin-bottom:6px;">
                  <div style="position:relative;">
                    <svg viewBox="0 0 24 24" style="position:absolute;left:8px;top:50%;transform:translateY(-50%);width:14px;height:14px;stroke:#64748b;fill:none;stroke-width:2;stroke-linecap:round;stroke-linejoin:round;"><circle cx="11" cy="11" r="7"/><path d="M20 20l-4.35-4.35"/></svg>
                    <input id="botOrdersSearchInput" type="text" placeholder="Buscar orden o contraparte..." oninput="window.botApplyOrdersFilters()" onkeydown="if(event.key==='Escape')window.botToggleOrdersSearch()" style="width:100%;padding:6px 10px 6px 28px;border-radius:8px;border:1px solid rgba(148,163,184,.1);background:rgba(28,29,36,.4);color:#e2e8f0;font-size:12px;font-family:inherit;outline:none;">
                  </div>
                </div>
                <div style="display:flex;gap:4px;flex-wrap:wrap;align-items:center;" id="botOrdersFilterPills">
                  <button class="bot-orders-filter active" data-filter="all" onclick="window.botSetOrdersFilter('all')">Todo</button>
                  <button class="bot-orders-filter" data-filter="completed" onclick="window.botSetOrdersFilter('completed')">Completadas</button>
                  <button class="bot-orders-filter" data-filter="cancelled" onclick="window.botSetOrdersFilter('cancelled')">Canceladas</button>
                  <button class="bot-orders-filter" data-filter="appealed" onclick="window.botSetOrdersFilter('appealed')">Apelación</button>
                </div>
                <!-- Filter dropdown -->
                <div id="botOrdersFilterDropdown" style="display:none;margin-bottom:8px;background:rgba(28,29,36,.95);border:1px solid rgba(148,163,184,.1);border-radius:12px;padding:14px;">
                  <div class="bot-filter-grid" style="display:grid;grid-template-columns:1fr 1fr;gap:12px;">
                    <div>
                      <div style="font-size:11px;color:#94a3b8;margin-bottom:4px;">Tipo</div>
                      <select id="botFilterType" onchange="window.botApplyOrdersFilters()" style="width:100%;padding:5px 8px;border-radius:6px;border:1px solid rgba(148,163,184,.1);background:rgba(28,29,36,.5);color:#e2e8f0;font-size:11px;font-family:inherit;">
                        <option value="all">Todo</option>
                        <option value="BUY">Compra</option>
                        <option value="SELL">Venta</option>
                      </select>
                    </div>
                    <div>
                      <div style="font-size:11px;color:#94a3b8;margin-bottom:4px;">Divisa</div>
                      <select id="botFilterFiat" onchange="window.botApplyOrdersFilters()" style="width:100%;padding:5px 8px;border-radius:6px;border:1px solid rgba(148,163,184,.1);background:rgba(28,29,36,.5);color:#e2e8f0;font-size:11px;font-family:inherit;"></select>
                    </div>
                    <div>
                      <div style="font-size:11px;color:#94a3b8;margin-bottom:4px;">Moneda</div>
                      <select id="botFilterCoin" onchange="window.botApplyOrdersFilters()" style="width:100%;padding:5px 8px;border-radius:6px;border:1px solid rgba(148,163,184,.1);background:rgba(28,29,36,.5);color:#e2e8f0;font-size:11px;font-family:inherit;"></select>
                    </div>
                    <div>
                      <div style="font-size:11px;color:#94a3b8;margin-bottom:4px;">Rango de fecha</div>
                      <select id="botFilterDateRange" onchange="window.botToggleDateRange()" style="width:100%;padding:5px 8px;border-radius:6px;border:1px solid rgba(148,163,184,.1);background:rgba(28,29,36,.5);color:#e2e8f0;font-size:11px;font-family:inherit;">
                        <option value="all">Todo</option>
                        <option value="month">Mes</option>
                        <option value="quarter">Trimestre</option>
                        <option value="custom">Personalizado</option>
                      </select>
                    </div>
                  </div>
                  <div id="botFilterDateCustom" style="display:none;grid-template-columns:1fr 1fr;gap:8px;margin-top:8px;">
                    <div>
                      <div style="font-size:10px;color:#64748b;margin-bottom:2px;">Desde</div>
                      <input id="botFilterDateFrom" type="date" onchange="window.botApplyOrdersFilters()" style="width:100%;padding:4px 8px;border-radius:6px;border:1px solid rgba(148,163,184,.1);background:rgba(28,29,36,.5);color:#e2e8f0;font-size:11px;font-family:inherit;">
                    </div>
                    <div>
                      <div style="font-size:10px;color:#64748b;margin-bottom:2px;">Hasta</div>
                      <input id="botFilterDateTo" type="date" onchange="window.botApplyOrdersFilters()" style="width:100%;padding:4px 8px;border-radius:6px;border:1px solid rgba(148,163,184,.1);background:rgba(28,29,36,.5);color:#e2e8f0;font-size:11px;font-family:inherit;">
                    </div>
                  </div>
                  <div style="display:flex;gap:6px;justify-content:flex-end;margin-top:10px;">
                    <button class="btn small ghost" type="button" onclick="window.botToggleOrdersFilters()">Listo</button>
                    <button class="btn small ghost" type="button" onclick="window.botResetOrdersFilters()">Restablecer</button>
                  </div>
                </div>
              </div>
              <!-- Order list -->
              <div id="botPanelOrdersList" class="bot-orders-container" style="max-height:350px;"></div>
               <!-- Chat overlay moved to body by JS -->
            </div>
            <!-- Tab: Anuncios -->
            <div id="botPanelAds" class="bot-panel-tab-content" style="display:none;">
              <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:10px;flex-wrap:wrap;gap:6px;">
                <p class="section-text" style="margin:0;">Tus anuncios en el exchange.</p>
              </div>
              <!-- Ad form -->
              <div id="botPanelAdForm" style="display:none;"></div>
              <!-- Ad list -->
              <div id="botPanelAdsList" class="bot-ads-list">
                <div style="color:#64748b;font-size:12px;text-align:center;padding:20px 0;">Cargando anuncios...</div>
              </div>
            </div>
            <!-- Tab: Cuentas bancarias -->
            <div id="botPanelAccounts" class="bot-panel-tab-content" style="display:none;">
              <p class="section-text" style="margin-bottom:10px;">Cuentas <span id="botPanelAccountsFiatHint">bancarias (CLP)</span> guardadas para <b id="botPanelAccountsLabelHint">ONZE</b>. Se guardan por separado para ONZE/ZINPLE y para CLP/VES — si usas varias, agrégalas en cada una.</p>
              <!-- Botón CLP/VES dentro de la propia pestaña Cuentas (dic 2026,
                   pedido explícito del usuario): antes había que ir a Anuncios
                   para cambiar window.botActivePair y recién después volver
                   a Cuentas para ver/agregar del otro lado -- fácil de
                   confundir y terminar agregando una cuenta VES mientras se
                   pensaba que se estaba en CLP (o viceversa). Mismo botón e
                   interruptor global de siempre (window.botSetActivePair,
                   ver part-04.js) -- no es un estado nuevo, solo lo hace
                   visible y accionable sin salir de esta pestaña. -->
              <div class="bot-pair-switcher" style="display:flex;gap:6px;margin-bottom:10px;">
                <button type="button" class="btn bot-pair-btn" data-pair="CLP" onclick="window.botSetActivePair('CLP')" style="border-radius:0;padding:5px 14px;font-size:12px;font-weight:700;">CLP</button>
                <button type="button" class="btn bot-pair-btn" data-pair="VES" onclick="window.botSetActivePair('VES')" style="border-radius:0;padding:5px 14px;font-size:12px;font-weight:700;">VES</button>
              </div>
              <!-- Account form -->
              <div id="botPanelAcctForm" class="bot-panel-form" style="margin-bottom:12px;">
                <label>Banco <input id="botPanelAcctBank" type="text" placeholder="Ej: Banco Estado"></label>
                <label>Nombre del titular <input id="botPanelAcctHolder" type="text" placeholder="Nombre completo del titular"></label>
                <label><span id="botPanelAcctRutLabel">RUT</span> <input id="botPanelAcctRut" type="text" placeholder="12.345.678-9"></label>
                <label>Tipo de cuenta <select id="botPanelAcctType">
                  <option value="">Selecciona tipo...</option>
                  <option value="corriente">Cuenta Corriente</option>
                  <option value="vista">Cuenta Vista</option>
                  <option value="ahorro">Cuenta de Ahorro</option>
                  <option value="rut">Cuenta RUT</option>
                  <option value="otro">Otro</option>
                </select></label>
                <label>Numero de cuenta <input id="botPanelAcctNumber" type="text" placeholder="123456789"></label>
                <label>Correo <input id="botPanelAcctEmail" type="email" placeholder="correo@ejemplo.com"></label>
                <div style="grid-column:1/-1;display:flex;gap:8px;justify-content:flex-end;margin-top:4px;">
                  <button class="btn small" type="button" onclick="window.botPanelSaveAccount()">Guardar</button>
                </div>
              </div>
              <div id="botPanelAccountsList" class="bot-accounts-grid"></div>
            </div>
            <!-- Tab: Seguridad -->
            <div id="botPanelSecurity" class="bot-panel-tab-content" style="display:none;">
              <p class="section-text" style="margin-bottom:14px;">Protege la liberación de órdenes con una clave de 4 dígitos y/o tu huella. Se te pedirá una de las dos cada vez que liberes una orden.</p>

              <div style="background:rgba(28,29,36,.4);border:1px solid rgba(148,163,184,.1);border-radius:12px;padding:14px;margin-bottom:14px;">
                <div style="font-size:13px;font-weight:700;color:#e2e8f0;margin-bottom:8px;">Clave de 4 dígitos</div>
                <div id="botSecPinStatus" style="font-size:12px;color:#94a3b8;margin-bottom:10px;">Cargando...</div>
                <div style="display:flex;gap:8px;flex-wrap:wrap;align-items:end;">
                  <label style="font-size:11px;color:#94a3b8;">Nueva clave
                    <input id="botSecPinNew" type="password" inputmode="numeric" maxlength="4" placeholder="••••" style="display:block;width:80px;padding:6px 8px;border-radius:8px;border:1px solid rgba(148,163,184,.15);background:rgba(28,29,36,.6);color:#e2e8f0;font-size:14px;letter-spacing:4px;margin-top:4px;">
                  </label>
                  <label style="font-size:11px;color:#94a3b8;">Confirmar
                    <input id="botSecPinConfirm" type="password" inputmode="numeric" maxlength="4" placeholder="••••" style="display:block;width:80px;padding:6px 8px;border-radius:8px;border:1px solid rgba(148,163,184,.15);background:rgba(28,29,36,.6);color:#e2e8f0;font-size:14px;letter-spacing:4px;margin-top:4px;">
                  </label>
                  <button class="btn small" type="button" onclick="window.botPanelSavePin()">Guardar clave</button>
                </div>
                <div id="botSecPinMsg" style="font-size:12px;margin-top:8px;"></div>
              </div>

              <div style="background:rgba(28,29,36,.4);border:1px solid rgba(148,163,184,.1);border-radius:12px;padding:14px;margin-bottom:14px;">
                <div style="font-size:13px;font-weight:700;color:#e2e8f0;margin-bottom:8px;">Contraseña de fondos de Binance (<span id="botSecFundPwdLabel">ONZE</span>)</div>
                <div id="botSecFundPwdStatus" style="font-size:12px;color:#94a3b8;margin-bottom:10px;">Cargando...</div>
                <div style="display:flex;gap:8px;flex-wrap:wrap;align-items:end;">
                  <label style="font-size:11px;color:#94a3b8;">Nueva contraseña de fondos
                    <input id="botSecFundPwdNew" type="password" placeholder="Contraseña de fondos" style="display:block;width:220px;padding:6px 8px;border-radius:8px;border:1px solid rgba(148,163,184,.15);background:rgba(28,29,36,.6);color:#e2e8f0;font-size:14px;margin-top:4px;">
                  </label>
                  <button class="btn small" type="button" onclick="window.botPanelSaveFundPassword()">Guardar</button>
                </div>
                <div id="botSecFundPwdMsg" style="font-size:12px;margin-top:8px;"></div>
              </div>

              <div style="background:rgba(28,29,36,.4);border:1px solid rgba(148,163,184,.1);border-radius:12px;padding:14px;margin-bottom:14px;">
                <div style="font-size:13px;font-weight:700;color:#e2e8f0;margin-bottom:8px;">Huella / Face ID</div>
                <div id="botSecCredsList" style="display:flex;flex-direction:column;gap:6px;margin-bottom:10px;"></div>
                <button class="btn small ghost" type="button" onclick="window.botPanelRegisterFingerprint()">+ Registrar huella en este dispositivo</button>
                <div id="botSecCredMsg" style="font-size:12px;margin-top:8px;"></div>
              </div>

              <div style="background:rgba(28,29,36,.4);border:1px solid rgba(148,163,184,.1);border-radius:12px;padding:14px;">
                <div style="font-size:13px;font-weight:700;color:#e2e8f0;margin-bottom:8px;">WhatsApp del dueño de la cuenta (<span id="botSecWhatsappLabel">ONZE</span>)</div>
                <p class="section-text" style="margin-bottom:10px;">Órdenes sobre $500 USD no se pueden liberar automático -- Binance exige liberarlas manual desde la app. Deja aquí el WhatsApp de quien puede hacerlo, para avisarle rápido desde el chat de la orden.</p>
                <div style="display:flex;gap:8px;flex-wrap:wrap;align-items:end;">
                  <label style="font-size:11px;color:#94a3b8;">Número (con código de país, ej: 56912345678)
                    <input id="botExOperatorWhatsapp" type="text" placeholder="56912345678" onchange="window.botSaveExchangeConfig()" style="display:block;width:220px;padding:6px 8px;border-radius:8px;border:1px solid rgba(148,163,184,.15);background:rgba(28,29,36,.6);color:#e2e8f0;font-size:14px;margin-top:4px;">
                  </label>
                </div>
              </div>
            </div>
            <!-- Tab: Skipo (cotizar/comprar USDT al mayor) -->
            <div id="botPanelSkipo" class="bot-panel-tab-content" style="display:none;">
              <p class="section-text" style="margin-bottom:14px;">Cotiza y compra USDT directo a Skipo con tu saldo en CLP. La compra es real e irreversible.</p>

              <div style="display:flex;gap:8px;margin-bottom:14px;">
                <div style="flex:1;background:rgba(28,29,36,.4);border:1px solid rgba(148,163,184,.1);border-radius:12px;padding:12px;">
                  <div style="font-size:11px;color:#94a3b8;">Saldo CLP en Skipo</div>
                  <div id="skipoBalanceClp" style="font-size:16px;font-weight:700;color:#e2e8f0;">—</div>
                </div>
                <div style="flex:1;background:rgba(28,29,36,.4);border:1px solid rgba(148,163,184,.1);border-radius:12px;padding:12px;">
                  <div style="font-size:11px;color:#94a3b8;">Saldo USDT en Skipo</div>
                  <div id="skipoBalanceUsdt" style="font-size:16px;font-weight:700;color:#e2e8f0;">—</div>
                </div>
              </div>

              <div id="skipoPriceCard" style="background:linear-gradient(135deg,rgba(52,211,153,.12),rgba(28,29,36,.4));border:1px solid rgba(52,211,153,.25);border-radius:14px;padding:18px;text-align:center;">
                <div style="display:flex;align-items:center;justify-content:center;gap:8px;margin-bottom:4px;">
                  <div style="font-size:11px;color:#94a3b8;">Precio actual USDT/CLP en Skipo</div>
                  <span id="skipoPriceCountdown" style="display:inline-flex;align-items:center;justify-content:center;width:24px;height:24px;border-radius:9999px;border:2px solid #fbbf24;color:#fbbf24;font-size:12px;font-weight:700;font-variant-numeric:tabular-nums;flex-shrink:0;">5</span>
                </div>
                <div id="skipoCurrentRate" style="font-size:28px;font-weight:800;color:#34d399;">Cargando...</div>
              </div>
              <div id="skipoPriceMsg" style="font-size:12px;margin-top:8px;color:#fb7185;"></div>

              <div style="margin-top:16px;background:rgba(28,29,36,.4);border:1px solid rgba(148,163,184,.1);border-radius:14px;padding:16px;">
                <label style="font-size:11px;color:#94a3b8;display:block;margin-bottom:10px;">Monto a pagar (CLP)
                  <input id="skipoBuyClp" type="text" inputmode="numeric" placeholder="Ej: 100.000" oninput="window.skipoFormatClpInput(this)" style="display:block;width:100%;padding:10px;border-radius:8px;border:1px solid rgba(148,163,184,.15);background:rgba(28,29,36,.6);color:#e2e8f0;font-size:16px;margin-top:4px;">
                </label>
                <button id="skipoBuyBtn" class="btn small" type="button" style="width:100%;" onclick="window.skipoBuy()">Comprar</button>

                <div id="skipoQuoteBox" style="display:none;background:linear-gradient(180deg,rgba(52,211,153,.08) 0%,rgba(28,29,36,.5) 100%);border:1px solid rgba(52,211,153,.2);border-radius:14px;padding:18px;margin-top:14px;text-align:center;">
                  <div style="font-size:11px;color:#94a3b8;letter-spacing:.04em;text-transform:uppercase;">Estás comprando</div>
                  <div id="skipoQuoteUsdt" style="font-size:30px;font-weight:800;color:#34d399;margin-top:4px;letter-spacing:-.02em;"></div>
                  <div id="skipoQuoteRate" style="font-size:13px;color:#94a3b8;margin-top:6px;"></div>
                  <div style="height:1px;background:rgba(148,163,184,.15);margin:14px 0;"></div>
                  <div style="font-size:11px;color:#94a3b8;">Cotización válida por</div>
                  <div id="skipoQuoteTimer" style="font-size:26px;font-weight:800;color:#fbbf24;margin-top:2px;font-variant-numeric:tabular-nums;">5s</div>
                </div>

                <div id="skipoBuyMsg" style="font-size:12px;margin-top:10px;min-height:16px;text-align:center;"></div>
              </div>
            </div>
          </div>
        </div>
      </div>
      </div>

      <div id="releaseAuthModal" class="modal" style="display:none;" onclick="if(event.target===this)window.botCloseReleaseAuthModal()">
        <div class="modal-dialog">
          <div class="modal-card" style="max-width:360px;">
            <div class="modal-head">
              <h3 class="modal-title"><span id="releaseAuthTitlePrefix">Liberar orden</span><span id="releaseAuthOrderLabelWrap"> #<span id="releaseAuthOrderLabel"></span></span></h3>
              <button class="close-btn" type="button" onclick="window.botCloseReleaseAuthModal()">&times;</button>
            </div>
            <div class="modal-content">
              <p class="section-text" style="margin-bottom:10px;" id="releaseAuthActionText">Confirma con tu clave o tu huella para liberar los activos de esta orden. Esta acción es irreversible.</p>
              <div style="display:flex;gap:8px;align-items:end;margin-bottom:10px;">
                <label style="font-size:11px;color:#94a3b8;flex:1;">Clave de 4 dígitos
                  <input id="releaseAuthPin" type="password" inputmode="numeric" maxlength="4" placeholder="••••" style="display:block;width:100%;padding:8px;border-radius:8px;border:1px solid rgba(148,163,184,.15);background:rgba(28,29,36,.6);color:#e2e8f0;font-size:16px;letter-spacing:6px;margin-top:4px;">
                </label>
                <button class="btn small" type="button" onclick="window.botReleaseAuthWithPin()">Confirmar</button>
              </div>
              <div style="text-align:center;color:#64748b;font-size:11px;margin:8px 0;">— o —</div>
              <button class="btn small ghost" type="button" style="width:100%;" onclick="window.botReleaseAuthWithFingerprint()">👆 Usar huella / Face ID</button>
              <div id="releaseAuthMsg" style="font-size:12px;margin-top:10px;min-height:16px;"></div>
            </div>
          </div>
        </div>
      </div>
    `;
    if(!document.querySelector(".views-container")){
      const lastView = document.querySelector(".view:last-of-type");
      if(lastView) lastView.parentNode.insertBefore(section, lastView.nextSibling);
      else document.querySelector("main")?.appendChild(section);
    }
    initDecoFaders();
    initMonitorScreens();
  }

  // "tambien pueda acostarse como la opcion de levantar la pantalla y
  // acostarla" (dic 2026, pedido explícito del usuario) -- cada pantalla
  // (Actividad/Ordenes) recuerda si está "levantada" (flat, 0°) o
  // "acostada" (40°, por defecto) en localStorage, igual que los faders.
  window.botToggleMonitorTilt = function(id){
    const el = document.getElementById(id);
    if(!el) return;
    el.classList.toggle("flat");
    try{ localStorage.setItem("djMonitorFlat_" + id, el.classList.contains("flat") ? "1" : "0"); }catch(e){}
  };
  function initMonitorScreens(){
    document.querySelectorAll(".bot-monitor-screen").forEach(el => {
      if(!el.id) return;
      try{
        if(localStorage.getItem("djMonitorFlat_" + el.id) === "1") el.classList.add("flat");
      }catch(e){}
    });
  }

  // "de este pon 3 ahi en la misma tarjeta y q ese puedan mover q tenga
  // efecto real" (dic 2026, pedido explícito del usuario) -- faders
  // puramente de interfaz (arrastrables de verdad, posición persistida en
  // localStorage), todavía SIN atar a ningún valor real del bot. buildP2PBotView()
  // solo corre una vez (guard `if(document.getElementById("view-p2p-bot"))
  // return;`), así que alcanza con inicializar una sola vez ahí mismo.
  function botDecoFaderSetPct(fader, pct){
    pct = Math.max(0, Math.min(1, pct));
    const cap = fader.querySelector(".dj-deco-fader-cap");
    if(!cap) return;
    const topPct = 6 + pct * (82 - 6); // dentro del track, sin salirse por arriba/abajo
    cap.style.top = topPct + "%";
    if(fader.id){
      try{ localStorage.setItem("djDecoFaderPos_" + fader.id, String(pct)); }catch(e){}
    }
  }
  function botDecoFaderRestore(fader){
    let pct = 0.45;
    if(fader.id){
      try{
        const saved = localStorage.getItem("djDecoFaderPos_" + fader.id);
        if(saved !== null) pct = parseFloat(saved);
      }catch(e){}
    }
    botDecoFaderSetPct(fader, pct);
  }
  let botDecoFaderDragging = null;
  let botDecoFaderDragRect = null;
  function botDecoFaderDragMove(clientY){
    if(!botDecoFaderDragging || !botDecoFaderDragRect) return;
    const pct = (clientY - botDecoFaderDragRect.top) / botDecoFaderDragRect.height;
    botDecoFaderSetPct(botDecoFaderDragging, pct);
  }
  function initDecoFaders(){
    document.querySelectorAll(".dj-deco-fader-interactive").forEach(f => botDecoFaderRestore(f));
    if(window.__botDecoFaderListenersBound) return;
    window.__botDecoFaderListenersBound = true;
    document.addEventListener("mousedown", e => {
      const cap = e.target.closest?.(".dj-deco-fader-cap");
      const fader = cap?.closest(".dj-deco-fader-interactive");
      if(!fader) return;
      e.preventDefault();
      botDecoFaderDragging = fader;
      botDecoFaderDragRect = fader.querySelector(".dj-deco-fader-track").getBoundingClientRect();
      botDecoFaderDragMove(e.clientY);
    });
    document.addEventListener("mousemove", e => botDecoFaderDragMove(e.clientY));
    document.addEventListener("mouseup", () => { botDecoFaderDragging = null; botDecoFaderDragRect = null; });
    document.addEventListener("touchstart", e => {
      const touch = e.touches[0];
      const el = document.elementFromPoint(touch.clientX, touch.clientY);
      const fader = el?.closest?.(".dj-deco-fader-interactive");
      if(!fader) return;
      botDecoFaderDragging = fader;
      botDecoFaderDragRect = fader.querySelector(".dj-deco-fader-track").getBoundingClientRect();
      botDecoFaderDragMove(touch.clientY);
    }, { passive: true });
    document.addEventListener("touchmove", e => {
      if(!botDecoFaderDragging) return;
      botDecoFaderDragMove(e.touches[0].clientY);
    }, { passive: true });
    document.addEventListener("touchend", () => { botDecoFaderDragging = null; botDecoFaderDragRect = null; });
  }

  function addP2PBotNavButton(){
    const btn = document.querySelector('[data-view-target="p2p-bot"]')
      || (() => {
        const target = document.querySelector('[data-view-target="p2p-dashboard"]')
          || document.querySelector('[data-view-target="tasa-del-dia"]');
        if(!target || !target.parentNode) return null;
        const b = document.createElement("button");
        b.className = "nav-btn admin-only-control";
        b.type = "button";
        b.dataset.viewTarget = "p2p-bot";
        b.textContent = "P2P Bot";
        target.parentNode.insertBefore(b, target.nextSibling);
        return b;
      })();
    if(!btn) return;
    btn.addEventListener("click", function(){
      if(typeof switchView === "function") switchView("p2p-bot");
      else{
        document.querySelectorAll(".view").forEach(v => v.classList.remove("active"));
        document.getElementById("view-p2p-bot")?.classList.add("active");
      }
      document.querySelectorAll(".nav-btn").forEach(b => b.classList.remove("active"));
      btn.classList.add("active");
      if(!window.botSelectedExchange) window.botSelectedExchange = "binance";
      setTimeout(function(){ window.botSelectExchange(window.botSelectedExchange); }, 50);
      setTimeout(window.botRefreshExchange, 300);
    });
  }

  var botActiveLabel = localStorage.getItem("botActiveLabel") || "ONZE";
  window.botActiveLabel = botActiveLabel; // otros bloques <script> (ej. sync de ventas Binance) leen esto
  var botLabelData = {}; // separate state per label

  // Par activo (CLP/VES, oct 2026 -- soporte VES) -- eje INDEPENDIENTE de la
  // cuenta (botActiveLabel): misma cuenta de Binance, distinta moneda del
  // anuncio. Mismo patrón que botActiveLabel/botSetActiveLabel. Por ahora
  // solo refresca Capacity (Etapa 1) -- Anuncios y Ciclo se conectan en las
  // próximas etapas del plan de soporte VES.
  var botActivePair = localStorage.getItem("botActivePair") || "CLP";
  window.botActivePair = botActivePair;

  window.botSetActivePair = function(pair){
    botActivePair = pair;
    window.botActivePair = pair;
    localStorage.setItem("botActivePair", pair);
    document.querySelectorAll(".bot-pair-btn").forEach(function(b){
      b.classList.toggle("active", b.getAttribute("data-pair") === pair);
    });
    if(typeof renderP2PCapacityPanel === "function") renderP2PCapacityPanel();
    if(typeof botRenderAdsFiltered === "function") botRenderAdsFiltered();
    // Cuentas Bancarias (dic 2026): separadas por CLP/VES -- refrescar acá
    // para que la pestaña "Bancos" muestre las cuentas de la moneda recién
    // elegida al toque, sin esperar a que el usuario cambie de pestaña y
    // vuelva (loadPanelAccounts ya es barata si el tab no está visible, solo
    // actualiza DOM oculto).
    if(typeof loadPanelAccounts === "function") loadPanelAccounts();
    // Resumen P2P (dic 2026) también usa este mismo interruptor -- ver
    // comentario junto a sus botones CLP/VES en part-09.js.
    if(typeof updateP2PDashboardWithCapacity === "function") updateP2PDashboardWithCapacity();
    // Bug real confirmado en vivo (dic 2026): la lista "Ventas Binance" del
    // panel de Capacity (renderP2PDashboardFromBinance, part-11.js) tenía la
    // moneda fija en CLP -- al arreglarlo para que siga este mismo
    // interruptor, también hay que volver a pintarla acá, si no se queda con
    // la lista vieja hasta la próxima sincronización.
    if(typeof renderP2PDashboardFromBinance === "function") renderP2PDashboardFromBinance();
    // "Resumen combinado · Binance + Bybit + OKX" (Ciclo de Ventas) es CLP
    // únicamente por ahora (ver el comentario completo junto a
    // botCycleRefreshCombinedSummary) -- se oculta al instante al elegir VES,
    // sin esperar al próximo refresco automático del ciclo.
    const botCombinedEl = document.getElementById("botCycleCombinedSummary");
    if(botCombinedEl && pair !== "CLP") botCombinedEl.style.display = "none";
    // "Ciclo de Ventas" (dic 2026): VES usa una vista propia basada en
    // capacity (ver botCycleRefreshVes) -- hay que refrescar al toque al
    // cambiar de moneda, sin esperar al próximo tick del timer del bot.
    if(typeof botCycleRefresh === "function") botCycleRefresh(true);
  };

  // Bug real confirmado en vivo (dic 2026, plata real afectada): mismo
  // problema que el de abajo (anuncio de la cuenta anterior visible unos
  // segundos) pero en el tile "Ciclo de Ventas" -- al cambiar de
  // cuenta/exchange, botCycleRefresh() se dispara pero es async (pide
  // /api/p2p/cycle/status, que para Binance hace consultas en vivo a la
  // API de Binance, varios segundos) y mientras tanto los números de ANTES
  // seguían en pantalla bajo el nombre de la cuenta/exchange nueva. El
  // usuario tocó "Cerrar ciclo" en ese hueco y el modal (que lee estos
  // mismos elementos del DOM a propósito, para abrir al instante sin
  // esperar red -- ver botCycleClose) mostró el monto de la cuenta/exchange
  // ANTERIOR como si fuera el de la que acababa de seleccionar. Se limpian
  // los números a "…" y se desactiva el botón de cerrar/agregar venta acá,
  // antes de pedir los datos nuevos -- botCycleRefresh los reactiva solo
  // cuando la respuesta correcta llega (ver más abajo, dentro de esa
  // función).
  function botCycleClearStaleSummary(){
    ["botCycleUsdt", "botCycleBinanceClp", "botCycleManualClp", "botCycleTotalClp"].forEach(function(id){
      var el = document.getElementById(id);
      if(el) el.textContent = "…";
    });
    var cycleLabelEl = document.getElementById("botCycleLabel");
    if(cycleLabelEl) cycleLabelEl.textContent = "Cargando...";
    var closeBtnEl = document.getElementById("botCycleCloseBtn");
    if(closeBtnEl) closeBtnEl.disabled = true;
    var addBtnEl = document.getElementById("botCycleAddSaleBtn");
    if(addBtnEl) addBtnEl.disabled = true;
  }

  window.botSetActiveLabel = function(label){
    botActiveLabel = label;
    window.botActiveLabel = label;
    localStorage.setItem("botActiveLabel", label);
    // Bug real confirmado en vivo (sep 2026): botLastOrderIds nunca se
    // reseteaba al cambiar de cuenta -- las órdenes de la cuenta nueva son
    // TODAS distintas a las de la cuenta anterior, así que el próximo poll
    // las veía como "nuevas" y sonaba la alarma sin que hubiera llegado
    // ninguna orden real. Al limpiar el set acá, el próximo poll toma la
    // lista de la cuenta nueva como punto de partida, sin sonido de más.
    if(typeof botLastOrderIds !== "undefined") botLastOrderIds = new Set();
    document.querySelectorAll(".bot-acct-btn").forEach(function(b){
      b.classList.toggle("active", b.getAttribute("data-label") === label);
    });
    // Bug real confirmado en vivo (dic 2026): el fetch en vivo a Binance que
    // trae los anuncios (getOnlineAds/getMyAds) puede tardar varios segundos
    // -- mientras tanto, el panel seguía mostrando el anuncio/balance de la
    // cuenta ANTERIOR, como si fuera de la recién seleccionada (confirmado:
    // el usuario vio el anuncio y balance reales de ZINPLE varios segundos
    // después de apretar "ONZE", hasta que al final el fetch de verdad
    // llegaba y recién ahí se corregía solo). No es que se "quede pegado" --
    // solo que tarda, y mientras tanto se ve plata de la cuenta equivocada
    // bajo el nombre de la otra. Se limpia la lista al toque, antes de pedir
    // los datos nuevos, para que eso nunca se vea ni por unos segundos.
    var adsListEl = document.getElementById("botAdsList");
    if(adsListEl) adsListEl.innerHTML = '<div style="color:#64748b;font-size:13px;text-align:center;padding:20px 0;">Cargando ' + label + '...</div>';
    var bybitAdEl = document.getElementById("botBybitAdContent");
    if(bybitAdEl) bybitAdEl.innerHTML = '<div style="color:#64748b;font-size:12px;text-align:center;padding:8px 0;">Cargando...</div>';
    botCycleClearStaleSummary();
    // Reinitialize view for the new label
    if(typeof botRefreshExchange === "function") botRefreshExchange(false);
    if(typeof botLoadAds === "function") botLoadAds();
    botCycleRefresh();
  };

  window.botSelectExchange = function(exchange){
    // Mismo fix que botSetActiveLabel: sin esto, cambiar de exchange
    // (Binance/Bybit/OKX) también hacía sonar la alarma de "orden nueva"
    // sin que llegara ninguna orden real -- ver el comentario de arriba.
    if(typeof botLastOrderIds !== "undefined") botLastOrderIds = new Set();
    // Pedido explícito del usuario (dic 2026): "todos los exchange se van a
    // usar pero con distintas cuentas... lo que entre por bybit que sea por
    // zinple no se puede reflejar en onze y viceversa". Antes esto forzaba
    // botActiveLabel a "ONZE" apenas se miraba Bybit/OKX (asumiendo cuenta
    // única) -- ahora Bybit y OKX respetan la misma cuenta ONZE/ZINPLE
    // guardada que usa Binance, sin forzar nada.
    const stored = localStorage.getItem("botActiveLabel") || "ONZE";
    botActiveLabel = stored;
    window.botActiveLabel = stored;

    botSelectedExchange = exchange;
    botSelectedAdId = null;
    // Mismo fix que botSetActiveLabel de arriba: evita ver por unos segundos
    // el anuncio real del exchange ANTERIOR como si fuera del recién elegido.
    var adsListElEx = document.getElementById("botAdsList");
    if(adsListElEx) adsListElEx.innerHTML = '<div style="color:#64748b;font-size:13px;text-align:center;padding:20px 0;">Cargando...</div>';
    var bybitAdElEx = document.getElementById("botBybitAdContent");
    if(bybitAdElEx) bybitAdElEx.innerHTML = '<div style="color:#64748b;font-size:12px;text-align:center;padding:8px 0;">Cargando...</div>';
    botCycleClearStaleSummary();
    document.querySelectorAll(".bot-exchange-btn").forEach(b => {
      b.classList.toggle("active", b.dataset.exchange === exchange);
    });
    document.getElementById("botCredExchangeLabel").textContent = exchange.charAt(0).toUpperCase() + exchange.slice(1);
    document.getElementById("botAdsExchangeLabel").textContent = exchange.charAt(0).toUpperCase() + exchange.slice(1);

    // "Libro de ventas" solo existe para Bybit/OKX (el "quién vende" en vivo
    // del mercado completo) -- no aplica a Binance, no se construyó esa
    // parte del libro para ese exchange. Pedido explícito del usuario (dic
    // 2026): va como pantalla fija al lado de Credenciales, con la misma
    // separación que Actividad/Ordenes -- no un modal.
    const sellerLedgerSection = document.getElementById("botSellerLedgerSection");
    const showLedger = exchange === "bybit" || exchange === "okx";
    if(sellerLedgerSection) sellerLedgerSection.style.display = showLedger ? "" : "none";
    if(showLedger) window.botRefreshSellerLedgerIfVisible(true);

    // Pedido explícito del usuario (dic 2026): el switcher ONZE/ZINPLE ahora
    // aplica a los 3 exchanges, no solo a Binance.
    // BUG real encontrado (dic 2026): esto ponía display="" (vacío) para
    // "deshacer" el display:none de applyTenantFeatureFlags, pero vaciar
    // display borra TAMBIÉN el "flex" que el switcher necesita para poner
    // ONZE/ZINPLE lado a lado -- el div vuelve a su display por defecto
    // (block), y los 2 botones terminaban apilados uno debajo del otro en
    // vez de lado a lado. Hay que restaurar "flex" explícito, no vaciarlo.
    const acctSwitcher = document.getElementById("botAcctSwitcher");
    if(acctSwitcher) acctSwitcher.style.display = "flex";

    // Show sections
    const adsSection = document.getElementById("botAdsSection");
    const bybitSection = document.getElementById("botBybitAdSection");
    if(exchange === "bybit"){
      if(adsSection) adsSection.style.display = "none";
      if(bybitSection) bybitSection.style.display = "";
    }else{
      if(adsSection) adsSection.style.display = "";
      if(bybitSection) bybitSection.style.display = "none";
    }

    // Show/hide exchange config section -- oculta para Binance, Bybit Y OKX
    // (sep 2026 para Binance/Bybit, dic 2026 para OKX): los tres ya tienen su
    // propia configuración completa DENTRO de cada anuncio (ver
    // botRenderAdPill), así que esta sección "default para todos los
    // anuncios" queda duplicada y confusa -- pedido explícito del usuario
    // tras ver los mismos campos repetidos en ambas pantallas para OKX.
    const exchangeConfigSection = document.getElementById("botExchangeConfigSection");
    if(exchangeConfigSection) exchangeConfigSection.style.display = (exchange === "binance" || exchange === "bybit" || exchange === "okx") ? "none" : "";

    // Show exchange config grid (circuit breaker, volume, interval)
    const exchangeConfigGrid = document.getElementById("botExchangeConfigGrid");
    if(exchangeConfigGrid) exchangeConfigGrid.style.display = "grid";

    // Show/hide commission fields based on exchange
    var commLabel = document.getElementById("botExCommissionPctLabel");
    if(commLabel) commLabel.style.display = exchange === "bybit" ? "none" : "";
    botUpdateBuyPrice();
    window.botRefreshExchange();
    window.botLoadAds();
    botCycleRefresh();
  };

  /* Per-ad functions for main view */

  // Lado elegido en el selector Venta/Compra de la sección "Anuncios".
  // Default "SELL" a propósito -- si nadie toca el selector nuevo, el panel
  // se comporta EXACTO como antes de agregar esto.
  window.botAdsSideFilter = window.botAdsSideFilter || "SELL";
  window.botSetAdsSideFilter = function(side){
    window.botAdsSideFilter = (side === "BUY") ? "BUY" : "SELL";
    document.querySelectorAll(".bot-ads-side-btn").forEach(function(btn){
      const active = btn.getAttribute("data-side") === window.botAdsSideFilter;
      const isBuyBtn = btn.getAttribute("data-side") === "BUY";
      btn.classList.toggle("active", active);
      // Pedido explícito del usuario (sep 2026): Venta siempre en verde,
      // Compra siempre en rojo -- NO solo cuando está seleccionado (antes
      // el botón inactivo perdía el color y volvía al outline azul genérico,
      // el usuario lo pidió corregir: el color de cada botón identifica de
      // qué lado es, esté o no activo; solo el relleno/borde más marcado
      // indica cuál está seleccionado ahora mismo).
      btn.style.color = isBuyBtn ? "#fb7185" : "#34d399";
      btn.style.background = active ? (isBuyBtn ? "rgba(251,113,133,.14)" : "rgba(52,211,153,.14)") : "transparent";
      btn.style.borderColor = active ? (isBuyBtn ? "rgba(251,113,133,.4)" : "rgba(52,211,153,.4)") : (isBuyBtn ? "rgba(251,113,133,.25)" : "rgba(52,211,153,.25)");
    });
    window.botRenderAdsFiltered();
  };

  window.botSyncNow = async function(){
    try{
      await fetch("/api/p2p/bot/cycle", { method:"POST", credentials:"include", headers:{"Content-Type":"application/json"}, body: JSON.stringify({ label: botActiveLabel || "ONZE", force: true }) });
    }catch(_){}
    window.botLoadAds();
  };

  // Bug real confirmado en vivo (dic 2026, "Anuncios Okx" mostraba el
  // anuncio de Binance): botAdsList es el MISMO contenedor compartido entre
  // Binance y OKX (Bybit tiene el suyo aparte, ver botLoadBybitSimpleAd) --
  // cambiar de pestaña rápido (ej. Binance -> OKX) dispara 2 fetch()
  // seguidos, pero NADA garantizaba que respondieran en el mismo orden en
  // que se pidieron. El de Binance hace una llamada en vivo a la API real
  // de Binance (lenta, 1-2s+); el de OKX, al no tener ads en la base, es
  // casi instantáneo -- así que el de OKX terminaba primero, pintaba bien
  // "Sin anuncios disponibles", y SEGUNDOS después la respuesta vieja de
  // Binance (que seguía en vuelo desde antes de cambiar de pestaña) llegaba
  // y pisaba el contenedor con el anuncio de Binance, aunque el usuario ya
  // estuviera mirando OKX. Este contador de "pedido más reciente" hace que
  // una respuesta vieja nunca pueda pisar a una más nueva: si ya se lanzó
  // otro botLoadAds() después de este, esta respuesta se descarta en vez de
  // pintarse.
  window.__botAdsLoadSeq = window.__botAdsLoadSeq || 0;

  // dic 2026, pedido explícito del usuario: tocar "Venta"/"Compra" (o
  // cambiar CLP/VES) solo cambia QUÉ anuncios de la lista YA CARGADA se
  // muestran -- no hace falta pedirle de nuevo a Binance los mismos datos.
  // Antes, cada click acá disparaba un fetch en vivo nuevo
  // (/api/p2p/bot/ads, que llama a getMyAds de Binance) -- con el bot
  // corriendo de verdad (muchas llamadas reales a Binance al mismo tiempo),
  // ese fetch nuevo podía quedar haciendo fila detrás de esa actividad y
  // tardar más de un minuto en volver, así que el botón "Compra" parecía no
  // hacer nada (seguía mostrando el anuncio de Venta viejo mientras la
  // respuesta nueva no llegaba). Este cache guarda la ÚLTIMA lista completa
  // (Venta+Compra, CLP+VES, todo junto, tal cual la devuelve la API) por
  // exchange+cuenta -- cambiar de pestaña ahora solo vuelve a filtrar esos
  // mismos datos en memoria, al toque, sin ningún fetch nuevo.
  window.__botAdsCache = window.__botAdsCache || { key: null, ads: null };

  window.botRenderAdsList = function(ads){
    const container = document.getElementById("botAdsList");
    if(!container) return;
    const sideFilter = window.botAdsSideFilter || "SELL";
    const pairFilter = window.botActivePair || "CLP";
    const sellAds = ads.filter(a => (a.tradeType||'').toUpperCase() === sideFilter && (a.asset||'').toUpperCase() === 'USDT' && (a.fiat||'CLP').toUpperCase() === pairFilter);
    if(!sellAds.length){
      const emptyMsg = sideFilter === "BUY" ? ("Sin anuncios de compra USDT/" + pairFilter) : ("Sin anuncios de venta USDT/" + pairFilter);
      container.innerHTML = '<div style="color:#64748b;font-size:13px;text-align:center;padding:20px 0;border:1px dashed rgba(148,163,184,.08);border-radius:10px;margin-top:4px;">' + emptyMsg + '</div>';
      return;
    }
    container.innerHTML = sellAds.map(function(a, idx){
      return botRenderAdPill(a, idx);
    }).join('');
    botRefreshAdPrices(); // genérico (precio/balance/límites), sirve para cualquier lado
    if(sideFilter === "SELL"){
      // botUpdateBuyPrice/safeMarginHint/realCost se basan en el costo real
      // de capacity para VENDER -- no aplican todavía a un anuncio de Compra
      // (ver Parte 2 del plan). Se saltean a propósito para no mostrar un
      // número que no significa nada en ese lado.
      botUpdateBuyPrice();
      sellAds.forEach(function(a){
        if(a.botSafeMarginPct > 0 && window.botAdUpdateSafeMarginHint) botAdUpdateSafeMarginHint(a.id);
        if(window.botAdUpdateRealCost) botAdUpdateRealCost(a.id);
      });
    }
  };

  // Solo cambia el filtro de vista (Venta/Compra, CLP/VES) -- usa el cache
  // de la última carga si ya existe para este exchange+cuenta; si todavía no
  // hay nada cargado (primera vez, o se cambió de cuenta/exchange), pide los
  // datos de verdad con botLoadAds().
  window.botRenderAdsFiltered = function(){
    if(botSelectedExchange === "bybit"){ window.botLoadAds(); return; }
    const key = botSelectedExchange + "|" + (botActiveLabel || "ONZE");
    const cache = window.__botAdsCache;
    if(cache && cache.key === key && Array.isArray(cache.ads)){
      window.botRenderAdsList(cache.ads);
      return;
    }
    window.botLoadAds();
  };

  window.botLoadAds = async function(){
    const mySeq = ++window.__botAdsLoadSeq;
    const container = document.getElementById("botAdsList");
    if(botSelectedExchange === "bybit"){
      await botLoadBybitSimpleAd(mySeq);
      return;
    }
    if(!container) return;
    try{
      var labelParam = (typeof botActiveLabel !== 'undefined' && botActiveLabel) ? '&label=' + encodeURIComponent(botActiveLabel) : '';
      const r = await fetch("/api/p2p/bot/ads?exchange=" + botSelectedExchange + labelParam, { credentials:"include" });
      const d = await r.json();
      if(mySeq !== window.__botAdsLoadSeq) return; // respuesta vieja -- ya se pidió otra después, se descarta
      if(d?.ok && Array.isArray(d.ads)){
        console.log("[botLoadAds] ads:", d.ads.map(function(a){ return { id: a.id, adId: a.adId, botEnabled: a.botEnabled, price: a.price, status: a.status, priceSource: a.botPriceSource }; }));
      }
      if(!d?.ok || !d?.ads?.length){
        window.__botAdsCache = { key: botSelectedExchange + "|" + (botActiveLabel || "ONZE"), ads: d?.ads || [] };
        container.innerHTML = '<div style="color:#64748b;font-size:13px;text-align:center;padding:20px 0;border:1px dashed rgba(148,163,184,.08);border-radius:10px;margin-top:4px;">Sin anuncios disponibles</div>';
        return;
      }
      window.__botAdsCache = { key: botSelectedExchange + "|" + (botActiveLabel || "ONZE"), ads: d.ads };
      window.botRenderAdsList(d.ads);
    }catch(e){ console.warn("[P2P Bot] botLoadAds error:", e); }
  };

  async function botLoadBybitSimpleAd(mySeq){
    // mySeq: ver el comentario junto a __botAdsLoadSeq en botLoadAds -- si
    // nadie lo pasó (llamada directa, no vía botLoadAds), se reserva uno acá.
    if(mySeq === undefined) mySeq = ++window.__botAdsLoadSeq;
    const content = document.getElementById("botBybitAdContent");
    if(!content) return;
    try{
      var labelParam = (typeof botActiveLabel !== 'undefined' && botActiveLabel) ? '&label=' + encodeURIComponent(botActiveLabel) : '';
      const r = await fetch("/api/p2p/bot/ads?exchange=bybit" + labelParam, { credentials:"include" });
      const d = await r.json();
      if(mySeq !== window.__botAdsLoadSeq) return; // respuesta vieja -- ya se pidió otra después, se descarta
      if(!d?.ok || !d?.ads?.length){
        content.innerHTML = '<div style="color:#64748b;font-size:12px;text-align:center;padding:8px 0;">Sin anuncio</div>';
        return;
      }
      // Pedido explícito del usuario (oct 2026, "Estrategia Relevo"): la
      // cuenta ya puede tener varios anuncios de Bybit a la vez (antes la
      // restricción de "alto riesgo" limitaba a 1) -- esto antes mostraba
      // solo el PRIMER anuncio que calzara (`.find`), así que un 2do/3er
      // anuncio nunca se podía ver ni configurar desde el panel aunque el
      // motor ya pudiera gestionarlos. Ahora se listan todos, igual que
      // botLoadAds ya hace para Binance.
      const bybitPairFilter = window.botActivePair || "CLP";
      const sellAds = d.ads.filter(ad => (ad.tradeType||'').toUpperCase() === 'SELL' && (ad.asset||'').toUpperCase() === 'USDT' && (ad.fiat||'CLP').toUpperCase() === bybitPairFilter);
      if(!sellAds.length){
        content.innerHTML = '<div style="color:#64748b;font-size:12px;text-align:center;padding:8px 0;">Sin anuncio de venta ' + bybitPairFilter + '</div>';
        return;
      }
      // Pedido explícito del usuario (sep 2026): que la configuración del
      // anuncio de Bybit aparezca EN el mismo anuncio, igual que Binance --
      // en vez de un template propio y más chico, se reusa botRenderAdPill
      // (la misma tarjeta rica con Estrategia/Top1Diff/Precio fuente/Margen
      // seguridad/Excluir comerciantes/etc.), que YA tenía casos especiales
      // para Bybit (ej. esconder "Comisión" porque Bybit no cobra) pero
      // nunca se había conectado acá -- Bybit siempre usó este template
      // aparte, más simple, sin ningún panel de configuración.
      content.innerHTML = sellAds.map(function(ad, idx){ return botRenderAdPill(ad, idx); }).join('');
      window.botRenderRelevoButton(sellAds);
    }catch(e){
      content.innerHTML = '<div style="color:#fb7185;font-size:12px;text-align:center;padding:8px 0;">Error cargando anuncio</div>';
    }
  }

  // "Estrategia Relevo" (oct 2026, pedido explícito del usuario): un botón
  // único que arma/desarma los 3 anuncios coordinados, en vez de asignar el
  // rol a mano en cada uno. "Activa" se deriva de si existe un leader --
  // no hay una bandera aparte que se pueda desincronizar.
  window.botRenderRelevoButton = function(sellAds){
    var btnContainer = document.getElementById("botRelevoBtnContainer");
    if(!btnContainer) return;
    var hasLeader = (sellAds || []).some(function(ad){ return ad.botRelevoRole === 'leader'; });
    btnContainer.innerHTML = hasLeader
      ? '<button class="btn small danger" type="button" onclick="window.relevoDeactivate()" style="font-size:10px;">🛑 Desactivar Relevo</button>'
      : '<button class="btn small" type="button" onclick="window.openRelevoActivateModal()" style="font-size:10px;background:rgba(0,212,255,.15);color:#00d4ff;border-color:rgba(0,212,255,.3);">🔁 Activar Relevo</button>';
  };

  window.openRelevoActivateModal = function(){
    var modal = document.getElementById("relevoActivateModal");
    if(modal) modal.remove();
    modal = document.createElement("div");
    modal.id = "relevoActivateModal";
    // z-index subido (dic 2026): el panel de "Órdenes" y el overlay del chat
    // usan 999998/999999 -- con 9999 este modal (ej. "Datos de pago del
    // vendedor") quedaba tapado detrás de ellos, confirmado en vivo.
    // dic 2026, bug real confirmado en vivo: se puso un "9" de más (9999999
    // en vez de 999999) -- quedó POR ENCIMA de #onzeConfirmModal (z-index
    // 1000000, ver onze-panel.html), el diálogo compartido de confirmar que
    // window.onzeConfirm()/onzeAlert() dispara. Cualquier modal que llame a
    // onzeConfirm() desde acá (ej. "Activar Estrategia Relevo") dejaba el
    // diálogo de confirmar tapado DETRÁS de sí mismo, invisible -- fácil
    // terminar tocando algo sin querer. 999999 queda igual de arriba que el
    // overlay del chat, pero por debajo de #onzeConfirmModal.
    modal.style.cssText = "position:fixed;top:0;left:0;right:0;bottom:0;background:rgba(0,0,0,.7);z-index:999999;display:flex;align-items:flex-start;justify-content:center;overflow-y:auto;padding:20px;";
    modal.addEventListener("click", function(e){ if(e.target === modal) modal.remove(); });
    modal.innerHTML = `
      <div style="background:#0d2137;border:1px solid #2a4a6a;border-radius:16px;padding:24px;max-width:420px;width:90%;">
        <h3 style="color:#00d4ff;margin-bottom:4px;">🔁 Activar Estrategia Relevo</h3>
        <p style="color:#8aa0ba;font-size:12px;margin-bottom:16px;">Si tienes menos anuncios de Venta en Bybit de los que elijas abajo, se van a crear automáticamente (clonando el que ya existe).</p>
        <div style="display:flex;flex-direction:column;gap:12px;">
          <label style="font-size:12px;color:#94a3b8;">Cantidad de anuncios
            <select id="relevoMaxAdsInput" style="width:100%;margin-top:4px;padding:8px;border-radius:6px;border:1px solid rgba(148,163,184,.15);background:rgba(28,29,36,.5);color:#f8fafc;">
              <option value="2" selected>2 (Leader + Wing2 -- Bybit te limita a 2 por ahora)</option>
              <option value="3">3 (Leader + Wing2 + Wing3 -- con respaldo)</option>
            </select>
          </label>
          <label style="font-size:12px;color:#94a3b8;">Paso ladder (CLP)
            <input id="relevoTickStepInput" type="number" step="0.01" value="0.01" style="width:100%;margin-top:4px;padding:8px;border-radius:6px;border:1px solid rgba(148,163,184,.15);background:rgba(28,29,36,.5);color:#f8fafc;">
          </label>
          <label style="font-size:12px;color:#94a3b8;">Rango de bajada agresiva (CLP)
            <input id="relevoTickBudgetInput" type="number" step="1" value="20" style="width:100%;margin-top:4px;padding:8px;border-radius:6px;border:1px solid rgba(148,163,184,.15);background:rgba(28,29,36,.5);color:#f8fafc;">
          </label>
        </div>
        <div style="display:flex;gap:10px;margin-top:18px;">
          <button class="btn small ghost" type="button" style="flex:1;" onclick="document.getElementById('relevoActivateModal').remove()">Cancelar</button>
          <button class="btn small" type="button" style="flex:1;background:rgba(0,212,255,.15);color:#00d4ff;border-color:rgba(0,212,255,.3);" onclick="window.relevoActivate()">Activar</button>
        </div>
      </div>`;
    document.body.appendChild(modal);
  };

  window.relevoActivate = async function(){
    var tickStep = document.getElementById("relevoTickStepInput")?.value || "0.01";
    var tickBudget = document.getElementById("relevoTickBudgetInput")?.value || "20";
    var maxAds = Number(document.getElementById("relevoMaxAdsInput")?.value || "2");
    var ok = await onzeConfirm("Esto puede crear anuncios NUEVOS y REALES en tu cuenta de Bybit (clonando el que ya tienes). ¿Confirmas que quieres activar la Estrategia Relevo?");
    if(!ok) return;
    var modal = document.getElementById("relevoActivateModal");
    if(modal) modal.remove();
    try{
      const r = await fetch("/api/p2p/bot/relevo/activate", {
        method:"POST", credentials:"include",
        headers:{"Content-Type":"application/json"},
        body: JSON.stringify({ label: botActiveLabel || "ONZE", tickStep: tickStep, tickBudget: tickBudget, maxAds: maxAds })
      });
      const d = await r.json().catch(function(){ return null; });
      if(!r.ok || !d?.ok){
        onzeAlert("No se pudo activar: " + (d?.error || r.statusText));
        return;
      }
      if(typeof showToast === "function") showToast("✅ Estrategia Relevo activada");
      window.botLoadAds();
    }catch(e){
      onzeAlert("Error activando la estrategia: " + e.message);
    }
  };

  window.relevoDeactivate = async function(){
    var ok = await onzeConfirm("Esto va a BORRAR de verdad 2 de los 3 anuncios de Bybit (Wing2 y Wing3), y el anuncio Leader va a quedar compitiendo con la estrategia Top 1 normal. ¿Confirmas que quieres desactivar la Estrategia Relevo?");
    if(!ok) return;
    try{
      const r = await fetch("/api/p2p/bot/relevo/deactivate", {
        method:"POST", credentials:"include",
        headers:{"Content-Type":"application/json"},
        body: JSON.stringify({ label: botActiveLabel || "ONZE" })
      });
      const d = await r.json().catch(function(){ return null; });
      if(!r.ok || !d?.ok){
        onzeAlert("No se pudo desactivar: " + (d?.error || r.statusText));
        return;
      }
      if(typeof showToast === "function") showToast("✅ Estrategia Relevo desactivada");
      window.botLoadAds();
    }catch(e){
      onzeAlert("Error desactivando la estrategia: " + e.message);
    }
  };

  function botRenderAdPill(a, idx){
    const isFirst = idx === 0;
    // Parte 2 de la integración de Compra (sep 2026): el motor de precios
    // (engine.ts, función processBuyAds) ya gestiona anuncios de Compra --
    // el bloqueo de la Parte 1 ("Bot: aún no disponible") se quitó. El chat
    // (chat-agent.ts, Parte 3) sigue ignorando por completo cualquier orden
    // que no sea Venta -- eso no cambia acá.
    const isBuy = (a.tradeType || '').toUpperCase() === 'BUY';
    const botEnabled = a.botEnabled === true;
    const realId = a.id;
    var pms = a.paymentMethods;
    if(pms && typeof pms === 'string') pms = [pms];
    var pmStr = (pms && Array.isArray(pms) && pms.length) ? pms.slice(0,2).join(', ') + (pms.length > 2 ? '...' : '') : '-';
    var pmBadges = (pms && Array.isArray(pms)) ? pms.slice(0,3) : [];
    var pmExtra = (pms && Array.isArray(pms) && pms.length > 3) ? '+' + (pms.length - 3) : '';
    const isOnline = botEnabled && (a.status === 'online' || a.isActive === true);
    // dic 2026, pedido explícito del usuario: pidió primero que Compra en
    // CLP volviera a la Configuración vieja, pero al verlo en la web dijo
    // "vamos a dejarlo con lo nuevo pero con la configuracion de clp" --
    // es decir, mantener SIEMPRE el diseño nuevo (Venta y Compra, cualquier
    // moneda) y en vez de eso arreglar los parámetros que salían
    // hardcodeados para VES (ver el pad Banco más abajo) para que cada
    // anuncio muestre sus propios datos reales. showOldCompraUi queda en
    // false a propósito -- si hace falta volver a mostrar la Configuración
    // vieja para algún caso puntual, reusar esta misma variable.
    var showOldCompraUi = false;
    const cfgDisplay = showOldCompraUi ? ((window['_adCfgOpen'] && window['_adCfgOpen'][realId]) ? '' : 'none') : '';
    // Config grid template
    var strategy = a.botStrategy || 'top1';
    var top1Diff = a.botTop1Diff != null ? a.botTop1Diff : '';
    var spreadPct = a.botSpreadPct != null ? a.botSpreadPct : '';
    var priceSource = a.botPriceSource || 'capacity';
    var priceFloor = a.botPriceFloorPct != null ? a.botPriceFloorPct : '';
    var commission = a.botCommissionPct != null ? a.botCommissionPct : '';
    // dic 2026, confirmado en vivo por el usuario: Binance cobra distinto
    // por moneda -- VES 0,175% (captura real: 1,75 USDT reservados en una
    // venta de 1000 USDT, nivel Plata), CLP 0,14% (ya confirmado antes).
    // Solo se usa como valor de arranque de la calculadora cuando el
    // anuncio no tiene su propia "Comisión (%)" guardada.
    var calcDefaultCommission = (a.fiat === 'VES') ? 0.175 : 0.14;
    // dic 2026, pedido explícito del usuario: precio de referencia propio
    // para Compra en modo Manual -- ver botManualRefPrice en schema.prisma.
    var manualRefPrice = a.botManualRefPrice != null ? a.botManualRefPrice : '';
    // Para Venta, botSafeMarginPct es un % de margen sobre costo+comisión.
    // Para Compra (sin capacity, confirmado explícitamente con el usuario),
    // el MISMO campo se reutiliza con otro significado: el techo máximo en
    // CLP que el anuncio puede ofrecer, directo (no un %) -- ver
    // processBuyAds en engine.ts. Dos campos de DB, un solo storage, la
    // etiqueta/hint del panel es lo único que cambia según el lado.
    var safeMargin = a.botSafeMarginPct != null ? a.botSafeMarginPct : '';
    // dic 2026: para VES el margen de seguridad (Venta) y el techo máximo
    // (Compra) -- mismo campo, dos significados -- también se manejan con 3
    // decimales (igual que el precio real), así que el campo se ve y se
    // pasea en pasos de 0,001 en vez de 0,01/0,1.
    var safeMarginDecimals = priceDecimalsFor(a.fiat);
    var safeMarginStep = safeMarginDecimals === 3 ? 0.001 : 0.01;
    var safeMarginDisplay = safeMargin !== '' ? Number(safeMargin).toFixed(safeMarginDecimals) : '';
    // "Precio mínimo actual" (dic 2026, rediseño en puntos fijos pedido
    // explícito por el usuario): de solo lectura, informativo -- nunca se
    // guarda ni se edita acá. Siempre es (Precio inicial − Diferencia de
    // puntos) -- "Precio inicial" (priceFloor) es la ancla que el bot va
    // subiendo solo en cada ciclo (engine.ts), así que este cálculo ya
    // refleja la subida en cuanto el refresco automático trae el valor
    // nuevo de botPriceFloorPct.
    var competitorFloorDisplay = (priceSource === 'competitor' && priceFloor !== '' && safeMargin !== '')
      ? (Number(priceFloor) - Number(safeMargin)).toFixed(safeMarginDecimals)
      : '';
    // "Techo máximo" es un PRECIO absoluto (no un %), a diferencia de
    // "Diferencia top 1"/"Margen de ganancia" que sí usan el paso chico de
    // 0,001 en VES. Bug real (dic 2026, reportado por el usuario): este
    // campo había quedado con el mismo paso de 0,001 que los campos de %,
    // así que el +/- casi no movía el número. Se deja fijo en 0,1 (el mismo
    // paso que siempre tuvo para CLP) para los dos, ya que ambas monedas
    // manejan precios del mismo orden de magnitud acá (~900-1100).
    var buyCeilingStep = 0.1;
    var top1DiffDisplay = top1Diff !== '' ? Number(top1Diff).toFixed(safeMarginDecimals) : '';
    var minCapital = a.botMinCompetitorCapital != null ? a.botMinCompetitorCapital : '';
    var competeTransAmount = a.botCompeteTransAmount != null ? a.botCompeteTransAmount : '';
    var payType = (a.botCompetePayTypes && a.botCompetePayTypes.length && a.botCompetePayTypes[0] === '__match_ad__') ? 'match' : 'all';
    // "top2"/"top3" (sep 2026) usan el mismo campo "Diferencia top 1" que
    // "top1" -- mismo criterio que botAdCfgStrategyChange más abajo.
    var isTopNStrategy = strategy === 'top1' || strategy === 'top2' || strategy === 'top3';
    var top1Style = isTopNStrategy ? '' : 'display:none;';
    var spreadStyle = isTopNStrategy ? 'display:none;' : '';
    const cfgFields = [];
    if (isTopNStrategy) cfgFields.push('Top1Diff'); else cfgFields.push('SpreadPct');
    cfgFields.push('MatchAllowedMerchants');
    if (isBuy) {
      cfgFields.push('PriceSource','ManualRefPrice','PriceFloorPct','SafeMarginPct','CommissionPct','MinCompetitorCapital','CompeteTransAmount','CompetePayType','ExcludedMerchants','CycleInterval','MinAdPriceDiffPct');
    } else {
      cfgFields.push('PriceSource','CommissionPct','SafeMarginPct','MinCompetitorCapital','CompeteTransAmount','CompetePayType','ExcludedMerchants','CycleInterval','MinAdPriceDiffPct');
    }
    // "Estrategia Relevo" (oct 2026, pedido explícito del usuario): 3
    // anuncios de Bybit coordinados -- leader/wing2/wing3. Solo tiene
    // sentido para anuncios de Venta en Bybit (Binance y Compra no usan
    // esto). Ver runBybitCycle en engine.ts para el motor real.
    var relevoRole = a.botRelevoRole || '';
    var relevoTickStep = a.botRelevoTickStep != null ? a.botRelevoTickStep : '';
    var showRelevo = botSelectedExchange === 'bybit' && !isBuy;
    if (showRelevo) cfgFields.push('RelevoRole');
    const cfgCount = cfgFields.length;
    return `<div class="bot-ad-pill" data-ad-real-id="${realId}" data-ad-adid="${a.adId||''}" data-ad-paytype="${payType}" data-ad-paymethods="${escHtml(JSON.stringify(pms || []))}" data-ad-tradetype="${isBuy ? 'BUY' : 'SELL'}" data-ad-fiat="${a.fiat||'CLP'}">
      <div class="bot-ad-card-header">
        <!-- dic 2026, pedido explícito del usuario: "esa función ya la
             tenemos" (toda esta fila: Vender/par, En línea, Bot/Anuncio,
             Balance/Límite) -- ya está en la tarjeta nueva "En vivo", para
             Venta y para Compra en VES. Se oculta con "display:none" (el
             wrapper desaparece del layout sin afectar nada) en vez de
             borrar el contenido, porque #botAdMenu_${realId} (el dropdown
             real de ⋯, reusado por el botón nuevo) vive DENTRO de este
             mismo header y tiene que seguir funcionando igual. Compra en
             CLP todavía no tiene su rediseño armado, así que sigue
             mostrando esta fila vieja (showOldCompraUi). -->
        <div style="display:${showOldCompraUi ? 'contents' : 'none'};">
        <span class="sell-label${isBuy ? ' buy-label' : ''}">${isBuy ? 'Comprar' : 'Vender'}</span>
        <span style="flex:1;min-width:0;font-size:12px;font-weight:500;color:#94a3b8;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;" title="${a.asset||'USDT'} / ${a.fiat||'CLP'}">${a.nickname ? '<span style=\"color:#f8fafc;font-weight:700;\">'+escHtml(a.nickname)+'</span> · ' : ''}${a.asset||'USDT'} / ${a.fiat||'CLP'}</span>
        <span class="status-badge${isOnline?'':' offline'}"><span class="dot"></span>${isOnline ? 'En línea' : 'Desconectado'}</span>
        <span style="display:flex;align-items:center;gap:3px;font-size:9px;font-weight:600;color:${botEnabled ? '#34d399' : '#64748b'};letter-spacing:.3px;text-transform:uppercase;">
          <span>Bot</span>
          <span class="toggle-switch" title="${botEnabled ? 'Apagar bot' : 'Prender bot'}" onclick="event.stopPropagation();window.botToggleAdMain('${escHtml(String(a.id))}','${escHtml(a.adId||'')}',!${botEnabled},'${isBuy?'BUY':'SELL'}')">
            <input type="checkbox" ${botEnabled?'checked':''}>
            <span class="slider"></span>
          </span>
        </span>
        ${a.fromBinance ? (() => {
          const isAdOnline = a.status === 'online' || a.status === 'active';
          // Bybit NO tiene esta pausa real (confirmado a fondo, sep 2026:
          // ni la API pública ni la app tienen un "OFFLINE"/"PAUSE" para un
          // anuncio -- "apagar" solo se puede hacer cancelándolo de verdad,
          // que el usuario pidió explícitamente NO usar). El único "modo
          // ausente" real de Bybit vive en su sitio web interno
          // (x-api/fiat/otc/otc/maker/work-config/switch), autenticado con
          // la sesión del navegador, no con la API -- se descartó por ser
          // tan frágil como la vieja integración de chat de Binance por
          // Playwright (ya deprecada). Este botón queda solo para Binance.
          return `<span style="display:flex;align-items:center;gap:3px;font-size:9px;font-weight:600;color:${isAdOnline ? '#60a5fa' : '#64748b'};letter-spacing:.3px;text-transform:uppercase;">
          <span>Anuncio</span>
          <span class="toggle-switch toggle-switch-ad" title="${isAdOnline ? 'Apagar anuncio en Binance' : 'Prender anuncio en Binance'}" onclick="event.stopPropagation();window.toggleAdOnline('binance','${escHtml(a.adId||'')}',!${isAdOnline},this)">
            <input type="checkbox" ${isAdOnline?'checked':''}>
            <span class="slider"></span>
          </span>
        </span>`;
        })() : ''}
        <button class="menu-btn" onclick="event.stopPropagation();window.botToggleAdMenu('${realId}',event);">⋯</button>
        </div>
        <div class="bot-ad-menu-dropdown" id="botAdMenu_${realId}">
          <button class="menu-item" onclick="event.stopPropagation();window.botSimpleEditAd('${realId}')">Editar anuncio</button>
          <button class="menu-item" onclick="event.stopPropagation();window.renameBotAd('${realId}','${escHtml(a.adId||'')}','${escHtml(a.exchange||'binance')}','${escHtml(a.nickname||'')}')">Nombre del anuncio</button>
          <button class="menu-item danger" onclick="event.stopPropagation();window.botPanelDeleteAd('${realId}','${escHtml(a.adId||'')}')">Borrar anuncio</button>
        </div>
      </div>
      <div class="bot-ad-card-body" style="cursor:pointer;${showOldCompraUi ? '' : 'display:none;'}" onclick="botToggleAdCfg('${realId}')">
        <div class="bot-ad-card-price"><span id="botAdPrice_${realId}">${fmt(a.price, priceDecimalsFor(a.fiat))}</span><span class="currency">${a.fiat||'CLP'}</span></div>
        <div class="bot-ad-card-pair">${isBuy ? (a.fiat||'CLP') + ' → USDT' : 'USDT → ' + (a.fiat||'CLP')}</div>
        <div class="bot-ad-card-rows">
          <div class="row"><span class="label">Balance</span><span class="value" id="botAdAmount_${realId}">${fmtFlex(a.amount)} USDT</span><span class="sync-btn" onclick="event.stopPropagation();botSyncQuantity('${realId}')" title="Sincronizar saldo">⟳</span></div>
          <div class="row"><span class="label">Límite</span><span class="value" id="botAdLimits_${realId}">$${fmtInt(a.minAmount||0)} – $${fmtInt(a.maxAmount||0)}</span></div>
        </div>
      </div>
      <div class="bot-ad-card-methods" style="${showOldCompraUi ? '' : 'display:none;'}">
        ${pmBadges.map(function(pm){ return '<span class="pm-badge">'+fmtPayName(pm)+'</span>'; }).join('')}
        ${pmExtra ? '<span class="pm-badge" style="background:rgba(148,163,184,.06);color:#64748b;border-color:rgba(148,163,184,.08);">'+escHtml(pmExtra)+'</span>' : ''}
      </div>
      ${showOldCompraUi ? `<button class="bot-config-toggle" type="button" onclick="botToggleAdCfg('${realId}')">
        <span class="arrow" id="adCfgArrow_${realId}">▼</span>
        <span class="cfg-label">Configuración</span>
        <span class="cfg-count">${cfgCount} campos</span>
      </button>` : ''}
      ${isBuy ? '' : `<div class="bot-ad-pill-cfg" id="adCalc_${realId}" style="display:none;padding:8px 14px 12px;">
        <div class="bot-config-grid">
          <label>Monto a recibir (${a.fiat||'CLP'})
            <input id="adCalc_${realId}_Monto" type="text" inputmode="numeric" placeholder="500.000" onfocus="this.select()" oninput="window.botFormatAdTransAmountInput(this);window.botAdCalcRecompute('${realId}')">
            <span class="help-text">Los Bs que te quedan al vender -- esos mismos Bs son los que usas para comprar de vuelta</span>
          </label>
          <label>Precio aprox. venta
            <div style="display:flex;gap:10px;">
              <span id="adCalc_${realId}_PrecioVentaLive" style="color:#60a5fa;font-weight:600;cursor:pointer;text-decoration:underline;" title="Click para usar este precio" onclick="window.botAdCalcUseLivePrice('${realId}')"></span>
              <span id="adCalc_${realId}_PrecioVentaMin" style="color:#f59e0b;font-weight:600;cursor:pointer;text-decoration:underline;" title="Click para usar el piso" onclick="window.botAdCalcUseMinPrice('${realId}')"></span>
            </div>
            <input id="adCalc_${realId}_PrecioVentaInput" type="number" step="${safeMarginStep}" placeholder="${Number(a.price||0).toFixed(safeMarginDecimals)}" oninput="window.botAdCalcRecompute('${realId}')">
          </label>
          <label>Comisión venta
            <div style="display:flex;align-items:center;gap:4px;">
              <select id="adCalc_${realId}_ComisionVentaTier" onchange="window.botAdCalcTierChange('${realId}','Venta')" style="flex:0 0 108px;padding:7px 8px;border-radius:6px;border:1px solid rgba(148,163,184,.15);background:rgba(28,29,36,.5);color:#f8fafc;font-size:12px;outline:none;font-family:inherit;">
                <option value="custom">Personalizado</option>
                <option value="unverified">No verificado</option>
                <option value="bronze">Bronce</option>
                <option value="silver">Plata</option>
                <option value="gold">Oro</option>
                <option value="direct">Directo (sin anuncio)</option>
              </select>
              <input id="adCalc_${realId}_ComisionVenta" type="number" step="0.01" value="${commission !== '' ? commission : calcDefaultCommission}" oninput="window.botAdCalcCommissionInputChange('${realId}','Venta')" style="flex:1;min-width:0;">
              <span id="adCalc_${realId}_ComisionVentaUnit" style="font-size:11px;color:#94a3b8;flex:0 0 auto;">%</span>
            </div>
          </label>
          <label>Precio aprox. compra
            <input id="adCalc_${realId}_PrecioCompra" type="number" step="${safeMarginStep}" placeholder="${Number(a.price||0).toFixed(safeMarginDecimals)}" oninput="window.botAdCalcRecompute('${realId}')">
          </label>
          <label>Comisión compra
            <div style="display:flex;align-items:center;gap:4px;">
              <select id="adCalc_${realId}_ComisionCompraTier" onchange="window.botAdCalcTierChange('${realId}','Compra')" style="flex:0 0 108px;padding:7px 8px;border-radius:6px;border:1px solid rgba(148,163,184,.15);background:rgba(28,29,36,.5);color:#f8fafc;font-size:12px;outline:none;font-family:inherit;">
                <option value="custom">Personalizado</option>
                <option value="unverified">No verificado</option>
                <option value="bronze">Bronce</option>
                <option value="silver">Plata</option>
                <option value="gold">Oro</option>
                <option value="direct">Directo (sin anuncio)</option>
              </select>
              <input id="adCalc_${realId}_ComisionCompra" type="number" step="0.01" value="${calcDefaultCommission}" oninput="window.botAdCalcCommissionInputChange('${realId}','Compra')" style="flex:1;min-width:0;">
              <span id="adCalc_${realId}_ComisionCompraUnit" style="font-size:11px;color:#94a3b8;flex:0 0 auto;">%</span>
            </div>
          </label>
        </div>
        <div style="margin-top:10px;padding:10px;border-radius:8px;background:rgba(28,29,36,.4);border:1px solid rgba(148,163,184,.1);font-size:12px;display:grid;gap:5px;">
          <div style="display:flex;justify-content:space-between;"><span style="color:#94a3b8;">Vendiste</span><span id="adCalc_${realId}_Vendiste" style="font-weight:700;">-</span></div>
          <div style="display:flex;justify-content:space-between;"><span style="color:#94a3b8;">Recibiste</span><span id="adCalc_${realId}_Recibiste" style="font-weight:700;">-</span></div>
          <div style="display:flex;justify-content:space-between;border-top:1px solid rgba(148,163,184,.12);padding-top:5px;margin-top:1px;"><span style="color:#94a3b8;">Ganancia</span><span id="adCalc_${realId}_Ganancia" style="font-weight:700;">-</span></div>
          <div style="display:flex;justify-content:space-between;"><span style="color:#94a3b8;">Margen</span><span id="adCalc_${realId}_Margen" style="font-weight:700;">-</span></div>
        </div>
      </div>`}
      <div class="bot-ad-pill-cfg" id="adCfg_${realId}" style="display:${cfgDisplay};padding:8px 14px 12px;">
        <div class="dj-display dj-config-display" style="${showOldCompraUi ? '' : 'display:none;'}"><div class="dj-screen dj-config-screen">
        <div class="dj-screen-head"><span class="dj-live-dot"></span><span class="dj-screen-label">Configuración</span><span class="dj-eq"><span></span><span></span><span></span><span></span><span></span></span></div>
        <div class="bot-config-grid dj-config-grid">
          <label>Estrategia
            <select id="adCfg_${realId}_Strategy" onchange="botAdCfgStrategyChange('${realId}',this.value);botSaveAdCfgField('${realId}','botStrategy',this.value)">
              <option value="top1" ${strategy==='top1'?'selected':''}>Top 1</option>
              <option value="top2" ${strategy==='top2'?'selected':''}>Top 2</option>
              <option value="top3" ${strategy==='top3'?'selected':''}>Top 3</option>
              <option value="spread" ${strategy==='spread'?'selected':''}>${isBuy?'Precio fijo':'Spread fijo'}</option>
            </select>
            ${strategy==='top2'||strategy==='top3' ? `<span class="help-text">El anuncio deja a propósito ${strategy==='top2'?'1 competidor':'2 competidores'} más barato(s) -- no pelea por ser el más barato del mercado</span>` : ''}
          </label>
          <label id="adCfg_${realId}_Top1DiffLabel" style="${top1Style}">Diferencia top 1 (${a.fiat||'CLP'})
            <span style="display:flex;align-items:center;gap:4px;"><input id="adCfg_${realId}_Top1Diff" type="text" inputmode="decimal" value="${top1DiffDisplay}" placeholder="0.10" onchange="window.botSanitizeDecimalInput(this);botSaveAdCfgField('${realId}','botTop1Diff',this.value)" style="flex:1;"><button class="btn small ghost" type="button" onclick="botSaveAdCfgBulk('${realId}')" title="Guardar" style="font-size:12px;padding:1px 4px;">💾</button></span>
            ${isBuy ? `<span class="help-text">Cuánto sumarle al mejor comprador competidor para ganarle la venta</span>` : ''}
          </label>
          ${isBuy ? `<label id="adCfg_${realId}_SpreadPctLabel" style="${spreadStyle}">Precio fijo a ofrecer (${a.fiat||'CLP'})
            <input id="adCfg_${realId}_SpreadPct" type="text" inputmode="decimal" value="${spreadPct}" placeholder="955.00" onchange="window.botSanitizeDecimalInput(this);botSaveAdCfgField('${realId}','botSpreadPct',this.value)">
            <span class="help-text">Precio fijo, sin mirar competencia -- nunca por encima del techo</span>
          </label>` : `<label id="adCfg_${realId}_SpreadPctLabel" style="${spreadStyle}">Precio spread (${a.fiat||'CLP'})
            <input id="adCfg_${realId}_SpreadPct" type="text" inputmode="decimal" data-stored-pct="${spreadPct}" placeholder="923.00" oninput="window.botSanitizeDecimalInput(this);window.botAdUpdateSpreadHint('${realId}')" onchange="window.botSanitizeDecimalInput(this);window.botAdSpreadPriceChanged('${realId}',this.value)">
            <span id="adCfg_${realId}_SpreadHint" style="font-size:10px;color:#34d399;"></span>
          </label>`}
          ${showRelevo ? `<label>Rol Relevo
            <select id="adCfg_${realId}_RelevoRole" onchange="botAdCfgRelevoRoleChange('${realId}',this.value);botSaveAdCfgField('${realId}','botRelevoRole',this.value)">
              <option value="" ${relevoRole===''?'selected':''}>Ninguno</option>
              <option value="leader" ${relevoRole==='leader'?'selected':''}>Leader</option>
              <option value="wing2" ${relevoRole==='wing2'?'selected':''}>Wing 2 (defensor 2do puesto)</option>
              <option value="wing3" ${relevoRole==='wing3'?'selected':''}>Wing 3 (refuerzo/relevo)</option>
            </select>
            <span class="help-text">Leader baja el precio sin parar; Wing3 lo copia de refuerzo; Wing2 usa la Estrategia de arriba (Top 1) con una diferencia más grande</span>
          </label>
          <label id="adCfg_${realId}_RelevoTickStepLabel" style="${(relevoRole==='leader'||relevoRole==='wing3')?'':'display:none;'}">Paso ladder (CLP)
            <input id="adCfg_${realId}_RelevoTickStep" type="text" inputmode="decimal" value="${relevoTickStep}" placeholder="0.01" onchange="window.botSanitizeDecimalInput(this);botSaveAdCfgField('${realId}','botRelevoTickStep',this.value)">
            <span class="help-text">Cuánto baja el precio cada ciclo (Leader) o cuánto queda por encima del Leader (Wing3)</span>
          </label>` : ''}
          ${isBuy ? `<label>Precio fuente
            <select id="adCfg_${realId}_PriceSource" onchange="botSaveAdCfgField('${realId}','botPriceSource',this.value);window.botToggleManualRefPriceVisibility('${realId}');window.botUpdateBuyCeilingFromCapacity('${realId}')" style="padding:7px 10px;border-radius:6px;border:1px solid rgba(148,163,184,.15);background:rgba(28,29,36,.5);color:#f8fafc;font-size:12px;outline:none;font-family:inherit;">
              <option value="capacity" ${priceSource==='capacity'?'selected':''}>Capacity</option>
              <option value="manual" ${priceSource==='manual'?'selected':''}>Manual</option>
            </select>
            <span class="help-text">Capacity: el "Techo máximo" de abajo se llena solo con el precio de venta del Capacity activo (tu referencia de costo). Manual: la referencia es el "Precio de referencia" de abajo.</span>
            <span id="adCfg_${realId}_CapacityPriceHint" style="display:block;font-size:11px;color:#60a5fa;font-weight:600;margin-top:2px;"></span>
          </label>
          <form autocomplete="off" style="display:contents"><label id="adCfg_${realId}_ManualRefPriceLabel" style="${priceSource==='manual'?'':'display:none;'}">Precio de referencia (${a.fiat||'CLP'})
            <input id="adCfg_${realId}_ManualRefPrice" type="text" inputmode="decimal" value="${manualRefPrice !== '' ? Number(manualRefPrice).toFixed(safeMarginDecimals) : ''}" placeholder="1100.00" autocomplete="off" oninput="window.botSanitizeDecimalInput(this);window.botSaveAdCfgFieldDebounced('${realId}','botManualRefPrice',this.value);window.botUpdateBuyCeilingFromCapacity('${realId}')">
            <span class="help-text">El precio que vos decidís usar como costo base (en vez del Capacity) -- de acá sale el "costo real" con el que se calculan Margen de seguridad/Techo máximo</span>
          </label></form>
          <form autocomplete="off" style="display:contents"><label>Margen de seguridad (%)
            <div style="display:flex;align-items:center;gap:4px;">
              <button type="button" class="btn small ghost" onclick="window.botMarginStep('adCfg_${realId}_PriceFloorPct',${-safeMarginStep},${safeMarginDecimals})" style="flex:0 0 auto;padding:6px 12px;font-size:15px;line-height:1;">−</button>
              <input id="adCfg_${realId}_PriceFloorPct" type="text" inputmode="decimal" min="0" max="50" value="${priceFloor !== '' ? Number(priceFloor).toFixed(safeMarginDecimals) : ''}" placeholder="0" autocomplete="off" oninput="window.botSanitizeDecimalInput(this);window.botSaveAdCfgFieldDebounced('${realId}','botPriceFloorPct',this.value);window.botUpdateBuyCeilingFromCapacity('${realId}')" style="flex:1;min-width:0;text-align:center;">
              <button type="button" class="btn small ghost" onclick="window.botMarginStep('adCfg_${realId}_PriceFloorPct',${safeMarginStep},${safeMarginDecimals})" style="flex:0 0 auto;padding:6px 12px;font-size:15px;line-height:1;">+</button>
            </div>
            <span class="help-text">Ganancia extra que querés, además de la comisión. En 0%, el techo queda en el costo real (precio Capacity menos comisión)</span>
          </label></form>` : `<label>${priceSource==='competitor'?'Precio inicial':'Precio fuente'}
            <div style="display:flex;gap:6px;align-items:center;margin-top:2px;">
              <select id="adCfg_${realId}_PriceSource" onchange="botSaveAdCfgField('${realId}','botPriceSource',this.value);botUpdateAdCostBadge('${realId}');botAdUpdateSafeMarginHint('${realId}')" style="flex:0 0 100px;padding:7px 10px;border-radius:6px;border:1px solid rgba(148,163,184,.15);background:rgba(28,29,36,.5);color:#f8fafc;font-size:12px;outline:none;font-family:inherit;">
                <option value="capacity" ${priceSource==='capacity'?'selected':''}>Capacity</option>
                <option value="manual" ${priceSource==='manual'?'selected':''}>Manual</option>
                <option value="competitor" ${priceSource==='competitor'?'selected':''}>Competidor</option>
              </select>
              <input id="adCfg_${realId}_PriceFloorPct" type="text" inputmode="decimal" value="${priceFloor}" placeholder="${priceSource==='competitor'?'Precio inicial':'895.83'}" title="${priceSource==='competitor'?'Precio inicial (dic 2026): lo escribís vos. Junto con \"Diferencia de puntos\" arma el piso de arranque. Para resetear el piso cuando el mercado baja de verdad, escribí acá un precio inicial nuevo.':'Precio de referencia (Capacity: se autocompleta solo. Manual: lo escribís vos.)'}" onchange="window.botSanitizeDecimalInput(this);botUpdateAdCostBadge('${realId}');botSaveAdCfgField('${realId}','botPriceFloorPct',this.value);botAdUpdateRealCost('${realId}');botAdUpdateSafeMarginHint('${realId}')" oninput="window.botSanitizeDecimalInput(this);botAdUpdateRealCost('${realId}');botAdUpdateSafeMarginHint('${realId}')" style="flex:1;min-width:0;">
            </div>
          </label>`}
          ${isBuy ? `<form autocomplete="off" style="display:contents"><label>Techo máximo (${a.fiat||'CLP'})
            <div style="display:flex;align-items:center;gap:4px;">
              <button type="button" class="btn small ghost" onclick="window.botMarginStep('adCfg_${realId}_SafeMarginPct',${-buyCeilingStep},${safeMarginDecimals})" style="flex:0 0 auto;padding:6px 12px;font-size:15px;line-height:1;">−</button>
              <input id="adCfg_${realId}_SafeMarginPct" type="text" inputmode="decimal" value="${safeMarginDisplay}" placeholder="960.00" autocomplete="off" oninput="window.botSanitizeDecimalInput(this);window.botSafeSave('${realId}',this);window.botUpdateMarginFromCeiling('${realId}')" style="flex:1;min-width:0;text-align:center;">
              <button type="button" class="btn small ghost" onclick="window.botMarginStep('adCfg_${realId}_SafeMarginPct',${buyCeilingStep},${safeMarginDecimals})" style="flex:0 0 auto;padding:6px 12px;font-size:15px;line-height:1;">+</button>
            </div>
            <span class="help-text">Nunca vas a pagar más que esto (ya con el margen Y la comisión descontados) -- podés escribir acá el precio directo, o el % de abajo; se mantienen sincronizados</span>
          </label></form>` : ''}
          ${(!isBuy && priceSource === 'competitor') ? `<label>Precio mínimo actual
            <input id="adCfg_${realId}_CompetitorFloorDisplay" type="number" value="${competitorFloorDisplay}" disabled title="Solo informativo -- sube solo con el bot, nunca se edita acá. Para bajarlo, escribí un Precio inicial nuevo." style="flex:1;min-width:0;text-align:center;opacity:.7;">
          </label>` : `<label id="adCfg_${realId}_CommissionPctLabel" class="ad-pill-comm-field" style="display:${botSelectedExchange==='bybit'?'none':''};">Comisión (%)
            <input id="adCfg_${realId}_CommissionPct" type="text" inputmode="decimal" value="${commission}" placeholder="0.14" onchange="window.botSanitizeDecimalInput(this);botSaveAdCfgField('${realId}','botCommissionPct',this.value);${isBuy?`window.botUpdateBuyCeilingFromCapacity('${realId}')`:`botUpdateAdCostBadge('${realId}')`}">
            ${isBuy ? '' : `<span id="adCfg_${realId}_RealCost" style="font-size:11px;color:#34d399;font-weight:600;"></span>`}
          </label>`}
          ${isBuy ? '' : `<form autocomplete="off" style="display:contents"><label>${priceSource === 'competitor' ? 'Diferencia de puntos' : 'Margen seguridad (%)'}
            <div style="display:flex;align-items:center;gap:4px;">
              <button type="button" class="btn small ghost" onclick="window.botMarginStep('adCfg_${realId}_SafeMarginPct',${-safeMarginStep},${safeMarginDecimals})" style="flex:0 0 auto;padding:6px 12px;font-size:15px;line-height:1;">−</button>
              <input id="adCfg_${realId}_SafeMarginPct" type="text" inputmode="decimal" value="${safeMarginDisplay}" placeholder="0" autocomplete="off" title="${priceSource === 'competitor' ? 'Cuántos puntos por debajo del precio inicial (o del precio que alcance el bot) arranca el piso. Cambiarlo también resetea el piso.' : ''}" oninput="window.botSanitizeDecimalInput(this);botAdUpdateSafeMarginHint('${realId}');window.botSafeSave('${realId}',this)" style="flex:1;min-width:0;text-align:center;">
              <button type="button" class="btn small ghost" onclick="window.botMarginStep('adCfg_${realId}_SafeMarginPct',${safeMarginStep},${safeMarginDecimals})" style="flex:0 0 auto;padding:6px 12px;font-size:15px;line-height:1;">+</button>
            </div>
            <span id="adCfg_${realId}_SafeMarginHint" style="font-size:10px;color:#34d399;"></span>
          </label></form>`}
          <label>Capital min competidor (USDT)
            <input id="adCfg_${realId}_MinCompetitorCapital" type="text" inputmode="decimal" value="${minCapital}" placeholder="Sin filtro" onchange="window.botSanitizeDecimalInput(this);botSaveAdCfgField('${realId}','botMinCompetitorCapital',this.value)">
          </label>
          ${(!isBuy && String(a.fiat||'').toUpperCase()!=='VES') ? `<label>Cantidad a vender (USDT)
            <span style="display:flex;align-items:center;gap:4px;">
              <input id="adCfg_${realId}_QtyManualTarget" type="text" inputmode="numeric" value="${a.botQtyManualTarget!=null && Number(a.botQtyManualTarget)>0 ? Number(a.botQtyManualTarget).toLocaleString('es-CL') : ''}" placeholder="Max: ${fmtFlex(a.amount)} USDT" onfocus="this.select()" oninput="window.botFormatAdTransAmountInput(this)" onchange="botSaveAdCfgField('${realId}','botQtyManualTarget',this.value.replace(/[^\\d]/g,''))" style="flex:1;min-width:0;">
              <button type="button" class="btn small ghost" onclick="window.botSetQtyManualMax('${realId}')" style="flex:0 0 auto;padding:6px 10px;font-size:12px;white-space:nowrap;">Max</button>
            </span>
            <span class="help-text">Vacío = Max (repone solo al 100% del saldo real, como siempre). Un número = techo fijo que el bot mantiene solo hasta ahí, nunca más, hasta que vuelvas a tocar Max.</span>
          </label>` : ''}
          ${(String(a.fiat||'').toUpperCase()==='VES') ? `<div style="grid-column:1/-1;border:1px solid rgba(45,212,255,.25);border-radius:10px;padding:10px 12px;background:rgba(45,212,255,.05);">
            <div style="font-size:11px;font-weight:900;color:#2dd4ff;text-transform:uppercase;letter-spacing:.03em;margin-bottom:8px;">Límite y cantidad del anuncio (VES)</div>
            <div style="display:grid;grid-template-columns:1fr 1fr 1fr;gap:12px;">
              <label>Límite mínimo (${a.fiat||'VES'})
                <input id="adCfg_${realId}_MinAmount" type="text" inputmode="numeric" value="${a.minAmount!=null && Number(a.minAmount)>0 ? Number(a.minAmount).toLocaleString('es-CL') : ''}" placeholder="Ej: 50.000" onfocus="this.select()" oninput="window.botFormatAdTransAmountInput(this)" onchange="botSaveAdCfgField('${realId}','minAmount',this.value.replace(/[^\\d]/g,''))">
              </label>
              <label>Límite máximo (${a.fiat||'VES'})
                <input id="adCfg_${realId}_MaxAmount" type="text" inputmode="numeric" value="${a.maxAmount!=null && Number(a.maxAmount)>0 ? Number(a.maxAmount).toLocaleString('es-CL') : ''}" placeholder="Ej: 900.000" onfocus="this.select()" oninput="window.botFormatAdTransAmountInput(this)" onchange="botSaveAdCfgField('${realId}','maxAmount',this.value.replace(/[^\\d]/g,''))">
              </label>
              ${isBuy ? `<label>Cantidad a comprar (USDT)
                <input id="adCfg_${realId}_BuyQtyAmount" type="text" inputmode="numeric" value="${a.amount!=null && Number(a.amount)>0 ? Number(a.amount).toLocaleString('es-CL') : ''}" placeholder="Ej: 910" onfocus="this.select()" oninput="window.botFormatAdTransAmountInput(this)" onchange="botSaveAdCfgField('${realId}','amount',this.value.replace(/[^\\d]/g,''))">
              </label>` : `<label>Cantidad a vender (USDT)
                <span style="display:flex;align-items:center;gap:4px;">
                  <input id="adCfg_${realId}_QtyManualTarget" type="text" inputmode="numeric" value="${a.botQtyManualTarget!=null && Number(a.botQtyManualTarget)>0 ? Number(a.botQtyManualTarget).toLocaleString('es-CL') : ''}" placeholder="Max: ${fmtFlex(a.amount)} USDT" onfocus="this.select()" oninput="window.botFormatAdTransAmountInput(this)" onchange="botSaveAdCfgField('${realId}','botQtyManualTarget',this.value.replace(/[^\\d]/g,''))" style="flex:1;min-width:0;">
                  <button type="button" class="btn small ghost" onclick="window.botSetQtyManualMax('${realId}')" style="flex:0 0 auto;padding:6px 10px;font-size:12px;white-space:nowrap;">Max</button>
                </span>
              </label>`}
            </div>
            <span class="help-text" style="display:block;margin-top:6px;">Límite mínimo/máximo: se reafirman solos en cada ciclo, para que el límite real del anuncio sea siempre el que pongas acá.${isBuy ? ' Cantidad a comprar: se muestra EN VIVO (baja sola a medida que entran órdenes, igual que en la app de Binance) -- el bot NUNCA la vuelve a subir solo. Si escribís un número nuevo acá, se lo mandamos a Binance una sola vez (para reponer el anuncio); si no tocás el campo, se deja que baje natural.' : ' Cantidad a vender: vacío = Max (repone solo al 100% del saldo real); un número = techo fijo que el bot mantiene solo hasta ahí, hasta que vuelvas a tocar Max.'}</span>
          </div>` : ''}
          <label>Competir en lista de monto (${a.fiat||'CLP'})
            <input id="adCfg_${realId}_CompeteTransAmount" type="text" inputmode="numeric" value="${competeTransAmount !== '' ? Number(competeTransAmount).toLocaleString('es-CL') : ''}" placeholder="Todos los montos" onfocus="this.select()" oninput="window.botFormatAdTransAmountInput(this)" onchange="botSaveAdCfgField('${realId}','botCompeteTransAmount',this.value.replace(/[^\\d]/g,''))">
            <span class="help-text">Solo compite contra anuncios que aceptarían este monto (ej. 50.000). Vacío = como ahora, contra toda la lista.</span>
          </label>
          <label>Filtrar pago
            <select id="adCfg_${realId}_CompetePayType" onchange="botSaveAdCfgField('${realId}','botCompetePayTypes',this.value)">
              <option value="all" ${payType==='all'?'selected':''}>Todos</option>
              <option value="match" ${payType==='match'?'selected':''}>Mismos del anuncio</option>
            </select>
          </label>
          <form autocomplete="off" style="display:contents"><label>Excluir comerciantes
            <span style="display:flex;align-items:center;gap:4px;">
              <input id="adCfg_${realId}_ExcludedMerchants" type="text" value="${escHtml(Array.isArray(a.botExcludedMerchants) ? a.botExcludedMerchants.join(', ') : '')}" placeholder="Ninguno" autocomplete="off" onblur="botSaveAdCfgField('${realId}','botExcludedMerchants',this.value)" onkeydown="if(event.key==='Enter'){event.preventDefault();this.blur();}" style="flex:1;min-width:0;">
              ${isBuy ? '' : `<button type="button" class="btn small ghost" onclick="window.botOpenExcludeMerchantsModal('${realId}')" title="Elegir de la lista de comerciantes en el mercado ahora" style="flex:0 0 auto;padding:6px 10px;font-size:12px;white-space:nowrap;">Elegir</button>`}
            </span>
            <span class="help-text">Nunca se les sigue el precio a estos comerciantes</span>
          </label></form>
          <form autocomplete="off" style="display:contents"><label>Comerciantes con los que puedo igualar precio
            <span style="display:flex;align-items:center;gap:4px;">
              <input id="adCfg_${realId}_MatchAllowedMerchants" type="text" value="${escHtml(Array.isArray(a.botMatchAllowedMerchants) ? a.botMatchAllowedMerchants.join(', ') : '')}" placeholder="Ninguno" autocomplete="off" onblur="botSaveAdCfgField('${realId}','botMatchAllowedMerchants',this.value)" onkeydown="if(event.key==='Enter'){event.preventDefault();this.blur();}" style="flex:1;min-width:0;">
              ${isBuy ? '' : `<button type="button" class="btn small ghost" onclick="window.botOpenExcludeMerchantsModal('${realId}','match')" title="Elegir de la lista de comerciantes en el mercado ahora" style="flex:0 0 auto;padding:6px 10px;font-size:12px;white-space:nowrap;">Elegir</button>`}
            </span>
            <span class="help-text">Con estos comerciantes el anuncio puede quedar en el MISMO precio, sin necesidad de ir más barato</span>
          </label></form>
          <label>Intervalo ciclo (seg)
            <input id="adCfg_${realId}_CycleInterval" type="number" step="1" min="1" value="${a.botCycleInterval != null ? a.botCycleInterval : ''}" placeholder="10" autocomplete="off" onblur="botSaveAdCfgField('${realId}','botCycleInterval',this.value)" onkeydown="if(event.key==='Enter'){event.preventDefault();this.blur();}">
          </label>
          <form autocomplete="off" style="display:contents"><label>Límite diferencia anuncios (%)
            <input id="adCfg_${realId}_MinAdPriceDiffPct" type="number" step="0.01" value="${a.botMinAdPriceDiffPct != null ? a.botMinAdPriceDiffPct : ''}" placeholder="0.1" autocomplete="off" onblur="botSaveAdCfgField('${realId}','botMinAdPriceDiffPct',this.value)" onkeydown="if(event.key==='Enter'){event.preventDefault();this.blur();}">
            <span class="help-text">Distancia mínima con tus otros anuncios (Binance exige ≥0.1%)</span>
          </label></form>
        </div>
        </div></div>
        <div class="bot-explore" style="margin-top:14px;padding-top:12px;border-top:1px solid rgba(148,163,184,.12);">
          <!-- dic 2026, pedido explícito del usuario: se eliminó el
               Explorador de mercado (buscar → tabla → aplicar) para Venta Y
               Compra -- el cuadro "En vivo" de abajo (adLiveMonitor) ya hace
               todo lo que hacía el Explorador (y más: Top 5 con Aplicar,
               steppers de margen/techo/comisión) sin pasos previos, para
               los dos lados. -->
          <div id="adLiveMonitor_${realId}" style="margin-bottom:10px;"></div>
        </div>
      </div>
    </div>`;
  }

  // dic 2026, pedido explícito del usuario: "explorador de mercado" -- antes
  // de tocar los parámetros reales de un anuncio, poder simular con un monto
  // y un capital mínimo dados a cuánto está comprando y vendiendo el mercado
  // AHORA (mismos filtros que usa el bot real), para decidir la estrategia
  // (margen mínimo deseado, alerta de oportunidad) sin arriesgar nada --
  // es de solo lectura, no guarda ni cambia ningún anuncio.
  window.botToggleMarketExplore = function(realId){
    var el = document.getElementById("adExplore_" + realId);
    if(el) el.style.display = el.style.display === 'none' ? '' : 'none';
  };

  // dic 2026, pedido explícito del usuario: se elimina el modo "Simple"
  // (quedaba redundante con el modo "Avanzado" una vez que este ya hacía
  // todo lo que hacía falta) -- queda un solo botón, "Estrategia", que
  // muestra directo el único flujo que queda.
  window.botSetExploreMode = function(realId, mode){
    var advBlock = document.getElementById("adExploreAdvanced_" + realId);
    var advBtn = document.getElementById("adExploreModeBtn_" + realId + "_advanced");
    if(advBlock) advBlock.style.display = '';
    if(advBtn) advBtn.className = 'btn small';
  };

  // Calculadora de margen manual (dic 2026, pedido explícito del usuario):
  // "yo coloco los montos... eso equivale a tantos usdt y restando la
  // comisión... luego le coloco un aprox de precio de como voy a comprar y
  // ahí se genera todo el cálculo de ganancia y margen". A propósito NO
  // guarda nada (ni en Neon ni en localStorage) -- el usuario fue explícito
  // en que quiere ir tipeando los montos cada vez, no que quede fijo. El
  // precio de venta es el único dato que no se escribe a mano: se lee en
  // vivo del propio precio del anuncio (mismo span que ya actualiza
  // botRefreshAdPrices cada ~12s), para que la ganancia/margen mostrados
  // seiga el precio real sin tener que reabrir nada.
  window.botToggleAdCalc = function(realId){
    var el = document.getElementById("adCalc_" + realId);
    var arrow = document.getElementById("adCalcArrow_" + realId);
    if(!el) return;
    var opening = el.style.display === 'none';
    el.style.display = opening ? '' : 'none';
    if(arrow) arrow.textContent = opening ? '▲' : '▼';
    if(opening) window.botAdCalcRecompute(realId);
  };

  window.botAdCalcRecompute = function(realId){
    var panel = document.getElementById("adCalc_" + realId);
    if(!panel) return;
    var fiat = getAdFiat(realId);
    var dec = priceDecimalsFor(fiat);

    // Precio real del anuncio en este instante -- solo de REFERENCIA (al
    // lado de la etiqueta del campo), nunca se le pisa el valor al usuario:
    // pedido explícito (dic 2026) es que el precio de venta lo escriba él
    // mismo, no que se lo imponga el anuncio en vivo.
    var priceSpan = document.getElementById("botAdPrice_" + realId);
    var livePrice = parseFloat(priceSpan?.textContent) || 0;
    var liveHintEl = document.getElementById("adCalc_" + realId + "_PrecioVentaLive");
    if(liveHintEl){
      liveHintEl.textContent = livePrice > 0 ? "(usar actual: " + livePrice.toFixed(dec) + ")" : "";
      liveHintEl.dataset.price = livePrice;
    }
    // "Usar mínimo" (dic 2026): mismo patrón que "usar actual", pero leyendo
    // el "Precio mínimo actual" (piso del modo Competidor, ver
    // adCfg_${realId}_CompetitorFloorDisplay más arriba) -- solo existe ese
    // campo cuando el anuncio está en modo Competidor, para el resto de
    // modos este hint queda vacío/oculto.
    var minHintEl = document.getElementById("adCalc_" + realId + "_PrecioVentaMin");
    if(minHintEl){
      var floorInp = document.getElementById("adCfg_" + realId + "_CompetitorFloorDisplay");
      var floorVal = floorInp ? parseFloat(floorInp.value) : NaN;
      if(!isNaN(floorVal) && floorVal > 0){
        minHintEl.textContent = "(usar mínimo: " + floorVal.toFixed(dec) + ")";
        minHintEl.dataset.price = floorVal;
        minHintEl.style.display = "";
      } else {
        minHintEl.textContent = "";
        minHintEl.style.display = "none";
      }
    }

    var precioVenta = parseFloat(document.getElementById("adCalc_" + realId + "_PrecioVentaInput")?.value) || 0;
    // botFormatAdTransAmountInput deja el campo con "." como separador de
    // miles (es-CL, ej. "500.000"), nunca como decimal -- hay que sacarlos
    // todos antes de parsear, si no "500.000" se leería como 500.
    var monto = parseFloat((document.getElementById("adCalc_" + realId + "_Monto")?.value || "").replace(/[^\d]/g, "")) || 0;
    var precioCompra = parseFloat(document.getElementById("adCalc_" + realId + "_PrecioCompra")?.value) || 0;
    var comisionCompra = parseFloat(document.getElementById("adCalc_" + realId + "_ComisionCompra")?.value) || 0;
    var comisionVenta = parseFloat(document.getElementById("adCalc_" + realId + "_ComisionVenta")?.value) || 0;
    // "Directo" (dic 2026, pedido explícito del usuario): comprar/vender sin
    // poner anuncio -- Binance cobra un monto FIJO en USDT (no un %), que el
    // usuario nos confirmó en 0,5 USDT salvo que lo cambie él mismo. Se
    // detecta por el nivel elegido en el selector, no por el número en sí.
    var comisionVentaEsFija = document.getElementById("adCalc_" + realId + "_ComisionVentaTier")?.value === "direct";
    var comisionCompraEsFija = document.getElementById("adCalc_" + realId + "_ComisionCompraTier")?.value === "direct";

    var vendisteEl = document.getElementById("adCalc_" + realId + "_Vendiste");
    var recibisteEl = document.getElementById("adCalc_" + realId + "_Recibiste");
    var gananciaEl = document.getElementById("adCalc_" + realId + "_Ganancia");
    var margenEl = document.getElementById("adCalc_" + realId + "_Margen");

    if(monto <= 0 || precioCompra <= 0 || precioVenta <= 0 || (!comisionVentaEsFija && comisionVenta >= 100)){
      if(vendisteEl) vendisteEl.textContent = "-";
      if(recibisteEl) recibisteEl.textContent = "-";
      if(gananciaEl){ gananciaEl.textContent = "-"; gananciaEl.style.color = ""; }
      if(margenEl){ margenEl.textContent = "-"; margenEl.style.color = ""; }
      return;
    }

    // Ida y vuelta (dic 2026, pedido explícito del usuario): "monto" son los
    // Bs que QUEDAN tras vender (netos, ya con la comisión de venta
    // descontada) -- para saber cuántos USDT hubo que vender para llegar a
    // ese neto, hay que deshacer la comisión: usdtVendido * precioVenta *
    // (1 - comisionVenta%) = monto. Esos MISMOS Bs se usan para comprar de
    // vuelta a precioCompra, con su propia comisión. La diferencia entre lo
    // que compraste de vuelta y lo que vendiste al principio, en USDT, es la
    // ganancia real del ciclo completo.
    // Modo "Directo" (confirmado por el usuario, dic 2026): la comisión fija
    // se cobra siempre en USDT, nunca en Bs -- en Venta hay que vender ESE
    // tanto de más para que te quede neto lo que pediste (se suma); en
    // Compra se descuenta directo de los USDT que terminás recibiendo (se
    // resta).
    var usdtVendido = comisionVentaEsFija
      ? (monto / precioVenta) + comisionVenta
      : monto / (precioVenta * (1 - comisionVenta / 100));
    var usdtRecibido = comisionCompraEsFija
      ? (monto / precioCompra) - comisionCompra
      : (monto / precioCompra) * (1 - comisionCompra / 100);
    var ganancia = usdtRecibido - usdtVendido;
    var margenPct = (ganancia / usdtVendido) * 100;
    var color = ganancia >= 0 ? "#34d399" : "#f87171";

    if(vendisteEl) vendisteEl.textContent = usdtVendido.toFixed(2) + " USDT";
    if(recibisteEl) recibisteEl.textContent = usdtRecibido.toFixed(2) + " USDT";
    if(gananciaEl){ gananciaEl.textContent = (ganancia >= 0 ? "+" : "") + ganancia.toFixed(2) + " USDT"; gananciaEl.style.color = color; }
    if(margenEl){ margenEl.textContent = (margenPct >= 0 ? "+" : "") + margenPct.toFixed(2) + "%"; margenEl.style.color = color; }
  };

  window.botAdCalcUseLivePrice = function(realId){
    var hint = document.getElementById("adCalc_" + realId + "_PrecioVentaLive");
    var input = document.getElementById("adCalc_" + realId + "_PrecioVentaInput");
    var price = parseFloat(hint?.dataset.price) || 0;
    if(!input || price <= 0) return;
    input.value = price.toFixed(priceDecimalsFor(getAdFiat(realId)));
    window.botAdCalcRecompute(realId);
  };

  window.botAdCalcUseMinPrice = function(realId){
    var hint = document.getElementById("adCalc_" + realId + "_PrecioVentaMin");
    var input = document.getElementById("adCalc_" + realId + "_PrecioVentaInput");
    var price = parseFloat(hint?.dataset.price) || 0;
    if(!input || price <= 0) return;
    input.value = price.toFixed(priceDecimalsFor(getAdFiat(realId)));
    window.botAdCalcRecompute(realId);
  };

  // "Nivel comerciante" de la calculadora (dic 2026, pedido explícito del
  // usuario): en vez de inventar los % reales de Binance por nivel (Bronce/
  // Plata/Oro/No verificado) -- no hay forma de verificarlos con certeza y
  // es dinero real -- se guarda en el navegador el % que el USUARIO escriba
  // la primera vez que use cada nivel, y de ahí en adelante seleccionar ese
  // nivel lo recuerda solo. "Directo" (comprar/vender sin anuncio) es un
  // caso aparte: no es un %, es un monto FIJO en USDT (el usuario confirmó
  // 0,5 USDT como punto de partida, también editable y recordado).
  // "Plata" (VES) = 0.175% confirmado EN VIVO (dic 2026): el usuario mandó
  // una captura real de Binance creando un anuncio de venta VES por 1000
  // USDT con "Comisión reservada: 1,75 USDT" (1.75/1000 = 0.175%), siendo
  // nivel Plata -- contradice el 0.14% que había visto antes en un listado
  // genérico, así que se descarta ese listado y se usa el número real. Los
  // demás niveles quedan SIN precargar hasta que se confirmen de la misma
  // forma (con una captura real, no un listado).
  // Confirmado también (dic 2026): la comisión es DISTINTA por moneda (VES
  // 0,175%, CLP 0,14%) -- por eso los niveles se guardan SEPARADOS por fiat,
  // para que guardar "Bronce" en un anuncio CLP no se filtre a uno VES.
  var P2P_CALC_TIER_DEFAULTS = { VES: { silver: 0.175 } };
  function botCalcLoadTiers(fiat){
    var stored = {};
    try { stored = JSON.parse(localStorage.getItem("onzeP2pCalcCommissionTiers_" + fiat) || "{}"); } catch(e){}
    return Object.assign({}, P2P_CALC_TIER_DEFAULTS[fiat] || {}, stored);
  }
  function botCalcSaveTierValue(fiat, tier, val){
    var t = botCalcLoadTiers(fiat);
    t[tier] = val;
    localStorage.setItem("onzeP2pCalcCommissionTiers_" + fiat, JSON.stringify(t));
  }

  window.botAdCalcTierChange = function(realId, side){
    var tierSel = document.getElementById("adCalc_" + realId + "_Comision" + side + "Tier");
    var input = document.getElementById("adCalc_" + realId + "_Comision" + side);
    var unit = document.getElementById("adCalc_" + realId + "_Comision" + side + "Unit");
    if(!tierSel || !input) return;
    var tier = tierSel.value;
    var tiers = botCalcLoadTiers(getAdFiat(realId));
    if(tier === "direct"){
      input.value = tiers.direct != null ? tiers.direct : 0.5;
      if(unit) unit.textContent = "USDT fijo";
    } else {
      if(tier !== "custom" && tiers[tier] != null) input.value = tiers[tier];
      if(unit) unit.textContent = "%";
    }
    window.botAdCalcRecompute(realId);
  };

  window.botAdCalcCommissionInputChange = function(realId, side){
    var tierSel = document.getElementById("adCalc_" + realId + "_Comision" + side + "Tier");
    var input = document.getElementById("adCalc_" + realId + "_Comision" + side);
    if(tierSel && input && tierSel.value !== "custom"){
      var val = parseFloat(input.value);
      if(!isNaN(val)) botCalcSaveTierValue(getAdFiat(realId), tierSel.value, val);
    }
    window.botAdCalcRecompute(realId);
  };

  // dic 2026: precio de referencia (costo) de un anuncio de VENTA -- espejo
  // de botGetBuyRefPriceSync (Compra), usado acá solo para el cálculo de
  // "Aplicar" del explorador. Capacity: precio del Capacity activo. Manual:
  // el precio que el usuario escribió (reusa el campo PriceFloorPct, que en
  // el modo Manual de Venta es el precio crudo, no un %).
  function botGetSellRefPriceSync(realId){
    var source = document.getElementById("adCfg_" + realId + "_PriceSource")?.value || 'manual';
    if(source === 'capacity'){
      var cache = window.__p2pCapacityCache;
      var active = (cache && Array.isArray(cache)) ? findActiveCapacityFrom(cache, getAdFiat(realId)) : null;
      return (active && active.buyPrice) ? Number(active.buyPrice) : null;
    }
    var v = parseFloat(document.getElementById("adCfg_" + realId + "_PriceFloorPct")?.value);
    return (!isNaN(v) && v > 0) ? v : null;
  }


  // Modo Avanzado (dic 2026, pedido explícito del usuario): compara VARIOS
  // límites a la vez (chips, no listas escritas a mano) para encontrar dónde
  // está el mejor margen, y permite agregar automáticamente el límite
  // equivalente a "¿cuántos USDT querés vender?" usando el precio de
  // referencia real del anuncio. Arma el ranking EN EL CLIENTE, sobre los
  // resultados que ya trajo /api/p2p/bot/market-explore (1 fetch por límite
  // único, nunca por combinación) -- cero riesgo para el modo Simple, que no
  // se toca.

  window.botToggleMarketStrength = function(){
    var el = document.getElementById('botMarketStrength');
    if(!el) return;
    var opening = el.style.display === 'none';
    el.style.display = opening ? '' : 'none';
    if(opening) window.botRunMarketStrength();
  };

  function botFmtCapital(n){
    n = Number(n) || 0;
    if(n >= 1000000) return (Math.round(n / 100000) / 10) + 'M';
    if(n >= 1000) return Math.round(n / 1000) + 'K';
    return String(Math.round(n));
  }

  window.botRunMarketStrength = async function(){
    var resultEl = document.getElementById('botMarketStrengthResult');
    if(!resultEl) return;
    resultEl.innerHTML = '<div style="color:#94a3b8;font-size:12px;">Consultando mercado (CLP y VES)...</div>';
    var label = window.botActiveLabel || "ONZE";
    try {
      var res = await fetch('/api/p2p/bot/market-strength?label=' + encodeURIComponent(label), { credentials: 'include' });
      var data = await res.json();
      if(!data.ok){ resultEl.innerHTML = '<div style="color:#f87171;font-size:12px;">Error: ' + escHtml(data.error || "desconocido") + '</div>'; return; }

      var cardsHtml = (data.results || []).map(function(r){
        var dec = (typeof priceDecimalsFor === 'function') ? priceDecimalsFor(r.fiat) : 2;
        var compraPct = Math.round(r.compraShare * 100);
        var ventaPct = 100 - compraPct;
        var verdict;
        if(r.direction === 'up'){
          verdict = '<div style="color:#60a5fa;font-weight:700;font-size:12px;">🔵 Compra domina (' + compraPct + '%) -- posible presión a que el precio SUBA</div>';
        } else if(r.direction === 'down'){
          verdict = '<div style="color:#fb7185;font-weight:700;font-size:12px;">🔴 Venta domina (' + ventaPct + '%) -- posible presión a que el precio BAJE</div>';
        } else {
          verdict = '<div style="color:#94a3b8;font-weight:700;font-size:12px;">⚖️ Equilibrado (' + ventaPct + '% Venta / ' + compraPct + '% Compra)</div>';
        }
        // Badge de 3 estados (dic 2026, pedido explícito del usuario: "una
        // info que me diga en cada uno la posible... precio sube, se
        // equilibrado, posible que baje") -- muestra SIEMPRE las 3
        // posibilidades, resaltando solo la que aplica ahora, para que se
        // entienda de un vistazo sin tener que leer la frase.
        function badge(active, label, color){
          var isOn = r.direction === active;
          return '<span style="flex:1;text-align:center;padding:5px 4px;border-radius:6px;font-size:10px;font-weight:800;' +
            (isOn ? ('background:' + color + ';color:#061018;') : 'background:rgba(148,163,184,.08);color:#64748b;') +
            '">' + label + '</span>';
        }
        var badgeRow = '<div style="display:flex;gap:4px;margin-bottom:8px;">' +
          badge('down', '📉 BAJA', '#fb7185') +
          badge('balanced', '⚖️ EQUILIBRADO', '#cbd5e1') +
          badge('up', '📈 SUBE', '#60a5fa') +
        '</div>';
        return (
          '<div style="flex:1;min-width:220px;background:rgba(28,29,36,.4);border:1px solid rgba(148,163,184,.15);border-radius:10px;padding:10px 12px;">' +
            '<div style="font-weight:800;font-size:13px;color:#e2e8f0;margin-bottom:6px;">' + r.fiat + '</div>' +
            '<div style="display:flex;height:8px;border-radius:4px;overflow:hidden;margin-bottom:8px;">' +
              '<div style="width:' + ventaPct + '%;background:#34d399;"></div>' +
              '<div style="width:' + compraPct + '%;background:#fb7185;"></div>' +
            '</div>' +
            '<div style="display:flex;justify-content:space-between;font-size:11px;color:#94a3b8;margin-bottom:8px;">' +
              '<span>🟢 Venta: <b style="color:#34d399;">' + botFmtCapital(r.venta.totalCapital) + ' USDT</b> (' + r.venta.count + ')</span>' +
              '<span>🔴 Compra: <b style="color:#fb7185;">' + botFmtCapital(r.compra.totalCapital) + ' USDT</b> (' + r.compra.count + ')</span>' +
            '</div>' +
            badgeRow +
            (r.venta.bestPrice != null ? '<div style="font-size:11px;color:#64748b;margin-bottom:4px;">Mejor Venta: ' + Number(r.venta.bestPrice).toFixed(dec) + ' · Mejor Compra: ' + (r.compra.bestPrice != null ? Number(r.compra.bestPrice).toFixed(dec) : '—') + '</div>' : '') +
            verdict +
          '</div>'
        );
      }).join('');
      resultEl.innerHTML = '<div style="display:flex;gap:10px;flex-wrap:wrap;">' + cardsHtml + '</div>';
    } catch(e) {
      resultEl.innerHTML = '<div style="color:#f87171;font-size:12px;">Error consultando: ' + escHtml(e.message) + '</div>';
    }
  };

  // dic 2026, pedido explícito del usuario: el margen mínimo deseado
  // también se puede elegir con un chip (sin dejar de poder escribirlo a
  // mano) -- clickear uno pone ese valor en el input de margen y lo marca
  // como activo, igual que el resto de los chips de esta herramienta.
  window.botSetMarginPreset = function(realId, value, btn){
    var inp = document.getElementById('adExplore_' + realId + '_MinMargin');
    if(inp){
      inp.value = value;
      localStorage.setItem('botExploreMinMargin', String(value));
    }
    if(btn && btn.parentElement){
      btn.parentElement.querySelectorAll('.bot-margin-chip').forEach(function(c){
        c.style.background = 'rgba(28,29,36,.4)';
        c.style.color = '#cbd5e1';
        c.style.borderColor = 'rgba(148,163,184,.3)';
      });
      btn.style.background = '#2563eb';
      btn.style.color = '#fff';
      btn.style.borderColor = '#2563eb';
    }
  };

  // dic 2026, pedido explícito del usuario: chip para "Diferencia de
  // puntos" (paso 1, solo anuncios Venta en modo Competidor) -- mismo
  // patrón que botSetMarginPreset, pero este valor NO deriva nada por %:
  // es el número directo que se va a escribir en el anuncio real al
  // Aplicar (ver botComputeExploreApply).
  window.botSetPointsDiffPreset = function(realId, value, btn){
    var inp = document.getElementById('adExplore_' + realId + '_PointsDiff');
    if(inp){
      inp.value = value;
      localStorage.setItem('botExplorePointsDiff', String(value));
    }
    if(btn && btn.parentElement){
      btn.parentElement.querySelectorAll('.bot-points-chip').forEach(function(c){
        c.style.background = 'rgba(28,29,36,.4)';
        c.style.color = '#cbd5e1';
        c.style.borderColor = 'rgba(148,163,184,.3)';
      });
      btn.style.background = '#2563eb';
      btn.style.color = '#fff';
      btn.style.borderColor = '#2563eb';
    }
  };

  // dic 2026, pedido explícito del usuario ("esto es muy confuso"): en vez
  // de escribir listas de montos a mano, la operadora clickea "chips" de
  // límite (preset o uno propio) -- togglea una clase visual con estas 2
  // funciones, sin ningún estado JS aparte: el estado "seleccionado" vive en
  // el propio atributo data-selected del botón.
  window.botToggleLimitChip = function(btn){
    var selected = btn.getAttribute('data-selected') === '1';
    selected = !selected;
    btn.setAttribute('data-selected', selected ? '1' : '0');
    btn.style.background = selected ? '#2563eb' : 'rgba(28,29,36,.4)';
    btn.style.color = selected ? '#fff' : '#cbd5e1';
    btn.style.borderColor = selected ? '#2563eb' : 'rgba(148,163,184,.3)';
  };

  window.botAddCustomLimitChip = function(realId){
    var inp = document.getElementById('adExplore_' + realId + '_CustomLimit');
    var val = Number((inp?.value || '').replace(/[^\d]/g, ''));
    if(!val || val <= 0) return;
    var container = document.getElementById('adExploreLimitChips_' + realId);
    if(!container) return;
    var existing = Array.from(container.querySelectorAll('.bot-limit-chip')).find(function(c){ return Number(c.getAttribute('data-amount')) === val; });
    if(existing){
      if(existing.getAttribute('data-selected') !== '1') window.botToggleLimitChip(existing);
    } else {
      var chip = document.createElement('button');
      chip.type = 'button';
      chip.className = 'bot-limit-chip';
      chip.setAttribute('data-amount', String(val));
      chip.setAttribute('data-selected', '1');
      chip.style.cssText = 'padding:6px 12px;border-radius:20px;border:1px solid #2563eb;background:#2563eb;color:#fff;font-size:12px;cursor:pointer;';
      chip.textContent = val.toLocaleString('es-CL');
      chip.onclick = function(){ window.botToggleLimitChip(chip); };
      container.appendChild(chip);
    }
    if(inp) inp.value = '';
  };

  window.botRunMarketExploreAdvanced = async function(realId, isBuy){
    var resultEl = document.getElementById("adExplore_" + realId + "_AdvResult");
    if(!resultEl) return;
    var fiat = getAdFiat(realId);
    var ventaMin = Number((document.getElementById("adExplore_" + realId + "_VentaMin")?.value || "").replace(/[^\d]/g, ""));
    var ventaMax = Number((document.getElementById("adExplore_" + realId + "_VentaMax")?.value || "").replace(/[^\d]/g, ""));
    var chipsContainer = document.getElementById('adExploreLimitChips_' + realId);
    var compraLimitAmounts = chipsContainer
      ? Array.from(chipsContainer.querySelectorAll('.bot-limit-chip[data-selected="1"]')).map(function(c){ return Number(c.getAttribute('data-amount')); }).filter(function(n){ return n > 0; })
      : [];
    compraLimitAmounts = [...new Set(compraLimitAmounts)].slice(0, 6);
    var compraMinCapital = document.getElementById("adExplore_" + realId + "_CompraMinCapitalAdv")?.value || "";
    var ventaMinCapital = document.getElementById("adExplore_" + realId + "_VentaMinCapitalAdv")?.value || "";
    var minMargin = parseFloat(document.getElementById("adExplore_" + realId + "_MinMargin")?.value) || 0;
    // dic 2026, pedido explícito del usuario: se quita el campo editable de
    // "Alertar si diferencia supera (%)" de esta pantalla -- lo que de
    // verdad quiere es una notificación/alarma aparte cuando aparece una
    // brecha real en el mercado (no solo un umbral de color acá). Hasta que
    // se diseñe esa función, el 🎯/color del ranking sigue usando el mismo
    // 0.5% de siempre (ya no editable desde acá).
    var alertAt = parseFloat(localStorage.getItem('botExploreAlertAt') || '0.5');
    var targetUsdt = parseFloat(document.getElementById("adExplore_" + realId + "_TargetUsdt")?.value) || 0;

    if(!ventaMin || !ventaMax || ventaMin > ventaMax){
      resultEl.innerHTML = '<div style="margin-top:10px;color:#f87171;font-size:12px;">Completá el paso 3: un mínimo y un máximo válidos (el mínimo no puede ser mayor que el máximo).</div>';
      return;
    }
    if(compraLimitAmounts.length === 0){
      resultEl.innerHTML = '<div style="margin-top:10px;color:#f87171;font-size:12px;">Elegí al menos un límite de Compra en el paso 4 (un botón o uno propio).</div>';
      return;
    }

    // Paso 2 (cantidad de USDT a vender, pedido explícito del usuario: "ese
    // campo es para colocar la cantidad de usdt que quiero vender para que
    // el bot en base a eso busque la estrategia") + precio de referencia
    // del anuncio -> el monto REAL que este anuncio va a competir
    // (botCompeteTransAmount), recortado para que nunca quede afuera del
    // mínimo/máximo del paso 3. La búsqueda de Venta en sí NO usa este
    // monto -- busca directo en el mínimo y en el máximo (pedido explícito
    // del usuario: "si ella ya escribe el mínimo y el máximo... va a
    // buscar en los límites de venta"). Si queda vacío, el default es el
    // MÍNIMO del paso 3 (no el máximo), para que un paso 2 vacío no
    // compita de entrada al límite más alto sin que la operadora lo haya
    // pedido.
    // dic 2026, pedido explícito del usuario: antes, si el USDT convertido a
    // fiat se pasaba del máximo del paso 3, se recortaba HACIA el máximo
    // (ej. terminaba siempre compitiendo a 1.050.000 por accidente). Ahora,
    // si el valor convertido queda FUERA del rango [mínimo, máximo] del
    // paso 3 (para cualquier lado), el Monto cae directo al MÍNIMO -- nunca
    // al máximo -- para que un cálculo que se pasó de rango no termine
    // compitiendo más caro de lo que la operadora pidió.
    var ventaTargetAmount = ventaMin;
    if(targetUsdt > 0){
      var refPrice = isBuy ? botGetBuyRefPriceSync(realId) : botGetSellRefPriceSync(realId);
      if(refPrice > 0){
        var rawTargetAmount = Math.round(targetUsdt * refPrice);
        ventaTargetAmount = (rawTargetAmount >= ventaMin && rawTargetAmount <= ventaMax) ? rawTargetAmount : ventaMin;
      }
    }

    resultEl.innerHTML = '<div style="margin-top:10px;color:#94a3b8;font-size:12px;">Buscando estrategias...</div>';
    var label = window.botActiveLabel || "ONZE";
    try {
      var ventaAmountsCsv = (ventaMin === ventaMax) ? String(ventaMin) : (ventaMin + ',' + ventaMax);
      var compraAmountsCsv = compraLimitAmounts.join(',');
      var url = '/api/p2p/bot/market-explore?id=' + encodeURIComponent(realId) + '&label=' + encodeURIComponent(label)
        + '&ventaAmounts=' + encodeURIComponent(ventaAmountsCsv) + '&compraAmounts=' + encodeURIComponent(compraAmountsCsv)
        + (ventaMinCapital ? '&ventaMinCapital=' + ventaMinCapital : '') + (compraMinCapital ? '&compraMinCapital=' + compraMinCapital : '');
      var res = await fetch(url, { credentials: 'include' });
      var data = await res.json();
      if(!data.ok){ resultEl.innerHTML = '<div style="margin-top:10px;color:#f87171;font-size:12px;">Error: ' + escHtml(data.error || "desconocido") + '</div>'; return; }

      var dec = (typeof priceDecimalsFor === 'function') ? priceDecimalsFor(fiat) : 2;
      var ventaMinResult = (data.ventaResults || []).find(function(x){ return x.amount === ventaMin; });
      var ventaMaxResult = (data.ventaResults || []).find(function(x){ return x.amount === ventaMax; });
      // Una tarjeta por límite de Compra elegido (paso 4) -- pedido
      // explícito del usuario: "necesito saber también el capital que
      // tienen los competidores... y una vez esté listo aplico la
      // estrategia".
      var compraLimitsState = compraLimitAmounts.map(function(amt){
        var cr = (data.compraResults || []).find(function(x){ return x.amount === amt; });
        return { amount: amt, candidates: (cr && cr.candidates) || [], chosenIdx: 0 };
      });
      window.__marketExploreAdv = window.__marketExploreAdv || {};
      window.__marketExploreAdv[realId] = {
        fiat: fiat, dec: dec, minMargin: minMargin, alertAt: alertAt, isBuy: isBuy,
        ventaMin: ventaMin, ventaMax: ventaMax, ventaTargetAmount: ventaTargetAmount,
        ventaMinCandidates: (ventaMinResult && ventaMinResult.candidates) || [],
        ventaMaxCandidates: (ventaMaxResult && ventaMaxResult.candidates) || [],
        chosenVenta: { boundary: 'min', idx: 0 },
        ventaViewBoundary: 'min',
        compraLimits: compraLimitsState,
        activeCompraLimitIdx: 0,
      };
      window.botRenderExploreAdvResults(realId);
    } catch(e) {
      resultEl.innerHTML = '<div style="margin-top:10px;color:#f87171;font-size:12px;">Error consultando: ' + escHtml(e.message) + '</div>';
    }
  };

  // Cambia CUÁL competidor se usa (de los top 10 ya traídos) para calcular
  // el margen y para "Aplicar" -- no vuelve a consultar Binance, solo
  // recalcula sobre los datos que ya están en memoria. "venta" cambia la
  // referencia COMPARTIDA (afecta el margen de todas las tarjetas de
  // Compra); "compra" cambia solo la tarjeta de ese límite puntual.
  window.botChooseExploreCandidate = function(realId, boundaryOrLimIdx, side, idx){
    var state = window.__marketExploreAdv && window.__marketExploreAdv[realId];
    if(!state) return;
    if(side === 'venta'){
      state.chosenVenta = { boundary: boundaryOrLimIdx, idx: idx };
    } else {
      var lim = state.compraLimits[boundaryOrLimIdx];
      if(!lim) return;
      lim.chosenIdx = idx;
    }
    window.botRenderExploreAdvResults(realId);
  };

  // Cambia SOLO qué lista se está mirando (al mínimo/al máximo de Venta, o
  // cuál límite de Compra), sin tocar qué competidor está elegido para el
  // cálculo de margen -- así se puede recorrer el top 10 de varios límites
  // sin perder la estrategia ya elegida.
  window.botSetExploreViewTab = function(realId, group, value){
    var state = window.__marketExploreAdv && window.__marketExploreAdv[realId];
    if(!state) return;
    if(group === 'venta') state.ventaViewBoundary = value; else state.activeCompraLimitIdx = value;
    window.botRenderExploreAdvResults(realId);
  };

  // Números compactos (3.8K, 1.2M) para que la fila entre en el ancho
  // angosto del panel -- pedido explícito: "reduce los espacios para que
  // entre y se vea bien".
  function botFmtShort(n){
    n = Number(n) || 0;
    if(n >= 1000000) return (Math.round(n / 100000) / 10) + 'M';
    if(n >= 1000) return Math.round(n / 1000) + 'K';
    return String(Math.round(n));
  }

  window.botRenderExploreAdvResults = function(realId){
    var state = window.__marketExploreAdv && window.__marketExploreAdv[realId];
    var resultEl = document.getElementById("adExplore_" + realId + "_AdvResult");
    if(!state || !resultEl) return;
    var fiat = state.fiat, dec = state.dec, minMargin = state.minMargin, alertAt = state.alertAt, isBuy = state.isBuy;

    var ventaCandidatesByBoundary = { min: state.ventaMinCandidates, max: state.ventaMaxCandidates };
    var chosenVentaCandidate = (ventaCandidatesByBoundary[state.chosenVenta.boundary] || [])[state.chosenVenta.idx] || null;
    var activeCompraLim = state.compraLimits[state.activeCompraLimitIdx] || state.compraLimits[0];
    // El margen de cada fila se muestra contra el límite de Compra que se
    // está mirando ahora mismo (las pestañas de arriba) -- así, al cambiar
    // de pestaña, el margen de ambos lados se recalcula solo.
    var referenceCompra = activeCompraLim ? (activeCompraLim.candidates[activeCompraLim.chosenIdx] || null) : null;

    function marginVsCompra(ventaPrice, compraPrice){
      if(ventaPrice == null || compraPrice == null) return null;
      return (Number(ventaPrice) - Number(compraPrice)) / Number(compraPrice) * 100;
    }

    var bestDiff = null;
    state.compraLimits.forEach(function(lim){
      var cc = lim.candidates[lim.chosenIdx] || null;
      if(!cc || !chosenVentaCandidate) return;
      var diffPct = marginVsCompra(chosenVentaCandidate.price, cc.price);
      if(bestDiff == null || diffPct > bestDiff.diffPct) bestDiff = { diffPct: diffPct, amount: lim.amount, vc: chosenVentaCandidate, cc: cc };
    });

    var recoHtml;
    if(bestDiff && bestDiff.diffPct >= minMargin){
      recoHtml = '<div style="margin-bottom:8px;padding:8px 10px;border-radius:10px;background:rgba(52,211,153,.1);border:1px solid rgba(52,211,153,.25);color:#34d399;font-size:12px;font-weight:600;">' +
        '✅ Mejor opción: vendés a ' + Number(bestDiff.vc.price).toFixed(dec) + ' (' + escHtml(bestDiff.vc.nickName || '') + ') y comprás de vuelta hasta ' + Number(bestDiff.amount).toLocaleString('es-CL') + ' ' + fiat + ' a ' + Number(bestDiff.cc.price).toFixed(dec) + ' (' + escHtml(bestDiff.cc.nickName || '') + ') -- margen ' + bestDiff.diffPct.toFixed(3) + '%, cumple tu mínimo de ' + minMargin + '%.' +
      '</div>';
    } else if(bestDiff){
      recoHtml = '<div style="margin-bottom:8px;padding:8px 10px;border-radius:10px;background:rgba(248,113,113,.1);border:1px solid rgba(248,113,113,.25);color:#f87171;font-size:12px;font-weight:600;">' +
        '⚠️ La mejor opción encontrada da ' + bestDiff.diffPct.toFixed(3) + '%, por debajo de tu mínimo de ' + minMargin + '%.' +
      '</div>';
    } else {
      recoHtml = '<div style="margin-bottom:8px;color:#64748b;font-size:12px;">Sin competidores elegibles todavía -- elegí uno de Venta y uno de Compra abajo.</div>';
    }

    // Lista compacta (no tabla ancha): precio + margen en una línea, capital
    // y rango abreviados en una segunda línea chica -- entra en el ancho
    // angosto del panel sin recortarse.
    function candidatesList(candidates, side, tabValue, chosenIdx, marginRefPrice, marginDirection){
      if(!candidates || candidates.length === 0) return '<div style="color:#64748b;font-size:12px;padding:6px 0;">Sin competidores elegibles a este límite.</div>';
      var tabArg = typeof tabValue === 'string' ? ("'" + tabValue + "'") : tabValue;
      var rows = candidates.map(function(c, i){
        var rango = (c.minAmount > 0 || c.maxAmount > 0) ? (botFmtShort(c.minAmount) + '–' + botFmtShort(c.maxAmount)) : '—';
        var isChosen = i === chosenIdx;
        var diffPct = marginRefPrice != null ? (marginDirection === 'venta' ? marginVsCompra(c.price, marginRefPrice) : marginVsCompra(marginRefPrice, c.price)) : null;
        var marginHtml = diffPct != null
          ? ('<b style="color:' + (diffPct >= alertAt ? '#34d399' : (diffPct >= minMargin ? '#60a5fa' : '#f87171')) + ';font-size:12px;">' + diffPct.toFixed(3) + '%</b>')
          : '<span style="color:#64748b;font-size:11px;">—</span>';
        var actionHtml = isChosen
          ? '<span style="color:#60a5fa;font-size:10px;font-weight:700;">✓</span>'
          : '<button type="button" class="btn small ghost" style="font-size:10px;padding:2px 6px;" onclick="window.botChooseExploreCandidate(\'' + realId + '\', ' + tabArg + ', \'' + side + '\', ' + i + ')">Elegir</button>';
        return (
          '<div style="display:flex;justify-content:space-between;align-items:center;gap:6px;padding:5px 6px;border-radius:6px;' + (isChosen ? 'background:rgba(96,165,250,.12);' : '') + '">' +
            '<div style="min-width:0;flex:1;">' +
              '<div style="font-weight:700;font-size:12px;color:#f8fafc;">' + Number(c.price).toFixed(dec) + '</div>' +
              '<div style="font-size:10px;color:#64748b;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;">' + escHtml(c.nickName || '') + ' · ' + botFmtShort(c.capital) + ' · ' + rango + '</div>' +
            '</div>' +
            '<div style="text-align:right;flex-shrink:0;display:flex;flex-direction:column;align-items:flex-end;gap:2px;">' + marginHtml + actionHtml + '</div>' +
          '</div>'
        );
      }).join('');
      return '<div style="max-height:360px;overflow-y:auto;display:flex;flex-direction:column;gap:2px;">' + rows + '</div>';
    }

    function tabBtn(group, value, label, active){
      return '<button type="button" onclick="window.botSetExploreViewTab(\'' + realId + '\', \'' + group + '\', ' + (typeof value === 'string' ? ("'" + value + "'") : value) + ')" style="padding:3px 8px;border-radius:12px;border:1px solid ' + (active ? '#2563eb' : 'rgba(148,163,184,.3)') + ';background:' + (active ? '#2563eb' : 'rgba(28,29,36,.4)') + ';color:' + (active ? '#fff' : '#cbd5e1') + ';font-size:10px;cursor:pointer;">' + label + '</button>';
    }

    var ventaTabsHtml = '<div style="display:flex;gap:4px;margin-bottom:6px;">' +
      tabBtn('venta', 'min', 'Mínimo (' + botFmtShort(state.ventaMin) + ')', state.ventaViewBoundary === 'min') +
      tabBtn('venta', 'max', 'Máximo (' + botFmtShort(state.ventaMax) + ')', state.ventaViewBoundary === 'max') +
    '</div>';
    var ventaCandidatesShown = state.ventaViewBoundary === 'min' ? state.ventaMinCandidates : state.ventaMaxCandidates;
    var ventaChosenIdxShown = state.chosenVenta.boundary === state.ventaViewBoundary ? state.chosenVenta.idx : -1;
    var ventaColHtml =
      '<div style="flex:1;min-width:240px;">' +
        ventaTabsHtml +
        '<div style="color:#34d399;font-size:11px;font-weight:700;margin-bottom:4px;">🟢 Venta</div>' +
        candidatesList(ventaCandidatesShown, 'venta', state.ventaViewBoundary, ventaChosenIdxShown, referenceCompra ? referenceCompra.price : null, 'venta') +
      '</div>';

    var compraTabsHtml = '<div style="display:flex;gap:4px;margin-bottom:6px;flex-wrap:wrap;">' +
      state.compraLimits.map(function(lim, i){ return tabBtn('compra', i, botFmtShort(lim.amount), i === state.activeCompraLimitIdx); }).join('') +
    '</div>';
    var cc = activeCompraLim ? (activeCompraLim.candidates[activeCompraLim.chosenIdx] || null) : null;
    var activeDiffPct = marginVsCompra(chosenVentaCandidate ? chosenVentaCandidate.price : null, cc ? cc.price : null);
    var marginLine;
    if(activeDiffPct != null){
      var color = activeDiffPct >= alertAt ? '#34d399' : (activeDiffPct >= minMargin ? '#60a5fa' : '#f87171');
      var badge = activeDiffPct >= alertAt ? ' 🎯' : '';
      marginLine = '<div style="color:' + color + ';font-weight:700;font-size:12px;margin-bottom:4px;">En este límite, el margen es ' + activeDiffPct.toFixed(3) + '%' + badge + '</div>';
    } else {
      marginLine = '<div style="color:#64748b;font-size:11px;margin-bottom:4px;">Elegí un competidor de Venta y uno de Compra para ver el margen.</div>';
    }
    var applyBtn = (chosenVentaCandidate && cc && activeCompraLim)
      ? '<button type="button" class="btn small" style="margin-top:6px;font-size:11px;" onclick="window.botPreviewApplyMarketExploreRow(\'' + realId + '\', ' + isBuy + ', ' + state.ventaTargetAmount + ', ' + chosenVentaCandidate.price + ', ' + activeCompraLim.amount + ', ' + cc.price + ', ' + minMargin + ', \'' + fiat + '\', \'adExplore_' + realId + '_AdvApplyPreview\', ' + state.ventaMin + ', ' + state.ventaMax + ')">✅ Aplicar esta estrategia</button>'
      : '';
    var compraColHtml =
      '<div style="flex:1;min-width:240px;">' +
        compraTabsHtml +
        '<div style="color:#f87171;font-size:11px;font-weight:700;margin-bottom:4px;">🔴 Compra</div>' +
        (activeCompraLim ? candidatesList(activeCompraLim.candidates, 'compra', state.activeCompraLimitIdx, activeCompraLim.chosenIdx, chosenVentaCandidate ? chosenVentaCandidate.price : null, 'compra') : '') +
        marginLine +
        applyBtn +
        '<div id="adExplore_' + realId + '_AdvApplyPreview" style="margin-top:6px;"></div>' +
      '</div>';

    resultEl.innerHTML = recoHtml + '<div style="display:flex;gap:10px;flex-wrap:wrap;">' + ventaColHtml + compraColHtml + '</div>';
  };

  // dic 2026, pedido explícito del usuario: "Aplicar" debe guardar Monto +
  // Capital mínimo del lado correspondiente Y ajustar el margen para que el
  // bot efectivamente trabaje con la oportunidad detectada -- nunca lo hace
  // a ciegas: primero muestra ANTES/DESPUÉS y pide un segundo click para
  // confirmar (regla de la casa: no tocar parámetros de precio sin que el
  // usuario vea y confirme el cambio).
  //
  // Refactor (dic 2026, modo Avanzado): el cálculo de "a qué margen hay que
  // ajustar" no depende de CÓMO se consiguieron ventaPrice/compraPrice (del
  // query simple de 1 monto, o de una fila elegida del ranking Avanzado) --
  // se separó en este helper puro para que ambos modos compartan EXACTO el
  // mismo cálculo, sin duplicar la fórmula.
  function botComputeExploreApply(realId, isBuy, ventaPrice, compraPrice, minMargin, fiat, pointsDiffInput){
    var dec = (typeof priceDecimalsFor === 'function') ? priceDecimalsFor(fiat) : 2;
    var commPct = parseFloat(document.getElementById("adCfg_" + realId + "_CommissionPct")?.value) || 0;
    var newMarginLabel, newMarginField, newMarginValue = null, oldMarginValue, priceBase, note, newAnchorValue = null, oldAnchorValue = null, isPoints = false;
    if(isBuy){
      priceBase = botGetBuyRefPriceSync(realId);
      oldMarginValue = parseFloat(document.getElementById("adCfg_" + realId + "_PriceFloorPct")?.value) || 0;
      newMarginField = 'PriceFloorPct';
      newMarginLabel = 'Margen de seguridad (%)';
      if(priceBase > 0 && ventaPrice != null){
        var desiredCeiling = Number(ventaPrice) * (1 - minMargin / 100);
        newMarginValue = (1 - desiredCeiling / (priceBase * (1 - commPct / 100))) * 100;
        newMarginValue = Math.max(0, Math.min(50, newMarginValue));
        note = 'Con esto, el techo máximo queda listo para pagar hasta cerca de ' + Number(compraPrice).toFixed(dec) + ' ' + fiat + ', reservando al menos ' + minMargin + '% de margen contra lo que recibirías vendiendo (' + Number(ventaPrice).toFixed(dec) + ' ' + fiat + ').';
      } else {
        note = 'No se pudo calcular el margen (falta precio de referencia o resultado de Venta) -- solo se va a actualizar Monto y Capital mínimo.';
      }
    } else {
      var priceSource = document.getElementById("adCfg_" + realId + "_PriceSource")?.value || 'manual';
      oldMarginValue = parseFloat(document.getElementById("adCfg_" + realId + "_SafeMarginPct")?.value) || 0;
      newMarginField = 'SafeMarginPct';
      if(priceSource === 'competitor'){
        // dic 2026, pedido explícito del usuario: en modo "Precio fuente:
        // Competidor" (engine.ts) este mismo campo NO es un % de margen
        // sobre costo -- es "Diferencia de puntos", una resta de PUNTOS
        // fijos sobre "Precio inicial" (el ancla). El "SOLO SUBE" de
        // engine.ts es la regla del ciclo AUTOMÁTICO del bot (nunca se le
        // hace bajar sola, sin que la operadora intervenga) -- pero ACÁ,
        // cuando la operadora elige a mano un competidor y aprieta
        // "Aplicar esta estrategia", eso es una decisión manual explícita:
        // el Precio inicial pasa a valer EXACTAMENTE 0,001 por debajo de
        // ese competidor elegido, suba o baje respecto al que tenía antes
        // -- confirmado explícitamente por el usuario con un ejemplo real
        // (1100,969 → 1089,499, una baja). La Diferencia de puntos se
        // recalcula siempre contra ese ancla nuevo para reservar el margen
        // pedido sobre el precio de Compra elegido.
        newMarginLabel = 'Diferencia de puntos';
        isPoints = true;
        oldAnchorValue = parseFloat(document.getElementById("adCfg_" + realId + "_PriceFloorPct")?.value) || 0;
        // dic 2026, pedido explícito del usuario: la "Diferencia de puntos"
        // de este anuncio YA NO se calcula a partir del % de margen -- el %
        // (paso 1, minMargin) solo sirve para buscar/ordenar competidores en
        // el ranking. El valor que de verdad se guarda es el que la
        // operadora eligió directo en el chip "Diferencia de puntos" (paso
        // 1), tal cual -- Precio inicial − esta diferencia = precio mínimo
        // actual (el piso real hasta donde puede bajar).
        var pd = Number(pointsDiffInput);
        if(ventaPrice != null && pd > 0){
          var undercut = 1 / Math.pow(10, dec);
          newAnchorValue = Number(ventaPrice) - undercut;
          newMarginValue = pd;
          var resultingFloor = newAnchorValue - pd;
          var achievedPct = (compraPrice != null && Number(compraPrice) > 0) ? ((resultingFloor - Number(compraPrice)) / Number(compraPrice) * 100) : null;
          var anchorMoveWord = newAnchorValue > oldAnchorValue ? 'sube' : (newAnchorValue < oldAnchorValue ? 'baja' : 'se mantiene');
          note = 'Con esto, el "Precio inicial" ' + anchorMoveWord + ' a ' + newAnchorValue.toFixed(dec) + ' ' + fiat + (newAnchorValue !== oldAnchorValue ? ' (antes ' + oldAnchorValue.toFixed(dec) + ')' : '') + ' -- ' + undercut.toFixed(dec) + ' por debajo del competidor elegido (' + Number(ventaPrice).toFixed(dec) + ' ' + fiat + ') para activarse y empezar a competir con él -- y la "Diferencia de puntos" queda en ' + pd.toFixed(dec) + ' (el valor que elegiste), dejando el precio mínimo actual en ' + resultingFloor.toFixed(dec) + ' ' + fiat + '.' + (achievedPct != null ? (' Eso da un margen de ' + achievedPct.toFixed(3) + '% sobre lo que pagarías comprando (' + Number(compraPrice).toFixed(dec) + ' ' + fiat + ')' + (achievedPct < minMargin ? ', por DEBAJO del ' + minMargin + '% mínimo que pediste en el paso 1 -- igual se va a aplicar porque elegiste la Diferencia de puntos directamente; si no querés esto, elegí un valor de puntos más grande o un competidor de Compra más barato.' : ', cumple el ' + minMargin + '% mínimo que pediste.') ) : '');
        } else if(ventaPrice == null) {
          note = 'No se pudo calcular (falta resultado de Venta) -- solo se va a actualizar Monto y Capital mínimo.';
        } else {
          note = 'Elegí una "Diferencia de puntos" válida (mayor a 0) en el paso 1 para poder aplicar el Precio inicial y el piso.';
        }
      } else {
        newMarginLabel = 'Margen seguridad (%)';
        priceBase = botGetSellRefPriceSync(realId);
        if(priceBase > 0 && compraPrice != null){
          var desiredFloor = Number(compraPrice) * (1 + minMargin / 100);
          newMarginValue = (desiredFloor / priceBase - 1) * 100 - commPct;
          newMarginValue = Math.max(0, Math.min(50, newMarginValue));
          note = 'Con esto, el piso de venta queda listo para competir hasta cerca de ' + Number(ventaPrice).toFixed(dec) + ' ' + fiat + ', reservando al menos ' + minMargin + '% de margen sobre lo que pagarías comprando (' + Number(compraPrice).toFixed(dec) + ' ' + fiat + ').';
        } else {
          note = 'No se pudo calcular el margen (falta precio de referencia o resultado de Compra) -- solo se va a actualizar Monto y Capital mínimo.';
        }
      }
    }
    return { newMarginField: newMarginField, newMarginLabel: newMarginLabel, newMarginValue: newMarginValue, oldMarginValue: oldMarginValue, newAnchorValue: newAnchorValue, oldAnchorValue: oldAnchorValue, isPoints: isPoints, note: note, dec: dec };
  }

  function botRenderExploreApplyPreview(previewEl, realId, isBuy, newAmount, newMinCapital, fiat, computed, ventaMin, ventaMax){
    var marginSuffix = computed.isPoints ? (' ' + fiat) : '%';
    var marginDec = computed.isPoints ? computed.dec : 3;
    var marginRow = computed.newMarginValue != null
      ? ('<div>' + computed.newMarginLabel + ': <b>' + computed.oldMarginValue.toFixed(marginDec) + marginSuffix + '</b> → <b style="color:#34d399;">' + computed.newMarginValue.toFixed(marginDec) + marginSuffix + '</b></div>')
      : '';
    var anchorRow = computed.newAnchorValue != null
      ? ('<div>Precio inicial: <b>' + computed.oldAnchorValue.toFixed(computed.dec) + ' ' + fiat + '</b> → <b style="color:#34d399;">' + computed.newAnchorValue.toFixed(computed.dec) + ' ' + fiat + '</b></div>')
      : '';
    var limitRow = (ventaMin || ventaMax)
      ? ('<div>Límite del anuncio: <b>' + (ventaMin ? Number(ventaMin).toLocaleString('es-CL') : '—') + ' – ' + (ventaMax ? Number(ventaMax).toLocaleString('es-CL') : '—') + ' ' + fiat + '</b></div>')
      : '';
    previewEl.innerHTML =
      '<div class="bot-explore-apply-preview">' +
        '<div><b>Vas a aplicar:</b></div>' +
        '<div>Monto: <b>' + (newAmount ? Number(newAmount).toLocaleString('es-CL') : 'Todos los montos') + ' ' + fiat + '</b></div>' +
        '<div>Capital mínimo: <b>' + (newMinCapital || 'Sin filtro') + ' USDT</b></div>' +
        limitRow +
        anchorRow +
        marginRow +
        '<div style="margin-top:6px;color:#94a3b8;">' + computed.note + '</div>' +
        '<div style="margin-top:8px;display:flex;gap:8px;">' +
          '<button type="button" class="btn small" onclick="window.botConfirmApplyMarketExplore(\'' + realId + '\', ' + isBuy + ', \'' + newAmount + '\', \'' + newMinCapital + '\', ' + (computed.newMarginValue != null ? computed.newMarginValue : 'null') + ', \'' + computed.newMarginField + '\', \'' + previewEl.id + '\', \'' + (ventaMin || '') + '\', \'' + (ventaMax || '') + '\', ' + (computed.newAnchorValue != null ? computed.newAnchorValue : 'null') + ')">Confirmar</button>' +
          '<button type="button" class="btn small ghost" onclick="document.getElementById(\'' + previewEl.id + '\').innerHTML=\'\'">Cancelar</button>' +
        '</div>' +
      '</div>';
  }

  window.botPreviewApplyMarketExploreRow = function(realId, isBuy, ventaAmount, ventaPrice, compraAmount, compraPrice, minMargin, fiat, previewElId, ventaMin, ventaMax){
    var previewEl = document.getElementById(previewElId || ("adExplore_" + realId + "_AdvApplyPreview"));
    if(!previewEl) return;
    var newAmount = String(isBuy ? compraAmount : ventaAmount);
    var minCapitalInpId = isBuy ? ("adExplore_" + realId + "_CompraMinCapitalAdv") : ("adExplore_" + realId + "_VentaMinCapitalAdv");
    var newMinCapital = document.getElementById(minCapitalInpId)?.value || "";
    var pointsDiffInput = parseFloat(document.getElementById("adExplore_" + realId + "_PointsDiff")?.value) || 0;
    var computed = botComputeExploreApply(realId, isBuy, ventaPrice, compraPrice, minMargin, fiat, pointsDiffInput);
    botRenderExploreApplyPreview(previewEl, realId, isBuy, newAmount, newMinCapital, fiat, computed, ventaMin, ventaMax);
    // Guarda la estrategia elegida (precio de venta + precio de compra de
    // referencia, y los MONTOS usados para encontrarlos) para que, una vez
    // confirmada, el monitor en vivo sepa contra qué piso seguir calculando
    // el margen, y para poder volver a pedirle a Binance el Top 5 de cada
    // lado con esos mismos montos (ver botFetchLiveMonitorTop5 más abajo) --
    // ver botRenderExploreLiveMonitor más abajo.
    if(window.__marketExploreAdv && window.__marketExploreAdv[realId]){
      window.__marketExploreAdv[realId].lastApplied = { ventaPrice: ventaPrice, compraPrice: compraPrice, fiat: fiat, isBuy: isBuy, ventaAmount: ventaAmount, compraAmount: compraAmount };
    }
  };

  window.botConfirmApplyMarketExplore = function(realId, isBuy, newAmount, newMinCapital, newMarginValue, newMarginField, previewElId, ventaMin, ventaMax, newAnchorValue){
    botSaveAdCfgField(realId, 'botCompeteTransAmount', newAmount || '');
    var amountInp = document.getElementById("adCfg_" + realId + "_CompeteTransAmount");
    if(amountInp) amountInp.value = newAmount ? Number(newAmount).toLocaleString('es-CL') : '';

    botSaveAdCfgField(realId, 'botMinCompetitorCapital', newMinCapital || '');
    var capInp = document.getElementById("adCfg_" + realId + "_MinCompetitorCapital");
    if(capInp) capInp.value = newMinCapital || '';

    // dic 2026, pedido explícito del usuario: para que una operadora no
    // tenga que ir a cambiar el límite del anuncio a mano después de elegir
    // una estrategia, Aplicar también deja el anuncio configurado en el
    // nivel elegido -- no solo el filtro de búsqueda de competidores. Antes
    // solo se tocaba el máximo (para no pisar un mínimo puesto a mano por
    // otra razón), pero ahora el modo Avanzado le pide a la operadora el
    // mínimo Y el máximo como parte del mismo paso de búsqueda (paso 3), así
    // que Aplicar deja guardados AMBOS -- confirmado explícitamente con el
    // usuario. Solo existe este campo para anuncios VES (feature scopeada a
    // VES en una sesión anterior); para CLP no hay nada que tocar.
    if(getAdFiat(realId) === 'VES'){
      if(ventaMin){
        var minInp = document.getElementById("adCfg_" + realId + "_MinAmount");
        if(minInp){ minInp.value = Number(ventaMin).toLocaleString('es-CL'); botSaveAdCfgField(realId, 'minAmount', ventaMin); }
      }
      if(ventaMax){
        var maxInp = document.getElementById("adCfg_" + realId + "_MaxAmount");
        if(maxInp){ maxInp.value = Number(ventaMax).toLocaleString('es-CL'); botSaveAdCfgField(realId, 'maxAmount', ventaMax); }
      }
    }

    // "Precio fuente: Competidor" (dic 2026, pedido explícito del usuario):
    // acá "SafeMarginPct" no es un %, es "Diferencia de puntos" -- se guarda
    // con los decimales normales del precio (no 3 fijos) y, antes, se sube
    // el "Precio inicial" (el ancla, que SOLO SUBE -- ver engine.ts) si el
    // precio de Venta elegido superó al que ya había guardado.
    var isCompetitorMode = !isBuy && document.getElementById("adCfg_" + realId + "_PriceSource")?.value === 'competitor';
    if(isCompetitorMode && newAnchorValue != null){
      var anchorInp = document.getElementById("adCfg_" + realId + "_PriceFloorPct");
      if(anchorInp){
        anchorInp.value = Number(newAnchorValue).toFixed(priceDecimalsFor(getAdFiat(realId)));
        botSaveAdCfgField(realId, 'botPriceFloorPct', anchorInp.value);
      }
    }
    if(newMarginValue != null){
      var marginField = 'bot' + newMarginField;
      var marginInp = document.getElementById("adCfg_" + realId + "_" + newMarginField);
      if(marginInp){
        marginInp.value = Number(newMarginValue).toFixed(isCompetitorMode ? priceDecimalsFor(getAdFiat(realId)) : 3);
        botSaveAdCfgField(realId, marginField, marginInp.value);
      }
    }
    if(isBuy){
      window.botUpdateBuyCeilingFromCapacity(realId);
    } else {
      if(typeof botAdUpdateSafeMarginHint === 'function') botAdUpdateSafeMarginHint(realId);
      if(typeof botAdUpdateRealCost === 'function') botAdUpdateRealCost(realId);
    }
    var previewEl = document.getElementById(previewElId || ("adExplore_" + realId + "_ApplyPreview"));
    if(previewEl){
      // dic 2026, pedido explícito del usuario: después de aplicar la
      // estrategia, preguntar si hay que prender el anuncio para que
      // arranque a competir con ella -- reusa el mismo mecanismo ya
      // existente de "prender/apagar anuncio" (window.toggleAdOnline,
      // botón independiente del switch "Bot", solo para Binance).
      var pillEl2 = document.querySelector('.bot-ad-pill[data-ad-real-id="' + realId + '"]');
      var realAdId = pillEl2 ? pillEl2.getAttribute('data-ad-adid') : '';
      var exch = botSelectedExchange || 'binance';
      if(realAdId && exch === 'binance'){
        previewEl.innerHTML = '<div style="margin-top:8px;color:#34d399;font-weight:700;font-size:12px;">✅ Aplicado.</div>' +
          '<div style="margin-top:8px;font-size:12px;color:#cbd5e1;">¿Activar el anuncio para que empiece a competir con esta estrategia?</div>' +
          '<div style="margin-top:6px;display:flex;gap:8px;">' +
          '<button type="button" class="btn small" style="background:#16a34a;border-color:#16a34a;" onclick="window.botApplyExploreActivateAd(\'' + exch + '\',\'' + realAdId + '\',true,\'' + previewEl.id + '\',\'' + realId + '\')">Sí, activar</button>' +
          '<button type="button" class="btn small" style="background:#475569;border-color:#475569;" onclick="window.botApplyExploreActivateAd(\'' + exch + '\',\'' + realAdId + '\',false,\'' + previewEl.id + '\',\'' + realId + '\')">No, dejarlo apagado</button>' +
          '</div>';
      } else {
        previewEl.innerHTML = '<div style="margin-top:8px;color:#34d399;font-weight:700;font-size:12px;">✅ Aplicado.</div>';
      }
    }
    // dic 2026, pedido explícito del usuario: el monitor "En vivo" debe
    // quedar visible SIEMPRE desde que se aplica una estrategia (no solo
    // mientras el resultado del Explorador siga en pantalla) -- se guarda
    // en localStorage (sobrevive a prender/apagar el anuncio, a recargar la
    // tarjeta, y a recargar la página entera) en vez de en memoria. Se
    // apaga únicamente al tocar "Buscar otra estrategia" (ver
    // botStopExploreLiveMonitor más abajo).
    var appliedState = window.__marketExploreAdv && window.__marketExploreAdv[realId] && window.__marketExploreAdv[realId].lastApplied;
    if(appliedState && appliedState.compraPrice != null){
      botLiveMonitorSetApplied(realId, appliedState);
    }
    if(typeof window.botRenderExploreLiveMonitor === 'function') window.botRenderExploreLiveMonitor(realId);
    // Refresco inmediato (no esperar el próximo tick de ~12s) para que el
    // monitor se vea con datos frescos apenas se aplica -- pedido implícito
    // del usuario ("de esta manera ella puede ir viendo cómo va su margen").
    if(typeof window.botRefreshAdPrices === 'function') window.botRefreshAdPrices();
  };

  window.botApplyExploreActivateAd = async function(exchange, adId, online, previewElId, realId){
    var el = document.getElementById(previewElId);
    if(el) el.innerHTML = '<div style="margin-top:8px;color:#94a3b8;font-size:12px;">Aplicando...</div>';
    try{
      await window.toggleAdOnline(exchange, adId, online);
    }catch(e){}
    if(el) el.innerHTML = '<div style="margin-top:8px;color:#34d399;font-weight:700;font-size:12px;">✅ Aplicado -- ' + (online ? 'anuncio encendido.' : 'anuncio queda apagado.') + '</div>';
    if(realId && typeof window.botRenderExploreLiveMonitor === 'function') window.botRenderExploreLiveMonitor(realId);
  };

  function botLiveMonitorStorageKey(realId){ return 'P2P_LIVE_MONITOR_' + realId; }

  // dic 2026: devuelve SIEMPRE un objeto (nunca null) -- el cuadro "En vivo"
  // de Venta ahora se muestra desde el principio, antes de elegir nada, así
  // que "nada guardado todavía" se representa como selección vacía ({}), no
  // como ausencia de estado.
  function botLiveMonitorGetApplied(realId){
    try {
      var raw = localStorage.getItem(botLiveMonitorStorageKey(realId));
      return raw ? JSON.parse(raw) : {};
    } catch(e) { return {}; }
  }

  function botLiveMonitorSetApplied(realId, data){
    try { localStorage.setItem(botLiveMonitorStorageKey(realId), JSON.stringify(data)); } catch(e){}
  }

  function botLiveMonitorClear(realId){
    try { localStorage.removeItem(botLiveMonitorStorageKey(realId)); } catch(e){}
    var el = document.getElementById('adLiveMonitor_' + realId);
    if(el){ el.style.display = 'none'; el.innerHTML = ''; }
    botClearLiveMonitorTop5Timer(realId);
  }

  // dic 2026, pedido explícito del usuario: "compra tiene su límite y venta
  // tiene sus límites también, ambos por separado" -- cada lado pide su
  // propio Top 5 con su propio monto (el endpoint /api/p2p/bot/market-explore
  // ya soporta montos independientes por lado en modo Avanzado/matrix, una
  // sola llamada con ventaAmounts y compraAmounts distintos). Se refresca
  // cada 60s (no cada 12s como el resto del monitor) porque cada consulta
  // son hasta 10 llamadas al endpoint público de Binance (5 páginas x 2
  // lados) -- es lectura pública, no un update de anuncio, pero igual no
  // tiene sentido pedirlo tan seguido para una lista informativa.
  window.__liveMonitorTop5 = window.__liveMonitorTop5 || {};
  window.__liveMonitorTop5Timer = window.__liveMonitorTop5Timer || {};
  window.__liveMonitorLimitsOpen = window.__liveMonitorLimitsOpen || {};
  window.__liveMonitorCapitalOpen = window.__liveMonitorCapitalOpen || {};
  window.__liveMonitorMarginOpen = window.__liveMonitorMarginOpen || {};
  window.__liveMonitorBankOpen = window.__liveMonitorBankOpen || {};
  // dic 2026, pedido explícito del usuario: traspasar de a poco la
  // Configuración técnica del anuncio a esta pantalla en vivo, al lado de
  // "Banco" -- Diferencia top 1, Estrategia y Diferencia de puntos.
  window.__liveMonitorTop1DiffOpen = window.__liveMonitorTop1DiffOpen || {};
  window.__liveMonitorStrategyOpen = window.__liveMonitorStrategyOpen || {};
  window.__liveMonitorDiffPuntosOpen = window.__liveMonitorDiffPuntosOpen || {};
  // dic 2026, pedido explícito del usuario: Excluir comerciantes/Comerciantes
  // con los que puedo igualar precio (abren el mismo modal de siempre, no
  // necesitan panel propio), Intervalo ciclo y Límite diferencia anuncios.
  window.__liveMonitorCycleIntervalOpen = window.__liveMonitorCycleIntervalOpen || {};
  window.__liveMonitorMinAdDiffOpen = window.__liveMonitorMinAdDiffOpen || {};
  // dic 2026, pedido explícito del usuario: terminar de traspasar la
  // Configuración de Compra (Precio fuente, Margen/Techo, Comisión, Capital
  // min competidor, Competir en lista de monto, Filtrar pago).
  window.__liveMonitorPriceSourceOpen = window.__liveMonitorPriceSourceOpen || {};
  window.__liveMonitorBuyMarginOpen = window.__liveMonitorBuyMarginOpen || {};
  window.__liveMonitorBuyCeilingOpen = window.__liveMonitorBuyCeilingOpen || {};
  window.__liveMonitorCommissionOpen = window.__liveMonitorCommissionOpen || {};
  window.__liveMonitorMinCompetitorCapitalOpen = window.__liveMonitorMinCompetitorCapitalOpen || {};
  window.__liveMonitorCompeteTransAmountOpen = window.__liveMonitorCompeteTransAmountOpen || {};
  window.__liveMonitorPayTypeOpen = window.__liveMonitorPayTypeOpen || {};

  // "cuando le doy click a varios se ve uno encima del otro" (dic 2026,
  // bug real reportado por el usuario): cada pad de Configuración tiene su
  // propio panel desplegable, independiente de los demás -- se puede abrir
  // más de uno a la vez. Como los paneles son más anchos (220px) que el pad
  // angosto que los abre (79px) y "flotan" (position:absolute), dos abiertos
  // al mismo tiempo quedan visualmente encimados. Arreglo tipo acordeón:
  // antes de abrir un panel, cierra TODOS los demás de esa misma tarjeta.
  function botCloseOtherLiveMonitorPanels(realId, exceptObj, exceptKey){
    [
      [window.__liveMonitorBankOpen, [realId]],
      [window.__liveMonitorStrategyOpen, [realId]],
      [window.__liveMonitorTop1DiffOpen, [realId]],
      [window.__liveMonitorDiffPuntosOpen, [realId]],
      [window.__liveMonitorCycleIntervalOpen, [realId]],
      [window.__liveMonitorMinAdDiffOpen, [realId]],
      [window.__liveMonitorPriceSourceOpen, [realId]],
      [window.__liveMonitorBuyMarginOpen, [realId]],
      [window.__liveMonitorBuyCeilingOpen, [realId]],
      [window.__liveMonitorCommissionOpen, [realId]],
      [window.__liveMonitorMinCompetitorCapitalOpen, [realId]],
      [window.__liveMonitorCompeteTransAmountOpen, [realId]],
      [window.__liveMonitorPayTypeOpen, [realId]],
      [window.__liveMonitorMarginOpen, [realId]],
      [window.__liveMonitorLimitsOpen, [realId + '_venta', realId + '_compra']],
      [window.__liveMonitorCapitalOpen, [realId + '_venta', realId + '_compra']],
    ].forEach(function(pair){
      var obj = pair[0], keys = pair[1];
      keys.forEach(function(k){ if(!(obj === exceptObj && k === exceptKey)) obj[k] = false; });
    });
  }

  // "Activar la estrategia y el bot desde esa pantalla en vivo" (dic 2026,
  // pedido explícito del usuario) -- cache del estado real del anuncio
  // (Bot encendido, Anuncio online en Binance), para que los botones de acá
  // sigan mostrando el último estado conocido aunque este render puntual no
  // traiga el objeto completo del anuncio (ver botRenderExploreLiveMonitor:
  // la mayoría de los re-renders solo pasan el realId, no el ad completo --
  // solo botRefreshAdPrices y el primer render lo traen fresco).
  window.__liveMonitorAdState = window.__liveMonitorAdState || {};
  // "Apagado por margen estipulado" (dic 2026) -- cache local SOLO para que
  // el % que el usuario acaba de guardar/reactivar se vea al instante en
  // pantalla, sin esperar a los ~12s del próximo refresh real del anuncio
  // (botRefreshAdPrices, el único que trae marginGuardPct/Triggered desde el
  // servidor). Se pisa solo cuando llega un dato más fresco de ahí.
  window.__liveMonitorGuard = window.__liveMonitorGuard || {};

  // applied.selectedLimit es el nombre viejo (un solo límite compartido,
  // versión anterior de este mismo día) -- se usa como default de AMBOS
  // lados para no perder la elección de quien ya lo haya tocado.
  function botLiveMonitorVentaLimit(applied){
    return Number(applied.ventaLimit || applied.selectedLimit || applied.ventaAmount || 0) || null;
  }
  function botLiveMonitorCompraLimit(applied){
    return Number(applied.compraLimit || applied.selectedLimit || applied.compraAmount || 0) || null;
  }
  // "Capital competidor" (dic 2026, pedido explícito del usuario) -- mismo
  // filtro de capital mínimo que ya existe en el Explorador avanzado
  // (ventaMinCapital/compraMinCapital, YA soportado por market-explore/
  // route.ts), ahora también elegible acá al lado del Límite -- descarta
  // competidores con poca liquidez real de la búsqueda, por lado.
  function botLiveMonitorVentaMinCapital(applied){
    return Number(applied.ventaMinCapital || 0) || null;
  }
  function botLiveMonitorCompraMinCapital(applied){
    return Number(applied.compraMinCapital || 0) || null;
  }
  // "Margen deseado" (dic 2026, pedido explícito del usuario) -- SOLO en
  // Compra: "buscar la oportunidad en base a la ganancia que quiero
  // buscar". No mueve nada real -- resalta en el Top 5 quién YA te da ese
  // margen (contra el precio de Venta actual) y, si ninguno llega todavía,
  // calcula a qué precio de Venta necesitarías vender con el mejor
  // comprador de hoy para lograrlo (ver botRenderExploreLiveMonitor).
  function botLiveMonitorCompraMarginPct(applied){
    return applied.compraMarginPct != null && applied.compraMarginPct !== '' ? Number(applied.compraMarginPct) : null;
  }

  async function botFetchLiveMonitorTop5(realId){
    var applied = botLiveMonitorGetApplied(realId);
    var ventaLimit = botLiveMonitorVentaLimit(applied);
    var compraLimit = botLiveMonitorCompraLimit(applied);
    var label = window.botActiveLabel || "ONZE";
    try{
      // dic 2026, pedido explícito del usuario: "que aparezca con los
      // competidores... sin límites ni nada eso" -- wantCandidates=1 le pide
      // al servidor el Top 5 de cada lado AUNQUE no se haya elegido ningún
      // Límite todavía (sin filtro de monto, todo el mercado para ese
      // método de pago). Si ya se eligió un Límite, igual se manda (filtra
      // normal). Nunca cambia el comportamiento del Explorador viejo de
      // Compra: ese nunca manda este flag.
      var url = "/api/p2p/bot/market-explore?id=" + encodeURIComponent(realId) + "&label=" + encodeURIComponent(label) + "&wantCandidates=1";
      if(ventaLimit) url += "&ventaAmounts=" + encodeURIComponent(ventaLimit);
      if(compraLimit) url += "&compraAmounts=" + encodeURIComponent(compraLimit);
      var ventaMinCapital = botLiveMonitorVentaMinCapital(applied);
      var compraMinCapital = botLiveMonitorCompraMinCapital(applied);
      if(ventaMinCapital) url += "&ventaMinCapital=" + encodeURIComponent(ventaMinCapital);
      if(compraMinCapital) url += "&compraMinCapital=" + encodeURIComponent(compraMinCapital);
      // "Banco" (dic 2026, pedido explícito del usuario): un selector único
      // para los dos lados -- filtra el Top 5 por ese método de pago
      // puntual en vez de "mismos métodos del anuncio".
      // "cuando coloco todos debe salir la lista principal de binance"
      // (dic 2026, bug real reportado por el usuario): mandar SIN payType
      // no alcanzaba -- el servidor caía al filtro de siempre (métodos del
      // propio anuncio) si no venía nada. "__ALL__" le dice explícitamente
      // que no filtre por NINGÚN método de pago.
      if(applied.bankFilter === 'Todos') url += "&payType=" + encodeURIComponent('__ALL__');
      else if(applied.bankFilter) url += "&payType=" + encodeURIComponent(applied.bankFilter);
      var res = await fetch(url, { credentials: "include" });
      var data = await res.json();
      if(!data.ok) return;
      var ventaCandidates = (data.ventaResults && data.ventaResults[0] && data.ventaResults[0].candidates) || [];
      var compraCandidates = (data.compraResults && data.compraResults[0] && data.compraResults[0].candidates) || [];
      window.__liveMonitorTop5[realId] = { venta: ventaCandidates.slice(0, 5), compra: compraCandidates.slice(0, 5) };
    }catch(e){ /* deja lo que ya había, se reintenta solo en el próximo tick */ }
    if(typeof window.botRenderExploreLiveMonitor === 'function') window.botRenderExploreLiveMonitor(realId);
  }

  function botEnsureLiveMonitorTop5Timer(realId){
    if(window.__liveMonitorTop5Timer[realId]) return;
    botFetchLiveMonitorTop5(realId);
    window.__liveMonitorTop5Timer[realId] = setInterval(function(){ botFetchLiveMonitorTop5(realId); }, 60000);
  }

  function botClearLiveMonitorTop5Timer(realId){
    if(window.__liveMonitorTop5Timer[realId]){
      clearInterval(window.__liveMonitorTop5Timer[realId]);
      delete window.__liveMonitorTop5Timer[realId];
    }
    delete window.__liveMonitorTop5[realId];
    delete window.__liveMonitorLimitsOpen[realId + '_venta'];
    delete window.__liveMonitorLimitsOpen[realId + '_compra'];
    delete window.__liveMonitorCapitalOpen[realId + '_venta'];
    delete window.__liveMonitorCapitalOpen[realId + '_compra'];
    delete window.__liveMonitorMarginOpen[realId];
    delete window.__liveMonitorTop1DiffOpen[realId];
    delete window.__liveMonitorStrategyOpen[realId];
    delete window.__liveMonitorDiffPuntosOpen[realId];
    delete window.__liveMonitorCycleIntervalOpen[realId];
    delete window.__liveMonitorMinAdDiffOpen[realId];
    delete window.__liveMonitorPriceSourceOpen[realId];
    delete window.__liveMonitorBuyMarginOpen[realId];
    delete window.__liveMonitorBuyCeilingOpen[realId];
    delete window.__liveMonitorCommissionOpen[realId];
    delete window.__liveMonitorMinCompetitorCapitalOpen[realId];
    delete window.__liveMonitorCompeteTransAmountOpen[realId];
    delete window.__liveMonitorPayTypeOpen[realId];
  }

  // "El disco de compra tiene que hacer la función que hace este botón [el
  // filtro Venta/Compra viejo de la lista de anuncios] y mostrar el panel
  // viejo mientras lo actualizamos" (dic 2026, pedido explícito del
  // usuario, 2do ajuste sobre el mismo pedido): NO arma ni fusiona ninguna
  // pantalla nueva -- llama a la MISMA función real de siempre
  // (window.botSetAdsSideFilter, ya usada por los botones Venta/Compra de
  // la lista de anuncios) para filtrar la lista a Compra, que es lo que
  // hace que el panel viejo de ese anuncio (Configuración completa, etc.)
  // quede visible. Después hace scroll hasta la lista de anuncios para que
  // se note el cambio. Cero lógica nueva, cero cambios a Configuración.
  window.botJumpToCompraAd = function(realId){
    window.botSetAdsSideFilter('BUY');
    var list = document.getElementById('botAdsList');
    if(list) list.scrollIntoView({behavior:'smooth', block:'start'});
  };
  // Simetría: el disco Venta vuelve a filtrar la lista a Venta (mismo botón
  // real de siempre).
  window.botJumpToVentaAd = function(realId){
    window.botSetAdsSideFilter('SELL');
  };

  // Cambia el límite (monto) de UN lado (side: 'venta' o 'compra') -- cada
  // uno pide su propio Top 5, independiente del otro. Dispara un refetch
  // inmediato (no espera los 60s del timer) para que se sienta instantáneo
  // al tocar un chip.
  window.botSetLiveMonitorLimit = function(realId, side, amount){
    var applied = botLiveMonitorGetApplied(realId);
    if(!applied) return;
    // "quiero una opcion que pueda dejar el listar sin opcion... muestre la
    // lista principal de binance" (dic 2026, pedido explícito del usuario):
    // 'all' es la señal del chip "Todos" -- antes no había forma de volver a
    // "sin filtro" una vez elegido un monto (el guard de abajo descartaba
    // cualquier valor que no fuera > 0).
    var isAll = (amount === 'all' || amount === '' || amount == null);
    if(isAll){
      amount = null;
    } else {
      // El monto puede venir formateado con puntos de miles (ej. "300.000",
      // escrito por el usuario en el campo libre) -- el punto NO es decimal
      // acá, hay que descartarlo junto con cualquier otro caracter no numérico.
      amount = Number(String(amount).replace(/[^0-9]/g, ''));
      if(!amount || amount <= 0) return;
    }
    if(side === 'venta') applied.ventaLimit = amount; else applied.compraLimit = amount;
    botLiveMonitorSetApplied(realId, applied);
    delete window.__liveMonitorTop5[realId];
    // Pedido explícito del usuario (dic 2026): al elegir una opción (chip o
    // monto libre) el panel se cierra solo -- antes quedaba abierto tapando
    // el resto del cuadro hasta que el usuario lo cerraba a mano.
    window.__liveMonitorLimitsOpen[realId + '_' + side] = false;
    window.botRenderExploreLiveMonitor(realId);
    botFetchLiveMonitorTop5(realId);
    // Si ya hay un % estipulado activo, el límite que vigila el guard en el
    // servidor tiene que seguir siendo EXACTAMENTE el límite de Compra que
    // se ve en esta pantalla (pedido explícito del usuario) -- si cambia acá,
    // se re-guarda junto al mismo % para que no queden desincronizados.
    if(side === 'compra' && window.__liveMonitorGuard[realId] && window.__liveMonitorGuard[realId].pct != null){
      window.botSetMarginGuardPct(realId, window.__liveMonitorGuard[realId].pct);
    }
    // dic 2026, pedido explícito del usuario: "se selecciona y de ahí hace
    // toda la estrategia el bot" -- para anuncios de VENTA, elegir el
    // Límite acá configura de verdad el anuncio, al toque, sin pasos de
    // más. Mismo campo y mismo guardado que ya usa "Competir en lista de
    // monto" en Configuración (botCompeteTransAmount) -- este control solo
    // escribe ese mismo campo real, no inventa uno nuevo. Compra queda
    // fuera (sigue siendo solo exploratorio acá, "Solo Venta por ahora").
    var pillEl = document.querySelector('.bot-ad-pill[data-ad-real-id="' + realId + '"]');
    var isBuyAd = pillEl && pillEl.getAttribute('data-ad-tradetype') === 'BUY';
    if(!isBuyAd && side === 'venta'){
      botSaveAdCfgField(realId, 'botCompeteTransAmount', amount ? String(amount) : '');
      var amountInp = document.getElementById("adCfg_" + realId + "_CompeteTransAmount");
      if(amountInp) amountInp.value = amount ? Number(amount).toLocaleString('es-CL') : '';
    }
  };

  window.botToggleLiveMonitorLimits = function(realId, side){
    var key = realId + '_' + side;
    var wasOpen = !!window.__liveMonitorLimitsOpen[key];
    botCloseOtherLiveMonitorPanels(realId, window.__liveMonitorLimitsOpen, key);
    window.__liveMonitorLimitsOpen[key] = !wasOpen;
    window.botRenderExploreLiveMonitor(realId);
  };

  // "Capital competidor" -- mismo patrón que el Límite: cambia el filtro de
  // UN lado, borra el Top 5 cacheado (cambió el criterio de búsqueda) y
  // refetch inmediato.
  window.botSetLiveMonitorCapital = function(realId, side, amount){
    var applied = botLiveMonitorGetApplied(realId);
    if(!applied) return;
    amount = Number(String(amount).replace(/[^0-9]/g, ''));
    if(side === 'venta') applied.ventaMinCapital = amount || null; else applied.compraMinCapital = amount || null;
    botLiveMonitorSetApplied(realId, applied);
    delete window.__liveMonitorTop5[realId];
    window.__liveMonitorCapitalOpen[realId + '_' + side] = false;
    window.botRenderExploreLiveMonitor(realId);
    botFetchLiveMonitorTop5(realId);
    // dic 2026: mismo criterio que el Límite de arriba -- en Venta, esto
    // configura de verdad el filtro real del anuncio (botMinCompetitorCapital,
    // el mismo campo de "Capital min competidor" en Configuración).
    var pillEl = document.querySelector('.bot-ad-pill[data-ad-real-id="' + realId + '"]');
    var isBuyAd = pillEl && pillEl.getAttribute('data-ad-tradetype') === 'BUY';
    if(!isBuyAd && side === 'venta'){
      botSaveAdCfgField(realId, 'botMinCompetitorCapital', amount ? String(amount) : '');
      var capInp = document.getElementById("adCfg_" + realId + "_MinCompetitorCapital");
      if(capInp) capInp.value = amount || '';
    }
  };

  window.botToggleLiveMonitorCapital = function(realId, side){
    var key = realId + '_' + side;
    var wasOpen = !!window.__liveMonitorCapitalOpen[key];
    botCloseOtherLiveMonitorPanels(realId, window.__liveMonitorCapitalOpen, key);
    window.__liveMonitorCapitalOpen[key] = !wasOpen;
    window.botRenderExploreLiveMonitor(realId);
  };

  // "Margen deseado" (Compra) -- no cambia la búsqueda de competidores en
  // sí (no hace falta refetch), solo cómo se PINTA el Top 5 ya cargado y el
  // cálculo de precio necesario -- por eso solo re-renderiza.
  window.botSetLiveMonitorMarginPct = function(realId, value){
    var applied = botLiveMonitorGetApplied(realId);
    if(!applied) return;
    var pct = value === '' || value == null ? null : Number(String(value).replace(',', '.'));
    if(pct != null && (isNaN(pct) || pct <= 0)) pct = null;
    applied.compraMarginPct = pct;
    botLiveMonitorSetApplied(realId, applied);
    window.__liveMonitorMarginOpen[realId] = false;
    window.botRenderExploreLiveMonitor(realId);
    // dic 2026, pedido explícito del usuario: "Margen deseado" PARA
    // ANUNCIOS DE VENTA es el mismo número que "Margen seguridad (%)" en
    // Configuración (botSafeMarginPct) -- mismo campo, mismo guardado,
    // ahora también editable desde acá. En "Precio fuente: Competidor" ese
    // campo significa otra cosa (Diferencia de puntos, no un %) -- ahí no
    // se toca nada real, el % queda solo informativo (como ya era antes).
    var pillEl = document.querySelector('.bot-ad-pill[data-ad-real-id="' + realId + '"]');
    var isBuyAd = pillEl && pillEl.getAttribute('data-ad-tradetype') === 'BUY';
    var priceSourceSel = document.getElementById("adCfg_" + realId + "_PriceSource");
    var isCompetitorMode = priceSourceSel && priceSourceSel.value === 'competitor';
    if(!isBuyAd && !isCompetitorMode && pct != null){
      botSaveAdCfgField(realId, 'botSafeMarginPct', String(pct));
      var marginInp = document.getElementById("adCfg_" + realId + "_SafeMarginPct");
      if(marginInp) marginInp.value = pct;
      if(typeof botAdUpdateSafeMarginHint === 'function') botAdUpdateSafeMarginHint(realId);
    }
  };

  window.botToggleLiveMonitorMargin = function(realId){
    var wasOpen = !!window.__liveMonitorMarginOpen[realId];
    botCloseOtherLiveMonitorPanels(realId, window.__liveMonitorMarginOpen, realId);
    window.__liveMonitorMarginOpen[realId] = !wasOpen;
    window.botRenderExploreLiveMonitor(realId);
  };

  // "Banco" (dic 2026, pedido explícito del usuario) -- selector único para
  // ver el Top 5 de los dos lados filtrado por un método de pago puntual
  // (ej. "Mercantil"). Puramente informativo/exploratorio, como Capital
  // competidor -- no toca ningún campo real del anuncio.
  window.botSetLiveMonitorBank = function(realId, bank){
    var applied = botLiveMonitorGetApplied(realId);
    applied.bankFilter = bank;
    botLiveMonitorSetApplied(realId, applied);
    delete window.__liveMonitorTop5[realId];
    window.__liveMonitorBankOpen[realId] = false;
    window.botRenderExploreLiveMonitor(realId);
    botFetchLiveMonitorTop5(realId);
  };

  window.botToggleLiveMonitorBank = function(realId){
    var wasOpen = !!window.__liveMonitorBankOpen[realId];
    botCloseOtherLiveMonitorPanels(realId, window.__liveMonitorBankOpen, realId);
    window.__liveMonitorBankOpen[realId] = !wasOpen;
    window.botRenderExploreLiveMonitor(realId);
  };

  // "Estrategia" (dic 2026, pedido explícito del usuario: traspasar la
  // Configuración técnica a esta pantalla) -- mismo campo real botStrategy
  // que ya existe en Configuración, ahora también elegible acá con un
  // click. Reusa botAdCfgStrategyChange para que el panel técnico (si está
  // abierto en paralelo) no quede desincronizado.
  window.botSetLiveMonitorStrategy = function(realId, value){
    window.__liveMonitorStrategyOpen[realId] = false;
    var st = window.__liveMonitorAdState[realId];
    if(st) st.botStrategy = value;
    window.botRenderExploreLiveMonitor(realId);
    botSaveAdCfgField(realId, 'botStrategy', value);
    var sel = document.getElementById("adCfg_" + realId + "_Strategy");
    if(sel){
      sel.value = value;
      if(typeof window.botAdCfgStrategyChange === 'function') window.botAdCfgStrategyChange(realId, value);
    }
  };

  window.botToggleLiveMonitorStrategy = function(realId){
    var wasOpen = !!window.__liveMonitorStrategyOpen[realId];
    botCloseOtherLiveMonitorPanels(realId, window.__liveMonitorStrategyOpen, realId);
    window.__liveMonitorStrategyOpen[realId] = !wasOpen;
    window.botRenderExploreLiveMonitor(realId);
  };

  // "Diferencia top 1" (dic 2026) -- mismo campo real botTop1Diff (puntos
  // del fiat del anuncio, no %) que ya existe en Configuración.
  window.botSetLiveMonitorTop1Diff = function(realId, value){
    var v = Number(String(value).replace(',', '.'));
    if(isNaN(v) || v < 0) return;
    window.__liveMonitorTop1DiffOpen[realId] = false;
    var st = window.__liveMonitorAdState[realId];
    if(st) st.botTop1Diff = v;
    window.botRenderExploreLiveMonitor(realId);
    botSaveAdCfgField(realId, 'botTop1Diff', String(v));
    var inp = document.getElementById("adCfg_" + realId + "_Top1Diff");
    if(inp) inp.value = v;
  };

  window.botToggleLiveMonitorTop1Diff = function(realId){
    var wasOpen = !!window.__liveMonitorTop1DiffOpen[realId];
    botCloseOtherLiveMonitorPanels(realId, window.__liveMonitorTop1DiffOpen, realId);
    window.__liveMonitorTop1DiffOpen[realId] = !wasOpen;
    window.botRenderExploreLiveMonitor(realId);
  };

  // "Diferencia de puntos" (dic 2026) -- mismo campo real botSafeMarginPct
  // que ya existe en Configuración. Con "Precio fuente: Competidor" (ej.
  // VES) son puntos del fiat (arma el piso junto al Precio inicial); en
  // Capacity/Manual es el "Margen seguridad (%)" -- mismo campo, el panel
  // técnico ya decide la etiqueta según el modo, acá se hace lo mismo
  // (ver isCompetitorModeView en botRenderExploreLiveMonitor).
  window.botSetLiveMonitorDiffPuntos = function(realId, value){
    var v = Number(String(value).replace(',', '.'));
    if(isNaN(v) || v < 0) return;
    window.__liveMonitorDiffPuntosOpen[realId] = false;
    var st = window.__liveMonitorAdState[realId];
    if(st) st.botSafeMarginPct = v;
    window.botRenderExploreLiveMonitor(realId);
    botSaveAdCfgField(realId, 'botSafeMarginPct', String(v));
    var inp = document.getElementById("adCfg_" + realId + "_SafeMarginPct");
    if(inp){
      inp.value = v;
      if(typeof botAdUpdateSafeMarginHint === 'function') botAdUpdateSafeMarginHint(realId);
    }
  };

  window.botToggleLiveMonitorDiffPuntos = function(realId){
    var wasOpen = !!window.__liveMonitorDiffPuntosOpen[realId];
    botCloseOtherLiveMonitorPanels(realId, window.__liveMonitorDiffPuntosOpen, realId);
    window.__liveMonitorDiffPuntosOpen[realId] = !wasOpen;
    window.botRenderExploreLiveMonitor(realId);
  };

  // "Intervalo ciclo (seg)" (dic 2026) -- mismo campo real botCycleInterval
  // que ya existe en Configuración (cada cuántos segundos como mínimo el
  // bot intenta ajustar el precio de este anuncio).
  window.botSetLiveMonitorCycleInterval = function(realId, value){
    var v = Math.round(Number(String(value).replace(',', '.')));
    if(isNaN(v) || v < 1) return;
    window.__liveMonitorCycleIntervalOpen[realId] = false;
    var st = window.__liveMonitorAdState[realId];
    if(st) st.botCycleInterval = v;
    window.botRenderExploreLiveMonitor(realId);
    botSaveAdCfgField(realId, 'botCycleInterval', String(v));
    var inp = document.getElementById("adCfg_" + realId + "_CycleInterval");
    if(inp) inp.value = v;
  };

  window.botToggleLiveMonitorCycleInterval = function(realId){
    var wasOpen = !!window.__liveMonitorCycleIntervalOpen[realId];
    botCloseOtherLiveMonitorPanels(realId, window.__liveMonitorCycleIntervalOpen, realId);
    window.__liveMonitorCycleIntervalOpen[realId] = !wasOpen;
    window.botRenderExploreLiveMonitor(realId);
  };

  // "Límite diferencia anuncios (%)" (dic 2026) -- mismo campo real
  // botMinAdPriceDiffPct que ya existe en Configuración (distancia mínima
  // entre los precios de tus propios anuncios -- Binance exige ≥0.1%).
  window.botSetLiveMonitorMinAdDiff = function(realId, value){
    var v = Number(String(value).replace(',', '.'));
    if(isNaN(v) || v < 0) return;
    window.__liveMonitorMinAdDiffOpen[realId] = false;
    var st = window.__liveMonitorAdState[realId];
    if(st) st.botMinAdPriceDiffPct = v;
    window.botRenderExploreLiveMonitor(realId);
    botSaveAdCfgField(realId, 'botMinAdPriceDiffPct', String(v));
    var inp = document.getElementById("adCfg_" + realId + "_MinAdPriceDiffPct");
    if(inp) inp.value = v;
  };

  window.botToggleLiveMonitorMinAdDiff = function(realId){
    var wasOpen = !!window.__liveMonitorMinAdDiffOpen[realId];
    botCloseOtherLiveMonitorPanels(realId, window.__liveMonitorMinAdDiffOpen, realId);
    window.__liveMonitorMinAdDiffOpen[realId] = !wasOpen;
    window.botRenderExploreLiveMonitor(realId);
  };

  // "Precio fuente: Capacity/Manual" (dic 2026, Configuración de Compra) --
  // mismo campo real botPriceSource de siempre. En modo Manual hay que
  // mostrar y guardar también "Precio de referencia" (botManualRefPrice).
  // Reusa EXACTO el mismo cálculo que ya hacía el select viejo
  // (botToggleManualRefPriceVisibility/botUpdateBuyCeilingFromCapacity) --
  // nada de lógica nueva, solo un control nuevo para los mismos campos.
  window.botSetLiveMonitorPriceSource = function(realId, value){
    window.__liveMonitorPriceSourceOpen[realId] = true; // sigue abierto: si es Manual, hay que ver el campo de precio al toque
    var st = window.__liveMonitorAdState[realId];
    if(st) st.botPriceSource = value;
    botSaveAdCfgField(realId, 'botPriceSource', value);
    var sel = document.getElementById("adCfg_" + realId + "_PriceSource");
    if(sel){
      sel.value = value;
      if(typeof window.botToggleManualRefPriceVisibility === 'function') window.botToggleManualRefPriceVisibility(realId);
      if(typeof window.botUpdateBuyCeilingFromCapacity === 'function') window.botUpdateBuyCeilingFromCapacity(realId);
    }
    window.botRenderExploreLiveMonitor(realId);
  };

  window.botToggleLiveMonitorPriceSource = function(realId){
    var wasOpen = !!window.__liveMonitorPriceSourceOpen[realId];
    botCloseOtherLiveMonitorPanels(realId, window.__liveMonitorPriceSourceOpen, realId);
    window.__liveMonitorPriceSourceOpen[realId] = !wasOpen;
    window.botRenderExploreLiveMonitor(realId);
  };

  window.botSetLiveMonitorManualRefPrice = function(realId, value){
    var v = Number(String(value).replace(',', '.'));
    if(isNaN(v) || v <= 0) return;
    var st = window.__liveMonitorAdState[realId];
    if(st) st.botManualRefPrice = v;
    var inp = document.getElementById("adCfg_" + realId + "_ManualRefPrice");
    if(inp) inp.value = v.toFixed(2);
    if(typeof window.botSaveAdCfgFieldDebounced === 'function') window.botSaveAdCfgFieldDebounced(realId, 'botManualRefPrice', v);
    if(typeof window.botUpdateBuyCeilingFromCapacity === 'function') window.botUpdateBuyCeilingFromCapacity(realId);
    // Sin esto, "Costo real + comisión"/"Capacity - Manual" (Venta) no se
    // refrescaban al escribir el precio manual -- se quedaban pegados hasta
    // que algo AJENO disparara un re-render (dic 2026, bug real reportado
    // por el usuario junto con el fix de arriba en botRenderExploreLiveMonitor).
    if(typeof window.botRenderExploreLiveMonitor === 'function') window.botRenderExploreLiveMonitor(realId);
  };

  // "Margen seguridad (%): 1.46% ▾" (dic 2026, Compra) -- mismo campo real
  // botPriceFloorPct (adCfg_..._PriceFloorPct), NO botSafeMarginPct (ese es
  // el Techo máximo -- ver botDjBuyCeilingBlock). Guarda el % Y dispara el
  // mismo recálculo del techo que ya hacía el campo viejo.
  window.botSetLiveMonitorBuyMarginPct = function(realId, value){
    var v = Number(String(value).replace(',', '.'));
    if(isNaN(v) || v < 0) return;
    window.__liveMonitorBuyMarginOpen[realId] = false;
    var st = window.__liveMonitorAdState[realId];
    if(st) st.botPriceFloorPct = v;
    window.botRenderExploreLiveMonitor(realId);
    var inp = document.getElementById("adCfg_" + realId + "_PriceFloorPct");
    if(inp) inp.value = v;
    botSaveAdCfgField(realId, 'botPriceFloorPct', String(v));
    if(typeof window.botUpdateBuyCeilingFromCapacity === 'function') window.botUpdateBuyCeilingFromCapacity(realId);
  };

  window.botToggleLiveMonitorBuyMargin = function(realId){
    var wasOpen = !!window.__liveMonitorBuyMarginOpen[realId];
    botCloseOtherLiveMonitorPanels(realId, window.__liveMonitorBuyMarginOpen, realId);
    window.__liveMonitorBuyMarginOpen[realId] = !wasOpen;
    window.botRenderExploreLiveMonitor(realId);
  };

  // "Techo máximo: 1078.40 ▾" (dic 2026, Compra) -- mismo campo real
  // botSafeMarginPct (adCfg_..._SafeMarginPct) que para Venta es
  // "Diferencia de puntos/Margen seguridad (%)" -- en Compra es un PRECIO
  // ABSOLUTO (nunca pagar más que esto, ya con margen y comisión
  // descontados). Usa el mismo botSafeSave (debounce + flash) que el campo
  // viejo, y dispara botUpdateMarginFromCeiling para que el % de arriba
  // quede sincronizado, igual que siempre.
  window.botSetLiveMonitorBuyCeiling = function(realId, value){
    var v = Number(String(value).replace(',', '.'));
    if(isNaN(v)) return;
    window.__liveMonitorBuyCeilingOpen[realId] = false;
    var st = window.__liveMonitorAdState[realId];
    if(st) st.botSafeMarginPct = v;
    window.botRenderExploreLiveMonitor(realId);
    var inp = document.getElementById("adCfg_" + realId + "_SafeMarginPct");
    if(inp){
      inp.value = v.toFixed(2);
      if(typeof window.botSafeSave === 'function') window.botSafeSave(realId, inp);
      if(typeof window.botUpdateMarginFromCeiling === 'function') window.botUpdateMarginFromCeiling(realId);
    }
  };

  window.botToggleLiveMonitorBuyCeiling = function(realId){
    var wasOpen = !!window.__liveMonitorBuyCeilingOpen[realId];
    botCloseOtherLiveMonitorPanels(realId, window.__liveMonitorBuyCeilingOpen, realId);
    window.__liveMonitorBuyCeilingOpen[realId] = !wasOpen;
    window.botRenderExploreLiveMonitor(realId);
  };

  // "Comisión: 0.14% ▾" (dic 2026, Compra) -- mismo campo real
  // botCommissionPct de siempre; recalcula el Techo máximo igual que el
  // campo viejo (la comisión se descuenta directo en el Techo).
  window.botSetLiveMonitorCommission = function(realId, value){
    var v = Number(String(value).replace(',', '.'));
    if(isNaN(v) || v < 0) return;
    window.__liveMonitorCommissionOpen[realId] = false;
    var st = window.__liveMonitorAdState[realId];
    if(st) st.botCommissionPct = v;
    window.botRenderExploreLiveMonitor(realId);
    var inp = document.getElementById("adCfg_" + realId + "_CommissionPct");
    if(inp) inp.value = v;
    botSaveAdCfgField(realId, 'botCommissionPct', String(v));
    if(typeof window.botUpdateBuyCeilingFromCapacity === 'function') window.botUpdateBuyCeilingFromCapacity(realId);
  };

  window.botToggleLiveMonitorCommission = function(realId){
    var wasOpen = !!window.__liveMonitorCommissionOpen[realId];
    botCloseOtherLiveMonitorPanels(realId, window.__liveMonitorCommissionOpen, realId);
    window.__liveMonitorCommissionOpen[realId] = !wasOpen;
    window.botRenderExploreLiveMonitor(realId);
  };

  // "Capital min.: 500 USDT ▾" (dic 2026, Compra) -- mismo campo real
  // botMinCompetitorCapital (filtro real del anuncio: ignora competidores
  // con menos capital que esto). Distinto del chip "Capital" del Explorador
  // (ese es solo un filtro de búsqueda local, no un campo del anuncio).
  window.botSetLiveMonitorMinCompetitorCapital = function(realId, value){
    var v = Number(String(value).replace(/[^\d.]/g, ''));
    if(isNaN(v) || v < 0) return;
    window.__liveMonitorMinCompetitorCapitalOpen[realId] = false;
    var st = window.__liveMonitorAdState[realId];
    if(st) st.botMinCompetitorCapital = v;
    window.botRenderExploreLiveMonitor(realId);
    var inp = document.getElementById("adCfg_" + realId + "_MinCompetitorCapital");
    if(inp) inp.value = v;
    botSaveAdCfgField(realId, 'botMinCompetitorCapital', String(v));
  };

  window.botToggleLiveMonitorMinCompetitorCapital = function(realId){
    var wasOpen = !!window.__liveMonitorMinCompetitorCapitalOpen[realId];
    botCloseOtherLiveMonitorPanels(realId, window.__liveMonitorMinCompetitorCapitalOpen, realId);
    window.__liveMonitorMinCompetitorCapitalOpen[realId] = !wasOpen;
    window.botRenderExploreLiveMonitor(realId);
  };

  // "Monto lista: 50.000 ▾" (dic 2026, Compra) -- mismo campo real
  // botCompeteTransAmount (solo compite contra anuncios que acepten ese
  // monto; vacío = toda la lista, igual que siempre).
  // "al yo seleccionar un monto de lista la pantalla en vivo me tiene q
  // mostrar los competidores de esa lista" (dic 2026, pedido explícito del
  // usuario): antes esto solo guardaba el campo real (botCompeteTransAmount)
  // pero el Top 5 de la pantalla en vivo lo arma un fetch APARTE (el mismo
  // que usa el pad "Límite", filtrado por applied.compraLimit) que nunca se
  // enteraba de este cambio -- se veían competidores que ni siquiera
  // aceptarían este monto. Mismo mecanismo que ya usa Venta con su pad
  // "Límite" (botSetLiveMonitorLimit): además de guardar el campo real,
  // también actualiza el filtro del Top 5 y lo vuelve a pedir al toque.
  window.botSetLiveMonitorCompeteTransAmount = function(realId, value){
    var digits = String(value).replace(/[^\d]/g, '');
    var v = digits ? Number(digits) : null;
    window.__liveMonitorCompeteTransAmountOpen[realId] = false;
    var st = window.__liveMonitorAdState[realId];
    if(st) st.botCompeteTransAmount = v;
    var applied = botLiveMonitorGetApplied(realId);
    if(applied){
      applied.compraLimit = v || null;
      botLiveMonitorSetApplied(realId, applied);
      delete window.__liveMonitorTop5[realId];
    }
    window.botRenderExploreLiveMonitor(realId);
    var inp = document.getElementById("adCfg_" + realId + "_CompeteTransAmount");
    if(inp) inp.value = v ? v.toLocaleString('es-CL') : '';
    botSaveAdCfgField(realId, 'botCompeteTransAmount', digits);
    if(applied) botFetchLiveMonitorTop5(realId);
  };

  window.botToggleLiveMonitorCompeteTransAmount = function(realId){
    var wasOpen = !!window.__liveMonitorCompeteTransAmountOpen[realId];
    botCloseOtherLiveMonitorPanels(realId, window.__liveMonitorCompeteTransAmountOpen, realId);
    window.__liveMonitorCompeteTransAmountOpen[realId] = !wasOpen;
    window.botRenderExploreLiveMonitor(realId);
  };

  // "Filtrar pago: Todos / Mismos del anuncio ▾" (dic 2026, Compra) --
  // mismo campo real botCompetePayTypes ("all"/"match") de siempre.
  window.botSetLiveMonitorPayType = function(realId, value){
    window.__liveMonitorPayTypeOpen[realId] = false;
    var st = window.__liveMonitorAdState[realId];
    if(st) st.botCompetePayTypes = value;
    window.botRenderExploreLiveMonitor(realId);
    var sel = document.getElementById("adCfg_" + realId + "_CompetePayType");
    if(sel) sel.value = value;
    botSaveAdCfgField(realId, 'botCompetePayTypes', value);
  };

  window.botToggleLiveMonitorPayType = function(realId){
    var wasOpen = !!window.__liveMonitorPayTypeOpen[realId];
    botCloseOtherLiveMonitorPanels(realId, window.__liveMonitorPayTypeOpen, realId);
    window.__liveMonitorPayTypeOpen[realId] = !wasOpen;
    window.botRenderExploreLiveMonitor(realId);
  };

  // dic 2026, pedido explícito del usuario: "según cada competidor yo elija
  // en cuál quiero competir y desde ahí aplica la estrategia" -- tocar una
  // fila del Top 5 de Venta guarda `forcedTargetNick`/`forcedTargetPrice` en
  // el anuncio real y dispara un ciclo ya mismo (en vez de esperar los
  // 10-30s normales). El motor (runBinanceCycle en engine.ts) consume y
  // borra ese campo solo, una vez -- el piso de seguridad sigue aplicando
  // igual que siempre, esto solo elige A QUIÉN seguir ese ciclo.
  window.botSetLiveMonitorForceTarget = function(realId, nickName, price, btnEl){
    var adState = (window.__liveMonitorAdState || {})[realId] || {};
    if(!adState.id && !adState.adId){
      console.warn('[P2P Bot] forceTarget: todavía no se conoce el anuncio real para', realId);
      return;
    }
    // dic 2026, pedido explícito del usuario: "eso tiene que ser inmediato
    // apenas yo le doy aplicar" -- el pedido real a Binance (leer detalle +
    // 100 competidores + escribir el precio) tarda unos segundos de verdad,
    // no se puede acortar sin saltarse pasos reales. Lo que SÍ se puede
    // arreglar es que no de la sensación de estar colgado: el botón cambia
    // a "Aplicando…" en el instante del click, no cuando termine la llamada.
    if(btnEl){ btnEl.disabled = true; btnEl.textContent = 'Aplicando…'; }
    var label = window.botActiveLabel || 'ONZE';
    var body = { exchange: window.botSelectedExchange || 'binance', label: label, forcedTargetNick: nickName, forcedTargetPrice: price };
    if(adState.id) body.id = Number(adState.id);
    else if(adState.adId) body.adId = String(adState.adId);
    fetch('/api/p2p/bot/ads', {
      method: 'PUT', credentials: 'include',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body)
    }).then(function(r){ return r.json(); }).then(function(d){
      if(!d.ok){ console.warn('[P2P Bot] forceTarget error:', d); return; }
      return fetch('/api/p2p/bot/cycle', {
        method: 'POST', credentials: 'include',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ label: label, force: true })
      });
    }).then(function(){
      // El ciclo forzado de arriba ya esperó a que Binance terminara de
      // escribir el precio real (no hace falta un margen de 1500ms extra
      // "por las dudas") -- refrescar apenas vuelve.
      window.botRefreshAdPrices && window.botRefreshAdPrices();
    }).catch(function(e){
      console.warn('[P2P Bot] forceTarget error', e);
      if(btnEl){ btnEl.disabled = false; btnEl.textContent = 'Aplicar'; }
    });
  };

  // "Aplicar" por fila de Top 5 Venta (dic 2026, pedido explícito del
  // usuario, ejemplo que dio: "el primero... está en 1094 con margen 1%
  // contra la compra, el segundo... 1097 con margen 1,2%... yo elijo con
  // cuál quiero competir") -- reusa botSetLiveMonitorForceTarget (posiciona
  // el precio real contra ESE competidor), pero antes chequea el estado del
  // Bot: si está apagado, pregunta ("una vez que se activa debe preguntar
  // si activa el bot") antes de prenderlo Y aplicar; si ya está prendido,
  // aplica directo sin preguntar nada.
  window.botApplyTop5Target = function(realId, nickName, price, btnEl){
    var adState = (window.__liveMonitorAdState || {})[realId] || {};
    if(!adState.botEnabled){
      var ok = confirm('El bot está apagado. ¿Activarlo para aplicar esta estrategia (competir contra ' + (nickName || 'este competidor') + ')?');
      if(!ok) return;
      window.botToggleAdMain(String(adState.id || ''), adState.adId || '', true, adState.tradeType || 'SELL');
    }
    window.botSetLiveMonitorForceTarget(realId, nickName, price, btnEl);
  };

  // Guarda el % estipulado del "Apagado por margen estipulado" junto con el
  // límite de Compra ya elegido en esta pantalla (pedido explícito del
  // usuario, dic 2026: "se va a elegir el límite... de ahí nacen los
  // valores" -- el guard NO tiene un límite propio, siempre usa el mismo que
  // ya está eligiendo para Compra). value vacío/0 desactiva el guard.
  window.botSetMarginGuardPct = function(realId, value){
    var applied = botLiveMonitorGetApplied(realId);
    if(!applied) return;
    var pct = value === '' || value == null ? null : Number(String(value).replace(',', '.'));
    if(pct != null && (isNaN(pct) || pct <= 0)) pct = null;
    var compraLimit = botLiveMonitorCompraLimit(applied);
    var container = document.querySelector('[data-ad-real-id="' + realId + '"]');
    var adId = container ? container.getAttribute('data-ad-adid') : '';
    window.__liveMonitorGuard[realId] = { pct: pct, limit: pct != null ? compraLimit : null, triggered: false };
    fetch("/api/p2p/bot/ads", {
      method: "PUT", credentials: "include",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        exchange: "binance", id: realId, adId: adId, label: window.botActiveLabel || "ONZE",
        marginGuardPct: pct,
        marginGuardLimit: pct != null ? compraLimit : null,
      }),
    }).catch(function(e){ console.warn("[P2P Bot] error guardando margen estipulado:", e); });
    window.botRenderExploreLiveMonitor(realId);
  };

  // "Reactivar anuncio" tras el apagado por margen estipulado -- un solo
  // botón que vuelve a mostrar el anuncio real en Binance Y limpia el flag,
  // para que el motor pueda volver a vigilar desde cero (ver marginGuardReset
  // en app/api/p2p/bot/ads/route.ts).
  window.botReactivateMarginGuardAd = async function(realId, btnEl){
    var container = document.querySelector('[data-ad-real-id="' + realId + '"]');
    var adId = container ? container.getAttribute('data-ad-adid') : '';
    if(!adId) return;
    if(btnEl){ btnEl.disabled = true; btnEl.textContent = 'Reactivando…'; }
    try{
      var res = await fetch("/api/p2p/bot/ads", {
        method: "PUT", credentials: "include",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ exchange: "binance", adId: adId, label: window.botActiveLabel || "ONZE", marginGuardReset: true }),
      });
      var data = await res.json();
      if(!data.ok){ alert("No se pudo reactivar el anuncio: " + (data.error || "error desconocido")); return; }
      window.__liveMonitorGuard[realId] = { pct: window.__liveMonitorGuard[realId] ? window.__liveMonitorGuard[realId].pct : null, limit: window.__liveMonitorGuard[realId] ? window.__liveMonitorGuard[realId].limit : null, triggered: false };
      if(typeof window.botRefreshAdPrices === 'function') window.botRefreshAdPrices();
      window.botRenderExploreLiveMonitor(realId);
    }catch(e){
      alert("No se pudo reactivar el anuncio: " + e.message);
    }finally{
      if(btnEl){ btnEl.disabled = false; btnEl.textContent = '✅ Reactivar anuncio'; }
    }
  };

  // "Nueva estrategia" (dic 2026, pedido explícito del usuario: "esto debe
  // tener un botón de nueva estrategia para que ese aviso pueda quitarse")
  // -- al lado de "Reactivar anuncio" en el aviso de margen estipulado.
  // Reusa el mismo reset real (marginGuardReset, vía botReactivateMarginGuardAd)
  // para que el aviso se quite, y además baja la vista al Top 5 Venta de
  // esta misma tarjeta -- ahí el operador elige con cuál competidor
  // competir y toca "Aplicar" (botApplyTop5Target), en vez de reactivar a
  // ciegas con la misma config que recién disparó el apagado.
  window.botNewStrategyFromGuard = async function(realId, btnEl){
    if(btnEl){ btnEl.disabled = true; btnEl.textContent = 'Preparando…'; }
    await window.botReactivateMarginGuardAd(realId);
    var freshContainer = document.querySelector('[data-ad-real-id="' + realId + '"]');
    var top5Venta = freshContainer ? freshContainer.querySelector('.dj-top5') : null;
    if(top5Venta && top5Venta.scrollIntoView) top5Venta.scrollIntoView({ behavior: 'smooth', block: 'center' });
  };

  // Copia exacta de la versión vieja de botDjTop5Rows (antes de mover el
  // precio a la izquierda y agregar la columna de margen por fila, dic
  // 2026) -- usada SOLO por la pantalla legacy de Compra
  // (botRenderBuyExploreLiveMonitorLegacy), para no tocarle nada mientras
  // se rediseña la pantalla nueva de Venta.
  function botDjTop5RowsLegacy(candidates, dec, color, marginCheck, fiat){
    if(!candidates || candidates.length === 0){
      return '<div style="font-size:10px;color:#475569;padding:4px 0;">Buscando competidores…</div>';
    }
    return candidates.map(function(c, i){
      var qualifies = false;
      if(i === 0 && marginCheck && marginCheck.ventaLive != null && marginCheck.marginPct != null && Number(c.price) > 0){
        var rowMargin = (marginCheck.ventaLive - Number(c.price)) / Number(c.price) * 100;
        qualifies = rowMargin >= marginCheck.marginPct;
      }
      var capText = c.capital ? Number(c.capital).toLocaleString('es-CL', { maximumFractionDigits: 0 }) + ' USDT' : '';
      var limitBits = [];
      var limitSuffix = fiat ? (' ' + fiat) : '';
      if(c.minAmount) limitBits.push('mín ' + Number(c.minAmount).toLocaleString('es-CL', { maximumFractionDigits: 0 }) + limitSuffix);
      if(c.maxAmount) limitBits.push('máx ' + Number(c.maxAmount).toLocaleString('es-CL', { maximumFractionDigits: 0 }) + limitSuffix);
      if(limitBits.length) capText += (capText ? ' ' : '') + '(' + limitBits.join(' / ') + ')';
      return '<div class="dj-top5-row' + (qualifies ? ' dj-top5-qualify' : '') + '">' +
        '<span class="dj-top5-rank">' + (qualifies ? '✅' : '#' + (i + 1)) + '</span>' +
        '<span class="dj-top5-nick">' + escHtml(c.nickName || '') + '</span>' +
        '<span class="dj-top5-cap">' + capText + '</span>' +
        '<span class="dj-top5-price" style="color:' + color + ';">' + Number(c.price).toFixed(dec) + '</span>' +
      '</div>';
    }).join('');
  }

  // marginCheck (opcional, solo Top 5 Compra): { ventaLive, marginPct } --
  // si se pasa, resalta en verde cada fila que YA te da ese % de ganancia
  // o más contra el precio de Venta actual (pedido explícito del usuario,
  // dic 2026: "buscar la oportunidad en base a la ganancia que quiero
  // buscar"). No cambia ningún precio real, solo pinta distinto.
  // side/refPrice (dic 2026, pedido explícito del usuario): agrega una
  // columna de margen POR FILA (no solo la #1) -- "el margen que gano
  // dependiendo el precio de cada anuncio". Venta: este precio sería mi
  // precio de Venta, comparado contra el mejor Compra conocido (refPrice).
  // Compra: este precio sería mi precio de Compra, comparado contra el
  // precio de Venta actual (refPrice). Verde si es positivo, rojo si es
  // negativo -- mismo criterio que el resto de la pantalla (margin>=0).
  // dic 2026, pedido explícito del usuario: encabezado de columnas fijo
  // arriba de cada fila ("cantidad usdt min-max precio margen ganancia") --
  // antes los números salían sin ninguna etiqueta que dijera qué es cada uno.
  function botDjTop5Header(side){
    // "separame arriba la cantidad de usdt con minimo y maximo. q la
    // palabra cantidad usdt este alineada con el valor" (dic 2026, pedido
    // explícito del usuario): antes "Cantidad USDT" y "(mín-máx)" eran un
    // solo encabezado sobre una sola columna de ancho variable (según
    // cuántos dígitos tuviera el mín/máx de cada fila), así que el número
    // de cantidad no quedaba alineado debajo de la palabra. Ahora son dos
    // columnas separadas, cada una alineada con su propio valor.
    return '<div class="dj-top5-row dj-top5-header">' +
      '<span class="dj-top5-rank"></span>' +
      '<span class="dj-top5-nick">Nombre</span>' +
      '<span class="dj-top5-cap">Cantidad USDT</span>' +
      '<span class="dj-top5-limits">Mín - Máx</span>' +
      '<span class="dj-top5-price">Precio</span>' +
      '<span class="dj-top5-margin">Margen<br>ganancia</span>' +
      (side === 'venta' ? '<span class="dj-top5-apply-btn" style="visibility:hidden;">Aplicar</span>' : '') +
    '</div>';
  }

  function botDjTop5Rows(candidates, dec, color, marginCheck, fiat, side, refPrice, realId){
    if(!candidates || candidates.length === 0){
      return botDjTop5Header(side) + '<div style="font-size:10px;color:#475569;padding:4px 0;">Buscando competidores…</div>';
    }
    return botDjTop5Header(side) + candidates.map(function(c, i){
      // Solo la fila #1 puede "cumplir" -- es la única que de verdad hace
      // falta igualarle para ganar la operación (mismo criterio que ya usa
      // el resto de la pantalla: marginRef/compraCompetitorPrice siempre es
      // top5.compra[0]). Las filas de abajo son compradores más débiles ya
      // superados por el #1 -- resaltarlas igual sería mostrar una
      // "oportunidad" que en la práctica no se puede tomar.
      var qualifies = false;
      if(i === 0 && marginCheck && marginCheck.ventaLive != null && marginCheck.marginPct != null && Number(c.price) > 0){
        var rowMarginCheck = (marginCheck.ventaLive - Number(c.price)) / Number(c.price) * 100;
        qualifies = rowMarginCheck >= marginCheck.marginPct;
      }
      // dic 2026, pedido explícito del usuario: "campo nuevo q muestre el
      // margen q gano dependiendo el precio de cada anuncio" -- margen que
      // ganaría SI el anuncio operara al precio de ESTE competidor puntual
      // (no solo el #1). Venta: este precio sería mi Venta, contra el mejor
      // Compra conocido (refPrice). Compra: este precio sería mi Compra,
      // contra mi Venta actual (refPrice). Verde si da positivo, rojo si da
      // negativo -- mismo criterio que el resto de la pantalla.
      var rowMargin = null;
      if(refPrice != null && Number(c.price) > 0){
        if(side === 'venta') rowMargin = (Number(c.price) - refPrice) / refPrice * 100;
        else if(side === 'compra') rowMargin = (refPrice - Number(c.price)) / Number(c.price) * 100;
      }
      var marginHtml = rowMargin != null
        ? '<span class="dj-top5-margin ' + (rowMargin >= 0 ? 'dj-pos' : 'dj-neg') + '">' + (rowMargin >= 0 ? '+' : '') + rowMargin.toFixed(3) + '%</span>'
        : '<span class="dj-top5-margin" style="color:#475569;">—</span>';
      // dic 2026, pedido explícito del usuario: al lado de la cantidad USDT
      // del competidor, mostrar también SU límite real mínimo/máximo de
      // transacción (minAmount/maxAmount, ya vienen del servidor -- ver
      // topN() en market-explore/route.ts).
      var capText = c.capital ? Number(c.capital).toLocaleString('es-CL', { maximumFractionDigits: 0 }) + ' USDT' : '';
      var limitBits = [];
      var limitSuffix = fiat ? (' ' + fiat) : '';
      if(c.minAmount) limitBits.push('mín ' + Number(c.minAmount).toLocaleString('es-CL', { maximumFractionDigits: 0 }) + limitSuffix);
      if(c.maxAmount) limitBits.push('máx ' + Number(c.maxAmount).toLocaleString('es-CL', { maximumFractionDigits: 0 }) + limitSuffix);
      // "separame arriba la cantidad de usdt con minimo y maximo" (dic
      // 2026, pedido explícito del usuario): columna propia para
      // mín/máx, ya no pegado atrás de la cantidad USDT.
      var limitsText = limitBits.length ? limitBits.join(' / ') : '';
      // dic 2026, pedido explícito del usuario: "el orden seria nombre
      // cantidad usdt minimo-maximo precio y margen" -- precio va pegado a
      // la izquierda de Margen (ya no después del puesto).
      // dic 2026, pedido explícito del usuario: "que yo pueda tener un botón
      // en cada nombre para aplicar la entrada según el % que me quiera
      // ganar... y ahí aplico y activo el bot" -- antes la fila ENTERA de
      // Venta era clickeable (sin ningún botón visible), ahora es un botón
      // explícito "Aplicar" (ver botApplyTop5Target: posiciona el precio
      // real contra este competidor Y, si el bot está apagado, pregunta
      // antes de prenderlo -- si ya está prendido, aplica directo).
      // dic 2026, pedido explícito del usuario: "en la pantalla top 5
      // tambien necesito el boton aplicar para que el bot ajuste el precio
      // de una... asi como sucede con la venta" -- mismo botón y misma
      // función genérica (botApplyTop5Target/botSetLiveMonitorForceTarget ya
      // escriben forcedTargetNick/forcedTargetPrice contra el anuncio real
      // que corresponda, sin importar el lado); el motor de Compra
      // (processBuyAds) ya sabe consumir ese campo, igual que Venta.
      var applyBtn = ((side === 'venta' || side === 'compra') && realId)
        ? ' <button type="button" class="dj-top5-apply-btn" onclick="event.stopPropagation();window.botApplyTop5Target(\'' + realId + '\', \'' + String(c.nickName || '').replace(/'/g, '') + '\', ' + Number(c.price) + ', this)" title="Posicionar el precio contra este competidor y activar el bot">Aplicar</button>'
        : '';
      return '<div class="dj-top5-row' + (qualifies ? ' dj-top5-qualify' : '') + '">' +
        '<span class="dj-top5-rank">' + (qualifies ? '✅' : '#' + (i + 1)) + '</span>' +
        '<span class="dj-top5-nick">' + escHtml(c.nickName || '') + '</span>' +
        '<span class="dj-top5-cap">' + capText + '</span>' +
        '<span class="dj-top5-limits">' + limitsText + '</span>' +
        '<span class="dj-top5-price" style="color:' + color + ';">' + Number(c.price).toFixed(dec) + '</span>' +
        marginHtml +
        applyBtn +
      '</div>';
    }).join('');
  }

  // Formatea el campo de monto libre con puntos de miles MIENTRAS se
  // escribe (ej. "300000" -> "300.000") -- pedido explícito del usuario.
  // Global porque se llama desde el atributo oninput inline del input.
  window.botFormatLimitInputValue = function(raw){
    var digits = String(raw).replace(/[^0-9]/g, '');
    if(!digits) return '';
    return Number(digits).toLocaleString('es-CL');
  };

  // Botón "Límite: X ▾" + panel de chips + monto libre, para UN lado
  // (side: 'venta' o 'compra'). Se repite igual en los dos cuadros, cada
  // uno con su propio estado.
  function botDjLimitsBlock(realId, side, currentLimit){
    var presetLimits = side === 'compra' ? [50000, 100000, 200000, 300000] : [200000, 300000, 500000, 1000000];
    // "quiero una opcion que pueda dejar el listar sin opcion... muestre la
    // lista principal de binance" (dic 2026, pedido explícito del usuario) --
    // chip "Todos" para volver a sin filtro (antes de esto no había forma de
    // deseleccionar un monto una vez elegido).
    var allActive = currentLimit == null;
    var chipsHtml = '<button type="button" class="dj-limit-chip' + (allActive ? ' active' : '') + '" onclick="window.botSetLiveMonitorLimit(\'' + realId + '\', \'' + side + '\', \'all\')">Todos</button>' +
      presetLimits.map(function(v){
      var active = currentLimit === v;
      return '<button type="button" class="dj-limit-chip' + (active ? ' active' : '') + '" onclick="window.botSetLiveMonitorLimit(\'' + realId + '\', \'' + side + '\', ' + v + ')">' + v.toLocaleString('es-CL') + '</button>';
    }).join('');
    var open = !!window.__liveMonitorLimitsOpen[realId + '_' + side];
    return '<div class="dj-box-limits dj-pad-limite">' +
      '<button type="button" class="dj-limits-btn" onclick="window.botToggleLiveMonitorLimits(\'' + realId + '\', \'' + side + '\')"><span class="dj-pad-label">Límite</span><span class="dj-pad-value">' + (currentLimit ? Number(currentLimit).toLocaleString('es-CL') : 'Todos') + ' ▾</span></button>' +
      '<div class="dj-limits-panel" style="' + (open ? '' : 'display:none;') + '">' +
        '<div class="dj-limits-chips">' + chipsHtml + '</div>' +
        '<input type="text" inputmode="numeric" class="dj-limits-input" placeholder="Otro monto…" oninput="this.value = window.botFormatLimitInputValue(this.value);" onkeydown="if(event.key===\'Enter\'){window.botSetLiveMonitorLimit(\'' + realId + '\', \'' + side + '\', this.value); this.value=\'\';}">' +
      '</div>' +
    '</div>';
  }

  // "Capital competidor: X ▾" -- mismo patrón visual que botDjLimitsBlock
  // (reusa exactamente las mismas clases CSS .dj-limits-*), para UN lado.
  // Filtra competidores de poca liquidez real de la búsqueda (dic 2026,
  // pedido explícito del usuario).
  function botDjCapitalBlock(realId, side, currentCapital){
    var presetCapitals = [100, 500, 1000, 5000];
    var chipsHtml = presetCapitals.map(function(v){
      var active = currentCapital === v;
      return '<button type="button" class="dj-limit-chip' + (active ? ' active' : '') + '" onclick="window.botSetLiveMonitorCapital(\'' + realId + '\', \'' + side + '\', ' + v + ')">' + v.toLocaleString('es-CL') + '</button>';
    }).join('');
    var open = !!window.__liveMonitorCapitalOpen[realId + '_' + side];
    return '<div class="dj-box-limits dj-pad-capital">' +
      '<button type="button" class="dj-limits-btn" onclick="window.botToggleLiveMonitorCapital(\'' + realId + '\', \'' + side + '\')"><span class="dj-pad-label">Capital</span><span class="dj-pad-value">' + (currentCapital ? Number(currentCapital).toLocaleString('es-CL') + ' USDT' : '—') + ' ▾</span></button>' +
      '<div class="dj-limits-panel" style="' + (open ? '' : 'display:none;') + '">' +
        '<div class="dj-limits-chips">' + chipsHtml + '</div>' +
        '<input type="text" inputmode="numeric" class="dj-limits-input" placeholder="Otro monto USDT…" oninput="this.value = window.botFormatLimitInputValue(this.value);" onkeydown="if(event.key===\'Enter\'){window.botSetLiveMonitorCapital(\'' + realId + '\', \'' + side + '\', this.value); this.value=\'\';}">' +
      '</div>' +
    '</div>';
  }

  // "Margen deseado: X% ▾" -- SOLO Compra. "buscar la oportunidad en base a
  // la ganancia que quiero buscar" (pedido explícito del usuario, dic
  // 2026): resalta en el Top 5 quién ya cumple (botDjTop5Rows) y
  // botRenderExploreLiveMonitor calcula aparte el precio de Venta
  // necesario si todavía nadie cumple.
  function botDjMarginBlock(realId, currentMarginPct){
    var presetMargins = [0.3, 0.5, 1, 2];
    var chipsHtml = presetMargins.map(function(v){
      var active = currentMarginPct === v;
      return '<button type="button" class="dj-limit-chip' + (active ? ' active' : '') + '" onclick="window.botSetLiveMonitorMarginPct(\'' + realId + '\', ' + v + ')">' + v + '%</button>';
    }).join('');
    var open = !!window.__liveMonitorMarginOpen[realId];
    return '<div class="dj-box-limits dj-pad-margen">' +
      '<button type="button" class="dj-limits-btn" onclick="window.botToggleLiveMonitorMargin(\'' + realId + '\')"><span class="dj-pad-label">Margen deseado</span><span class="dj-pad-value">' + (currentMarginPct != null ? currentMarginPct + '%' : '—') + ' ▾</span></button>' +
      '<div class="dj-limits-panel" style="' + (open ? '' : 'display:none;') + '">' +
        '<div class="dj-limits-chips">' + chipsHtml + '</div>' +
        '<input type="text" inputmode="decimal" class="dj-limits-input" placeholder="Otro % (ej. 0.8)…" onkeydown="if(event.key===\'Enter\'){window.botSetLiveMonitorMarginPct(\'' + realId + '\', this.value); this.value=\'\';}">' +
      '</div>' +
    '</div>';
  }

  // "Banco: Mercantil ▾" -- mismo patrón que Límite/Capital competidor
  // (pedido explícito del usuario: "ponlo al lado de capital competidor
  // ahi es donde tiene que ir"), al lado de "Capital competidor" en la fila
  // de Venta. Filtra el Top 5 de los DOS lados por ese método de pago
  // puntual -- ver botSetLiveMonitorBank.
  function botDjBankBlock(realId, selectedBank, bankOptions){
    var chipsHtml = bankOptions.map(function(b){
      var active = b === selectedBank;
      return '<button type="button" class="dj-limit-chip' + (active ? ' active' : '') + '" onclick="window.botSetLiveMonitorBank(\'' + realId + '\', \'' + String(b).replace(/'/g, '') + '\')">' + escHtml(b) + '</button>';
    }).join('');
    var open = !!window.__liveMonitorBankOpen[realId];
    return '<div class="dj-box-limits dj-pad-banco">' +
      '<button type="button" class="dj-limits-btn" onclick="window.botToggleLiveMonitorBank(\'' + realId + '\')"><span class="dj-pad-label">Banco</span><span class="dj-pad-value">' + (selectedBank ? escHtml(selectedBank) : '—') + ' ▾</span></button>' +
      '<div class="dj-limits-panel" style="' + (open ? '' : 'display:none;') + '">' +
        '<div class="dj-limits-chips">' + chipsHtml + '</div>' +
      '</div>' +
    '</div>';
  }

  // "Estrategia: Top 1 ▾" (dic 2026, pedido explícito del usuario: traspasar
  // la Configuración técnica a esta pantalla, al lado de Banco) -- mismo
  // patrón visual que Banco, mismo campo real botStrategy.
  function botDjStrategyBlock(realId, currentStrategy, isBuyAd){
    var options = [
      { v: 'top1', label: 'Top 1' },
      { v: 'top2', label: 'Top 2' },
      { v: 'top3', label: 'Top 3' },
      { v: 'spread', label: isBuyAd ? 'Precio fijo' : 'Spread fijo' }
    ];
    var chipsHtml = options.map(function(o){
      var active = currentStrategy === o.v;
      return '<button type="button" class="dj-limit-chip' + (active ? ' active' : '') + '" onclick="window.botSetLiveMonitorStrategy(\'' + realId + '\', \'' + o.v + '\')">' + o.label + '</button>';
    }).join('');
    var currentOpt = options.find(function(o){ return o.v === currentStrategy; });
    var open = !!window.__liveMonitorStrategyOpen[realId];
    return '<div class="dj-box-limits dj-pad-estrategia">' +
      '<button type="button" class="dj-limits-btn" onclick="window.botToggleLiveMonitorStrategy(\'' + realId + '\')"><span class="dj-pad-label">Estrategia</span><span class="dj-pad-value">' + (currentOpt ? currentOpt.label : '—') + ' ▾</span></button>' +
      '<div class="dj-limits-panel" style="' + (open ? '' : 'display:none;') + '">' +
        '<div class="dj-limits-chips">' + chipsHtml + '</div>' +
      '</div>' +
    '</div>';
  }

  // "Dif. top 1: 0.10 ▾" (dic 2026) -- mismo patrón que Límite/Capital
  // competidor (chips + monto libre), mismo campo real botTop1Diff (puntos
  // del fiat del anuncio, no %).
  function botDjTop1DiffBlock(realId, currentDiff, fiat){
    // dic 2026, pedido explícito del usuario: para Venta en VES los pasos
    // reales que usa son muchísimo más chicos que en CLP (0.001/0.005/0.01
    // puntos, no 0.05+) -- mismo campo real (botTop1Diff), solo cambian los
    // atajos de un toque según el fiat del anuncio.
    var presets = fiat === 'VES' ? [0, 0.001, 0.005, 0.01] : [0, 0.01, 0.05, 0.1, 0.2, 0.5];
    var chipsHtml = presets.map(function(v){
      var active = currentDiff != null && Math.abs(currentDiff - v) < 0.0001;
      return '<button type="button" class="dj-limit-chip' + (active ? ' active' : '') + '" onclick="window.botSetLiveMonitorTop1Diff(\'' + realId + '\', ' + v + ')">' + v + '</button>';
    }).join('');
    var open = !!window.__liveMonitorTop1DiffOpen[realId];
    return '<div class="dj-box-limits dj-pad-top1diff">' +
      '<button type="button" class="dj-limits-btn" onclick="window.botToggleLiveMonitorTop1Diff(\'' + realId + '\')"><span class="dj-pad-label">Dif. top 1</span><span class="dj-pad-value">' + (currentDiff != null ? currentDiff : '—') + ' ' + escHtml(fiat) + ' ▾</span></button>' +
      '<div class="dj-limits-panel" style="' + (open ? '' : 'display:none;') + '">' +
        '<div class="dj-limits-chips">' + chipsHtml + '</div>' +
        '<input type="text" inputmode="decimal" class="dj-limits-input" placeholder="' + (fiat === 'VES' ? 'Otro valor (ej. 0.002)…' : 'Otro valor (ej. 0.15)…') + '" onkeydown="if(event.key===\'Enter\'){window.botSetLiveMonitorTop1Diff(\'' + realId + '\', this.value); this.value=\'\';}">' +
      '</div>' +
    '</div>';
  }

  // "Diferencia de puntos: 0.2 ▾" / "Margen seguridad (%): 0.5 ▾" (dic 2026)
  // -- mismo campo real botSafeMarginPct que ya existe en Configuración; la
  // etiqueta cambia según el modo (Precio fuente: Competidor -> puntos del
  // fiat; Capacity/Manual -> % de margen), igual que ya hace el panel
  // técnico (ver isCompetitorModeView en botRenderExploreLiveMonitor).
  function botDjDiffPuntosBlock(realId, currentValue, label){
    var presets = [0.1, 0.2, 0.5, 1];
    var chipsHtml = presets.map(function(v){
      var active = currentValue != null && Math.abs(currentValue - v) < 0.0001;
      return '<button type="button" class="dj-limit-chip' + (active ? ' active' : '') + '" onclick="window.botSetLiveMonitorDiffPuntos(\'' + realId + '\', ' + v + ')">' + v + '</button>';
    }).join('');
    var open = !!window.__liveMonitorDiffPuntosOpen[realId];
    return '<div class="dj-box-limits dj-pad-diffpuntos">' +
      '<button type="button" class="dj-limits-btn" onclick="window.botToggleLiveMonitorDiffPuntos(\'' + realId + '\')"><span class="dj-pad-label">' + escHtml(label) + '</span><span class="dj-pad-value">' + (currentValue != null ? currentValue : '—') + ' ▾</span></button>' +
      '<div class="dj-limits-panel" style="' + (open ? '' : 'display:none;') + '">' +
        '<div class="dj-limits-chips">' + chipsHtml + '</div>' +
        '<input type="text" inputmode="decimal" class="dj-limits-input" placeholder="Otro valor…" onkeydown="if(event.key===\'Enter\'){window.botSetLiveMonitorDiffPuntos(\'' + realId + '\', this.value); this.value=\'\';}">' +
      '</div>' +
    '</div>';
  }

  // "Intervalo ciclo: 1 seg ▾" (dic 2026) -- mismo patrón de chips + valor
  // libre, mismo campo real botCycleInterval.
  function botDjCycleIntervalBlock(realId, currentValue){
    var presets = [1, 3, 5, 10];
    var chipsHtml = presets.map(function(v){
      var active = currentValue != null && currentValue === v;
      return '<button type="button" class="dj-limit-chip' + (active ? ' active' : '') + '" onclick="window.botSetLiveMonitorCycleInterval(\'' + realId + '\', ' + v + ')">' + v + '</button>';
    }).join('');
    var open = !!window.__liveMonitorCycleIntervalOpen[realId];
    return '<div class="dj-box-limits dj-pad-cycleinterval">' +
      '<button type="button" class="dj-limits-btn" onclick="window.botToggleLiveMonitorCycleInterval(\'' + realId + '\')"><span class="dj-pad-label">Intervalo ciclo</span><span class="dj-pad-value">' + (currentValue != null ? currentValue : '—') + ' seg ▾</span></button>' +
      '<div class="dj-limits-panel" style="' + (open ? '' : 'display:none;') + '">' +
        '<div class="dj-limits-chips">' + chipsHtml + '</div>' +
        '<input type="text" inputmode="numeric" class="dj-limits-input" placeholder="Otros segundos…" onkeydown="if(event.key===\'Enter\'){window.botSetLiveMonitorCycleInterval(\'' + realId + '\', this.value); this.value=\'\';}">' +
      '</div>' +
    '</div>';
  }

  // "Límite diferencia anuncios: 0.11% ▾" (dic 2026) -- mismo patrón, mismo
  // campo real botMinAdPriceDiffPct (Binance exige ≥0.1% de distancia entre
  // los propios anuncios).
  function botDjMinAdDiffBlock(realId, currentValue){
    var presets = [0, 0.1, 0.11, 0.15, 0.2];
    var chipsHtml = presets.map(function(v){
      var active = currentValue != null && Math.abs(currentValue - v) < 0.0001;
      return '<button type="button" class="dj-limit-chip' + (active ? ' active' : '') + '" onclick="window.botSetLiveMonitorMinAdDiff(\'' + realId + '\', ' + v + ')">' + v + '</button>';
    }).join('');
    var open = !!window.__liveMonitorMinAdDiffOpen[realId];
    return '<div class="dj-box-limits dj-pad-minaddiff">' +
      '<button type="button" class="dj-limits-btn" onclick="window.botToggleLiveMonitorMinAdDiff(\'' + realId + '\')"><span class="dj-pad-label">Dif. anuncios</span><span class="dj-pad-value">' + (currentValue != null ? currentValue : '—') + '% ▾</span></button>' +
      '<div class="dj-limits-panel" style="' + (open ? '' : 'display:none;') + '">' +
        '<div class="dj-limits-chips">' + chipsHtml + '</div>' +
        '<input type="text" inputmode="decimal" class="dj-limits-input" placeholder="Otro % (mín. 0.1)…" onkeydown="if(event.key===\'Enter\'){window.botSetLiveMonitorMinAdDiff(\'' + realId + '\', this.value); this.value=\'\';}">' +
      '</div>' +
    '</div>';
  }

  // "Precio fuente: Capacity ▾" (dic 2026, Compra) -- selector de 2 chips
  // (Capacity/Manual), mismo campo real botPriceSource. En Manual muestra
  // además el input de "Precio de referencia" (botManualRefPrice).
  function botDjPriceSourceBlock(realId, currentSource, manualRefPrice, fiat){
    var options = [{v:'capacity', label:'Capacity'}, {v:'manual', label:'Manual'}];
    var src = currentSource || 'capacity';
    var chipsHtml = options.map(function(o){
      var active = src === o.v;
      return '<button type="button" class="dj-limit-chip' + (active ? ' active' : '') + '" onclick="window.botSetLiveMonitorPriceSource(\'' + realId + '\', \'' + o.v + '\')">' + o.label + '</button>';
    }).join('');
    var open = !!window.__liveMonitorPriceSourceOpen[realId];
    var currentLabel = options.filter(function(o){ return o.v === src; })[0];
    var manualInput = (src === 'manual')
      ? ('<input type="text" inputmode="decimal" class="dj-limits-input" placeholder="Precio de referencia (' + escHtml(fiat) + ')" value="' + (manualRefPrice != null ? Number(manualRefPrice).toFixed(2) : '') + '" style="margin-top:6px;" onblur="window.botSetLiveMonitorManualRefPrice(\'' + realId + '\', this.value)" onkeydown="if(event.key===\'Enter\'){window.botSetLiveMonitorManualRefPrice(\'' + realId + '\', this.value);this.blur();}">')
      : '';
    return '<div class="dj-box-limits dj-pad-pricesource">' +
      '<button type="button" class="dj-limits-btn" onclick="window.botToggleLiveMonitorPriceSource(\'' + realId + '\')"><span class="dj-pad-label">Precio fuente</span><span class="dj-pad-value">' + (currentLabel ? currentLabel.label : '—') + ' ▾</span></button>' +
      '<div class="dj-limits-panel" style="' + (open ? '' : 'display:none;') + '">' +
        '<div class="dj-limits-chips">' + chipsHtml + '</div>' +
        manualInput +
      '</div>' +
    '</div>';
  }

  // Tarjeta "subir/bajar como el volumen" (dic 2026, pedido explícito del
  // usuario) -- − valor + , llama al setter real pasado por nombre
  // (botSetLiveMonitorBuyMarginPct/BuyCeiling/Commission, los mismos de
  // siempre), que ya guardan en el servidor y re-renderizan solos.
  function botDjStepperCard(realId, padClass, label, value, unit, decimals, step, setterFnName, minZero){
    var dec = decimals != null ? decimals : 2;
    var mult = Math.pow(10, dec);
    var v = (value != null && !isNaN(Number(value))) ? Number(value) : 0;
    var down = Math.round((v - step) * mult) / mult;
    if(minZero && down < 0) down = 0;
    var up = Math.round((v + step) * mult) / mult;
    var dispVal = value != null ? v.toFixed(dec) : '—';
    return '<div class="dj-stepper-card ' + padClass + '">' +
      '<div class="dj-pad-label">' + label + '</div>' +
      '<div class="dj-stepper-controls">' +
        '<button type="button" class="dj-stepper-btn" onclick="window.' + setterFnName + '(\'' + realId + '\', ' + down.toFixed(dec) + ')">−</button>' +
        '<span class="dj-pad-value">' + dispVal + (unit || '') + '</span>' +
        '<button type="button" class="dj-stepper-btn" onclick="window.' + setterFnName + '(\'' + realId + '\', ' + up.toFixed(dec) + ')">+</button>' +
      '</div>' +
    '</div>';
  }

  // "comision no tiene q llevar mas y menos solo se le puede escribir en
  // caso q se tenga q cambiar la comision" (dic 2026, pedido explícito del
  // usuario): a diferencia de Margen/Techo (que se ajustan seguido, por
  // eso +/-), la comisión casi nunca cambia -- sin botones, solo un campo
  // de texto que se guarda al tocar Enter o salir del campo.
  function botDjTextCard(realId, padClass, label, value, unit, decimals, setterFnName){
    var dec = decimals != null ? decimals : 2;
    var dispVal = value != null ? Number(value).toFixed(dec) : '';
    return '<div class="dj-stepper-card ' + padClass + '">' +
      '<div class="dj-pad-label">' + label + '</div>' +
      '<div class="dj-stepper-controls">' +
        '<input type="text" inputmode="decimal" class="dj-stepper-text-input" value="' + escHtml(dispVal) + '" onkeydown="if(event.key===\'Enter\'){this.blur();}" onchange="window.' + setterFnName + '(\'' + realId + '\', this.value)">' +
        (unit ? '<span class="dj-pad-unit">' + unit + '</span>' : '') +
      '</div>' +
    '</div>';
  }

  // "margen de seguridad tiene que ser de los q yo pueda sumar o resta + y -
  // y que tambien pueda escribir... similar a la comision de ves pero este
  // si tiene q tener + y -" (dic 2026, pedido explícito del usuario): mezcla
  // de botDjStepperCard (+/- de arriba) con botDjTextCard (campo editable)
  // -- a diferencia de Comisión (solo texto) y de Margen/Techo de Compra
  // (solo +/-), este pad necesita las dos formas de cambiarlo a la vez.
  function botDjStepperTextCard(realId, padClass, label, value, unit, decimals, step, setterFnName, minZero){
    var dec = decimals != null ? decimals : 2;
    var mult = Math.pow(10, dec);
    var v = (value != null && !isNaN(Number(value))) ? Number(value) : 0;
    var down = Math.round((v - step) * mult) / mult;
    if(minZero && down < 0) down = 0;
    var up = Math.round((v + step) * mult) / mult;
    var dispVal = value != null ? v.toFixed(dec) : '';
    return '<div class="dj-stepper-card ' + padClass + '">' +
      '<div class="dj-pad-label">' + label + '</div>' +
      '<div class="dj-stepper-controls">' +
        '<button type="button" class="dj-stepper-btn" onclick="window.' + setterFnName + '(\'' + realId + '\', ' + down.toFixed(dec) + ')">−</button>' +
        '<input type="text" inputmode="decimal" class="dj-stepper-text-input" value="' + escHtml(dispVal) + '" onkeydown="if(event.key===\'Enter\'){this.blur();}" onchange="window.' + setterFnName + '(\'' + realId + '\', this.value)">' +
        (unit ? '<span class="dj-pad-unit">' + unit + '</span>' : '') +
        '<button type="button" class="dj-stepper-btn" onclick="window.' + setterFnName + '(\'' + realId + '\', ' + up.toFixed(dec) + ')">+</button>' +
      '</div>' +
    '</div>';
  }

  // "Margen seguridad (%): 1.46 ▾" (dic 2026, Compra) -- campo real
  // botPriceFloorPct (NO botSafeMarginPct, ese es el Techo máximo de abajo).
  function botDjBuyMarginPctBlock(realId, currentValue){
    var presets = [0.5, 1, 1.5, 2];
    var chipsHtml = presets.map(function(v){
      var active = currentValue != null && Math.abs(currentValue - v) < 0.0001;
      return '<button type="button" class="dj-limit-chip' + (active ? ' active' : '') + '" onclick="window.botSetLiveMonitorBuyMarginPct(\'' + realId + '\', ' + v + ')">' + v + '%</button>';
    }).join('');
    var open = !!window.__liveMonitorBuyMarginOpen[realId];
    return '<div class="dj-box-limits dj-pad-buymargin">' +
      '<button type="button" class="dj-limits-btn" onclick="window.botToggleLiveMonitorBuyMargin(\'' + realId + '\')"><span class="dj-pad-label">Margen seguridad</span><span class="dj-pad-value">' + (currentValue != null ? currentValue + '%' : '—') + ' ▾</span></button>' +
      '<div class="dj-limits-panel" style="' + (open ? '' : 'display:none;') + '">' +
        '<div class="dj-limits-chips">' + chipsHtml + '</div>' +
        '<input type="text" inputmode="decimal" class="dj-limits-input" placeholder="Otro % (ej. 0.8)…" onkeydown="if(event.key===\'Enter\'){window.botSetLiveMonitorBuyMarginPct(\'' + realId + '\', this.value); this.value=\'\';}">' +
      '</div>' +
    '</div>';
  }

  // "Techo máximo: 1078.40 ▾" (dic 2026, Compra) -- campo real
  // botSafeMarginPct, acá un PRECIO ABSOLUTO (nunca pagar más que esto).
  // Sin chips (un precio cambia todos los días) -- solo campo libre.
  function botDjBuyCeilingBlock(realId, currentValue, fiat){
    var open = !!window.__liveMonitorBuyCeilingOpen[realId];
    var dispVal = currentValue != null ? Number(currentValue).toFixed(2) : '';
    return '<div class="dj-box-limits dj-pad-ceiling">' +
      '<button type="button" class="dj-limits-btn" onclick="window.botToggleLiveMonitorBuyCeiling(\'' + realId + '\')"><span class="dj-pad-label">Techo máximo</span><span class="dj-pad-value">' + (currentValue != null ? dispVal : '—') + ' ▾</span></button>' +
      '<div class="dj-limits-panel" style="' + (open ? '' : 'display:none;') + '">' +
        '<input type="text" inputmode="decimal" class="dj-limits-input" placeholder="Ej. 1078.40" value="' + escHtml(dispVal) + '" onkeydown="if(event.key===\'Enter\'){window.botSetLiveMonitorBuyCeiling(\'' + realId + '\', this.value);}">' +
        '<span class="help-text" style="font-size:9px;color:#5b6b85;display:block;margin-top:4px;">' + escHtml(fiat) + ' -- nunca pagás más que esto</span>' +
      '</div>' +
    '</div>';
  }

  // "Comisión: 0.14% ▾" (dic 2026, Compra) -- campo real botCommissionPct.
  function botDjCommissionBlock(realId, currentValue){
    var presets = [0.1, 0.14, 0.175, 0.2];
    var chipsHtml = presets.map(function(v){
      var active = currentValue != null && Math.abs(currentValue - v) < 0.0001;
      return '<button type="button" class="dj-limit-chip' + (active ? ' active' : '') + '" onclick="window.botSetLiveMonitorCommission(\'' + realId + '\', ' + v + ')">' + v + '%</button>';
    }).join('');
    var open = !!window.__liveMonitorCommissionOpen[realId];
    return '<div class="dj-box-limits dj-pad-commission">' +
      '<button type="button" class="dj-limits-btn" onclick="window.botToggleLiveMonitorCommission(\'' + realId + '\')"><span class="dj-pad-label">Comisión</span><span class="dj-pad-value">' + (currentValue != null ? currentValue + '%' : '—') + ' ▾</span></button>' +
      '<div class="dj-limits-panel" style="' + (open ? '' : 'display:none;') + '">' +
        '<div class="dj-limits-chips">' + chipsHtml + '</div>' +
        '<input type="text" inputmode="decimal" class="dj-limits-input" placeholder="Otro % (ej. 0.16)…" onkeydown="if(event.key===\'Enter\'){window.botSetLiveMonitorCommission(\'' + realId + '\', this.value); this.value=\'\';}">' +
      '</div>' +
    '</div>';
  }

  // "Capital min.: 500 USDT ▾" (dic 2026, Compra) -- campo real
  // botMinCompetitorCapital (filtro real del anuncio, distinto del chip
  // "Capital" del Explorador que solo filtra la búsqueda local).
  function botDjMinCompetitorCapitalBlock(realId, currentValue){
    var presets = [100, 200, 500, 1000];
    var chipsHtml = presets.map(function(v){
      var active = currentValue != null && currentValue === v;
      return '<button type="button" class="dj-limit-chip' + (active ? ' active' : '') + '" onclick="window.botSetLiveMonitorMinCompetitorCapital(\'' + realId + '\', ' + v + ')">' + v.toLocaleString('es-CL') + '</button>';
    }).join('');
    var open = !!window.__liveMonitorMinCompetitorCapitalOpen[realId];
    return '<div class="dj-box-limits dj-pad-mincompcapital">' +
      '<button type="button" class="dj-limits-btn" onclick="window.botToggleLiveMonitorMinCompetitorCapital(\'' + realId + '\')"><span class="dj-pad-label">Capital min.</span><span class="dj-pad-value">' + (currentValue ? Number(currentValue).toLocaleString('es-CL') + ' USDT' : 'Sin filtro') + ' ▾</span></button>' +
      '<div class="dj-limits-panel" style="' + (open ? '' : 'display:none;') + '">' +
        '<div class="dj-limits-chips">' + chipsHtml + '</div>' +
        '<input type="text" inputmode="numeric" class="dj-limits-input" placeholder="Otro monto USDT…" onkeydown="if(event.key===\'Enter\'){window.botSetLiveMonitorMinCompetitorCapital(\'' + realId + '\', this.value); this.value=\'\';}">' +
      '</div>' +
    '</div>';
  }

  // "Monto lista: 50.000 ▾" (dic 2026, Compra) -- campo real
  // botCompeteTransAmount. "monto de lista no sale para seleccionar solo se
  // puede escribir" (pedido explícito del usuario): se agregan chips de
  // montos típicos (100.000/300.000/500.000), igual que el resto de los
  // pads -- el campo libre sigue ahí para cualquier otro monto.
  function botDjCompeteTransAmountBlock(realId, currentValue){
    var presets = [50000, 100000, 300000, 500000];
    // "quiero una opcion que pueda dejar el listar sin opcion... muestre la
    // lista principal de binance" (dic 2026, pedido explícito del usuario) --
    // chip "Todos" explícito para volver a sin filtro de un click.
    var allActive = currentValue == null;
    var chipsHtml = '<button type="button" class="dj-limit-chip' + (allActive ? ' active' : '') + '" onclick="window.botSetLiveMonitorCompeteTransAmount(\'' + realId + '\', \'\')">Todos</button>' +
      presets.map(function(v){
      var active = currentValue != null && Number(currentValue) === v;
      return '<button type="button" class="dj-limit-chip' + (active ? ' active' : '') + '" onclick="window.botSetLiveMonitorCompeteTransAmount(\'' + realId + '\', ' + v + ')">' + v.toLocaleString('es-CL') + '</button>';
    }).join('');
    var open = !!window.__liveMonitorCompeteTransAmountOpen[realId];
    return '<div class="dj-box-limits dj-pad-competetrans">' +
      '<button type="button" class="dj-limits-btn" onclick="window.botToggleLiveMonitorCompeteTransAmount(\'' + realId + '\')"><span class="dj-pad-label">Monto lista</span><span class="dj-pad-value">' + (currentValue ? Number(currentValue).toLocaleString('es-CL') : 'Todos') + ' ▾</span></button>' +
      '<div class="dj-limits-panel" style="' + (open ? '' : 'display:none;') + '">' +
        '<div class="dj-limits-chips">' + chipsHtml + '</div>' +
        '<input type="text" inputmode="numeric" class="dj-limits-input" placeholder="Ej: 50.000 (vacío = todos)" value="' + (currentValue ? Number(currentValue).toLocaleString('es-CL') : '') + '" oninput="window.botFormatAdTransAmountInput(this)" onkeydown="if(event.key===\'Enter\'){window.botSetLiveMonitorCompeteTransAmount(\'' + realId + '\', this.value);}">' +
      '</div>' +
    '</div>';
  }

  // "Filtrar pago: Todos ▾" (dic 2026, Compra) -- campo real
  // botCompetePayTypes ("all"/"match").
  function botDjPayTypeBlock(realId, currentValue){
    var options = [{v:'all', label:'Todos'}, {v:'match', label:'Mismos del anuncio'}];
    // dic 2026, bug real reportado por el usuario: el valor guardado de
    // verdad casi siempre es un ARRAY (["all"] o ["__match_ad__"], el
    // formato que de verdad usa el motor -- ver botSaveAdCfgField), no el
    // string suelto "all"/"match" que escribía el select viejo. Antes esto
    // comparaba el array entero contra 'all', nunca coincidía, y la
    // etiqueta siempre quedaba en "—" aunque sí hubiera una opción elegida.
    var rawCur = Array.isArray(currentValue) ? currentValue[0] : currentValue;
    var cur = rawCur === '__match_ad__' ? 'match' : (rawCur || 'all');
    var chipsHtml = options.map(function(o){
      var active = cur === o.v;
      return '<button type="button" class="dj-limit-chip' + (active ? ' active' : '') + '" onclick="window.botSetLiveMonitorPayType(\'' + realId + '\', \'' + o.v + '\')">' + o.label + '</button>';
    }).join('');
    var open = !!window.__liveMonitorPayTypeOpen[realId];
    var currentLabel = options.filter(function(o){ return o.v === cur; })[0];
    return '<div class="dj-box-limits dj-pad-paytype">' +
      '<button type="button" class="dj-limits-btn" onclick="window.botToggleLiveMonitorPayType(\'' + realId + '\')"><span class="dj-pad-label">Filtrar pago</span><span class="dj-pad-value">' + (currentLabel ? currentLabel.label : '—') + ' ▾</span></button>' +
      '<div class="dj-limits-panel" style="' + (open ? '' : 'display:none;') + '">' +
        '<div class="dj-limits-chips">' + chipsHtml + '</div>' +
      '</div>' +
    '</div>';
  }

  // "Excluir comerciantes"/"Comerciantes con los que puedo igualar precio"
  // (dic 2026) -- a diferencia de los demás pads, estos dos no tienen un
  // valor escalar: son listas que se eligen de un modal (ya existente,
  // window.botOpenExcludeMerchantsModal) -- acá solo un acceso directo a
  // ESE MISMO modal, sin panel propio ni campo libre.
  function botDjMerchantsPadBlock(realId, label, mode, colorClass, count){
    var valueText = count > 0 ? (count + ' elegido' + (count === 1 ? '' : 's')) : 'Ninguno';
    return '<div class="dj-box-limits ' + colorClass + '">' +
      '<button type="button" class="dj-limits-btn" onclick="window.botOpenExcludeMerchantsModal(\'' + realId + '\'' + (mode === 'match' ? ',\'match\'' : '') + ')"><span class="dj-pad-label">' + escHtml(label) + '</span><span class="dj-pad-value">' + valueText + '</span></button>' +
    '</div>';
  }

  // dic 2026, pedido explícito del usuario: el monitor "En vivo" es ahora
  // parte FIJA de la tarjeta del anuncio (ver el div adLiveMonitor_${realId}
  // en botRenderAdPill), no un div adentro del resultado del Explorador --
  // así sobrevive a que la tarjeta se vuelva a dibujar (ej. al prender/
  // apagar el anuncio, que antes lo borraba por completo).
  //
  // Dos "cuadros", cada uno con su propio límite y su propio Top 5:
  // VENTA (venta actual, con quién está compitiendo, hasta dónde se puede
  // bajar el anuncio -- lastSafeFloor, el piso REAL que ya calcula
  // engine.ts cada ciclo) y COMPRA (el piso elegido al aplicar la
  // estrategia, con quién está compitiendo, y hasta dónde se podría subir
  // -- este último es un ESTIMADO, no un valor real del motor: no existe
  // (todavía) un "techo" persistido para el lado Compra de ESTE anuncio de
  // Venta, así que se calcula desde el margen que el usuario ya eligió al
  // aplicar la estrategia, proyectado sobre el precio de venta actual).
  // "Compitiendo (venta)"/"Compitiendo (compra)" se recalculan según el
  // LÍMITE elegido en cada cuadro (el #1 del Top 5 para ese límite); hasta
  // que ese dato llegue, Venta muestra el competidor que el motor real está
  // siguiendo ahora mismo (lastTargetNick/lastTargetPrice) como dato
  // inicial rápido.
  //
  // Acepta realId (string) o el objeto `a` del anuncio con datos frescos ya
  // incluidos -- botRefreshAdPrices (más abajo) llama con el objeto
  // completo cada ~12s; el resto de los call sites solo tiene el id.
  // dic 2026, pedido explícito del usuario: "quiero que esa pantalla... me
  // salga sin necesidad de buscar una estrategia... eliminar todos esos
  // pasos" -- para anuncios de VENTA el Explorador (buscar → tabla →
  // aplicar) se reemplaza del todo por este cuadro "En vivo", que ahora se
  // muestra SIEMPRE (no hace falta aplicar nada antes) y cuyos propios
  // controles (Límite, Capital competidor, Margen deseado) configuran el
  // anuncio real directo, al tocarlos -- ver botSetLiveMonitorLimit/
  // botSetLiveMonitorCapital/botSetLiveMonitorMarginPct más abajo. Alcance
  // confirmado con el usuario: "Solo Venta por ahora" -- Compra sigue
  // exactamente igual que antes (botRenderBuyExploreLiveMonitorLegacy).
  window.botRenderExploreLiveMonitor = function(realIdOrAd){
    var realId = typeof realIdOrAd === 'object' ? String(realIdOrAd.id) : String(realIdOrAd);
    var liveAd = typeof realIdOrAd === 'object' ? realIdOrAd : null;
    var el = document.getElementById('adLiveMonitor_' + realId);
    if(!el) return;
    var pillEl = document.querySelector('.bot-ad-pill[data-ad-real-id="' + realId + '"]');
    var isBuyAd = pillEl && pillEl.getAttribute('data-ad-tradetype') === 'BUY';

    // applied nunca es null (botLiveMonitorGetApplied devuelve {} si no hay
    // nada guardado todavía) -- arranca vacío, esperando que se elija un
    // Límite en cada lado (Venta y Compra), como confirmó el usuario.
    var applied = botLiveMonitorGetApplied(realId);
    var fiat = getAdFiat(realId);
    var dec = (typeof priceDecimalsFor === 'function') ? priceDecimalsFor(fiat) : 2;

    // "Banco" (dic 2026, pedido explícito del usuario): selector único (al
    // lado de donde se mueve el ecualizador) para ver el Top 5 de un método
    // de pago puntual -- "ahorita por defecto que siempre tenga Mercantil
    // porque es el banco que uso". Se arma con los métodos de pago reales
    // ya configurados en el anuncio (liveAd.paymentMethods). Se cachea para
    // que un render sin liveAd (ej. tras el fetch del Top 5) no pierda la
    // lista.
    window.__liveMonitorBankOptions = window.__liveMonitorBankOptions || {};
    if(liveAd && Array.isArray(liveAd.paymentMethods) && liveAd.paymentMethods.length){
      window.__liveMonitorBankOptions[realId] = liveAd.paymentMethods.filter(Boolean);
    }
    var bankOptions = (window.__liveMonitorBankOptions[realId] || []).slice();
    // "la configuracion que sale es la de ves, la de clp no sale" (dic 2026,
    // pedido explícito del usuario): Mercantil/Banco de Venezuela son bancos
    // de VES -- antes se forzaban SIEMPRE como opción, sin mirar la moneda
    // del anuncio, así que un anuncio CLP real (que nunca tiene esos bancos)
    // terminaba mostrándolos igual. Ahora solo se agregan para anuncios VES.
    if(fiat === 'VES'){
      if(!bankOptions.some(function(b){ return /mercantil/i.test(b); })) bankOptions.push('Mercantil');
      if(!bankOptions.some(function(b){ return /banco de venezuela/i.test(b); })) bankOptions.push('Banco de Venezuela');
    }else if(fiat === 'CLP'){
      // dic 2026, pedido explícito del usuario: "tiene que salir los banco
      // de chile... te recomiendo poner solamente banco estado, bci, banco
      // de chile y santander" -- el pad "Banco" es exploratorio (solo
      // cambia qué Top 5 se mira en pantalla), así que conviene una lista
      // fija de los 4 bancos reales del negocio en CLP, no solo los que
      // trae configurados ESTE anuncio puntual (ej. el de Banco Estado solo
      // trae "BancoEstado" en paymentMethods -- con eso nunca se podría ver
      // el Top 5 de los otros 3 bancos desde ahí).
      // "pon la opcion de todos para cuando quiera ver la lista principal"
      // (dic 2026, pedido explícito del usuario) -- "Todos" va primero
      // para que sea el default (bankOptions[0]) y vuelve a mostrar el
      // Top 5 general, sin filtrar por un banco puntual (ver el chequeo
      // de 'Todos' en botFetchLiveMonitorTop5, más abajo).
      bankOptions = ['Todos', 'BancoEstado', 'BCIChile', 'BancodeChile', 'BancoSantanderChile'];
    }
    var selectedBank = applied.bankFilter;
    // Si el filtro guardado (localStorage, por anuncio) no es ninguno de los
    // bancos reales de ESTE anuncio -- por ejemplo quedó "Mercantil" de
    // antes de este arreglo, en un anuncio CLP -- se descarta y se elige de
    // nuevo un default que sí exista acá.
    if(selectedBank && bankOptions.indexOf(selectedBank) === -1) selectedBank = null;
    if(!selectedBank) selectedBank = (fiat === 'VES' ? bankOptions.find(function(b){ return /mercantil/i.test(b); }) : null) || bankOptions[0];
    if(applied.bankFilter !== selectedBank && selectedBank){
      applied.bankFilter = selectedBank;
      botLiveMonitorSetApplied(realId, applied);
    }

    // "Activar la estrategia y el bot desde esa pantalla en vivo" (dic 2026,
    // pedido explícito del usuario) -- mismos 2 switches que ya existen en
    // el encabezado de la tarjeta (Bot / Anuncio), reusando EXACTAMENTE las
    // mismas funciones reales (window.botToggleAdMain/window.toggleAdOnline)
    // -- esto es solo un acceso directo, no una lógica nueva.
    if(liveAd){
      window.__liveMonitorAdState[realId] = {
        id: liveAd.id,
        adId: liveAd.adId || '',
        // "quiero q los anuncios tengan su nombre" (dic 2026, pedido
        // explícito del usuario): el campo nickname ya existe (se guarda
        // con renameBotAd/"Nombre del anuncio" del menú "⋯") pero la
        // pantalla DJ nunca lo mostraba -- solo la tarjeta vieja de
        // "Anuncios". Se captura acá para poder mostrarlo junto a "En vivo".
        nickname: liveAd.nickname || '',
        botEnabled: liveAd.botEnabled === true,
        adOnline: liveAd.status === 'online' || liveAd.status === 'active',
        fromBinance: !!liveAd.fromBinance,
        tradeType: liveAd.tradeType || 'SELL',
        botStrategy: liveAd.botStrategy || 'top1',
        botTop1Diff: liveAd.botTop1Diff != null ? Number(liveAd.botTop1Diff) : null,
        botSafeMarginPct: liveAd.botSafeMarginPct != null ? Number(liveAd.botSafeMarginPct) : null,
        botCycleInterval: liveAd.botCycleInterval != null ? Number(liveAd.botCycleInterval) : null,
        botMinAdPriceDiffPct: liveAd.botMinAdPriceDiffPct != null ? Number(liveAd.botMinAdPriceDiffPct) : null,
        botExcludedMerchants: Array.isArray(liveAd.botExcludedMerchants) ? liveAd.botExcludedMerchants : [],
        botMatchAllowedMerchants: Array.isArray(liveAd.botMatchAllowedMerchants) ? liveAd.botMatchAllowedMerchants : [],
        amount: liveAd.amount != null ? Number(liveAd.amount) : null,
        asset: liveAd.asset || 'USDT',
        minAmount: liveAd.minAmount != null ? Number(liveAd.minAmount) : null,
        maxAmount: liveAd.maxAmount != null ? Number(liveAd.maxAmount) : null,
        botQtyManualTarget: liveAd.botQtyManualTarget != null ? Number(liveAd.botQtyManualTarget) : null,
        // dic 2026, pedido explícito del usuario: migrar el resto de la
        // Configuración de Compra (Precio fuente, Techo máximo, Comisión,
        // Capital min competidor, Competir en lista de monto, Filtrar pago)
        // -- mismos campos reales de siempre, ninguno nuevo.
        botPriceSource: liveAd.botPriceSource || 'capacity',
        botManualRefPrice: liveAd.botManualRefPrice != null ? Number(liveAd.botManualRefPrice) : null,
        botPriceFloorPct: liveAd.botPriceFloorPct != null ? Number(liveAd.botPriceFloorPct) : null,
        botCommissionPct: liveAd.botCommissionPct != null ? Number(liveAd.botCommissionPct) : null,
        botMinCompetitorCapital: liveAd.botMinCompetitorCapital != null ? Number(liveAd.botMinCompetitorCapital) : null,
        botCompeteTransAmount: liveAd.botCompeteTransAmount != null ? Number(liveAd.botCompeteTransAmount) : null,
        botCompetePayTypes: liveAd.botCompetePayTypes || null
      };
    }
    var adState = window.__liveMonitorAdState[realId] || {};

    // "Ahora vamos con la configuracion de compra... los mismos platos...
    // en el de compra solo deben ir las opciones que salen en la
    // configuracion de compra, ninguna mas" (dic 2026, pedido explícito del
    // usuario): a diferencia de Venta, acá NO hay celdas en vivo (no hay
    // "Compitiendo (compra)"/"Hasta dónde subir" -- esos datos ni siquiera
    // se guardan hoy en la base para Compra, confirmado leyendo
    // processBuyAds en engine.ts; el usuario decidió explícitamente no
    // tocar el motor de precios para esto). La pantalla del medio solo
    // repite Límite mín/máx + Cantidad a comprar + Balance (mismos campos
    // reales minAmount/maxAmount/botQtyManualTarget, mismos setters Dj ya
    // construidos para Venta). Primer incremento de pads migrados: los que
    // ya tienen función Dj genérica y reusable sin escribir lógica nueva
    // (Estrategia, Diferencia top1, Margen de seguridad(%), Intervalo
    // ciclo, Dif. anuncios, Excluir, Igualar precio). El resto (Precio
    // fuente, Comisión, Capital min competidor, Competir en lista de monto,
    // Filtrar pago) sigue en la Configuración vieja de abajo -- "vamos
    // armando" paso a paso, igual que se hizo con Venta.
    if(isBuyAd){
      var adStateReadyBuy = !!(adState.id || adState.adId);
      var botCtrlHtmlBuy = adStateReadyBuy
        ? ('<button type="button" class="dj-ctrl-btn ' + (adState.botEnabled ? 'dj-ctrl-on' : 'dj-ctrl-off') + '" onclick="event.stopPropagation();window.botToggleAdMain(\'' + escHtml(String(adState.id || '')) + '\',\'' + escHtml(adState.adId || '') + '\',' + (!adState.botEnabled) + ',\'' + (adState.tradeType || 'BUY') + '\')">🤖 Bot: ' + (adState.botEnabled ? 'ON' : 'OFF') + '</button>')
        : '<button type="button" class="dj-ctrl-btn" disabled>🤖 Bot: …</button>';
      var adOnlineNowBuy = adStateReadyBuy && adState.fromBinance && adState.adOnline;
      var adEqHtmlBuy = (adStateReadyBuy && adState.fromBinance)
        ? ('<span class="dj-eq' + (adOnlineNowBuy ? '' : ' dj-eq-paused') + '" style="margin-left:0;"><span></span><span></span><span></span><span></span><span></span></span>')
        : '';
      var adCtrlHtmlBuy = (adStateReadyBuy && adState.fromBinance)
        ? ('<button type="button" class="dj-ctrl-btn ' + (adState.adOnline ? 'dj-ctrl-on' : 'dj-ctrl-off') + '" onclick="event.stopPropagation();window.toggleAdOnline(\'binance\',\'' + escHtml(adState.adId || '') + '\',' + (!adState.adOnline) + ',this)">📢 Anuncio: ' + (adState.adOnline ? 'ON' : 'OFF') + '</button>' + adEqHtmlBuy)
        : '';
      // "estos 2 botones ponlos uno al lado del otro al final justo ahi
      // donde esta la calculadora" (dic 2026, pedido explícito del
      // usuario): el margin-left:auto vivía en el botón "⋯" individual, así
      // que el espacio libre se absorbía ANTES de él, dejando a la
      // calculadora empujada todavía más a la derecha con un hueco enorme
      // en el medio -- ahora el auto-margin va en el contenedor que los
      // envuelve a los DOS juntos, para que viajen pegados al final.
      var adMenuBtnBuy = '<button type="button" class="dj-topmeta-menu" onclick="event.stopPropagation();window.botToggleAdMenu(\'' + realId + '\', event);">⋯</button>';
      var adCalcBtnBuy = '<button type="button" class="dj-topmeta-menu" onclick="event.stopPropagation();window.botToggleAdCalc(\'' + realId + '\');">🧮</button>';
      // "estos 3 botones vamos a meterlos al diseño nuevo... pudieran ir al
      // lado de los 3 puntos hacia la izquierda pero sin palabras" (dic
      // 2026, pedido explícito del usuario): mismas 3 funciones globales de
      // siempre (window.botToggleMarketStrength/botSyncNow/botPanelNewAd,
      // antes en el header viejo de "Anuncios"), ahora solo ícono, al lado
      // de "⋯"/"🧮".
      var djGlobalToolsBtnsBuy = '<button type="button" class="dj-topmeta-menu" onclick="event.stopPropagation();window.botToggleMarketStrength()" title="Fuerza del mercado">📊</button>' +
        '<button type="button" class="dj-topmeta-menu" onclick="event.stopPropagation();window.botSyncNow()" title="Sincronizar">↻</button>' +
        '<button type="button" class="dj-topmeta-menu" onclick="event.stopPropagation();window.botPanelNewAd()" title="Nuevo anuncio">+</button>';
      var controlsRowBuy = '<div class="dj-ctrl-row">' + botCtrlHtmlBuy + adCtrlHtmlBuy + '<div class="dj-ctrl-end-group" style="margin-left:auto;display:flex;gap:10px;">' + djGlobalToolsBtnsBuy + adMenuBtnBuy + adCalcBtnBuy + '</div></div>';

      var topMetaAmountBuy = adState.amount != null ? (fmtFlex(adState.amount) + ' ' + (adState.asset || 'USDT')) : '—';
      var topMetaMinValBuy = (adState.minAmount != null && adState.minAmount > 0) ? fmtInt(adState.minAmount) : '';
      var topMetaMaxValBuy = (adState.maxAmount != null && adState.maxAmount > 0) ? fmtInt(adState.maxAmount) : '';
      var topMetaQtyValBuy = (adState.botQtyManualTarget != null && adState.botQtyManualTarget > 0) ? fmtInt(adState.botQtyManualTarget) : '';
      var topMetaBalanceInlineBuy = '<span class="dj-topmeta-balance-inline"><span class="dj-topmeta-label">Balance</span><span class="dj-topmeta-value" id="botAdAmountDj_' + realId + '">' + topMetaAmountBuy + '</span><span class="dj-topmeta-sync" onclick="event.stopPropagation();botSyncQuantity(\'' + realId + '\')" title="Sincronizar saldo">⟳</span></span>';
      // "esto ya podemos quitarlo... toda la configuracion se supone que
      // funciona en el panel nuevo" (dic 2026, pedido explícito del
      // usuario): antes esto solo se mostraba para VES -- un anuncio en CLP
      // se quedaba sin forma de editar el límite real una vez que se oculta
      // el formulario viejo (más abajo). Se saca el candado de VES para que
      // Límite mín/máx viva acá para CUALQUIER moneda, igual que ya pasa con
      // el resto de los campos.
      var topMetaLimitsFieldsBuy =
        '<div class="dj-topmeta-item dj-topmeta-edit"><span class="dj-topmeta-label">Límite mín</span><input class="dj-topmeta-edit-input" id="adCfg_' + realId + '_MinAmountDj" type="text" inputmode="numeric" value="' + topMetaMinValBuy + '" placeholder="Ej: 50.000" onfocus="this.select()" oninput="window.botFormatAdTransAmountInput(this)" onchange="window.botDjSetMinAmount(\'' + realId + '\', this.value)">' + topMetaBalanceInlineBuy + '</div>' +
        '<div class="dj-topmeta-item dj-topmeta-edit"><span class="dj-topmeta-label">Límite máx</span><input class="dj-topmeta-edit-input" id="adCfg_' + realId + '_MaxAmountDj" type="text" inputmode="numeric" value="' + topMetaMaxValBuy + '" placeholder="Ej: 900.000" onfocus="this.select()" oninput="window.botFormatAdTransAmountInput(this)" onchange="window.botDjSetMaxAmount(\'' + realId + '\', this.value)"></div>';
      // "organiza esto por favor compra ves onze" (dic 2026, pedido
      // explícito del usuario): mismo arreglo que ya se hizo para Venta
      // ("ordena esta parte por favor para q se vea mejor") -- Límite mín
      // (con Balance apilado abajo) salía más alto que Límite máx/Cantidad.
      // Se reusa la misma clase "dj-topmeta-row-venta" (nombre histórico,
      // ya no exclusivo de Venta) para parejar ancho y alto acá también.
      var topMetaRowBuy = '<div class="dj-topmeta-row dj-topmeta-row-venta">' +
        topMetaLimitsFieldsBuy +
        '<div class="dj-topmeta-item dj-topmeta-edit"><span class="dj-topmeta-label">Cantidad</span><span style="display:flex;align-items:center;gap:4px;"><input class="dj-topmeta-edit-input" id="adCfg_' + realId + '_QtyManualTargetDj" type="text" inputmode="numeric" value="' + topMetaQtyValBuy + '" placeholder="Max: ' + topMetaAmountBuy + '" onfocus="this.select()" oninput="window.botFormatAdTransAmountInput(this)" onchange="window.botDjSetQtyManualTarget(\'' + realId + '\', this.value)"><button type="button" class="dj-topmeta-max-btn" onclick="event.stopPropagation();window.botDjSetQtyManualMax(\'' + realId + '\')">Max</button></span></div>' +
      '</div>';

      // "no veo la pantalla de competidores en vivo" (dic 2026, pedido
      // explícito del usuario tras ver el primer armado): esto NO necesita
      // tocar engine.ts -- es el mismo Top 5 que ya se pide siempre para
      // Venta (fetch 100% del lado del cliente, directo del mercado
      // público), nunca se había agregado acá. Se pide igual que en el
      // bloque de Venta, más abajo en esta misma función.
      var top5DataBuy = window.__liveMonitorTop5[realId];
      botEnsureLiveMonitorTop5Timer(realId);
      // "en compra onze ves no me sale el margen... ese precio [Capacity o
      // Manual, el que venga de Precio fuente] es la base para calcular el
      // margen" (dic 2026, pedido explícito del usuario): antes se pasaba
      // refPrice=null acá a propósito (todavía no existía esta base), así
      // que la columna Margen Ganancia salía siempre "—". Se usa la misma
      // función que ya calcula el precio de referencia real de Compra
      // (botGetBuyRefPriceSync: Capacity activo o el Precio de referencia
      // manual, según el modo elegido en "Precio fuente").
      var buyRefPriceForTop5 = botGetBuyRefPriceSync(realId);
      var top5CompraHtmlBuy = '<div class="dj-top5" style="margin-top:8px;"><div class="dj-cell-label" style="color:#ffb627;">Top 5 competidores (compra)</div>' + botDjTop5Rows(top5DataBuy ? top5DataBuy.compra : null, dec, '#ffb627', null, fiat, 'compra', buyRefPriceForTop5, realId) + '</div>';

      // "necesito que salga tambien precio compra actual, competidor compra,
      // hasta donde puede subir" (dic 2026, pedido explícito del usuario,
      // mismo diseño que las 3 celdas de Venta) -- lastBuyTargetNick/
      // lastBuyTargetPrice/lastBuyCeiling ahora se guardan cada ciclo en
      // processBuyAds (engine.ts), igual que Venta ya hace con
      // lastTargetNick/lastTargetPrice/lastSafeFloor. Mismo patrón: si ya
      // llegó el Top 5 de Compra, usa el #1 (más actualizado); si no, cae al
      // último valor que el motor guardó.
      var liveSpanBuy = document.getElementById('botAdPrice_' + realId);
      var buyLiveParsed = liveAd && liveAd.price != null ? Number(liveAd.price) : (liveSpanBuy ? parseFloat(liveSpanBuy.textContent) : NaN);
      var buyLive = !isNaN(buyLiveParsed) ? buyLiveParsed : null;
      var buyTargetNick, buyTargetPrice;
      if(top5DataBuy && top5DataBuy.compra && top5DataBuy.compra[0]){
        buyTargetNick = top5DataBuy.compra[0].nickName || null;
        buyTargetPrice = Number(top5DataBuy.compra[0].price);
      } else {
        buyTargetNick = liveAd && liveAd.lastBuyTargetNick ? String(liveAd.lastBuyTargetNick) : null;
        buyTargetPrice = liveAd && liveAd.lastBuyTargetPrice != null ? Number(liveAd.lastBuyTargetPrice) : null;
      }
      var buyCeiling = liveAd && liveAd.lastBuyCeiling != null ? Number(liveAd.lastBuyCeiling) : null;

      var compraActualCellBuy = '<div class="dj-cell dj-cell-venta"><div class="dj-cell-label">Precio compra actual</div><div class="dj-cell-value">' +
        (buyLive != null ? buyLive.toFixed(dec) : '—') + '</div><div class="dj-cell-sub">' + fiat + '</div></div>';
      var compraCompetitorCellBuy = '<div class="dj-cell dj-cell-competitor"><div class="dj-cell-label">Competidor compra</div>' +
        (buyTargetPrice != null
          ? ('<div class="dj-cell-value">' + buyTargetPrice.toFixed(dec) + '</div><div class="dj-cell-sub">' + (buyTargetNick ? escHtml(buyTargetNick) : fiat) + '</div>')
          : '<div class="dj-cell-value" style="color:#475569;">—</div><div class="dj-cell-sub">sin datos aún</div>') +
        '</div>';
      var compraCeilingCellBuy = '<div class="dj-cell dj-cell-safefloor"><div class="dj-cell-label">Hasta dónde puede subir</div>' +
        (buyCeiling != null
          ? ('<div class="dj-cell-value">' + buyCeiling.toFixed(dec) + '</div><div class="dj-cell-sub">' + fiat + ' · techo real</div>')
          : '<div class="dj-cell-value" style="color:#475569;">—</div><div class="dj-cell-sub">sin datos aún</div>') +
        '</div>';
      var buyGridBuy = '<div class="dj-grid-3">' + compraActualCellBuy + compraCompetitorCellBuy + compraCeilingCellBuy + '</div>';

      var deckRowBuy = '<div class="dj-deck-row">' +
        '<button type="button" class="dj-disc-big dj-disc-venta-big" onclick="event.stopPropagation();window.botJumpToVentaAd(\'' + realId + '\')"><span class="dj-disc-big-label">VENTA</span><span class="dj-disc-big-sub">SELL</span></button>' +
        '<div class="dj-deck-screen">' + buyGridBuy + topMetaRowBuy + top5CompraHtmlBuy + '</div>' +
        '<button type="button" class="dj-disc-big dj-disc-compra-big active"><span class="dj-disc-big-label">COMPRA</span><span class="dj-disc-big-sub">BUY</span></button>' +
      '</div>';

      var currentStrategyBuy = adState.botStrategy || 'top1';
      var currentTop1DiffBuy = adState.botTop1Diff != null ? adState.botTop1Diff : '';
      var currentCycleIntervalBuy = adState.botCycleInterval != null ? adState.botCycleInterval : '';
      var currentMinAdDiffBuy = adState.botMinAdPriceDiffPct != null ? adState.botMinAdPriceDiffPct : '';
      var excludedMerchantsCountBuy = (adState.botExcludedMerchants || []).length;
      var matchAllowedMerchantsCountBuy = (adState.botMatchAllowedMerchants || []).length;
      // dic 2026, corrección: el pad que había acá decía "Margen de
      // seguridad (%)" pero estaba leyendo botSafeMarginPct -- ese campo
      // real es el TECHO MÁXIMO (un precio absoluto, ej. "1078.4"), no un
      // %, para anuncios de Compra. Confirmado leyendo botRenderAdPill: el
      // % real de Compra es botPriceFloorPct (adCfg_..._PriceFloorPct),
      // sincronizado en los dos sentidos con el techo
      // (botUpdateBuyCeilingFromCapacity / botUpdateMarginFromCeiling). Se
      // separan en dos pads correctos.
      // "necesito que vayan aparte en otro formato donde yo pueda subir y
      // bajar tipo como subirle y bajarle el volumen... arriba de donde
      // estan ahorita y abajo de la pantalla en vivo" (dic 2026, pedido
      // explícito del usuario) -- Margen seguridad/Techo máximo/Comisión
      // salen de la grilla de pads normal y pasan a su propia fila de 3
      // tarjetas con +/-, entre la pantalla en vivo (Top 5 incluido) y el
      // resto de la grilla.
      // "margen de seguridad y techo maximo q tambien se pueda modificar
      // asi como comision" (dic 2026, pedido explícito del usuario): antes
      // solo tenían +/- (botDjStepperCard, un <span> fijo, sin input) --
      // ahora usan botDjStepperTextCard (mismos parámetros, ya existe y se
      // usa en "Diferencia de puntos"), que agrega un campo de texto
      // editable a mano ENTRE los dos botones, sin sacarlos.
      // "esto solamente para margen de seguridad de compra ves onze" (dic
      // 2026, pedido explícito del usuario): el paso de 0.005 (en vez del
      // 0.01 de siempre) es SOLO para Compra VES de la cuenta ONZE -- CLP y
      // la cuenta ZINPLE siguen con el paso de 0.01 de siempre.
      var buyMarginStep = (fiat === 'VES' && botActiveLabel === 'ONZE') ? 0.005 : 0.01;
      var stepperRowBuy = '<div class="dj-stepper-row">' +
        botDjStepperTextCard(realId, 'dj-pad-buymargin', 'Margen seguridad', adState.botPriceFloorPct, '%', 3, buyMarginStep, 'botSetLiveMonitorBuyMarginPct', true) +
        botDjStepperTextCard(realId, 'dj-pad-ceiling', 'Techo máximo', adState.botSafeMarginPct, '', dec, 0.1, 'botSetLiveMonitorBuyCeiling', false) +
        botDjTextCard(realId, 'dj-pad-commission', 'Comisión', adState.botCommissionPct, '%', 3, 'botSetLiveMonitorCommission') +
      '</div>';

      var padsGridBuy = '<div class="dj-pads-grid">' +
        botDjStrategyBlock(realId, currentStrategyBuy, true) +
        botDjTop1DiffBlock(realId, currentTop1DiffBuy, fiat) +
        botDjPriceSourceBlock(realId, adState.botPriceSource, adState.botManualRefPrice, fiat) +
        // "en compra colocar una opcion de bancos para que ese filtro tambien
        // exista para mostrar el top 5 en vivo ya la venta tiene esto pero la
        // compra no solo la opcion de los mismo banco pero es con quien el
        // bot compite no para yo ver la lista de cada banco" (dic 2026,
        // pedido explícito del usuario): es el MISMO pad "Banco" de Venta
        // (puramente exploratorio, solo cambia qué muestra el Top 5 en
        // pantalla) -- distinto de "Filtrar pago" de más abajo, que sí
        // configura con quién compite el bot de verdad.
        botDjBankBlock(realId, selectedBank, bankOptions) +
        botDjMinCompetitorCapitalBlock(realId, adState.botMinCompetitorCapital) +
        botDjCompeteTransAmountBlock(realId, adState.botCompeteTransAmount) +
        botDjPayTypeBlock(realId, adState.botCompetePayTypes) +
        botDjCycleIntervalBlock(realId, currentCycleIntervalBuy) +
        botDjMinAdDiffBlock(realId, currentMinAdDiffBuy) +
        botDjMerchantsPadBlock(realId, 'Excluir', 'exclude', 'dj-pad-exclude', excludedMerchantsCountBuy) +
        botDjMerchantsPadBlock(realId, 'Igualar precio', 'match', 'dj-pad-matchallowed', matchAllowedMerchantsCountBuy) +
      '</div>';

      el.style.display = '';
      el.innerHTML =
        '<div class="dj-display"><div class="dj-screen">' +
          controlsRowBuy +
          '<div class="dj-screen-head"><span class="dj-live-dot"></span><span class="dj-screen-label">En vivo</span>' + (adState.nickname ? '<span class="dj-ad-nickname">' + escHtml(adState.nickname) + '</span>' : '') + '</div>' +
          deckRowBuy +
          '<div class="dj-section-divider"></div>' +
          stepperRowBuy +
          '<div class="dj-section-divider"></div>' +
          padsGridBuy +
        '</div></div>';
      return;
    }

    var liveSpan = document.getElementById("botAdPrice_" + realId);
    var ventaLiveParsed = liveAd && liveAd.price != null ? Number(liveAd.price) : (liveSpan ? parseFloat(liveSpan.textContent) : NaN);
    var ventaLive = !isNaN(ventaLiveParsed) ? ventaLiveParsed : null;
    var safeFloor = liveAd && liveAd.lastSafeFloor != null ? Number(liveAd.lastSafeFloor) : null;

    var ventaLimit = botLiveMonitorVentaLimit(applied);
    var compraLimit = botLiveMonitorCompraLimit(applied);
    var ventaMinCapital = botLiveMonitorVentaMinCapital(applied);
    var compraMinCapital = botLiveMonitorCompraMinCapital(applied);
    var compraMarginPct = botLiveMonitorCompraMarginPct(applied);
    // dic 2026, pedido explícito del usuario: el Top 5 de cada lado se pide
    // SIEMPRE, no solo cuando se elige un Límite -- "que aparezca con los
    // competidores... sin límites ni nada eso... como si me estuviera
    // recién metiendo a p2p". Sin Límite elegido, el servidor ya sabe
    // devolver el Top 5 de TODO el mercado (ver wantCandidates en
    // botFetchLiveMonitorTop5).
    var top5Data = window.__liveMonitorTop5[realId];
    botEnsureLiveMonitorTop5Timer(realId);

    // "Apagado por margen estipulado" (dic 2026) -- cuando llega el anuncio
    // fresco (liveAd, cada ~12s vía botRefreshAdPrices) el servidor manda la
    // verdad y se usa para refrescar el cache local; si no llegó todavía
    // (ej. justo después de guardar el %), se usa lo último guardado en el
    // cache para que no "parpadee" a vacío mientras tanto.
    var guardCached = window.__liveMonitorGuard[realId];
    var guardPct, guardTriggered, guardTriggeredPrice, guardTriggeredNick;
    if(liveAd){
      guardPct = liveAd.marginGuardPct != null ? Number(liveAd.marginGuardPct) : null;
      guardTriggered = !!liveAd.marginGuardTriggered;
      guardTriggeredPrice = liveAd.marginGuardTriggeredPrice != null ? Number(liveAd.marginGuardTriggeredPrice) : null;
      guardTriggeredNick = liveAd.marginGuardTriggeredNick || null;
      window.__liveMonitorGuard[realId] = { pct: guardPct, limit: liveAd.marginGuardLimit != null ? Number(liveAd.marginGuardLimit) : null, triggered: guardTriggered };
    } else {
      guardPct = guardCached ? guardCached.pct : null;
      guardTriggered = guardCached ? !!guardCached.triggered : false;
      guardTriggeredPrice = null;
      guardTriggeredNick = null;
    }

    var targetNick, targetPrice;
    if(top5Data && top5Data.venta && top5Data.venta[0]){
      targetNick = top5Data.venta[0].nickName || null;
      targetPrice = Number(top5Data.venta[0].price);
    } else {
      targetNick = liveAd && liveAd.lastTargetNick ? String(liveAd.lastTargetNick) : null;
      targetPrice = liveAd && liveAd.lastTargetPrice != null ? Number(liveAd.lastTargetPrice) : null;
    }

    var compraCompetitorPrice = (top5Data && top5Data.compra && top5Data.compra[0]) ? Number(top5Data.compra[0].price) : null;
    var compraCompetitorNick = (top5Data && top5Data.compra && top5Data.compra[0]) ? (top5Data.compra[0].nickName || null) : null;

    // "el precio que tiene el anuncio es viejo... necesito que se muestre el
    // margen segun donde nos vamos a posicionar... a medida q cambio el
    // precio el margen deberia ir cambiando" (dic 2026, pedido explícito del
    // usuario): ventaLive es el precio GUARDADO del anuncio (el último que
    // aplicó el bot -- puede quedar viejo si el bot está apagado o el
    // mercado se movió desde el último ciclo real). Para el margen "en
    // vivo" (badge Margen, tabla Top 5 Compra, "Ya estás logrando X%") se
    // usa en cambio dónde el bot SE POSICIONARÍA ahora mismo con la
    // estrategia Top 1 ya configurada: el #1 real de Top 5 Venta (targetPrice,
    // ya se refresca solo) menos tu Dif. Top 1 -- así el margen se mueve
    // solo cada vez que cambia cualquiera de los dos Top 1, sin esperar a
    // que el bot realmente cicle y guarde un precio nuevo. Aproximado solo
    // si la estrategia configurada es otra distinta de Top 1 (Top 3,
    // Competidor, etc.) -- la celda "Venta actual" (más abajo) sigue
    // mostrando el precio real guardado del anuncio, sin tocar.
    var top1DiffForMargin = adState.botTop1Diff != null ? Number(adState.botTop1Diff) : 0;
    var ventaProspectivePrice = (targetPrice != null && !isNaN(targetPrice)) ? (targetPrice - top1DiffForMargin) : ventaLive;

    // Margen en vivo: dónde me posicionaría en Venta vs. el mejor competidor
    // de Compra ya encontrado. Ya no hay "piso elegido" (no hay más Aplicar)
    // -- sin un competidor de Compra todavía cargado, el margen queda "sin
    // datos" en vez de estimarse con un valor viejo.
    var marginRef = compraCompetitorPrice;
    var margin = (ventaProspectivePrice != null && !isNaN(ventaProspectivePrice) && marginRef) ? (ventaProspectivePrice - marginRef) / marginRef * 100 : null;

    // "Margen deseado" (dic 2026, pedido explícito del usuario): reusa el
    // mismo `margin`/`marginRef` de arriba (ya es contra el MEJOR
    // comprador conocido) -- si ya lo cumple, se avisa; si no, se calcula a
    // qué precio de Venta habría que estar para lograrlo HOY con ese mismo
    // comprador.
    var marginAlreadyMet = margin != null && compraMarginPct != null && margin >= compraMarginPct;
    var neededVentaPrice = (compraMarginPct != null && marginRef) ? marginRef * (1 + compraMarginPct / 100) : null;

    // "Hasta dónde subir" en Compra: dic 2026 -- ahora se calcula con el
    // margen REAL ya configurado en el anuncio (Margen seguridad % +
    // Comisión %, los mismos campos que usa el motor para el piso de
    // Venta), no con una estrategia vieja elegida a mano. Solo tiene
    // sentido en el modo normal (Capacity/Manual) -- en "Precio fuente:
    // Competidor" ese mismo campo es "Diferencia de puntos" (no un %), así
    // que ahí se deja en blanco.
    var priceSourceSel = document.getElementById("adCfg_" + realId + "_PriceSource");
    var isCompetitorModeView = priceSourceSel ? priceSourceSel.value === 'competitor' : (liveAd && liveAd.botPriceSource === 'competitor');

    // "Estrategia" / "Diferencia top 1" / "Diferencia de puntos" (dic 2026,
    // pedido explícito del usuario: traspasar la Configuración técnica acá,
    // al lado de Banco) -- mismos campos reales que ya existen en
    // Configuración, leídos del cache adState (se refresca cuando llega
    // liveAd fresco, ver arriba).
    var currentStrategy = adState.botStrategy || 'top1';
    var currentTop1Diff = adState.botTop1Diff != null ? adState.botTop1Diff : null;
    var currentDiffPuntos = adState.botSafeMarginPct != null ? adState.botSafeMarginPct : null;
    var diffPuntosLabel = isCompetitorModeView ? 'Diferencia de puntos' : 'Margen seguridad (%)';

    // "Intervalo ciclo" / "Límite diferencia anuncios" / "Excluir
    // comerciantes" / "Comerciantes con los que puedo igualar precio" (dic
    // 2026, pedido explícito del usuario: traspasar también estos).
    var currentCycleInterval = adState.botCycleInterval != null ? adState.botCycleInterval : null;
    var currentMinAdDiff = adState.botMinAdPriceDiffPct != null ? adState.botMinAdPriceDiffPct : null;
    var excludedMerchantsCount = (adState.botExcludedMerchants || []).length;
    var matchAllowedMerchantsCount = (adState.botMatchAllowedMerchants || []).length;

    var realMarginPct =(liveAd && liveAd.botSafeMarginPct != null && !isCompetitorModeView)
      ? (Number(liveAd.botSafeMarginPct) + (Number(liveAd.botCommissionPct) || 0))
      : null;
    var compraCeiling = (ventaLive != null && !isNaN(ventaLive) && realMarginPct != null && isFinite(realMarginPct))
      ? ventaLive / (1 + realMarginPct / 100)
      : null;

    // dic 2026, pedido explícito del usuario: "quiero que esa pantalla sea
    // tipo una pantalla de display de DJ" -- misma info de siempre, solo
    // cambia cómo se ve (clases .dj-* definidas en addP2PBotStyles).
    var ventaCell = '<div class="dj-cell dj-cell-venta"><div class="dj-cell-label">Venta actual</div><div class="dj-cell-value">' +
      (ventaLive != null && !isNaN(ventaLive) ? ventaLive.toFixed(dec) : '—') + '</div><div class="dj-cell-sub">' + fiat + '</div></div>';

    var competitorCell = '<div class="dj-cell dj-cell-competitor"><div class="dj-cell-label">Compitiendo (venta)</div>' +
      (targetPrice != null
        ? ('<div class="dj-cell-value">' + targetPrice.toFixed(dec) + '</div><div class="dj-cell-sub">' + (targetNick ? escHtml(targetNick) : fiat) + '</div>')
        : '<div class="dj-cell-value" style="color:#475569;">—</div><div class="dj-cell-sub">sin datos aún</div>') +
      '</div>';

    // "en la pantalla de arriba donde sale venta actual limite etc ahi mete
    // esa tarjeta nueva q me de el costo real" (dic 2026, pedido explícito
    // del usuario, 2do ajuste de ubicación -- la 1ra vez la puse abajo con
    // Límite/Cantidad/Margen y no era ahí): precio del Capacity activo
    // (mismo getActiveCapacityBuyPrice que ya usa el pad "Precio fuente")
    // más la comisión real del anuncio (botCommissionPct) -- el punto de
    // equilibrio sin margen todavía, para que la operadora vea de un
    // vistazo desde dónde arranca a ganar. Va en la fila de arriba, junto a
    // Venta actual/Compitiendo/Hasta dónde bajar.
    // "tanto en bybit como okx y binance cuando coloco precio manual el
    // precio costo real + comision se queda en el precio capacity al igual
    // que capacity se queda pegado el numero" (dic 2026, pedido explícito
    // del usuario, bug real): acá abajo SIEMPRE se leía el precio del
    // Capacity activo, sin importar si "Precio fuente" estaba en Manual.
    // 1er intento (equivocado): leer adState.botPriceFloorPct -- ese es el
    // campo del <select> VIEJO (adCfg_..._PriceSource, ya no se pinta en
    // este panel DJ). El widget que de verdad se usa acá es
    // botDjPriceSourceBlock (más arriba en este archivo), cuyo input
    // "Precio de referencia" guarda en botSetLiveMonitorManualRefPrice ->
    // adState.botManualRefPrice, confirmado en vivo (el usuario mandó
    // captura: la tarjeta seguía en 1012.99 con 1016.00 escrito). Hasta
    // dónde bajar/Margen de abajo dependen de realCostCapacityPrice, así que
    // quedan arreglados gratis al corregir esto acá.
    var isManualPriceSource = (priceSourceSel ? priceSourceSel.value : (adState.botPriceSource || 'capacity')) === 'manual';
    var realCostCapacityPrice = isManualPriceSource
      ? (adState.botManualRefPrice != null ? Number(adState.botManualRefPrice) : null)
      : getActiveCapacityBuyPrice(fiat);
    var realCostCommPct = adState.botCommissionPct != null ? Number(adState.botCommissionPct) : 0;
    var realCostPlusComm = realCostCapacityPrice != null ? realCostCapacityPrice * (1 + realCostCommPct / 100) : null;
    // "porque aqui el margen da negativo... si mi precio costo real es
    // 1017,42... deberia ser el margen positivo" (dic 2026, pedido
    // explícito del usuario, confirmado con AskUserQuestion: "Margen vs
    // costo real"): el "margin"/"marginRef" de más arriba se calcula a
    // propósito contra el mejor COMPRADOR conocido (round-trip
    // vender-y-recomprar, pedido explícito de una sesión anterior) -- eso
    // alimenta SOLO "Margen deseado"/el guard de abajo, que mencionan
    // "mejor comprador" en su propio texto, y no se tocan acá. Este margen
    // nuevo, separado, es el que se ve en el cuadro "Margen" de la fila de
    // abajo y en la columna "Margen ganancia" de la tabla Top 5 Venta: tu
    // precio de venta contra Capacity/Manual + comisión (el mismo precio
    // que ya muestra la tarjeta "Costo real + comisión").
    // dic 2026, pedido explícito del usuario, corrección de regla de negocio
    // confirmada: "en onze ves venta no necesita estar conectado a ningun
    // capacity... el margen en venta se mide por los parametros que coloque
    // segun donde me posicione para competir... y segun tambien los
    // parametros que coloque para la compra. la diferencia entre ambos es
    // el margen" -- Capacity solo aplica a Compra VES y a Venta CLP, NUNCA
    // a Venta VES (el motor de Capacity es exclusivo de esos dos casos, ver
    // AGENTS.md). Para VES, el margen de Venta no se mide contra ningún
    // costo guardado -- se mide contra dónde me posicionaría en Compra (el
    // mismo compraCompetitorPrice que ya alimenta "Ya estás logrando X%" un
    // poco más abajo, calculado con los parámetros YA configurados en el
    // cuadro Compra: límite, capital, banco, filtrar pago). CLP sigue
    // exactamente igual que siempre (contra Capacity + comisión).
    var ventaMarginRefPrice = (fiat === 'VES') ? compraCompetitorPrice : realCostPlusComm;
    var marginVsCost = (ventaLive != null && !isNaN(ventaLive) && ventaMarginRefPrice) ? (ventaLive - ventaMarginRefPrice) / ventaMarginRefPrice * 100 : null;
    var marginVsCostClass = marginVsCost == null ? '' : (marginVsCost >= 0 ? 'dj-pos' : 'dj-neg');
    var realCostCellVenta = '<div class="dj-cell dj-cell-realcost"><div class="dj-cell-label">Costo real + comisión</div>' +
      (realCostPlusComm != null
        ? ('<div class="dj-cell-value">' + realCostPlusComm.toFixed(dec) + '</div><div class="dj-cell-sub">' + fiat + '</div>')
        : '<div class="dj-cell-value" style="color:#475569;">—</div><div class="dj-cell-sub">sin Capacity activo</div>') +
      '</div>';

    // "este valor que vaya en una tarjeta aqui" (dic 2026, pedido explícito
    // del usuario): el precio crudo del Capacity activo -- antes vivía como
    // un sub-texto chico abajo del pad "Precio fuente" (se cortaba con "…"
    // por falta de espacio) -- ahora tiene su propia tarjeta en la fila de
    // arriba, igual que Venta actual/Costo real/Hasta dónde bajar.
    var capacityCellVenta = '<div class="dj-cell dj-cell-capacity"><div class="dj-cell-label">' + (isManualPriceSource ? 'Capacity - Manual' : 'Capacity') + '</div>' +
      (realCostCapacityPrice != null
        ? ('<div class="dj-cell-value">' + realCostCapacityPrice.toFixed(dec) + '</div><div class="dj-cell-sub">' + fiat + '</div>')
        : '<div class="dj-cell-value" style="color:#475569;">—</div><div class="dj-cell-sub">sin Capacity activo</div>') +
      '</div>';

    // "el valor de hasta donde se puede bajar es la suma de margen de
    // seguridad + el valor de costo real y si yo le doy a mas en margen de
    // seguridad ese valor de hasta donde puede bajar debe estar conectado
    // con margen de seguridad como estaba la configuracion vieja y ese
    // valor no puede titilar tiene q estar fijo y solo se mueve cuando yo
    // hago algo en margen de seguridad" (dic 2026, pedido explícito del
    // usuario): antes esta tarjeta mostraba liveAd.lastSafeFloor, el piso
    // que calculó el SERVIDOR en su último ciclo -- cambiaba solo con cada
    // refresco automático (~10-30s) aunque el usuario no hubiera tocado
    // nada, lo cual se sentía como "titilar". Ahora, igual que la
    // Configuración vieja (botAdUpdateSafeMarginHint), se calcula ACÁ
    // mismo con los valores en pantalla (Capacity + Comisión + Margen
    // seguridad) -- solo cambia cuando el usuario edita alguno de esos tres
    // campos (los setters ya hacen botRenderExploreLiveMonitor al
    // instante), nunca por un refresco de fondo. Modo Competidor (VES)
    // sigue intacto: ahí "Diferencia de puntos" no es un %, es otra
    // fórmula de servidor (lastSafeFloor realmente es su piso de ladder).
    var safeFloorDisplay = safeFloor;
    if(!isCompetitorModeView && realCostCapacityPrice != null){
      var marginPctForFloor = currentDiffPuntos != null ? Number(currentDiffPuntos) : 0;
      safeFloorDisplay = realCostCapacityPrice * (1 + (realCostCommPct + marginPctForFloor) / 100);
    }
    var safeFloorCell = '<div class="dj-cell dj-cell-safefloor"><div class="dj-cell-label">Hasta dónde bajar</div>' +
      (safeFloorDisplay != null
        ? ('<div class="dj-cell-value">' + safeFloorDisplay.toFixed(dec) + '</div><div class="dj-cell-sub">' + fiat + ' · piso real</div>')
        : '<div class="dj-cell-value" style="color:#475569;">—</div><div class="dj-cell-sub">sin datos aún</div>') +
      '</div>';

    // dic 2026: ya no hay "piso elegido" (no hay más Aplicar) -- en su lugar,
    // conveniencia: el mismo margen de la insignia de arriba, inline en el
    // cuadro de Compra.
    var marginCell = '<div class="dj-cell dj-cell-floor"><div class="dj-cell-label">Margen actual</div>' +
      (margin != null
        ? ('<div class="dj-cell-value">' + margin.toFixed(3) + '%</div><div class="dj-cell-sub">vs. mejor comprador</div>')
        : '<div class="dj-cell-value" style="color:#475569;">—</div><div class="dj-cell-sub">sin datos aún</div>') +
      '</div>';

    var compraCompetitorCell = '<div class="dj-cell dj-cell-competitor"><div class="dj-cell-label">Compitiendo (compra)</div>' +
      (compraCompetitorPrice != null
        ? ('<div class="dj-cell-value">' + compraCompetitorPrice.toFixed(dec) + '</div><div class="dj-cell-sub">' + (compraCompetitorNick ? escHtml(compraCompetitorNick) : fiat) + '</div>')
        : '<div class="dj-cell-value" style="color:#475569;">—</div><div class="dj-cell-sub">sin datos aún</div>') +
      '</div>';

    var compraCeilingCell = '<div class="dj-cell dj-cell-safefloor"><div class="dj-cell-label">Hasta dónde subir</div>' +
      (compraCeiling != null
        ? ('<div class="dj-cell-value">' + compraCeiling.toFixed(dec) + '</div><div class="dj-cell-sub">' + fiat + ' · según tu margen real</div>')
        : '<div class="dj-cell-value" style="color:#475569;">—</div><div class="dj-cell-sub">' + (isCompetitorModeView ? 'no aplica en modo Competidor' : 'sin datos aún') + '</div>') +
      '</div>';

    var ventaBox =
      '<div class="dj-box dj-box-venta">' +
        '<div class="dj-box-label">🟢 Configuración</div>' +
        '<div class="dj-pads-grid">' +
          botDjStrategyBlock(realId, currentStrategy, isBuyAd) +
          botDjTop1DiffBlock(realId, currentTop1Diff, fiat) +
          // dic 2026, bug real reportado por el usuario: "no veo la opcion
          // de precio capacity o precio manual" -- este pad (botPriceSource
          // de verdad, de dónde sale el costo real) ya existe y se usa en
          // Compra (ver padsGridBuy, más arriba) pero nunca se agregó acá
          // en Venta, mismo patrón que "Filtrar pago" de más abajo.
          // "en onze ves venta no tiene que ir la opcion precio fuente"
          // (dic 2026, pedido explícito del usuario, confirmado con
          // AskUserQuestion: SOLO Venta -- Compra VES sigue necesitando
          // elegir Capacity, que se crea con la propia venta): Capacity no
          // aplica a Venta en VES (el motor de Capacity es exclusivo de
          // CLP, ver AGENTS.md) -- se oculta el pad solo cuando el anuncio
          // es VES, nunca para CLP.
          (fiat !== 'VES' ? botDjPriceSourceBlock(realId, adState.botPriceSource, adState.botManualRefPrice, fiat) : '') +
          botDjBankBlock(realId, selectedBank, bankOptions) +
          botDjLimitsBlock(realId, 'venta', ventaLimit) +
          botDjCapitalBlock(realId, 'venta', ventaMinCapital) +
          // dic 2026, bug real reportado por el usuario: "falta la opcion
          // que compite con el mismo banco o todos los bancos" -- este pad
          // (botCompetePayTypes de verdad, CON QUIÉN compite el bot) ya
          // existe y se usa en Compra (ver padsGridBuy, más arriba) pero
          // nunca se agregó acá en Venta -- quedaba sin forma de cambiarlo
          // desde que se ocultó la Configuración vieja.
          botDjPayTypeBlock(realId, adState.botCompetePayTypes) +
          // "margen de seguidad ponlo al lado de intervalo de ciclo mejor
          // del lado izquierdo" (dic 2026, pedido explícito del usuario,
          // 3er ajuste de ubicación): ni arriba junto a "Configuración", ni
          // en su propia fila -- vuelve a la grilla de pads de siempre,
          // justo a la izquierda de "Intervalo ciclo". Mismo campo real de
          // siempre (botSafeMarginPct).
          botDjStepperTextCard(realId, 'dj-pad-diffpuntos', diffPuntosLabel, currentDiffPuntos, '', 2, 0.01, 'botSetLiveMonitorDiffPuntos', true) +
          // dic 2026, bug real reportado por el usuario: "falta agregar la
          // opcion de comision que no sale en la configuracion" -- mismo
          // pad (botCommissionPct de verdad) que ya existe y se usa en
          // Compra (ver padsGridBuy, más arriba), mismo patrón de siempre:
          // nunca se había agregado acá en Venta. "comosion q salga asi
          // 0,14" (pedido explícito): 2 decimales acá, no 3 como en Compra.
          // "corrigele q se puedan escribir 3 numeros depues de la coma es
          // decir q pueda escribir 0,175" (dic 2026, pedido explícito del
          // usuario, con una comisión VES real guardada en 0.175 que se
          // veía como "0.17"): el guardado (botSetLiveMonitorCommission)
          // siempre soportó el valor completo -- lo que redondeaba a 2
          // decimales era solo esta pantalla. VES necesita 3; CLP se deja
          // en 2, como pidió el usuario la vez anterior.
          botDjTextCard(realId, 'dj-pad-commission', 'Comisión', adState.botCommissionPct, '%', fiat === 'VES' ? 3 : 2, 'botSetLiveMonitorCommission') +
          botDjCycleIntervalBlock(realId, currentCycleInterval) +
          botDjMinAdDiffBlock(realId, currentMinAdDiff) +
          botDjMerchantsPadBlock(realId, 'Excluir', 'exclude', 'dj-pad-exclude', excludedMerchantsCount) +
          botDjMerchantsPadBlock(realId, 'Igualar precio', 'match', 'dj-pad-matchallowed', matchAllowedMerchantsCount) +
        '</div>' +
        '<div class="dj-top5" style="margin-top:8px;"><div class="dj-cell-label" style="color:#2dd4ff;">Top 5 venta</div>' + botDjTop5Rows(top5Data ? top5Data.venta : null, dec, '#2dd4ff', null, fiat, 'venta', ventaMarginRefPrice, realId) + '</div>' +
      '</div>';

    // "Margen deseado" -- línea informativa (dic 2026, pedido explícito del
    // usuario): ✅ si el mejor comprador conocido YA te da ese margen, o el
    // precio de Venta que necesitarías para lograrlo si todavía ninguno
    // llega. Se muestra solo si se configuró un % (botón "Margen deseado").
    var marginInfoLine = '';
    if(compraMarginPct != null){
      if(marginAlreadyMet){
        marginInfoLine = '<div style="font-size:10px;color:#39ff8f;margin:2px 0 8px;">✅ Ya estás logrando ' + margin.toFixed(3) + '% -- por encima de tu ' + compraMarginPct + '% deseado.</div>';
      } else if(neededVentaPrice != null){
        marginInfoLine = '<div style="font-size:10px;color:#ffb627;margin:2px 0 8px;">Para ganar ' + compraMarginPct + '% con el mejor comprador actual' + (compraCompetitorNick ? ' (' + escHtml(compraCompetitorNick) + ')' : '') + ' necesitás vender a ' + neededVentaPrice.toFixed(dec) + ' ' + fiat + '.</div>';
      } else {
        marginInfoLine = '<div style="font-size:10px;color:#475569;margin:2px 0 8px;">Esperando datos del mejor comprador…</div>';
      }
    }

    // Fila para configurar el guard, anclada al límite de Compra YA elegido
    // arriba en este mismo cuadro -- pedido explícito del usuario: el guard
    // no tiene límite propio, siempre vigila al mismo que se ve acá.
    var guardRow = '<div class="dj-guard-row">' +
      '<label for="marginGuard_' + realId + '">⚠️ Apagar venta si margen baja de</label>' +
      '<input id="marginGuard_' + realId + '" class="dj-guard-input" type="text" inputmode="decimal" value="' + (guardPct != null ? guardPct : '') + '" placeholder="0.3" onchange="window.botSetMarginGuardPct(\'' + realId + '\', this.value)">' +
      '<span>% ' + (compraLimit ? ('al límite ' + Number(compraLimit).toLocaleString('es-CL')) : '(elegí un límite de Compra arriba)') + '</span>' +
      '</div>';

    var compraBox =
      '<div class="dj-box dj-box-compra">' +
        '<div class="dj-box-label">🔴 Compra</div>' +
        '<div class="dj-pads-grid">' +
          botDjLimitsBlock(realId, 'compra', compraLimit) +
          botDjCapitalBlock(realId, 'compra', compraMinCapital) +
          botDjMarginBlock(realId, compraMarginPct) +
        '</div>' +
        marginInfoLine +
        '<div class="dj-top5" style="margin-top:8px;"><div class="dj-cell-label" style="color:#ffb627;">Top 5 compra</div>' + botDjTop5Rows(top5Data ? top5Data.compra : null, dec, '#ffb627', compraMarginPct != null ? { ventaLive: ventaProspectivePrice, marginPct: compraMarginPct } : null, fiat, 'compra', ventaProspectivePrice) + '</div>' +
        guardRow +
      '</div>';

    var marginClass = margin == null ? '' : (margin >= 0 ? 'dj-pos' : 'dj-neg');
    // dic 2026, pedido explícito del usuario: Margen se mueve junto al
    // ecualizador animado ("al lado de donde se esta moviendo como si
    // estuviera sonando la musica"); Banco pasó a ir al lado de "Capital
    // competidor" en la fila de Venta (botDjBankBlock, más abajo) --
    // "ponlo al lado de capital competidor ahi es donde tiene que ir".
    var marginBadge = '<div class="dj-margin-badge ' + marginClass + '"><span class="dj-margin-badge-label">Margen</span><span class="dj-margin-badge-value">' +
      (margin != null ? margin.toFixed(3) + '%' : '—') + '</span></div>';

    var guardAlert = guardTriggered ? (
      '<div class="dj-guard-alert">' +
        '<div class="dj-guard-alert-text">⚠️ <b>Anuncio apagado</b>: un comprador' + (guardTriggeredNick ? ' (' + escHtml(guardTriggeredNick) + ')' : '') +
          ' superó tu margen de ganancia estipulado' + (guardPct != null ? ' (' + guardPct + '%)' : '') +
          (guardTriggeredPrice != null ? (' -- precio de compra ' + guardTriggeredPrice.toFixed(dec)) : '') + '.</div>' +
        '<div style="display:flex;gap:8px;flex-wrap:wrap;">' +
          '<button type="button" class="dj-guard-reactivate-btn" onclick="window.botReactivateMarginGuardAd(\'' + realId + '\', this)">✅ Reactivar anuncio</button>' +
          '<button type="button" class="dj-guard-reactivate-btn dj-guard-newstrategy-btn" onclick="window.botNewStrategyFromGuard(\'' + realId + '\', this)">🔄 Nueva estrategia</button>' +
        '</div>' +
      '</div>'
    ) : '';

    // "Activar la estrategia y el bot desde esa pantalla en vivo" -- mismos
    // switches de la cabecera de la tarjeta, reusando sus mismas funciones
    // reales (zero lógica nueva, solo un acceso directo acá). Sin id/adId
    // conocido todavía (recién entrando, antes del primer refresh real) se
    // muestran deshabilitados -- nunca mandar un toggle con el anuncio
    // vacío/equivocado.
    var adStateReady = !!(adState.id || adState.adId);
    var botCtrlHtml = adStateReady
      ? ('<button type="button" class="dj-ctrl-btn ' + (adState.botEnabled ? 'dj-ctrl-on' : 'dj-ctrl-off') + '" onclick="event.stopPropagation();window.botToggleAdMain(\'' + escHtml(String(adState.id || '')) + '\',\'' + escHtml(adState.adId || '') + '\',' + (!adState.botEnabled) + ',\'' + (adState.tradeType || 'SELL') + '\')">🤖 Bot: ' + (adState.botEnabled ? 'ON' : 'OFF') + '</button>')
      : '<button type="button" class="dj-ctrl-btn" disabled>🤖 Bot: …</button>';
    // dic 2026, pedido explícito del usuario: el ecualizador animado (antes
    // en el encabezado "En vivo") se mueve al lado del botón "Anuncio" --
    // se mueve (anima) solo cuando el anuncio está ON, queda quieto cuando
    // está OFF, para que sea un indicador real del estado del anuncio.
    var adOnlineNow = adStateReady && adState.fromBinance && adState.adOnline;
    var adEqHtml = (adStateReady && adState.fromBinance)
      ? ('<span class="dj-eq' + (adOnlineNow ? '' : ' dj-eq-paused') + '" style="margin-left:0;"><span></span><span></span><span></span><span></span><span></span></span>')
      : '';
    var adCtrlHtml = (adStateReady && adState.fromBinance)
      ? ('<button type="button" class="dj-ctrl-btn ' + (adState.adOnline ? 'dj-ctrl-on' : 'dj-ctrl-off') + '" onclick="event.stopPropagation();window.toggleAdOnline(\'binance\',\'' + escHtml(adState.adId || '') + '\',' + (!adState.adOnline) + ',this)">📢 Anuncio: ' + (adState.adOnline ? 'ON' : 'OFF') + '</button>' + adEqHtml)
      : '';
    // dic 2026, pedido explícito del usuario: "los 3 puntos subelos arriba"
    // (del deck-strip de discos) -- mismo botón real de siempre
    // (window.botToggleAdMenu, reusa el ÚNICO dropdown #botAdMenu_${realId}
    // que ya existe), solo que ahora vive en la fila de controles de arriba
    // en vez de la fila de Balance/Límite.
    var adMenuBtn = '<button type="button" class="dj-topmeta-menu" onclick="event.stopPropagation();window.botToggleAdMenu(\'' + realId + '\', event);">⋯</button>';
    // dic 2026, pedido explícito del usuario: "la opcion calculadora vamos a
    // ponerla al lado de los 3 puntos" -- mismo botón real de siempre
    // (window.botToggleAdCalc, reusa el ÚNICO panel #adCalc_${realId} que ya
    // existe), solo que ahora vive acá en vez de abajo del todo en la
    // tarjeta vieja.
    var adCalcBtn = '<button type="button" class="dj-topmeta-menu" onclick="event.stopPropagation();window.botToggleAdCalc(\'' + realId + '\');">🧮</button>';
    // "estos 2 botones ponlos uno al lado del otro al final justo ahi donde
    // esta la calculadora" (dic 2026, pedido explícito del usuario): el
    // margin-left:auto vivía en "⋯" individual, así que el espacio libre se
    // absorbía ANTES de él y la calculadora quedaba todavía más lejos a la
    // derecha, con un hueco enorme en el medio -- ahora el auto-margin va
    // en el contenedor que los envuelve a los DOS juntos.
    // "estos 3 botones vamos a meterlos al diseño nuevo... pudieran ir al
    // lado de los 3 puntos hacia la izquierda pero sin palabras" (dic 2026,
    // pedido explícito del usuario): mismas 3 funciones globales de siempre
    // (window.botToggleMarketStrength/botSyncNow/botPanelNewAd, antes en el
    // header viejo de "Anuncios"), ahora solo ícono, al lado de "⋯"/"🧮".
    var djGlobalToolsBtns = '<button type="button" class="dj-topmeta-menu" onclick="event.stopPropagation();window.botToggleMarketStrength()" title="Fuerza del mercado">📊</button>' +
      '<button type="button" class="dj-topmeta-menu" onclick="event.stopPropagation();window.botSyncNow()" title="Sincronizar">↻</button>' +
      '<button type="button" class="dj-topmeta-menu" onclick="event.stopPropagation();window.botPanelNewAd()" title="Nuevo anuncio">+</button>';
    var controlsRow = '<div class="dj-ctrl-row">' + botCtrlHtml + adCtrlHtml + '<div class="dj-ctrl-end-group" style="margin-left:auto;display:flex;gap:10px;">' + djGlobalToolsBtns + adMenuBtn + adCalcBtn + '</div></div>';

    // "Balance" / "Límite" (editable) / "Cantidad a vender" (editable) /
    // "⋯" (dic 2026, pedido explícito del usuario: "que yo ahi coloque el
    // limite q tiene el anuncio y que pueda colocar tambien la cantidad de
    // usdt que voy a vender o... dandole a max") -- mismos campos reales de
    // siempre (minAmount/maxAmount/botQtyManualTarget), mismo
    // botSaveAdCfgField, mismo botón Max real (window.botSetQtyManualMax,
    // extendido más abajo para que también limpie ESTE input) y mismo menú
    // real (window.botToggleAdMenu, reusa el ÚNICO dropdown
    // #botAdMenu_${realId} que ya existe arriba en la tarjeta vieja -- no se
    // duplica, solo se reposiciona según desde dónde se lo abra). IDs
    // propios (Dj) para no pisar los inputs de la Configuración vieja --
    // los setters de abajo (botDjSetMinAmount/MaxAmount/QtyManualTarget)
    // escriben en AMBOS lados para que no se desincronicen.
    var topMetaAmount = adState.amount != null ? (fmtFlex(adState.amount) + ' ' + (adState.asset || 'USDT')) : '—';
    var topMetaMinVal = (adState.minAmount != null && adState.minAmount > 0) ? fmtInt(adState.minAmount) : '';
    var topMetaMaxVal = (adState.maxAmount != null && adState.maxAmount > 0) ? fmtInt(adState.maxAmount) : '';
    var topMetaQtyVal = (adState.botQtyManualTarget != null && adState.botQtyManualTarget > 0) ? fmtInt(adState.botQtyManualTarget) : '';
    // "Balance ponlo abajo de límite mín" (dic 2026, pedido explícito del
    // usuario): el mismo span real de siempre (mismo id botAdAmountDj_, lo
    // que sigue actualizando window.botRefreshAdPrices) ahora vive apilado
    // DENTRO del cuadro de Límite mín, no como su propio cuadro aparte.
    var topMetaBalanceInline = '<span class="dj-topmeta-balance-inline"><span class="dj-topmeta-label">Balance</span><span class="dj-topmeta-value" id="botAdAmountDj_' + realId + '">' + topMetaAmount + '</span><span class="dj-topmeta-sync" onclick="event.stopPropagation();botSyncQuantity(\'' + realId + '\')" title="Sincronizar saldo">⟳</span></span>';
    // "esto ya podemos quitarlo... toda la configuracion se supone que
    // funciona en el panel nuevo" (dic 2026, pedido explícito del usuario):
    // igual que en Compra, se saca el candado de VES -- Límite mín/máx vive
    // acá para CUALQUIER moneda, para que un anuncio en CLP no se quede sin
    // forma de editarlo al ocultar el formulario viejo.
    var topMetaLimitsFields =
      '<div class="dj-topmeta-item dj-topmeta-edit"><span class="dj-topmeta-label">Límite mín</span><input class="dj-topmeta-edit-input" id="adCfg_' + realId + '_MinAmountDj" type="text" inputmode="numeric" value="' + topMetaMinVal + '" placeholder="Ej: 50.000" onfocus="this.select()" oninput="window.botFormatAdTransAmountInput(this)" onchange="window.botDjSetMinAmount(\'' + realId + '\', this.value)">' + topMetaBalanceInline + '</div>' +
      '<div class="dj-topmeta-item dj-topmeta-edit"><span class="dj-topmeta-label">Límite máx</span><input class="dj-topmeta-edit-input" id="adCfg_' + realId + '_MaxAmountDj" type="text" inputmode="numeric" value="' + topMetaMaxVal + '" placeholder="Ej: 900.000" onfocus="this.select()" oninput="window.botFormatAdTransAmountInput(this)" onchange="window.botDjSetMaxAmount(\'' + realId + '\', this.value)"></div>';
    // "Aqui en este espacio era que queria q quedara margen" (dic 2026,
    // pedido explícito del usuario, 3er ajuste: un 4to cupo en el grid de
    // arriba achicaba los platos y estiraba la pantalla -- el espacio que
    // quería cubrir es el que quedó libre ABAJO, a la derecha de Cantidad,
    // después de mover Balance debajo de Límite mín). Misma celda tipo
    // "Venta actual" de siempre (mismo cálculo real margin/marginClass),
    // solo que ahora vive en la fila de abajo, no en el grid de 3 de arriba
    // -- flex:1 para que estire y cubra el espacio vacío.
    var marginCellVenta = '<div class="dj-cell dj-cell-margin dj-topmeta-margin-cell ' + marginVsCostClass + '"><div class="dj-cell-label">Margen</div><div class="dj-cell-value">' +
      (marginVsCost != null ? marginVsCost.toFixed(3) + '%' : '—') + '</div></div>';
    // "ordena esta parte por favor para q se vea mejor" (dic 2026, pedido
    // explícito del usuario): Límite mín (con Balance apilado abajo) salía
    // más alto que Límite máx/Cantidad, y Margen quedaba como un cuadro
    // ancho con mucho espacio vacío -- clase extra "dj-topmeta-row-venta"
    // (solo acá, Compra no la lleva) para parejo: mismo ancho, misma altura
    // en los 4 cuadros.
    var topMetaRow = '<div class="dj-topmeta-row dj-topmeta-row-venta">' +
      topMetaLimitsFields +
      '<div class="dj-topmeta-item dj-topmeta-edit"><span class="dj-topmeta-label">Cantidad</span><span style="display:flex;align-items:center;gap:4px;"><input class="dj-topmeta-edit-input" id="adCfg_' + realId + '_QtyManualTargetDj" type="text" inputmode="numeric" value="' + topMetaQtyVal + '" placeholder="Max: ' + topMetaAmount + '" onfocus="this.select()" oninput="window.botFormatAdTransAmountInput(this)" onchange="window.botDjSetQtyManualTarget(\'' + realId + '\', this.value)"><button type="button" class="dj-topmeta-max-btn" onclick="event.stopPropagation();window.botDjSetQtyManualMax(\'' + realId + '\')">Max</button></span></div>' +
      marginCellVenta +
    '</div>';

    // "El plato de venta va a abrir la pantalla de venta (esta misma, ya
    // está acá) y el plato de compra debe llevarme al anuncio de Compra
    // real" (dic 2026, pedido explícito del usuario, aclarando el pedido
    // anterior: la caja 🔴 Compra -- la calculadora de recompra -- NO se
    // esconde, sigue siendo parte fija de la pantalla de Venta). Los platos
    // pasan a ser botones grandes (mismo mockup aprobado): "Venta" marca que
    // estás viendo esta tarjeta; "Compra" busca el anuncio de Compra real
    // del mismo par (misma pestaña ONZE/ZINPLE ya activa) por su
    // data-ad-fiat/data-ad-tradetype y hace scroll hasta su tarjeta vieja
    // (botRenderAdPill, sin tocar su lógica) -- cero fusión de pantallas,
    // cero ids duplicados.
    var deckScreenContent = '<div class="dj-grid-5">' + ventaCell + competitorCell + safeFloorCell + realCostCellVenta + capacityCellVenta + '</div>' + topMetaRow;
    var deckRow = '<div class="dj-deck-row">' +
      '<button type="button" class="dj-disc-big dj-disc-venta-big active" onclick="event.stopPropagation();window.botJumpToVentaAd(\'' + realId + '\')"><span class="dj-disc-big-label">VENTA</span><span class="dj-disc-big-sub">SELL</span></button>' +
      '<div class="dj-deck-screen">' + deckScreenContent + '</div>' +
      '<button type="button" class="dj-disc-big dj-disc-compra-big" onclick="event.stopPropagation();window.botJumpToCompraAd(\'' + realId + '\')"><span class="dj-disc-big-label">COMPRA</span><span class="dj-disc-big-sub">BUY</span></button>' +
    '</div>';

    el.style.display = '';
    el.innerHTML =
      '<div class="dj-display"><div class="dj-screen">' +
        controlsRow +
        '<div class="dj-screen-head"><span class="dj-live-dot"></span><span class="dj-screen-label">En vivo</span>' + (adState.nickname ? '<span class="dj-ad-nickname">' + escHtml(adState.nickname) + '</span>' : '') +
        '</div>' +
        deckRow +
        (fiat === 'VES' ? guardAlert : '') +
        ventaBox +
        // "por clp no tiene que llevar esta parte" (dic 2026, pedido
        // explícito del usuario): el cuadro "🔴 Compra" (calculadora de
        // recompra con Límite/Capital/Margen deseado + guard) se armó para
        // el flujo de arbitraje de VES -- en CLP no aplica, así que se
        // omite sin tocar ninguno de los cálculos de arriba (margen/celdas
        // normales de la pantalla siguen iguales para las dos monedas).
        (fiat === 'VES' ? compraBox : '') +
      '</div></div>';
  };

  // Compra: legacy, sin tocar -- sigue el flujo viejo (Explorador de
  // mercado: buscar → tabla → aplicar). Alcance confirmado con el usuario
  // (dic 2026): "Solo Venta por ahora" -- es EXACTAMENTE el cuerpo que tenía
  // window.botRenderExploreLiveMonitor antes de este cambio, solo movido a
  // esta función aparte.
  function botRenderBuyExploreLiveMonitorLegacy(realId, liveAd, el){
    var applied = botLiveMonitorGetApplied(realId);
    if(!applied || applied.compraPrice == null){ el.style.display = 'none'; el.innerHTML = ''; return; }

    var dec = (typeof priceDecimalsFor === 'function') ? priceDecimalsFor(applied.fiat) : 2;
    var liveSpan = document.getElementById("botAdPrice_" + realId);
    var ventaLiveParsed = liveAd && liveAd.price != null ? Number(liveAd.price) : (liveSpan ? parseFloat(liveSpan.textContent) : NaN);
    var ventaLive = !isNaN(ventaLiveParsed) ? ventaLiveParsed : (applied.ventaPrice != null ? Number(applied.ventaPrice) : null);
    var safeFloor = liveAd && liveAd.lastSafeFloor != null ? Number(liveAd.lastSafeFloor) : null;

    var ventaLimit = botLiveMonitorVentaLimit(applied);
    var compraLimit = botLiveMonitorCompraLimit(applied);
    var ventaMinCapital = botLiveMonitorVentaMinCapital(applied);
    var compraMinCapital = botLiveMonitorCompraMinCapital(applied);
    var compraMarginPct = botLiveMonitorCompraMarginPct(applied);
    var top5Data = (ventaLimit || compraLimit) ? window.__liveMonitorTop5[realId] : null;
    if(ventaLimit || compraLimit) botEnsureLiveMonitorTop5Timer(realId);

    var guardCached = window.__liveMonitorGuard[realId];
    var guardPct, guardTriggered, guardTriggeredPrice, guardTriggeredNick;
    if(liveAd){
      guardPct = liveAd.marginGuardPct != null ? Number(liveAd.marginGuardPct) : null;
      guardTriggered = !!liveAd.marginGuardTriggered;
      guardTriggeredPrice = liveAd.marginGuardTriggeredPrice != null ? Number(liveAd.marginGuardTriggeredPrice) : null;
      guardTriggeredNick = liveAd.marginGuardTriggeredNick || null;
      window.__liveMonitorGuard[realId] = { pct: guardPct, limit: liveAd.marginGuardLimit != null ? Number(liveAd.marginGuardLimit) : null, triggered: guardTriggered };
    } else {
      guardPct = guardCached ? guardCached.pct : null;
      guardTriggered = guardCached ? !!guardCached.triggered : false;
      guardTriggeredPrice = null;
      guardTriggeredNick = null;
    }

    var targetNick, targetPrice;
    if(top5Data && top5Data.venta && top5Data.venta[0]){
      targetNick = top5Data.venta[0].nickName || null;
      targetPrice = Number(top5Data.venta[0].price);
    } else {
      targetNick = liveAd && liveAd.lastTargetNick ? String(liveAd.lastTargetNick) : null;
      targetPrice = liveAd && liveAd.lastTargetPrice != null ? Number(liveAd.lastTargetPrice) : null;
    }

    var compraCompetitorPrice = (top5Data && top5Data.compra && top5Data.compra[0]) ? Number(top5Data.compra[0].price) : null;
    var compraCompetitorNick = (top5Data && top5Data.compra && top5Data.compra[0]) ? (top5Data.compra[0].nickName || null) : null;
    var compraPisoElegido = Number(applied.compraPrice);

    // Margen en vivo: venta actual vs. el mejor competidor de Compra ya
    // encontrado (o, si todavía no cargó, el piso elegido al aplicar).
    var marginRef = compraCompetitorPrice != null ? compraCompetitorPrice : compraPisoElegido;
    var margin = (ventaLive != null && !isNaN(ventaLive) && marginRef) ? (ventaLive - marginRef) / marginRef * 100 : null;

    var marginAlreadyMet = margin != null && compraMarginPct != null && margin >= compraMarginPct;
    var neededVentaPrice = (compraMarginPct != null && marginRef) ? marginRef * (1 + compraMarginPct / 100) : null;

    // "Hasta dónde subir" en Compra: estimado, NO un valor real del motor --
    // proyecta el margen que el usuario ya eligió al aplicar la estrategia
    // (ventaPrice0 vs. compraPrice0) sobre el precio de venta ACTUAL, para
    // saber hasta cuánto se podría pagar hoy sin perder ese margen.
    var impliedMarginPct = (applied.ventaPrice != null && compraPisoElegido) ? (Number(applied.ventaPrice) - compraPisoElegido) / compraPisoElegido * 100 : null;
    var compraCeiling = (ventaLive != null && !isNaN(ventaLive) && impliedMarginPct != null && isFinite(impliedMarginPct))
      ? ventaLive / (1 + impliedMarginPct / 100)
      : null;

    var ventaCell = '<div class="dj-cell dj-cell-venta"><div class="dj-cell-label">Venta actual</div><div class="dj-cell-value">' +
      (ventaLive != null && !isNaN(ventaLive) ? ventaLive.toFixed(dec) : '—') + '</div><div class="dj-cell-sub">' + applied.fiat + '</div></div>';

    var competitorCell = '<div class="dj-cell dj-cell-competitor"><div class="dj-cell-label">Compitiendo (venta)</div>' +
      (targetPrice != null
        ? ('<div class="dj-cell-value">' + targetPrice.toFixed(dec) + '</div><div class="dj-cell-sub">' + (targetNick ? escHtml(targetNick) : applied.fiat) + '</div>')
        : '<div class="dj-cell-value" style="color:#475569;">—</div><div class="dj-cell-sub">sin datos aún</div>') +
      '</div>';

    var safeFloorCell = '<div class="dj-cell dj-cell-safefloor"><div class="dj-cell-label">Hasta dónde bajar</div>' +
      (safeFloor != null
        ? ('<div class="dj-cell-value">' + safeFloor.toFixed(dec) + '</div><div class="dj-cell-sub">' + applied.fiat + ' · piso real</div>')
        : '<div class="dj-cell-value" style="color:#475569;">—</div><div class="dj-cell-sub">sin datos aún</div>') +
      '</div>';

    var compraPisoCell = '<div class="dj-cell dj-cell-floor"><div class="dj-cell-label">Compra (piso elegido)</div><div class="dj-cell-value">' +
      compraPisoElegido.toFixed(dec) + '</div><div class="dj-cell-sub">' + applied.fiat + '</div></div>';

    var compraCompetitorCell = '<div class="dj-cell dj-cell-competitor"><div class="dj-cell-label">Compitiendo (compra)</div>' +
      (compraCompetitorPrice != null
        ? ('<div class="dj-cell-value">' + compraCompetitorPrice.toFixed(dec) + '</div><div class="dj-cell-sub">' + (compraCompetitorNick ? escHtml(compraCompetitorNick) : applied.fiat) + '</div>')
        : '<div class="dj-cell-value" style="color:#475569;">—</div><div class="dj-cell-sub">sin datos aún</div>') +
      '</div>';

    var compraCeilingCell = '<div class="dj-cell dj-cell-safefloor"><div class="dj-cell-label">Hasta dónde subir</div>' +
      (compraCeiling != null
        ? ('<div class="dj-cell-value">' + compraCeiling.toFixed(dec) + '</div><div class="dj-cell-sub">' + applied.fiat + ' · estimado según tu margen</div>')
        : '<div class="dj-cell-value" style="color:#475569;">—</div><div class="dj-cell-sub">sin datos aún</div>') +
      '</div>';

    var ventaBox =
      '<div class="dj-box dj-box-venta">' +
        '<div class="dj-box-label">🟢 Venta</div>' +
        botDjLimitsBlock(realId, 'venta', ventaLimit) +
        botDjCapitalBlock(realId, 'venta', ventaMinCapital) +
        '<div class="dj-grid-3">' + ventaCell + competitorCell + safeFloorCell + '</div>' +
        (ventaLimit ? '<div class="dj-top5" style="margin-top:8px;"><div class="dj-cell-label" style="color:#2dd4ff;">Top 5 venta</div>' + botDjTop5RowsLegacy(top5Data ? top5Data.venta : null, dec, '#2dd4ff') + '</div>' : '') +
      '</div>';

    var marginInfoLine = '';
    if(compraMarginPct != null){
      if(marginAlreadyMet){
        marginInfoLine = '<div style="font-size:10px;color:#39ff8f;margin:2px 0 8px;">✅ Ya estás logrando ' + margin.toFixed(3) + '% -- por encima de tu ' + compraMarginPct + '% deseado.</div>';
      } else if(neededVentaPrice != null){
        marginInfoLine = '<div style="font-size:10px;color:#ffb627;margin:2px 0 8px;">Para ganar ' + compraMarginPct + '% con el mejor comprador actual' + (compraCompetitorNick ? ' (' + escHtml(compraCompetitorNick) + ')' : '') + ' necesitás vender a ' + neededVentaPrice.toFixed(dec) + ' ' + applied.fiat + '.</div>';
      } else {
        marginInfoLine = '<div style="font-size:10px;color:#475569;margin:2px 0 8px;">Esperando datos del mejor comprador…</div>';
      }
    }

    var guardRow = '<div class="dj-guard-row">' +
      '<label for="marginGuard_' + realId + '">⚠️ Apagar venta si margen baja de</label>' +
      '<input id="marginGuard_' + realId + '" class="dj-guard-input" type="text" inputmode="decimal" value="' + (guardPct != null ? guardPct : '') + '" placeholder="0.3" onchange="window.botSetMarginGuardPct(\'' + realId + '\', this.value)">' +
      '<span>% ' + (compraLimit ? ('al límite ' + Number(compraLimit).toLocaleString('es-CL')) : '(elegí un límite de Compra arriba)') + '</span>' +
      '</div>';

    var compraBox =
      '<div class="dj-box dj-box-compra">' +
        '<div class="dj-box-label">🔴 Compra</div>' +
        botDjLimitsBlock(realId, 'compra', compraLimit) +
        botDjCapitalBlock(realId, 'compra', compraMinCapital) +
        botDjMarginBlock(realId, compraMarginPct) +
        marginInfoLine +
        '<div class="dj-grid-3">' + compraPisoCell + compraCompetitorCell + compraCeilingCell + '</div>' +
        (compraLimit ? '<div class="dj-top5" style="margin-top:8px;"><div class="dj-cell-label" style="color:#ffb627;">Top 5 compra</div>' + botDjTop5RowsLegacy(top5Data ? top5Data.compra : null, dec, '#ffb627', compraMarginPct != null ? { ventaLive: ventaLive, marginPct: compraMarginPct } : null) + '</div>' : '') +
        guardRow +
      '</div>';

    var marginClass = margin == null ? '' : (margin >= 0 ? 'dj-pos' : 'dj-neg');
    var marginBadge = '<div class="dj-margin-badge ' + marginClass + '"><span class="dj-margin-badge-label">Margen</span><span class="dj-margin-badge-value">' +
      (margin != null ? margin.toFixed(3) + '%' : '—') + '</span></div>';

    var guardAlert = guardTriggered ? (
      '<div class="dj-guard-alert">' +
        '<div class="dj-guard-alert-text">⚠️ <b>Anuncio apagado</b>: un comprador' + (guardTriggeredNick ? ' (' + escHtml(guardTriggeredNick) + ')' : '') +
          ' superó tu margen de ganancia estipulado' + (guardPct != null ? ' (' + guardPct + '%)' : '') +
          (guardTriggeredPrice != null ? (' -- precio de compra ' + guardTriggeredPrice.toFixed(dec)) : '') + '.</div>' +
        '<button type="button" class="dj-guard-reactivate-btn" onclick="window.botReactivateMarginGuardAd(\'' + realId + '\', this)">✅ Reactivar anuncio</button>' +
      '</div>'
    ) : '';

    el.style.display = '';
    el.innerHTML =
      '<div class="dj-display"><div class="dj-screen">' +
        '<div class="dj-screen-head"><span class="dj-live-dot"></span><span class="dj-screen-label">En vivo</span>' + (adState.nickname ? '<span class="dj-ad-nickname">' + escHtml(adState.nickname) + '</span>' : '') +
          '<span class="dj-eq"><span></span><span></span><span></span><span></span><span></span></span>' +
        '</div>' +
        guardAlert +
        '<div class="dj-screen-sub">' + marginBadge + '</div>' +
        ventaBox +
        compraBox +
      '</div></div>' +
      '<button type="button" class="dj-btn" onclick="window.botStopExploreLiveMonitor(\'' + realId + '\', ' + (!!applied.isBuy) + ')">🔁 Buscar otra estrategia</button>';
  }

  // Apaga el monitor (se borra el estado guardado, la tarjeta deja de
  // mostrarlo) y dispara una búsqueda nueva -- pedido explícito del
  // usuario: "se apaga la estrategia para recalcular... y vuelve a
  // aparecer" -- vuelve a aparecer solo cuando se aplique una estrategia
  // nueva (botConfirmApplyMarketExplore la vuelve a guardar).
  window.botStopExploreLiveMonitor = function(realId, isBuy){
    botLiveMonitorClear(realId);
    var exploreEl = document.getElementById("adExplore_" + realId);
    if(exploreEl) exploreEl.style.display = '';
    window.botSetExploreMode(realId, 'advanced');
    window.botRunMarketExploreAdvanced(realId, isBuy);
  };

  window.botToggleAdCfg = async function(realId){
    var pillEl = document.querySelector('.bot-ad-pill[data-ad-real-id="' + realId + '"]');
    var isBuy = pillEl && pillEl.getAttribute('data-ad-tradetype') === 'BUY';
    if(!window._adCfgOpen) window._adCfgOpen = {};
    var open = !window._adCfgOpen[realId];
    window._adCfgOpen[realId] = open;
    var el = document.getElementById("adCfg_" + realId);
    if(el) el.style.display = open ? '' : 'none';
    var arrow = document.getElementById("adCfgArrow_" + realId);
    if(arrow) arrow.style.transform = open ? 'rotate(180deg)' : '';
    if(isBuy){
      // dic 2026, pedido explícito del usuario: Compra ahora SÍ puede leer el
      // Capacity activo (mismo mecanismo que "Precio fuente: Capacity" de
      // Venta) para autocompletar el "Techo máximo" con el precio al que se
      // vendió, y de ahí calcular cuánto es lo máximo que se puede pagar
      // comprando de vuelta sin perder margen.
      if(typeof syncP2PCapacityFromServer === 'function'){
        await syncP2PCapacityFromServer();
      }
      // dic 2026, pedido explícito del usuario: solo refresca el hint del
      // costo real (ver botRefreshCapacityCostHint) -- NO pisa el "Techo
      // máximo" que ya está guardado. El recálculo de verdad (techo <->
      // margen) solo pasa cuando el usuario edita margen/techo/comisión/
      // precio fuente a propósito (botUpdateBuyCeilingFromCapacity más
      // abajo), nunca solo por abrir la tarjeta a mirarla.
      window.botRefreshCapacityCostHint(realId);
      return;
    }
    // Sincronizar capacities del servidor antes de leer
    if(typeof syncP2PCapacityFromServer === 'function'){
      await syncP2PCapacityFromServer();
    }
    botUpdateAdCostBadge(realId);
    botAdUpdateSafeMarginHint(realId);
    botAdUpdateRealCost(realId);
    window.botAdUpdateSpreadPriceField(realId);
  };

  // dic 2026, pedido explícito del usuario: igual que "Precio fuente:
  // Capacity" ya hace para Venta (botUpdateAdCostBadge) -- en modo Capacity,
  // el "Techo máximo" de Compra se llena solo con el buyPrice del Capacity
  // activo en la misma moneda (para VES, el precio al que se vendieron los
  // USDT que generaron ese Capacity), YA RESTÁNDOLE el "Margen de seguridad
  // (%)" que el usuario haya puesto (botPriceFloorPct, reusado para Compra --
  // pedido explícito: "puedo escribir el % que me quiero ganar y que eso
  // determine hasta qué precio compite el bot") Y la comisión de Binance, las
  // dos en el mismo campo (dic 2026, pedido explícito: "lo q no tiene q salir
  // es el valor de precio maximo real... con el precio q nos este dando el
  // techo maximo es suficiente") -- el techo que se ve es directamente:
  // buyPrice x (1 - margen%) x (1 - comisión%), sin ningún hint aparte.
  // Si no hay ningún capacity activo, se deja en "0" a propósito (igual que
  // Venta) para que se note de inmediato que falta configurar uno, en vez de
  // quedar con un techo manual viejo.
  // dic 2026, pedido explícito del usuario: "no sale el precio de capacity
  // por ningun lado" -- hasta ahora solo se veía el techo YA calculado
  // (capacity - margen), sin mostrar nunca el precio crudo del Capacity ni
  // el costo real (capacity - comisión) de los que sale ese techo. Esto
  // muestra esos dos números tal cual, debajo de "Precio fuente".
  window.botUpdateCapacityPriceHint = function(realId, buyPrice){
    var hint = document.getElementById("adCfg_" + realId + "_CapacityPriceHint");
    if(!hint) return;
    if(buyPrice === null || buyPrice === undefined || isNaN(Number(buyPrice)) || Number(buyPrice) <= 0){
      hint.textContent = "";
      return;
    }
    var fiat = getAdFiat(realId);
    var dec = priceDecimalsFor(fiat);
    var commPct = parseFloat(document.getElementById("adCfg_" + realId + "_CommissionPct")?.value) || 0;
    var realCost = Number(buyPrice) * (1 - commPct / 100);
    hint.textContent = "Capacity: " + Number(buyPrice).toFixed(dec) + " " + fiat + "  →  costo real (con comisión): " + realCost.toFixed(dec) + " " + fiat;
  };

  // dic 2026, pedido explícito del usuario: muestra/oculta "Precio de
  // referencia" (solo tiene sentido en Manual) al cambiar el select.
  window.botToggleManualRefPriceVisibility = function(realId){
    var source = document.getElementById("adCfg_" + realId + "_PriceSource")?.value || 'manual';
    var lbl = document.getElementById("adCfg_" + realId + "_ManualRefPriceLabel");
    if(lbl) lbl.style.display = source === 'manual' ? '' : 'none';
  };

  // dic 2026, pedido explícito del usuario: "el precio de referencia que yo
  // ponga ahí es el que se va a usar como referencia" -- el precio base para
  // calcular Margen/Techo es el del Capacity activo en modo Capacity, o el
  // que el usuario escribe en "Precio de referencia" en modo Manual. Nunca
  // mezcla los dos (Manual NO usa el Capacity).
  function botGetBuyRefPriceSync(realId){
    var source = document.getElementById("adCfg_" + realId + "_PriceSource")?.value || 'manual';
    if(source === 'manual'){
      var v = parseFloat(document.getElementById("adCfg_" + realId + "_ManualRefPrice")?.value);
      return (!isNaN(v) && v > 0) ? v : null;
    }
    var fiat = getAdFiat(realId);
    var cache = window.__p2pCapacityCache;
    var active = (cache && Array.isArray(cache) && cache.length > 0) ? findActiveCapacityFrom(cache, fiat) : null;
    return (active && active.buyPrice) ? Number(active.buyPrice) : null;
  }

  // dic 2026, pedido explícito del usuario: solo muestra el precio real del
  // Capacity (el "costo real") en el hint -- nunca toca ni guarda el "Techo
  // máximo". Se usa al abrir la tarjeta (botToggleAdCfg), para que el
  // usuario SIEMPRE vea esa referencia (en modo Manual o Capacity) sin
  // riesgo de que abrir la tarjeta le pise un techo que ya ajustó a mano.
  window.botRefreshCapacityCostHint = function(realId){
    var source = document.getElementById("adCfg_" + realId + "_PriceSource")?.value || 'manual';
    if(source === 'manual'){
      window.botUpdateCapacityPriceHint(realId, botGetBuyRefPriceSync(realId));
      return;
    }
    var fiat = getAdFiat(realId);
    var cache = window.__p2pCapacityCache;
    var active = (cache && Array.isArray(cache) && cache.length > 0) ? findActiveCapacityFrom(cache, fiat) : null;
    if(active){ window.botUpdateCapacityPriceHint(realId, active.buyPrice); return; }
    fetch('/api/p2p/capacity', { credentials: 'include' }).then(function(r){ return r.json(); }).then(function(data){
      var fetched = (data?.ok && Array.isArray(data.items)) ? findActiveCapacityFrom(data.items, fiat) : null;
      window.botUpdateCapacityPriceHint(realId, fetched ? fetched.buyPrice : null);
    }).catch(function(){});
  };

  window.botUpdateBuyCeilingFromCapacity = function(realId){
    if(window.__p2pPanelJustLoaded) return; // ver comentario al inicio del archivo
    // BUG REAL encontrado y arreglado (dic 2026, dinero real afectado): esta
    // función escribe en botSafeMarginPct un PRECIO ABSOLUTO (el "techo
    // máximo" de Compra), pero ese mismo campo en un anuncio de VENTA
    // significa un PORCENTAJE de margen -- y esta función nunca revisaba de
    // qué tipo era el anuncio antes de escribir. Como se dispara cada vez
    // que se escribe un "Precio manual" (ver botSetLiveMonitorManualRefPrice
    // y los demás llamadores de abajo), anuncios de VENTA con precio manual
    // (ej. DJ BANCO ESTADO, DJ TODOS LOS BANCOS) terminaron con su margen
    // real (~1.5%) pisado por un "techo" calculado (~505, la mitad del
    // precio Capacity) -- confirmado en vivo: 3 anuncios con margen "504.63"/
    // "505.33" en vez de un % sano, haciendo que el piso real del bot
    // (safeFloor) se calculara ~6x por encima del costo real. Nunca volver a
    // quitar este guard sin revisar este comentario primero.
    var __pillEl = document.querySelector('.bot-ad-pill[data-ad-real-id="' + realId + '"]');
    var __isBuyAd = __pillEl && __pillEl.getAttribute('data-ad-tradetype') === 'BUY';
    if(!__isBuyAd) return;
    // dic 2026, pedido explícito del usuario: "el precio de referencia que yo
    // ponga ahí es el que se va a usar como referencia" (Manual), "el precio
    // Capacity manda... en base a ese costo real es que los parámetros
    // funcionan" (Capacity) -- mismo cálculo (techo = precio base x
    // (1-margen%)) en los dos modos, solo cambia de dónde sale el precio
    // base: Capacity activo, o lo que el usuario escribió en "Precio de
    // referencia". "Precio fuente: Manual" sigue significando, para el BOT
    // (servidor, engine.ts), que el precio base NO se recalcula solo cuando
    // cambia el Capacity de fondo -- queda fijo hasta que el usuario lo
    // vuelva a escribir.
    var fiat = getAdFiat(realId);
    // dic 2026, bug real reportado por el usuario: escribió "1041" pensando
    // en un precio, pero este campo es un %, así que la fórmula de abajo dio
    // un techo NEGATIVO (-10.369) -- un margen >=100% nunca tiene sentido acá
    // (implicaría ganar más de lo que cuesta el precio base entero). Se
    // limita a un rango sano [0, 50] para que un error de tipeo nunca pueda
    // producir un techo absurdo o negativo.
    var marginPctInput = document.getElementById("adCfg_" + realId + "_PriceFloorPct");
    var marginPct = parseFloat(marginPctInput?.value);
    if(isNaN(marginPct) || marginPct < 0) marginPct = 0;
    if(marginPct > 50){
      marginPct = 50;
      if(marginPctInput) marginPctInput.value = "50";
    }
    // dic 2026, pedido explícito del usuario: "lo q no tiene q salir es el
    // valor de precio maximo real... con el precio q nos este dando el techo
    // maximo es suficiente es el unico q necesitamos" -- antes este campo
    // guardaba solo costo×(1-margen%), y la comisión se restaba aparte en un
    // hint separado (botBuyCeilingHint, ya eliminado) que mostraba el número
    // de verdad. Ahora "Techo máximo" ES directamente ese número final: se le
    // resta el margen Y la comisión acá mismo, en un solo paso, sin ningún
    // hint extra abajo.
    var commPctForCeiling = parseFloat(document.getElementById("adCfg_" + realId + "_CommissionPct")?.value) || 0;
    var applyMargin = function(buyPrice){ return Number(buyPrice) * (1 - marginPct / 100) * (1 - commPctForCeiling / 100); };
    var writeCeiling = function(buyPrice){
      window.botUpdateCapacityPriceHint(realId, buyPrice);
      if(!buyPrice){ return; }
      var ceilingInp = document.getElementById("adCfg_" + realId + "_SafeMarginPct");
      if(ceilingInp){
        ceilingInp.value = applyMargin(buyPrice).toFixed(priceDecimalsFor(fiat));
        // "cuando yo le doy a margen de seguridad suma o baja techo maximo
        // no hace nada" (dic 2026, bug real reportado por el usuario): este
        // cálculo SIEMPRE escribió bien el resultado y SIEMPRE se guardó
        // bien (ver el debounce de abajo) -- el problema es que solo tocaba
        // este input viejo (escondido, de la Configuración de antes), nunca
        // el estado de la pantalla DJ en vivo (window.__liveMonitorAdState)
        // ni la repintaba -- el pad "Techo máximo" quedaba con el número
        // viejo en pantalla hasta el próximo refresh de ads del servidor.
        // Se sincroniza acá para que se vea al toque, mismo patrón que ya
        // usa botSetLiveMonitorBuyCeiling.
        var djState = window.__liveMonitorAdState && window.__liveMonitorAdState[realId];
        if(djState){
          djState.botSafeMarginPct = Number(ceilingInp.value);
          if(typeof window.botRenderExploreLiveMonitor === 'function') window.botRenderExploreLiveMonitor(realId);
        }
        // Mismo debounce que botUpdateMarginFromCeiling (sentido contrario):
        // una ráfaga de clicks en +/- de "Margen de seguridad" no debe
        // disparar un guardado por click.
        if(!window.__botCeilingFromMarginTimers) window.__botCeilingFromMarginTimers = {};
        if(window.__botCeilingFromMarginTimers[realId]) clearTimeout(window.__botCeilingFromMarginTimers[realId]);
        window.__botCeilingFromMarginTimers[realId] = setTimeout(function(){
          botSaveAdCfgField(realId, 'botSafeMarginPct', ceilingInp.value);
        }, 400);
      }
    };

    var source = document.getElementById("adCfg_" + realId + "_PriceSource")?.value || 'manual';
    if(source === 'manual'){
      writeCeiling(botGetBuyRefPriceSync(realId));
      return;
    }
    var cache = window.__p2pCapacityCache;
    var active;
    if(cache && Array.isArray(cache) && cache.length > 0){
      active = findActiveCapacityFrom(cache, fiat);
    }
    if(!active){
      fetch('/api/p2p/capacity', { credentials: 'include' }).then(function(r){ return r.json(); }).then(function(data){
        var fetched = (data?.ok && Array.isArray(data.items)) ? findActiveCapacityFrom(data.items, fiat) : null;
        writeCeiling(fetched ? fetched.buyPrice : null);
      }).catch(function(){});
      return;
    }
    writeCeiling(active.buyPrice);
  };

  // dic 2026, pedido explícito del usuario: "ambos deben estar conectados"
  // -- si en vez de escribir el % directo el usuario ajusta el "Techo
  // máximo" a mano (+/- buscando un punto más preciso), el "Margen de
  // seguridad (%)" tiene que reflejar ese cambio, en el sentido que sea
  // (subiendo o bajando). Va en sentido CONTRARIO a
  // botUpdateBuyCeilingFromCapacity -- esta solo LEE el techo y escribe el
  // % implícito, nunca vuelve a tocar el techo (si lo hiciera, se arma un
  // loop infinito entre los dos campos).
  window.botUpdateMarginFromCeiling = function(realId){
    if(window.__p2pPanelJustLoaded) return; // ver comentario al inicio del archivo
    // dic 2026: usa el precio de referencia que corresponda según el modo
    // (Capacity o el escrito a mano en Manual) -- ver botGetBuyRefPriceSync.
    var fiat = getAdFiat(realId);
    var refPrice = botGetBuyRefPriceSync(realId);
    if(!refPrice) return;
    var ceilingInp = document.getElementById("adCfg_" + realId + "_SafeMarginPct");
    var marginInp = document.getElementById("adCfg_" + realId + "_PriceFloorPct");
    if(!ceilingInp || !marginInp) return;
    var ceiling = parseFloat(ceilingInp.value);
    if(isNaN(ceiling)) return;
    // dic 2026: "Techo máximo" ahora ya trae la comisión descontada (ver
    // writeCeiling más arriba), así que para despejar el % de margen hay que
    // quitarle primero el efecto de la comisión a la referencia -- si no, el
    // % calculado saldría más alto de lo que el usuario realmente quiso.
    var commPct = parseFloat(document.getElementById("adCfg_" + realId + "_CommissionPct")?.value) || 0;
    var refAfterCommission = refPrice * (1 - commPct / 100);
    if(!refAfterCommission) return;
    var marginPct = (1 - ceiling / refAfterCommission) * 100;
    marginInp.value = marginPct.toFixed(priceDecimalsFor(fiat));
    // "cuando yo le doy a margen de seguridad suma o baja techo maximo no
    // hace nada" (dic 2026): mismo arreglo que en botUpdateBuyCeilingFromCapacity
    // (sentido contrario) -- sin esto, el pad DJ "Margen seguridad" se queda
    // con el número viejo en pantalla cuando el cambio viene del lado del
    // Techo (botones +/- o el campo de texto nuevo).
    var djState = window.__liveMonitorAdState && window.__liveMonitorAdState[realId];
    if(djState){
      djState.botPriceFloorPct = marginPct;
      if(typeof window.botRenderExploreLiveMonitor === 'function') window.botRenderExploreLiveMonitor(realId);
    }
    // Mismo problema y mismo arreglo que botSafeSave: una ráfaga de clicks
    // en el Techo máximo disparaba un guardado SIN debounce acá, amontonando
    // requests que competían entre sí y dejaban el campo pegado en amarillo
    // (reportado por el usuario). El valor en pantalla se actualiza al
    // toque (arriba); solo el guardado real espera 400ms de silencio.
    if(!window.__botMarginFromCeilingTimers) window.__botMarginFromCeilingTimers = {};
    if(window.__botMarginFromCeilingTimers[realId]) clearTimeout(window.__botMarginFromCeilingTimers[realId]);
    window.__botMarginFromCeilingTimers[realId] = setTimeout(function(){
      botSaveAdCfgField(realId, 'botPriceFloorPct', marginInp.value);
    }, 400);
  };

  window.botAdCfgStrategyChange = function(realId, value){
    var t = document.getElementById("adCfg_" + realId + "_Top1DiffLabel");
    var s = document.getElementById("adCfg_" + realId + "_SpreadPctLabel");
    // "top2"/"top3" (sep 2026) usan el mismo campo "Diferencia top 1" que
    // "top1" -- antes esta condición solo miraba 'top1' exacto, así que
    // top2/top3 mostraban SpreadPct (equivocado) en vez de la diferencia.
    var isTopN = value === 'top1' || value === 'top2' || value === 'top3';
    if(t) t.style.display = isTopN ? '' : 'none';
    if(s) s.style.display = isTopN ? 'none' : '';
    // botAdUpdateSpreadPriceField traduce precio<->% usando _PriceFloorPct
    // como precio de referencia -- eso solo tiene sentido para Venta. En
    // Compra, _PriceFloorPct ahora guarda el "Margen de ganancia (%)" del
    // techo (dic 2026), y "Precio fijo a ofrecer" ya guarda un precio
    // directo sin traducción (ver su propio onchange más arriba) -- nunca
    // hay que llamar a esta función ahí, o corrompería el campo.
    var pillEl = document.querySelector('.bot-ad-pill[data-ad-real-id="' + realId + '"]');
    var isBuyAd = pillEl && pillEl.getAttribute('data-ad-tradetype') === 'BUY';
    if(value === 'spread' && !isBuyAd) window.botAdUpdateSpreadPriceField(realId);
  };

  // "Estrategia Relevo" (oct 2026): el campo "Paso ladder" solo tiene sentido
  // para Leader/Wing3 -- Wing2 usa la Estrategia normal de arriba.
  window.botAdCfgRelevoRoleChange = function(realId, value){
    var el = document.getElementById("adCfg_" + realId + "_RelevoTickStepLabel");
    if(el) el.style.display = (value === 'leader' || value === 'wing3') ? '' : 'none';
  };

  // Pedido explícito del usuario (ago 2026): "Spread fijo" se escribe como un
  // PRECIO en CLP (ej. 923), no como %, igual que ya funciona "Precio fuente:
  // Manual" -- el motor de precios (engine.ts) sigue guardando/usando
  // botSpreadPct como % sin cambios, esto solo traduce precio↔% en el panel.
  async function botAdGetRefPriceAndCommission(realId){
    var refPrice = null;
    var fiat = getAdFiat(realId);
    var src = document.getElementById("adCfg_" + realId + "_PriceSource")?.value;
    if(src === 'capacity'){
      var activePrice = getActiveCapacityBuyPrice(fiat);
      if(activePrice){
        refPrice = activePrice;
      } else {
        try {
          const r = await fetch('/api/p2p/capacity', { credentials: 'include' });
          const d = await r.json();
          if(d?.ok && Array.isArray(d.items)){
            var found = findActiveCapacityFrom(d.items, fiat);
            if(found) refPrice = Number(found.buyPrice);
          }
        } catch(e) {}
      }
    } else {
      var floorInp = document.getElementById("adCfg_" + realId + "_PriceFloorPct");
      if(floorInp && floorInp.value !== '' && !isNaN(parseFloat(floorInp.value))){
        refPrice = parseFloat(floorInp.value);
      }
      if(!refPrice){
        var activePrice = getActiveCapacityBuyPrice(fiat);
        if(activePrice) refPrice = activePrice;
      }
    }
    var commPct = 0;
    if(botSelectedExchange === 'binance'){
      commPct = parseFloat(document.getElementById("adCfg_" + realId + "_CommissionPct").value);
      if(!commPct || isNaN(commPct)) commPct = parseFloat(document.getElementById("botExCommissionPct").value) || 0;
    }
    return { refPrice: refPrice, commPct: commPct };
  }

  // Rellena el campo con el precio equivalente al % ya guardado (data-stored-pct,
  // fijado al renderizar la tarjeta) -- solo si el usuario no está escribiendo
  // ahí mismo ahora, para no pisarle lo que está tipeando.
  window.botAdUpdateSpreadPriceField = async function(realId){
    var input = document.getElementById("adCfg_" + realId + "_SpreadPct");
    if(!input || document.activeElement === input) return;
    var storedPct = parseFloat(input.getAttribute('data-stored-pct'));
    if(isNaN(storedPct)) storedPct = 0;
    var ref = await botAdGetRefPriceAndCommission(realId);
    if(ref.refPrice > 0){
      var price = ref.refPrice * (1 + (ref.commPct + storedPct) / 100);
      input.value = price.toFixed(priceDecimalsFor(getAdFiat(realId)));
    }
    window.botAdUpdateSpreadHint(realId);
  };

  // Feedback en vivo mientras se escribe el precio -- muestra a qué % equivale,
  // igual que el hint de "Margen de seguridad" pero en la dirección contraria.
  window.botAdUpdateSpreadHint = async function(realId){
    var hint = document.getElementById("adCfg_" + realId + "_SpreadHint");
    var input = document.getElementById("adCfg_" + realId + "_SpreadPct");
    if(!hint || !input) return;
    var price = parseFloat(input.value);
    if(isNaN(price)){ hint.textContent = ""; return; }
    var ref = await botAdGetRefPriceAndCommission(realId);
    if(!ref.refPrice || ref.refPrice <= 0){ hint.textContent = "Sin costo real detectado todavía"; hint.style.color = "#fbbf24"; return; }
    var spreadPct = ((price / ref.refPrice) - 1) * 100 - ref.commPct;
    hint.textContent = "→ equivale a " + spreadPct.toFixed(2) + "% sobre tu costo real ($" + ref.refPrice.toFixed(priceDecimalsFor(getAdFiat(realId))) + ")";
    hint.style.color = spreadPct >= 0 ? "#34d399" : "#fb7185";
  };

  // Al guardar: traduce el precio escrito a % (lo que de verdad usa
  // engine.ts) y lo manda por el mismo camino de guardado de siempre
  // (botSaveAdCfgField) -- sin tocar el motor de precios para nada.
  window.botAdSpreadPriceChanged = async function(realId, priceValue){
    var input = document.getElementById("adCfg_" + realId + "_SpreadPct");
    var price = parseFloat(priceValue);
    if(isNaN(price)){
      botSaveAdCfgField(realId, 'botSpreadPct', '');
      return;
    }
    var ref = await botAdGetRefPriceAndCommission(realId);
    if(!ref.refPrice || ref.refPrice <= 0){
      if(input) input.style.outline = "2px solid #fb7185";
      setTimeout(function(){ if(input) input.style.outline = ""; }, 1500);
      return;
    }
    var spreadPct = ((price / ref.refPrice) - 1) * 100 - ref.commPct;
    if(input) input.setAttribute('data-stored-pct', spreadPct);
    botSaveAdCfgField(realId, 'botSpreadPct', spreadPct);
    window.botAdUpdateSpreadHint(realId);
  };

  // Botones +/- para "Margen seguridad (%)" -- pedido explícito del usuario
  // (ago 2026): en móvil el <input type="number"> no muestra flechitas
  // nativas, así que solo se podía escribir el número a mano, sin forma de
  // hacer ajustes finos a golpe de dedo. Paso de 0.01 en ambos botones (mismo
  // paso que el input ya tenía, subida y bajada se mueven igual). Dispara
  // 'input' Y 'change' porque el campo del anuncio
  // solo escucha 'input' (botAdUpdateSafeMarginHint + botSafeSave) mientras
  // que el de la config del exchange solo escucha 'change'
  // (botSaveExchangeConfig) -- así el mismo botón sirve para los dos sin
  // duplicar la lógica de guardado que ya existe en cada uno.
  window.botMarginStep = function(inputId, delta, decimals){
    var el = document.getElementById(inputId);
    if(!el) return;
    var d = decimals != null ? decimals : 2;
    var mult = Math.pow(10, d);
    var cur = parseFloat(el.value);
    if(isNaN(cur)) cur = 0;
    var next = Math.round((cur + delta) * mult) / mult;
    el.value = next.toFixed(d);
    el.dispatchEvent(new Event('input', { bubbles: true }));
    el.dispatchEvent(new Event('change', { bubbles: true }));
  };

  // dic 2026, reportado por el usuario: clickear +/- varias veces seguidas
  // (buscando un punto más preciso en el Techo máximo) disparaba un PUT por
  // cada click, sin ninguna espera -- varios requests en vuelo a la vez
  // podían pisarse entre sí (uno viejo respondiendo DESPUÉS de uno nuevo) y
  // dejar el borde en rojo aunque el último valor sí se hubiera guardado
  // bien. Se agrega un debounce de 400ms por campo (solo se manda el PUT
  // 400ms después del último click/tecla) para que una ráfaga de clicks
  // termine en UN solo request con el valor final, no varios superpuestos.
  window.botSafeSave = function(realId, el){
    if(window.__p2pPanelJustLoaded) return; // ver comentario al inicio del archivo
    if(!window.__botSafeSaveTimers) window.__botSafeSaveTimers = {};
    var timerKey = realId + "_" + el.id;
    if(window.__botSafeSaveTimers[timerKey]) clearTimeout(window.__botSafeSaveTimers[timerKey]);
    window.__botSafeSaveTimers[timerKey] = setTimeout(function(){
      var val = el.value;
      var saveVal;
      if(val === '' || isNaN(Number(val))) {
        saveVal = null; // clear per-ad override → usa exchange config
      } else {
        saveVal = Number(val);
      }
      var container = document.querySelector('[data-ad-real-id="' + realId + '"]');
      var adId = container ? container.getAttribute('data-ad-adid') : '';
      fetch('/api/p2p/bot/ads',{method:'PUT',credentials:'include',headers:{'Content-Type':'application/json'},body:JSON.stringify({exchange:window.botSelectedExchange||'Binance',id:realId,adId:adId||'',botSafeMarginPct:saveVal,label:window.botActiveLabel||'ONZE'})})
        .then(function(r){ return r.json().catch(function(){ return {}; }).then(function(d){ return { ok: r.ok && d?.ok !== false, data: d }; }); })
        .then(function(res){
          el.style.outline = res.ok ? '2px solid #22c55e' : '2px solid #fb7185';
          if(!res.ok) console.error('[botSafeSave] fallo al guardar', timerKey, res.data);
          setTimeout(function(){ el.style.outline=''; }, 800);
        })
        .catch(function(e){ el.style.outline='2px solid #fb7185'; console.error('[botSafeSave] error de red', timerKey, e); setTimeout(function(){ el.style.outline=''; }, 800); });
    }, 400);
  };
  window.botSafeFieldFlash = function(el){ el.style.outline='2px solid #22c55e'; setTimeout(function(){ el.style.outline=''; }, 800); };
  // dic 2026, bug real reportado por el usuario: los campos numéricos de
  // Configuración (Margen de seguridad, Comisión, Top1Diff, etc.) usan
  // <input type="number">, que en Chrome IGNORA por completo la coma decimal
  // (no la deja ni escribir) -- tipear "1,50" (como es normal en español)
  // termina pegando los dígitos sin la coma: el campo queda en "150", NO en
  // "1,50". Como esos campos alimentan directo el cálculo real de precio del
  // bot (engine.ts), un 150% de margen en vez de 1,50% dispara un precio
  // carísimo e incompetitivo hasta que se corrija. Se cambian esos inputs a
  // type="text" (que sí deja escribir la coma) y esta función la convierte a
  // punto ANTES de que cualquier otro handler (guardado, hint, etc.) lea
  // el valor -- así ningún otro código necesita enterarse del cambio.
  window.botSanitizeDecimalInput = function(el){
    if(el && typeof el.value === 'string' && el.value.indexOf(',') !== -1){
      el.value = el.value.replace(/,/g, '.');
    }
  };
  // Formato con puntos de miles mientras se escribe (ej. "100.000") -- pedido
  // explícito del usuario (sep 2026), mismo patrón ya usado en otros campos
  // de CLP del panel (ver socioBnFormatClpInput/usdtFormatClpInput). El
  // guardado real (botSaveAdCfgField) recibe el valor sin puntos.
  window.botFormatAdTransAmountInput = function(el){
    const digits = el.value.replace(/[^\d]/g, '');
    el.value = digits ? Number(digits).toLocaleString('es-CL') : '';
  };

  // "Cantidad a vender (USDT)" (dic 2026, pedido explícito del usuario):
  // botón Max = vaciar el campo y guardar null -- vuelve al sync automático
  // de siempre (repone al 100% del saldo real cada ciclo, ver
  // runBinanceCycle en engine.ts). Un número propio en vez de Max queda
  // como techo fijo que ese mismo sync mantiene solo. El campo vacío
  // muestra el saldo real EN VIVO como placeholder (no como valor guardado)
  // -- al tocar Max, se actualiza al instante con el último saldo conocido
  // (el mismo que ya se ve en la fila "Balance" de la tarjeta), sin esperar
  // al próximo refresco periódico.
  window.botSetQtyManualMax = function(realId){
    var inp = document.getElementById("adCfg_" + realId + "_QtyManualTarget");
    if(inp){
      inp.value = '';
      var balanceSpan = document.getElementById("botAdAmount_" + realId);
      if(balanceSpan && balanceSpan.textContent) inp.placeholder = "Max: " + balanceSpan.textContent;
    }
    // dic 2026: mismo "Max" real, también limpia el input nuevo de la
    // pantalla en vivo (Cantidad a vender) si existe, para que ambos
    // queden sincronizados sin esperar al próximo refresco.
    var inpDj = document.getElementById("adCfg_" + realId + "_QtyManualTargetDj");
    if(inpDj){
      inpDj.value = '';
      var balanceSpanDj = document.getElementById("botAdAmountDj_" + realId);
      if(balanceSpanDj && balanceSpanDj.textContent) inpDj.placeholder = "Max: " + balanceSpanDj.textContent;
    }
    var st = window.__liveMonitorAdState && window.__liveMonitorAdState[realId];
    if(st) st.botQtyManualTarget = null;
    botSaveAdCfgField(realId, 'botQtyManualTarget', '');
  };

  // "Límite mín"/"Límite máx"/"Cantidad a vender" (dic 2026, pedido
  // explícito del usuario: hacer editable el Balance/Límite de la pantalla
  // en vivo, con la misma función real que ya tiene la Configuración
  // técnica) -- mismos campos reales (minAmount/maxAmount/
  // botQtyManualTarget), mismo guardado (botSaveAdCfgField); además
  // escriben en el input viejo (si está en el DOM) para que ambas pantallas
  // queden sincronizadas sin esperar al próximo refresco.
  window.botDjSetMinAmount = function(realId, value){
    var digits = String(value).replace(/[^\d]/g, '');
    var oldInp = document.getElementById("adCfg_" + realId + "_MinAmount");
    if(oldInp) oldInp.value = digits ? Number(digits).toLocaleString('es-CL') : '';
    var st = window.__liveMonitorAdState && window.__liveMonitorAdState[realId];
    if(st) st.minAmount = digits ? Number(digits) : null;
    botSaveAdCfgField(realId, 'minAmount', digits);
  };

  window.botDjSetMaxAmount = function(realId, value){
    var digits = String(value).replace(/[^\d]/g, '');
    var oldInp = document.getElementById("adCfg_" + realId + "_MaxAmount");
    if(oldInp) oldInp.value = digits ? Number(digits).toLocaleString('es-CL') : '';
    var st = window.__liveMonitorAdState && window.__liveMonitorAdState[realId];
    if(st) st.maxAmount = digits ? Number(digits) : null;
    botSaveAdCfgField(realId, 'maxAmount', digits);
  };

  window.botDjSetQtyManualTarget = function(realId, value){
    var digits = String(value).replace(/[^\d]/g, '');
    var oldInp = document.getElementById("adCfg_" + realId + "_QtyManualTarget");
    if(oldInp) oldInp.value = digits ? Number(digits).toLocaleString('es-CL') : '';
    var st = window.__liveMonitorAdState && window.__liveMonitorAdState[realId];
    if(st) st.botQtyManualTarget = digits ? Number(digits) : null;
    botSaveAdCfgField(realId, 'botQtyManualTarget', digits);
  };

  // window.botSetQtyManualMax (arriba) ya limpia AMBOS inputs (viejo y
  // Dj) -- este alias existe solo para que el botón "Max" de la pantalla
  // en vivo tenga su propio nombre de función, consistente con el resto de
  // los setters Dj de acá arriba.
  window.botDjSetQtyManualMax = function(realId){
    window.botSetQtyManualMax(realId);
  };

  // dic 2026, bug real confirmado en vivo con una consulta directa a Neon
  // (pg_stat_activity): el "Margen de ganancia (%)" llamaba a
  // botSaveAdCfgField DIRECTO en cada click de +/- (vía oninput, disparado
  // por botMarginStep), sin ningún debounce -- a diferencia de botSafeSave
  // y botUpdateMarginFromCeiling/botUpdateBuyCeilingFromCapacity que ya lo
  // tenían. Con varios minutos de clicks "buscando un punto preciso", se
  // acumularon más de una docena de UPDATE a LA MISMA fila de P2PBotAd
  // esperando el mismo bloqueo de fila (confirmado: wait_event_type=Lock),
  // y en cuanto una de esas transacciones quedaba colgada sin hacer COMMIT
  // (idle in transaction), bloqueaba a todas las demás en cadena -- de ahí
  // el "se queda en amarillo para siempre" que reportó el usuario. Esta
  // versión debounced (500ms) asegura que una ráfaga de clicks termine en
  // UN solo UPDATE real a esa fila, sin importar cuántos clicks hubo.
  window.botSaveAdCfgFieldDebounced = function(realId, field, value){
    if(window.__p2pPanelJustLoaded) return; // ver comentario al inicio del archivo
    if(!window.__botSaveFieldTimers) window.__botSaveFieldTimers = {};
    var key = realId + "_" + field;
    if(window.__botSaveFieldTimers[key]) clearTimeout(window.__botSaveFieldTimers[key]);
    window.__botSaveFieldTimers[key] = setTimeout(function(){
      botSaveAdCfgField(realId, field, value);
    }, 500);
  };

  // "el borde de lo que estaba cambiando se colocaba en verde... si rechaza
  // se prende en rojo" (dic 2026, pedido explícito del usuario, mismo
  // comportamiento que ya existía en la Configuración de siempre, ahora
  // también en las tarjetas nuevas del monitor en vivo). Mapea el campo real
  // que se está guardando a la clase de la tarjeta DJ correspondiente --
  // algunos campos los comparten Venta y Compra con tarjetas distintas
  // (ej. botSafeMarginPct = "Margen deseado" en Venta, "Margen seguridad" en
  // Compra), pero como un mismo anuncio es SIEMPRE uno u otro lado, nunca
  // coinciden los dos candidatos a la vez -- se usa el primero que exista.
  var DJ_PAD_FIELD_MAP = {
    botStrategy: ['dj-pad-estrategia'],
    botTop1Diff: ['dj-pad-top1diff'],
    botSafeMarginPct: ['dj-pad-margen', 'dj-pad-buymargin'],
    botCycleInterval: ['dj-pad-cycleinterval'],
    botMinAdPriceDiffPct: ['dj-pad-minaddiff'],
    botPriceSource: ['dj-pad-pricesource'],
    botCommissionPct: ['dj-pad-commission'],
    botMinCompetitorCapital: ['dj-pad-capital', 'dj-pad-mincompcapital'],
    botCompeteTransAmount: ['dj-pad-competetrans'],
    botCompetePayTypes: ['dj-pad-paytype'],
    botPriceFloorPct: ['dj-pad-ceiling'],
    minAmount: ['dj-pad-limite'],
    maxAmount: ['dj-pad-limite'],
  };
  function botFlashPad(realId, field, state){
    var classes = DJ_PAD_FIELD_MAP[field];
    if(!classes) return;
    var container = document.getElementById('adLiveMonitor_' + realId);
    if(!container) return;
    var pad = null;
    for(var i = 0; i < classes.length; i++){
      pad = container.querySelector('.' + classes[i] + ' .dj-limits-btn');
      if(pad) break;
    }
    if(!pad) return;
    var color = state === 'pending' ? '#fbbf24' : (state === 'success' ? '#34d399' : '#fb7185');
    pad.style.outline = '2px solid ' + color;
    if(state !== 'pending'){
      setTimeout(function(){ pad.style.outline = ''; }, 1500);
    }
  }

  window.botSaveAdCfgField = function(realId, field, value){
    var body = { exchange: botSelectedExchange, id: realId, label: botActiveLabel || "ONZE" };
    // Read adId from the parent container's data attribute
    var container = document.querySelector('[data-ad-real-id="' + realId + '"]');
    var adId = container ? container.getAttribute('data-ad-adid') : '';
    if (adId) body.adId = adId;
    if(field === 'botCompetePayTypes'){
      body[field] = value === 'match' ? ['__match_ad__'] : ['all'];
    } else if(field === 'botExcludedMerchants' || field === 'botMatchAllowedMerchants'){
      // Nicknames de Binance separados por coma -- guardado como lista,
      // vacío = sin exclusiones/sin permisos de empate (comportamiento
      // normal de siempre).
      var excludedList = String(value || '').split(',').map(function(s){ return s.trim(); }).filter(Boolean);
      body[field] = excludedList.length ? excludedList : null;
    } else if(field === 'botStrategy' || field === 'botPriceSource' || field === 'botRelevoRole'){
      body[field] = value;
    } else {
      var numVal = value === '' ? null : Number(value);
      // Red de seguridad (dic 2026): "Margen de ganancia (%)" de Compra
      // reusa el mismo campo (_PriceFloorPct) que antes era un precio crudo
      // en Venta -- si por cualquier motivo (restauración de valor del
      // navegador al recargar, u otro bug) llega acá un numero fuera de
      // [0,50], NUNCA se guarda tal cual: se recorta ANTES de mandarlo al
      // servidor, no solo en la pantalla (un clamp solo visual dejaba la
      // base de datos con el valor malo aunque la pantalla mostrara 50).
      if(field === 'botPriceFloorPct' && numVal !== null && !isNaN(numVal)){
        var pfInput = document.getElementById("adCfg_" + realId + "_PriceFloorPct");
        if(pfInput && pfInput.getAttribute('max') === '50'){
          if(numVal < 0) numVal = 0;
          if(numVal > 50){ numVal = 50; pfInput.value = "50"; }
        }
      }
      body[field] = numVal;
    }
    // Resalta el campo que realmente se está guardando (antes siempre
    // resaltaba "Margen seguridad" sin importar cuál campo fuera).
    var suffix = field === 'botCompetePayTypes' ? 'CompetePayType' : field.replace(/^bot/, '');
    var targetInput = document.getElementById("adCfg_" + realId + "_" + suffix);
    if(targetInput) targetInput.style.outline = "2px solid #fbbf24";
    botFlashPad(realId, field, 'pending');
    fetch("/api/p2p/bot/ads", {
      method:"PUT", credentials:"include",
      headers:{"Content-Type":"application/json"},
      body: JSON.stringify(body)
    }).then(function(r){
      if(r.ok && targetInput) targetInput.style.outline = "2px solid #34d399";
      else if(!r.ok){
        if(targetInput) targetInput.style.outline = "2px solid #fb7185";
        console.warn("[P2P Bot] save cfg error: HTTP", r.status, r.statusText);
      }
      botFlashPad(realId, field, r.ok ? 'success' : 'error');
      setTimeout(function(){ if(targetInput) targetInput.style.outline = ""; }, 1500);
    }).catch(function(e){
      if(targetInput) targetInput.style.outline = "2px solid #fb7185";
      botFlashPad(realId, field, 'error');
      setTimeout(function(){ if(targetInput) targetInput.style.outline = ""; }, 1500);
      console.warn("[P2P Bot] save cfg error:", e);
    });
  };

  // Pedido explícito del usuario (ago 2026): en vez de escribir el nickname
  // a mano, poder ELEGIR de una lista real de comerciantes vistos en el
  // mercado ahora mismo. Reusa /api/p2p/bot/market (ya existente, guarda una
  // foto de los competidores en cada ciclo del bot) -- no crea ningún
  // endpoint nuevo. Solo llena el mismo input de texto de siempre y dispara
  // el mismo guardado (botSaveAdCfgField) -- cero cambios en cómo se guarda.
  // mode "exclude" (default, comportamiento de siempre) o "match" (sep
  // 2026, pedido explícito del usuario: el mismo picker para elegir con
  // quién el anuncio puede EMPATAR precio, no solo a quién excluir).
  window.botOpenExcludeMerchantsModal = async function(realId, mode){
    mode = mode === 'match' ? 'match' : 'exclude';
    var fieldSuffix = mode === 'match' ? 'MatchAllowedMerchants' : 'ExcludedMerchants';
    var fieldName = mode === 'match' ? 'botMatchAllowedMerchants' : 'botExcludedMerchants';
    var modalId = mode === 'match' ? 'botMatchAllowedMerchantsModal' : 'botExcludeMerchantsModal';
    var listId = mode === 'match' ? 'botMatchAllowedMerchantsList' : 'botExcludeMerchantsList';
    var titleText = mode === 'match' ? 'Comerciantes con los que puedo igualar precio' : 'Excluir comerciantes';
    var introText = mode === 'match' ? 'Marca con quién el anuncio puede quedar en el mismo precio, sin restarle la diferencia.' : 'Marca a quién NO seguirle el precio.';

    var input = document.getElementById("adCfg_" + realId + "_" + fieldSuffix);
    var current = new Set(
      (input ? input.value : "").split(",").map(function(s){ return s.trim(); }).filter(Boolean)
    );

    // Pedido explícito del usuario (ago 2026): el anuncio "Banco Estado" debe
    // mostrar solo comerciantes que acepten Banco Estado (igual que compite
    // de verdad ese anuncio, __match_ad__ en engine.ts); el anuncio "todos
    // los bancos" sigue mostrando el mercado completo, sin cambios.
    var container = document.querySelector('[data-ad-real-id="' + realId + '"]');
    var adPayType = container ? container.getAttribute('data-ad-paytype') : 'all';
    var adPayMethods = [];
    try{ adPayMethods = JSON.parse((container && container.getAttribute('data-ad-paymethods')) || '[]'); }catch(e){}
    var adPayMethodsLower = adPayMethods.map(function(p){ return String(p).trim().toLowerCase(); });

    var backdrop = document.getElementById(modalId);
    if(backdrop) backdrop.remove();
    backdrop = document.createElement("div");
    backdrop.id = modalId;
    backdrop.style.cssText = "position:fixed;inset:0;z-index:1000002;display:flex;align-items:flex-start;justify-content:center;overflow-y:auto;padding:20px;background:rgba(10,13,20,.72);backdrop-filter:blur(10px);";
    backdrop.addEventListener("mousedown", function(e){ if(e.target === backdrop) backdrop.remove(); });

    backdrop.innerHTML = '<div style="width:min(440px,100%);border:1px solid rgba(148,163,184,.18);background:linear-gradient(180deg,rgba(28,29,36,.98),rgba(10,13,20,.98));border-radius:16px;padding:20px;position:relative;">'
      + '<button type="button" onclick="document.getElementById(\'' + modalId + '\').remove()" style="position:absolute;top:14px;right:14px;width:26px;height:26px;border-radius:8px;border:1px solid rgba(148,163,184,.2);background:rgba(148,163,184,.1);color:#cbd5e1;cursor:pointer;font-size:15px;line-height:1;">✕</button>'
      + '<h3 style="color:#f8fafc;margin-bottom:4px;padding-right:30px;font-size:16px;">' + titleText + '</h3>'
      + '<p style="color:#8aa0ba;font-size:12px;margin-bottom:14px;">' + introText + ' Lista tomada del último ciclo del bot' + (adPayType === 'match' ? ' — filtrada al mismo método de pago de este anuncio' : ' — mercado completo') + '.</p>'
      + '<div id="' + listId + '" style="max-height:50vh;overflow-y:auto;display:flex;flex-direction:column;gap:2px;">Cargando comerciantes…</div>'
      + '<div style="display:flex;justify-content:flex-end;gap:8px;margin-top:16px;">'
      + '<button type="button" class="btn secondary" onclick="document.getElementById(\'' + modalId + '\').remove()">Cancelar</button>'
      + '<button type="button" class="btn" onclick="window.botSaveExcludedMerchantsFromModal(' + realId + ',\'' + mode + '\')">Guardar</button>'
      + '</div></div>';
    document.body.appendChild(backdrop);

    try{
      var res = await fetch("/api/p2p/bot/market?type=latest&exchange=" + encodeURIComponent(botSelectedExchange) + "&label=" + encodeURIComponent(botActiveLabel || "ONZE") + "&limit=60&live=true", { credentials: "include" });
      var data = await res.json();
      var listEl = document.getElementById(listId);
      if(!listEl) return;
      if(!data.ok){
        listEl.innerHTML = '<div style="padding:16px;text-align:center;color:#fb7185;font-size:13px;">Error trayendo el mercado: ' + escHtml(data.error || 'desconocido') + '</div>';
        return;
      }
      var ranked = (data.data && Array.isArray(data.data.ranked)) ? data.data.ranked : [];
      if(adPayType === 'match' && adPayMethodsLower.length > 0){
        // El propio anuncio guarda su método de pago como IDENTIFICADOR
        // (código interno de Binance, ver /api/p2p/bot/ads), no como nombre
        // legible -- por eso se compara contra ambos campos (identifier Y
        // name) de cada competidor, igual que hace engine.ts para no
        // quedarse sin coincidencias por comparar cosas distintas.
        ranked = ranked.filter(function(c){
          var cmpValues = (c.paymentMethods || []).reduce(function(acc, pm){
            if(pm.identifier) acc.push(String(pm.identifier).trim().toLowerCase());
            if(pm.name) acc.push(String(pm.name).trim().toLowerCase());
            return acc;
          }, []);
          return cmpValues.some(function(v){ return adPayMethodsLower.indexOf(v) !== -1; });
        });
      }
      // Por si algún nickname que ya estaba marcado ya no aparece en el mercado ahora mismo -- lo mostramos igual, marcado, al final.
      var seenNick = new Set(ranked.map(function(c){ return c.nickName; }));
      var extra = Array.from(current).filter(function(n){ return !seenNick.has(n); }).map(function(n){ return { nickName: n, price: null, available: null }; });
      var all = ranked.concat(extra);
      if(all.length === 0){
        listEl.innerHTML = adPayType === 'match'
          ? '<div style="padding:16px;text-align:center;color:#64748b;font-size:13px;">Ningún comerciante con este método de pago apareció en el último ciclo. Vuelve a intentar en un momento, o escribe el nombre a mano.</div>'
          : '<div style="padding:16px;text-align:center;color:#64748b;font-size:13px;">Sin datos de mercado todavía. Deja el bot corriendo un momento y vuelve a intentar, o escribe el nombre a mano.</div>';
        return;
      }
      listEl.innerHTML = all.map(function(c){
        var nick = c.nickName || "(sin nombre)";
        var checked = current.has(c.nickName) ? "checked" : "";
        var fmtNum = function(n, dec){ return Number(n).toLocaleString("es-CL", { minimumFractionDigits: dec, maximumFractionDigits: dec }); };
        var metaFiat = getAdFiat(realId);
        var meta = (c.price != null ? fmtNum(c.price, priceDecimalsFor(metaFiat)) + " " + metaFiat : "") + (c.available != null ? " · " + fmtNum(c.available, 0) + " USDT disp." : "");
        return '<label style="display:flex;align-items:center;gap:10px;padding:8px 6px;border-bottom:1px solid rgba(148,163,184,.08);cursor:pointer;">'
          + '<input type="checkbox" value="' + escHtml(c.nickName || "") + '" ' + checked + ' style="flex:0 0 auto;width:16px;height:16px;">'
          + '<span style="flex:1;min-width:0;"><div style="color:#f8fafc;font-size:13px;font-weight:600;">' + escHtml(nick) + '</div>'
          + (meta ? '<div style="color:#8aa0ba;font-size:11px;margin-top:1px;">' + escHtml(meta) + '</div>' : '') + '</span>'
          + '</label>';
      }).join("");
    }catch(e){
      var listEl2 = document.getElementById(listId);
      if(listEl2) listEl2.innerHTML = '<div style="padding:16px;text-align:center;color:#fb7185;font-size:13px;">Error cargando la lista: ' + escHtml(e.message || "") + '</div>';
    }
  };

  window.botSaveExcludedMerchantsFromModal = function(realId, mode){
    mode = mode === 'match' ? 'match' : 'exclude';
    var fieldSuffix = mode === 'match' ? 'MatchAllowedMerchants' : 'ExcludedMerchants';
    var fieldName = mode === 'match' ? 'botMatchAllowedMerchants' : 'botExcludedMerchants';
    var modalId = mode === 'match' ? 'botMatchAllowedMerchantsModal' : 'botExcludeMerchantsModal';
    var modal = document.getElementById(modalId);
    if(!modal) return;
    var checked = Array.from(modal.querySelectorAll('input[type="checkbox"]:checked')).map(function(el){ return el.value; }).filter(Boolean);
    var input = document.getElementById("adCfg_" + realId + "_" + fieldSuffix);
    if(input){
      input.value = checked.join(", ");
      botSaveAdCfgField(realId, fieldName, input.value);
    }
    // dic 2026: refresca el pad nuevo del monitor en vivo (muestra "N
    // elegidos") para que no quede con el conteo viejo hasta el próximo
    // refresh periódico.
    var st = window.__liveMonitorAdState && window.__liveMonitorAdState[realId];
    if(st) st[fieldName] = checked;
    if(typeof window.botRenderExploreLiveMonitor === 'function') window.botRenderExploreLiveMonitor(realId);
    modal.remove();
  };

  window.botSaveAdCfgBulk = function(realId){
    if(!realId) return;
    var body = { exchange: botSelectedExchange, id: realId, label: botActiveLabel || "ONZE" };
    // Read adId from the parent container's data attribute
    var container = document.querySelector('[data-ad-real-id="' + realId + '"]');
    var adId = container ? container.getAttribute('data-ad-adid') : '';
    if (adId) body.adId = adId;
    // Bug real (sep 2026): esta función leía varios campos con `.value`
    // directo, sin chequear null primero -- funcionaba porque Venta siempre
    // dibuja los 10 campos. El panel de Compra (nuevo) dibuja un set MÁS
    // CHICO de campos (no existe "Precio fuente"/"Precio piso" para Compra,
    // no hay "costo" del cual derivar un piso) -- sin el `?.`, clickear el
    // botón 💾 de un anuncio de Compra tiraba un TypeError y no guardaba
    // nada. Con `?.` cada campo ausente simplemente queda `null` (comportamiento
    // ya esperado más abajo), cero cambio para Venta donde todos existen.
    body.botStrategy       = document.getElementById("adCfg_" + realId + "_Strategy")?.value;
    body.botTop1Diff       = parseFloat(document.getElementById("adCfg_" + realId + "_Top1Diff")?.value);
    if(isNaN(body.botTop1Diff)) body.botTop1Diff = null;
    // El campo ahora muestra un PRECIO (CLP), no el %; el % real que usa el
    // motor de precios queda guardado en data-stored-pct (lo actualiza
    // botAdSpreadPriceChanged cada vez que se edita el precio). Para Compra
    // no hay traducción a % -- el precio fijo se guarda directo (ver
    // botRenderAdPill), por eso primero se intenta data-stored-pct y si no
    // existe se cae al valor crudo del campo.
    var spreadPctInp = document.getElementById("adCfg_" + realId + "_SpreadPct");
    body.botSpreadPct = spreadPctInp ? parseFloat(spreadPctInp.getAttribute('data-stored-pct')) : NaN;
    if(isNaN(body.botSpreadPct)) body.botSpreadPct = spreadPctInp ? parseFloat(spreadPctInp.value) : NaN;
    if(isNaN(body.botSpreadPct)) body.botSpreadPct = null;
    var priceSourceInp = document.getElementById("adCfg_" + realId + "_PriceSource");
    if(priceSourceInp) body.botPriceSource = priceSourceInp.value;
    var priceFloorInp = document.getElementById("adCfg_" + realId + "_PriceFloorPct");
    if(priceFloorInp){
      body.botPriceFloorPct = parseFloat(priceFloorInp.value);
      if(isNaN(body.botPriceFloorPct)) body.botPriceFloorPct = null;
    }
    body.botCommissionPct  = parseFloat(document.getElementById("adCfg_" + realId + "_CommissionPct")?.value);
    if(isNaN(body.botCommissionPct)) body.botCommissionPct = null;
    body.botSafeMarginPct  = parseFloat(document.getElementById("adCfg_" + realId + "_SafeMarginPct")?.value);
    if(isNaN(body.botSafeMarginPct)) body.botSafeMarginPct = null;
    body.botMinCompetitorCapital = parseFloat(document.getElementById("adCfg_" + realId + "_MinCompetitorCapital")?.value);
    if(isNaN(body.botMinCompetitorCapital)) body.botMinCompetitorCapital = null;
    var payType = document.getElementById("adCfg_" + realId + "_CompetePayType")?.value;
    body.botCompetePayTypes = payType === "match" ? ["__match_ad__"] : null;
    var excludedInp = document.getElementById("adCfg_" + realId + "_ExcludedMerchants");
    if(excludedInp){
      var excludedList2 = String(excludedInp.value || '').split(',').map(function(s){ return s.trim(); }).filter(Boolean);
      body.botExcludedMerchants = excludedList2.length ? excludedList2 : null;
    }
    var cycleInp = document.getElementById("adCfg_" + realId + "_CycleInterval");
    body.botCycleInterval = cycleInp ? parseInt(cycleInp.value) || null : null;
    var mdInp = document.getElementById("adCfg_" + realId + "_MinAdPriceDiffPct");
    body.botMinAdPriceDiffPct = mdInp ? parseFloat(mdInp.value) || null : null;
    var _r = Math.random().toString(36).slice(2);
    fetch("/api/p2p/bot/ads?_=" + _r, {
      method:"PUT", credentials:"include",
      headers:{"Content-Type":"application/json"},
      body: JSON.stringify(body)
    }).then(function(r){
      if(r.ok) window.botLoadAds();
      else console.warn("[P2P Bot] save bulk error: HTTP", r.status, r.statusText);
    }).catch(function(e){ console.warn("[P2P Bot] save bulk error:", e); });
  };

  window.botUpdateAdCostBadge = function(realId){
    var source = document.getElementById("adCfg_" + realId + "_PriceSource")?.value || 'manual';
    if(source === 'manual' || source === 'competitor') { botRefreshAdPrices(); botAdUpdateRealCost(realId); return; }
    var fiat = getAdFiat(realId);
    var cache = window.__p2pCapacityCache;
    var active;
      if(cache && Array.isArray(cache) && cache.length > 0){
        active = findActiveCapacityFrom(cache, fiat);
      }
      if(!active){
        fetch('/api/p2p/capacity', { credentials: 'include' }).then(function(r){ return r.json(); }).then(function(data){
          if(data?.ok && Array.isArray(data.items)){
            var fetched = findActiveCapacityFrom(data.items, fiat);
          if(fetched){
            var fi = document.getElementById("adCfg_" + realId + "_PriceFloorPct");
            if(fi) { fi.value = Number(fetched.buyPrice).toFixed(priceDecimalsFor(fiat)); botSaveAdCfgField(realId, 'botPriceFloorPct', fi.value); }
          } else {
            var fi2 = document.getElementById("adCfg_" + realId + "_PriceFloorPct");
            if(fi2) { fi2.value = "0"; botSaveAdCfgField(realId, 'botPriceFloorPct', "0"); }
          }
        } else {
          var fi3 = document.getElementById("adCfg_" + realId + "_PriceFloorPct");
          if(fi3) { fi3.value = "0"; botSaveAdCfgField(realId, 'botPriceFloorPct', "0"); }
        }
        botRefreshAdPrices();
        botAdUpdateRealCost(realId);
      }).catch(function(){});
      return;
    }
    var floorInp = document.getElementById("adCfg_" + realId + "_PriceFloorPct");
    if(floorInp) {
      floorInp.value = Number(active.buyPrice).toFixed(priceDecimalsFor(fiat));
      botSaveAdCfgField(realId, 'botPriceFloorPct', floorInp.value);
    }
    botRefreshAdPrices();
    botAdUpdateRealCost(realId);
  };

  window.botAdUpdateRealCost = function(realId){
    var costEl = document.getElementById("adCfg_" + realId + "_RealCost");
    if(!costEl) return;
    var source = document.getElementById("adCfg_" + realId + "_PriceSource")?.value || 'manual';
    // "Competidor" (dic 2026) no tiene un costo fijo que mostrar acá -- el
    // piso sale del precio del competidor elegido en cada ciclo, no de un
    // número fijo guardado -- mostrar el badge de "costo real" confundiría
    // (parecería un costo fijo tipo Capacity/Manual, que no existe acá).
    if(source === 'competitor'){ costEl.style.display = 'none'; return; }
    var basePrice = 0;
    var priceSource = "";
    if(source === 'capacity'){
      var cache = window.__p2pCapacityCache;
      if(cache && Array.isArray(cache)){
        var active = findActiveCapacityFrom(cache, getAdFiat(realId));
        if(active?.buyPrice){
          basePrice = Number(active.buyPrice);
          priceSource = active.provider || active.country || "Capacity";
        }
      }
    }else{
      var manualVal = document.getElementById("adCfg_" + realId + "_PriceFloorPct")?.value;
      basePrice = parseFloat(manualVal) || 0;
      priceSource = "Manual";
    }
    if(basePrice > 0){
      var commPct = parseFloat(document.getElementById("adCfg_" + realId + "_CommissionPct").value);
      if(!commPct || isNaN(commPct)) commPct = parseFloat(document.getElementById("botExCommissionPct").value) || 0.14;
      var realCost = basePrice * (1 + commPct / 100);
      var costDecimals = priceDecimalsFor(getAdFiat(realId));
      if(botSelectedExchange === 'binance'){
        costEl.textContent = "COSTO REAL: $" + realCost.toFixed(costDecimals) + " (" + priceSource + " + " + commPct + "%)";
      }else{
        costEl.textContent = "PRECIO: $" + basePrice.toFixed(costDecimals);
      }
      costEl.style.display = '';
    }else{
      costEl.style.display = 'none';
    }
  };

  window.botRefreshAdPrices = async function(){
    var ex = botSelectedExchange;
    if(!ex) return;
    try{
      var r = await fetch("/api/p2p/bot/ads?exchange=" + encodeURIComponent(ex) + "&label=" + encodeURIComponent(botActiveLabel || "ONZE"), { credentials:"include" });
      var d = await r.json();
      if(!d?.ok || !Array.isArray(d.ads)) return;
      d.ads.forEach(function(a){
        var priceSpan = document.getElementById("botAdPrice_" + a.id);
        if(priceSpan && a.price != null) priceSpan.textContent = Number(a.price).toFixed(priceDecimalsFor(a.fiat));
        var amountSpan = document.getElementById("botAdAmount_" + a.id);
        if(amountSpan && a.amount != null) amountSpan.textContent = fmtFlex(a.amount) + " " + (a.asset||'USDT');
        var limitsSpan = document.getElementById("botAdLimits_" + a.id);
        if(limitsSpan && a.minAmount != null) limitsSpan.textContent = "$" + fmtInt(a.minAmount) + " - $" + fmtInt(a.maxAmount) + " " + (a.fiat || "CLP");
        // dic 2026: mismo refresh también para los campos nuevos de la
        // pantalla en vivo (Balance/Límite), más el cache que usa el
        // re-render de esa pantalla cuando no llega un liveAd fresco.
        var amountSpanDj = document.getElementById("botAdAmountDj_" + a.id);
        if(amountSpanDj && a.amount != null) amountSpanDj.textContent = fmtFlex(a.amount) + " " + (a.asset||'USDT');
        var limitsSpanDj = document.getElementById("botAdLimitsDj_" + a.id);
        if(limitsSpanDj && a.minAmount != null) limitsSpanDj.textContent = "$" + fmtInt(a.minAmount) + " – $" + fmtInt(a.maxAmount);
        var stDj = window.__liveMonitorAdState && window.__liveMonitorAdState[a.id];
        if(stDj){
          if(a.amount != null) stDj.amount = Number(a.amount);
          if(a.asset) stDj.asset = a.asset;
          if(a.minAmount != null) stDj.minAmount = Number(a.minAmount);
          if(a.maxAmount != null) stDj.maxAmount = Number(a.maxAmount);
        }
        // "Cantidad a vender (USDT)" (dic 2026, pedido explícito del
        // usuario): en modo Max (vacío/automático) el placeholder muestra
        // el saldo real EN VIVO, para que se vea cuánto es "Max" sin tener
        // que adivinar -- solo si el campo está vacío (modo Max) y el
        // usuario no lo tiene con el foco puesto.
        if(a.tradeType !== 'BUY'){
          var qtyInp = document.getElementById("adCfg_" + a.id + "_QtyManualTarget");
          if(qtyInp && document.activeElement !== qtyInp && !qtyInp.value){
            qtyInp.placeholder = "Max: " + fmtFlex(a.amount) + " USDT";
          }
          // dic 2026: mismo placeholder "Max: ..." en vivo, también para el
          // input nuevo de la pantalla en vivo.
          var qtyInpDj = document.getElementById("adCfg_" + a.id + "_QtyManualTargetDj");
          if(qtyInpDj && document.activeElement !== qtyInpDj && !qtyInpDj.value){
            qtyInpDj.placeholder = "Max: " + fmtFlex(a.amount) + " USDT";
          }
        }
        // Pedido explícito del usuario (dic 2026): "ver en vivo" cómo el
        // ancla ratchet (Precio fuente: Competidor) va subiendo sola, sin
        // tener que salir y volver a entrar a la pestaña. Solo toca el
        // campo si el usuario no lo tiene foco (no le pisa lo que está
        // escribiendo a mano en este instante).
        if(a.botPriceSource === 'competitor'){
          var anchorInp = document.getElementById("adCfg_" + a.id + "_PriceFloorPct");
          var floorInp = document.getElementById("adCfg_" + a.id + "_CompetitorFloorDisplay");
          // "Precio ancla" ahora es editable (dic 2026) -- no pisar ninguno
          // de los 2 campos si el usuario tiene el foco puesto ahí mismo.
          if(anchorInp && document.activeElement !== anchorInp && document.activeElement !== floorInp && a.botPriceFloorPct != null){
            anchorInp.value = Number(a.botPriceFloorPct).toFixed(priceDecimalsFor(a.fiat));
            if(typeof botAdUpdateSafeMarginHint === 'function') botAdUpdateSafeMarginHint(a.id);
          }
        }
        // Calculadora de margen manual: si está abierta, recalcula con el
        // precio de venta que se acaba de refrescar arriba -- así sigue al
        // anuncio en vivo sin que el usuario tenga que tocar nada.
        var calcPanel = document.getElementById("adCalc_" + a.id);
        if(calcPanel && calcPanel.style.display !== 'none' && typeof window.botAdCalcRecompute === 'function'){
          window.botAdCalcRecompute(a.id);
        }
        // Monitor en vivo del Explorador de mercado (dic 2026): si hay una
        // estrategia aplicada para este anuncio, recalcula el margen con el
        // precio de venta que se acaba de refrescar -- mismo patrón que la
        // Calculadora de arriba.
        if(typeof window.botRenderExploreLiveMonitor === 'function') window.botRenderExploreLiveMonitor(a);
      });
    }catch(e){}
  };

  // Refresco periódico (dic 2026, pedido explícito del usuario) -- mismo
  // ritmo aproximado del ciclo del bot en el servidor (10-30s), para que el
  // ancla ratchet de "Precio fuente: Competidor" se vea subir sola en el
  // panel sin tener que salir y volver a entrar a la pestaña.
  if(!window.__botAdPricesPollTimer){
    window.__botAdPricesPollTimer = setInterval(function(){
      if(document.getElementById("view-p2p-bot")?.classList.contains("active") && typeof window.botRefreshAdPrices === "function"){
        window.botRefreshAdPrices();
      }
    }, 12000);
  }

  window.botToggleAdMenu = function(id, e){
    var menu = document.getElementById("botAdMenu_" + id);
    if(!menu) return;
    var open = menu.classList.contains("open");
    document.querySelectorAll(".bot-ad-menu-dropdown.open").forEach(function(m){ m.classList.remove("open"); });
    if(!open){
      var rect = e.currentTarget.getBoundingClientRect();
      menu.style.left = Math.max(5, Math.min(rect.right - 160, window.innerWidth - 165)) + "px";
      menu.style.top = (rect.bottom + 4) + "px";
      menu.classList.add("open");
    }
  };
  document.addEventListener("click", function(e){
    document.querySelectorAll(".bot-ad-menu-dropdown.open").forEach(function(m){ m.classList.remove("open"); });
  });

  window.botToggleAdMain = function(id, adId, enabled, tradeType){
    // Bug real corregido (sep 2026): esta llamada nunca mandaba `tradeType`,
    // así que la PRIMERA vez que se prendía "Bot" para un anuncio que
    // todavía no tenía fila en nuestra base (típico: un anuncio de Compra
    // real recién creado en Binance) la ruta lo guardaba con el default
    // "SELL" -- quedaba mal etiquetado en la base para siempre, aunque la
    // pantalla lo mostrara bien (esa parte ya se corrigió leyendo el dato
    // en vivo de Binance). Mandar el lado real acá evita que se repita.
    // dic 2026, bug real confirmado en vivo: botManaged seguía exactamente
    // a `enabled` -- apagar el Bot (botEnabled:false) también marcaba
    // botManaged:false, y el respaldo de /api/p2p/bot/ads (cuando la
    // consulta en vivo a Binance tiene CUALQUIER hipo) solo muestra
    // anuncios con botManaged:true -- el anuncio desaparecía del todo del
    // panel con solo apagar el Bot. botManaged ahora siempre queda en
    // true: "este anuncio es mío, lo configuré acá" no cambia por pausar
    // el precio automático un rato.
    var body = { exchange: botSelectedExchange, botEnabled: enabled, botManaged: true, label: botActiveLabel || "ONZE" };
    if(tradeType) body.tradeType = tradeType;
    if(adId) body.adId = String(adId);
    else if(id) body.id = Number(id);
    fetch("/api/p2p/bot/ads", {
      method:"PUT", credentials:"include",
      headers:{"Content-Type":"application/json"},
      body: JSON.stringify(body)
    }).then(function(r){
      return r.json().then(function(d){
        if(!d.ok) console.warn("[P2P Bot] toggle error:", d);
        window.botLoadAds();
      });
    }).catch(function(e){ console.warn("[P2P Bot] toggle error", e); });
  };

  window.botSyncQuantity = async function(realId){
    var adId = document.querySelector('[data-ad-real-id="' + realId + '"]')?.dataset?.adAdid;
    if(!adId) return;
    var btn = document.querySelector('[data-ad-real-id="' + realId + '"] .bot-ad-card-rows .sync-btn');
    if(btn) btn.textContent = '···';
    try{
      var r = await fetch("/api/p2p/bot/sync-quantity", {
        method:"POST", credentials:"include",
        headers:{"Content-Type":"application/json"},
        body: JSON.stringify({ exchange: botSelectedExchange, adId: adId, label: botActiveLabel || "ONZE" })
      });
      var d = await r.json();
      if(d?.ok){
        window.botLoadAds();
      }else{
        console.warn("[P2P Bot] sync error:", d?.error);
      }
    }catch(e){ console.warn("[P2P Bot] sync error", e); }
    if(btn) btn.textContent = '↻';
  };

  /* end per-ad functions */

  // Pedido explícito del usuario (sep 2026): "Actividad en vivo" se quedaba
  // congelada minutos enteros -- medido en vivo: el llamado a
  // /api/p2p/bot/cycle desde el navegador debería completarse cada ~1s, pero
  // en producción (no en localhost, que pega directo a Binance desde la
  // conexión de casa) los huecos reales entre ciclos promediaron 27s y
  // llegaron a 131s -- coincide con el límite de 35s que ya existe del lado
  // del servidor para el procesamiento de chat de una orden (ver
  // processOrder en chat-agent.ts), que en Vercel tarda más en responder.
  // Como scheduleBotCycle espera a que ESTA llamada termine antes de volver
  // a pintar la pantalla (botRefreshExchange) Y antes de programar el
  // siguiente ciclo, un solo procesamiento lento congelaba TODO el panel
  // hasta que terminaba. Esto NO toca el procesamiento de chat en sí (sigue
  // corriendo igual, con su propio límite de 35s en el servidor) -- solo
  // hace que el NAVEGADOR deje de esperarlo indefinidamente: si no responde
  // en FETCH_TIMEOUT_MS, se aborta esta vuelta puntual y se sigue con el
  // próximo tick normal, así la pantalla no se queda pegada.
  const BOT_CYCLE_FETCH_TIMEOUT_MS = 20_000;
  function fetchBotCycleWithTimeout(label){
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), BOT_CYCLE_FETCH_TIMEOUT_MS);
    return fetch("/api/p2p/bot/cycle", {
      method: "POST",
      credentials: "include",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ label }),
      signal: controller.signal,
    }).finally(() => clearTimeout(timer));
  }

  window.botStartExchange = async function(){
    const ex = botSelectedExchange;
    const startLabel = botActiveLabel; // fija la cuenta a la que se le da "Iniciar", no la variable en vivo
    await fetch("/api/p2p/bot/exchange-config", {
      method:"POST",
      credentials:"include",
      headers:{"Content-Type":"application/json"},
      body: JSON.stringify({ exchange: ex, action: "start", label: startLabel })
    });
    // Cada cuenta (label) tiene su propio cronómetro -- si esta cuenta ya
    // tiene uno corriendo, no hace falta reiniciarlo (y nunca se toca el
    // cronómetro de OTRA cuenta que pueda estar corriendo en paralelo).
    const startEntry = getBotCycleEntry(startLabel);
    if(startEntry.active) return;
    // Save interval to backend (used for rate-limit cooldown)
    const interval = Math.round(parseFloat(document.getElementById("botCycleInterval").value)) || 10;
    // Timer runs every 1 second — backend handles rate limits internally
    const botStopExchange = window.botStopExchange;
    startEntry.active = true;
    async function scheduleBotCycle(){
      try{
        const res = await fetchBotCycleWithTimeout(startLabel);
        const data = await res.json();
        if(data?.state?.binance){
          const st = data.state.binance;
          // "esto vamos a quitarlo tambien" (dic 2026): el tablero de
          // estadísticas se sacó del markup, así que estos elementos ya no
          // existen -- cada escritura ahora chequea que el elemento exista
          // antes de tocarlo. Antes NO tenían guard, así que sin la grilla
          // esto hubiera lanzado un TypeError que cortaba en silencio el
          // resto del ciclo (window.botRefreshExchange/botCycleRefresh, más
          // abajo), por el catch(e){} que envuelve toda la función.
          const el = id=>document.getElementById(id);
          const kpiCambiosEl = el('botKpiCambios');
          if(kpiCambiosEl) kpiCambiosEl.textContent = st.cambiosEstaHora + '/' + (st.cambiosMax||30);
          const ultimo = st.ultimoCambioHace >= 0 ? 'hace ' + st.ultimoCambioHace + 's' : '—';
          const kpiUltimoCambioEl = el('botKpiUltimoCambio');
          if(kpiUltimoCambioEl) kpiUltimoCambioEl.textContent = ultimo;
          const kpiWeightEl = el('botKpiWeight');
          if(kpiWeightEl) kpiWeightEl.textContent = st.weightActual;
          const kpiCompetitorsEl = el('botKpiCompetitors');
          if(kpiCompetitorsEl) kpiCompetitorsEl.textContent = st.competidores || '—';
          const fetchEn = st.proximoFetchEn || 0;
          const kpiCompetitorsSubEl = el('botKpiCompetitorsSub');
          if(kpiCompetitorsSubEl) kpiCompetitorsSubEl.textContent = fetchEn > 0 ? 'próximo fetch en ' + fetchEn + 's' : 'actualizando...';
          const puede = st.puedeActualizar;
          const statusEl = el('botKpiExchangeStatus');
          if(statusEl){
            statusEl.textContent = puede ? '● Listo' : '● Esperando';
            statusEl.style.color = puede ? '#34d399' : '#fbbf24';
          }
          // Counter next to "Anuncios" header
          const counterEl = el('botCambiosCounter');
          if(counterEl){
            const used = st.cambiosEstaHora || 0;
            const max = st.cambiosMax || 30;
            counterEl.textContent = used + '/' + max + ' cambios';
            if(used >= max) counterEl.style.color = '#ef4444';
            else if(used >= max * 0.8) counterEl.style.color = '#fbbf24';
            else counterEl.style.color = '#34d399';
          }
          // Autolímite real de Binance (36 llamadas/min por cuenta, confirmado
          // por soporte jul 2026) — self-throttle propio del bot a 32/min.
          const rlEl = el('botKpiRateLimit');
          const rlSubEl = el('botKpiRateLimitSub');
          if(rlEl){
            const rlUsed = st.rateLimitUsado || 0;
            const rlCap = st.rateLimitCap || 32;
            const rlReserved = st.rateLimitReservado || 4;
            rlEl.textContent = rlUsed + '/' + rlCap;
            if(rlUsed >= rlCap) rlEl.style.color = '#ef4444';
            else if(rlUsed >= rlCap - rlReserved) rlEl.style.color = '#fbbf24';
            else rlEl.style.color = '#34d399';
            // Resincroniza el cronómetro local con el dato real del servidor;
            // el "tick" de cada segundo lo pinta botRateLimitTick() aparte.
            botRateLimitHidden = !!st.anuncioOculto;
            botRateLimitResetAt = Date.now() + (st.rateLimitResetEnMs || 0);
            botRateLimitTick();
          }
        }
        window.botRefreshExchange(true);
        botCycleRefresh(false);
        // If backend says nothing is running, stop the cycle
        if(data?.ok && data?.running === false){
          botStopCycleForLabel(startLabel);
          return;
        }
      }catch(e){}
      // Antes 300ms -- sin ningún freno real en el servidor, cada tick hacía
      // llamadas reales a Binance/Bybit (ver MIN_CYCLE_GAP_MS en engine.ts),
      // disparando el uso de CPU en Vercel muy por encima de lo necesario
      // (ago 2026, la cuenta quedó bloqueada por exceder el límite de uso
      // justo). 1000ms calza con el freno del servidor -- pedir más seguido
      // que eso solo generaba pedidos que el servidor iba a ignorar igual.
      if(startEntry.active) startEntry.timer = setTimeout(scheduleBotCycle, 1000);
    }
    scheduleBotCycle();
    await window.botRefreshExchange();
  };

  function botStartChatCycle(){
    const chatLabel = botActiveLabel; // fija la cuenta, misma razón que en botStartExchange
    const entry = getBotCycleEntry(chatLabel);
    if(entry.chatTimer) return;
    entry.chatActive = true;
    async function scheduleBotCycle(){
      try{
        await fetchBotCycleWithTimeout(chatLabel);
        window.botRefreshExchange(true);
      }catch(e){}
      if(entry.chatActive) entry.chatTimer = setTimeout(scheduleBotCycle, 2000);
    }
    scheduleBotCycle();
  }

  window.botStopExchange = async function(){
    const ex = botSelectedExchange;
    // Update UI immediately
    const stopBtn = document.getElementById("botStopBtn");
    if(stopBtn) stopBtn.textContent = "■ Detener";
    updateBotUI({ running: false });
    // Fire-and-forget API call to save state
    fetch("/api/p2p/bot/exchange-config", {
      method:"POST",
      credentials:"include",
      headers:{"Content-Type":"application/json"},
      body: JSON.stringify({ exchange: ex, action: "stop", label: botActiveLabel })
    }).then(async r => {
      if(!r.ok){
        const errData = await r.json().catch(()=>({}));
        console.error("[Stop] Error del servidor:", r.status, errData);
      }
    }).finally(() => window.botRefreshExchange());
    // Cada cuenta tiene su propio cronómetro (ver getBotCycleEntry) -- esto
    // solo apaga el de la cuenta que se está mirando ahora mismo, nunca el
    // de otra cuenta que pueda seguir corriendo en paralelo.
    botStopCycleForLabel(botActiveLabel);
  };

  async function botRefreshExchange(skipConfig){
    const ex = botSelectedExchange;
    const requestedLabel = botActiveLabel; // para descartar la respuesta si el usuario cambia de pestaña antes de que llegue
    const lbl = "&label=" + encodeURIComponent(botActiveLabel);
    // Each fetch is independent so one failure doesn't block the rest
    try{
      fetch("/api/p2p/bot/config", { credentials:"include" }).then(r=>r.json()).then(d=>{ if(d?.ok && d?.config) updateBotConfig(d.config); }).catch(()=>{});
    }catch(e){}
    try{
      fetch("/api/p2p/bot/logs?limit=200&exchange=" + encodeURIComponent(ex) + lbl, { credentials:"include" }).then(r=>r.json()).then(d=>{ if(d?.ok) renderBotLogs(d.logs); }).catch(()=>{});
    }catch(e){}
    try{
      fetch("/api/p2p/bot/orders?limit=20&live=true&exchange=" + ex + lbl, { credentials:"include" }).then(r=>r.json()).then(d=>{ if(d?.ok) renderBotOrders(d.orders); }).catch(()=>{});
    }catch(e){}
    if(typeof window.botRefreshSellerLedgerIfVisible === "function") window.botRefreshSellerLedgerIfVisible(false);

    fetch("/api/p2p/bot/exchange-config?_=" + Math.random().toString(36).slice(2) + lbl, { credentials:"include" })
      .then(r=>r.json()).then(exData=>{
        // Descartar respuesta si el usuario ya cambió de pestaña — evita que una
        // respuesta vieja (de la cuenta que se estaba mirando antes) pise por un
        // instante el estado correcto de la cuenta que se está mirando ahora.
        if(botActiveLabel !== requestedLabel) return;
        var allExchanges = {};
        var runningLabel = "";
        if(exData?.ok && exData?.configs){
          for(var exKey in exData.configs){
            var enabled = exData.configs[exKey]?.enabled;
            allExchanges[exKey] = enabled;
            if(enabled){
              runningLabel = runningLabel ? runningLabel + ", " + exKey.charAt(0).toUpperCase() + exKey.slice(1) : exKey.charAt(0).toUpperCase() + exKey.slice(1);
            }
          }
        }
        var exStatus = exData?.ok && exData?.configs?.[ex];
        if(exStatus){
          updateBotUI({ running: exStatus.enabled, config: exStatus, _allExchanges: allExchanges, _runningLabel: runningLabel });
          if(!skipConfig) updateExchangeConfig(exStatus);
        }else{
          updateBotUI({ running: false, _allExchanges: allExchanges, _runningLabel: runningLabel });
        }
      }).catch(()=>{});

    loadCredentials(ex).catch(()=>{});
    botUpdateBuyPrice();
    botRefreshAdPrices();
  }

  function updateBotUI(status){
    // If we have all exchange statuses, use the aggregate
    var anyRunning = status._allExchanges ? Object.values(status._allExchanges).some(function(v){ return v; }) : status.running;

    // dic 2026: la pintura de la lista "Bot Activos" (botExchangeStatusList)
    // se movió a botRefreshBotActivosStatus() -- esta función de acá solo
    // conocía la cuenta que se está mirando (botActiveLabel), así que al
    // cambiar de pestaña se perdía de vista lo que seguía corriendo en la
    // otra cuenta. botRefreshBotActivosStatus() consulta las DOS cuentas
    // en paralelo, sin importar la pestaña activa (ver más abajo).
    // Update exchange KPI
    var kpiEx = document.getElementById("botKpiExchange");
    var kpiExStatus = document.getElementById("botKpiExchangeStatus");
    if(kpiEx) kpiEx.textContent = botSelectedExchange.charAt(0).toUpperCase() + botSelectedExchange.slice(1);
    if(kpiExStatus) kpiExStatus.textContent = anyRunning ? "En ejecución" : "Detenido";
  }

  // dic 2026, pedido explícito del usuario: "si me cambio de cuenta pero
  // dejo bots prendidos en la otra, debe seguir indicando el nombre de esa
  // cuenta y sus bots activos" -- consulta ONZE y ZINPLE en paralelo
  // (independiente de botActiveLabel/la pestaña que se esté mirando) y
  // arma una fila "Cuenta: Exchange" por cada combinación realmente
  // encendida. Si una cuenta no tiene nada prendido, no le sale ninguna
  // fila (ni siquiera una fila "apagada") -- mismo criterio que ya pedía el
  // usuario para el listado viejo de un solo exchange por fila.
  var BOT_ACTIVOS_LABELS = ["ONZE", "ZINPLE"];
  async function botRefreshBotActivosStatus(){
    var list = document.getElementById("botExchangeStatusList");
    if(!list) return;
    var results = await Promise.all(BOT_ACTIVOS_LABELS.map(function(lbl){
      return fetch("/api/p2p/bot/exchange-config?_=" + Math.random().toString(36).slice(2) + "&label=" + encodeURIComponent(lbl), { credentials:"include" })
        .then(function(r){ return r.json(); })
        .then(function(d){ return { label: lbl, configs: (d && d.ok && d.configs) ? d.configs : {} }; })
        .catch(function(){ return { label: lbl, configs: {} }; });
    }));
    var rows = [];
    results.forEach(function(res){
      Object.keys(res.configs).forEach(function(exKey){
        if(res.configs[exKey]?.enabled){
          rows.push({ label: res.label, exchange: exKey });
        }
      });
    });
    // Reconstruir: se borran las filas viejas (todo menos el div vacío) y se
    // arman de nuevo -- más simple y confiable que tratar de diffear contra
    // un número variable de filas anteriores.
    list.querySelectorAll(".dj-lcd-exchange-row").forEach(function(row){ row.remove(); });
    var emptyEl = document.getElementById("botExchangeStatusEmpty");
    rows.forEach(function(row){
      var div = document.createElement("div");
      div.className = "dj-lcd-exchange-row";
      div.setAttribute("data-exchange", row.exchange);
      div.setAttribute("data-label", row.label);
      var exName = row.exchange === "okx" ? "OKX" : (row.exchange.charAt(0).toUpperCase() + row.exchange.slice(1));
      div.innerHTML = '<span class="dj-lcd-exchange-dot"></span><span class="dj-lcd-exchange-name">' + row.label + ': ' + exName + '</span>';
      if(emptyEl) list.insertBefore(div, emptyEl); else list.appendChild(div);
    });
    if(emptyEl) emptyEl.classList.toggle("shown", rows.length === 0);
  }
  window.botRefreshBotActivosStatus = botRefreshBotActivosStatus;
  if(!window.__botActivosStatusTimer){
    botRefreshBotActivosStatus();
    window.__botActivosStatusTimer = setInterval(botRefreshBotActivosStatus, 15000);
  }

  function setField(id, value){
    var el = document.getElementById(id);
    if(el){
      if(el.type === 'checkbox') el.checked = !!value;
      else el.value = value;
    }
  }

  window.botExUpdateSafeMarginHint = function(){
    var pct = parseFloat(document.getElementById("botExSafeMarginPct").value) || 0;
    var hint = document.getElementById("botExSafeMarginHint");
    if(!hint) return;
    // Leer del input PriceFloorPct (lo actualiza botUpdateBuyPrice / el motor),
    // no del cache, para que coincida con el valor que el motor usa en safeFloor.
    var refPrice = parseFloat(document.getElementById("botExPriceFloorPct")?.value) || 0;
    if(!refPrice){
      var priceEl = document.querySelector(".bot-ad-card-price span");
      if(priceEl){
        var txt = priceEl.textContent.replace(/[^0-9.,]/g, "").replace(",", ".");
        refPrice = parseFloat(txt) || 0;
      }
    }
    if(!refPrice){
      refPrice = getActiveCapacityBuyPrice() || 0;
    }
    // Bybit/OKX no cobran comisión -- el piso ahí es solo costo + margen.
    var commPct = botSelectedExchange === 'binance' ? (parseFloat(document.getElementById("botExCommissionPct").value) || 0) : 0;
    var realCost = refPrice > 0 ? refPrice * (1 + commPct / 100) : refPrice;
    var threshold = realCost > 0 ? realCost * (1 + pct / 100) : 0;
    hint.textContent = refPrice > 0
      ? "→ ignora bajo $" + threshold.toFixed(priceDecimalsFor(window.botActivePair))
      : "→ " + pct + "% sobre tu costo real";
    hint.style.color = "#34d399";
  };

  window.botAdUpdateSafeMarginHint = async function(realId){
    var hint = document.getElementById("adCfg_" + realId + "_SafeMarginHint");
    if(!hint) return;
    var pctInput = document.getElementById("adCfg_" + realId + "_SafeMarginPct").value;
    var pct = parseFloat(pctInput);
    if(pctInput === "" || isNaN(pct)) pct = parseFloat(document.getElementById("botExSafeMarginPct").value) || 0;
    var refPrice = null;
    var fiat = getAdFiat(realId);
    var src = document.getElementById("adCfg_" + realId + "_PriceSource")?.value;
    if(src === 'competitor'){
      // Piso en puntos fijos (dic 2026, rediseño pedido por el usuario --
      // ver engine.ts): "Precio mínimo actual" = Precio inicial (acá
      // reusado, botPriceFloorPct) − Diferencia de puntos (este campo,
      // botSafeMarginPct). Esto es solo una VISTA PREVIA con lo que hay
      // escrito en pantalla ahora mismo -- el piso real (que solo sube,
      // nunca baja) vive en el servidor y se actualiza con el refresco
      // automático cada ~12s, no acá.
      hint.textContent = "";
      var floorDisplay = document.getElementById("adCfg_" + realId + "_CompetitorFloorDisplay");
      if(!floorDisplay) return;
      var inicial = parseFloat(document.getElementById("adCfg_" + realId + "_PriceFloorPct")?.value);
      if(!inicial || isNaN(inicial)){
        floorDisplay.value = "";
        floorDisplay.placeholder = "escribí Precio inicial";
        return;
      }
      floorDisplay.value = (inicial - pct).toFixed(priceDecimalsFor(fiat));
      return;
    }
    if(src === 'capacity'){
      var activePrice = getActiveCapacityBuyPrice(fiat);
      if(activePrice){
        refPrice = activePrice;
      } else {
        try {
          const r = await fetch('/api/p2p/capacity', { credentials: 'include' });
          const d = await r.json();
          if(d?.ok && Array.isArray(d.items)){
            var found = findActiveCapacityFrom(d.items, fiat);
            if(found) refPrice = Number(found.buyPrice);
          }
        } catch(e) {}
      }
    } else {
      var floorInp = document.getElementById("adCfg_" + realId + "_PriceFloorPct");
      if(floorInp && floorInp.value !== '' && !isNaN(parseFloat(floorInp.value))){
        refPrice = parseFloat(floorInp.value);
      }
      if(!refPrice){
        var activePrice = getActiveCapacityBuyPrice(fiat);
        if(activePrice) refPrice = activePrice;
      }
    }
    // Bybit/OKX no cobran comisión -- el piso ahí es solo costo + margen.
    var commPct = 0;
    if(botSelectedExchange === 'binance'){
      commPct = parseFloat(document.getElementById("adCfg_" + realId + "_CommissionPct").value);
      if(!commPct || isNaN(commPct)) commPct = parseFloat(document.getElementById("botExCommissionPct").value) || 0;
    }
    var threshold = refPrice > 0 ? refPrice * (1 + (commPct + pct) / 100) : 0;
    hint.textContent = refPrice > 0
      ? "→ ignora bajo $" + threshold.toFixed(priceDecimalsFor(fiat))
      : "→ " + pct + "% sobre tu costo real";
    hint.style.color = "#34d399";
  };

  function updateExchangeConfig(cfg){
    if(!cfg) return;
    setField("botExStrategy", cfg.strategy || "top1");
    setField("botExTop1Diff", cfg.top1Diff ?? 0.1);
    setField("botExSpreadPct", cfg.spreadPct || 0.5);
    setField("botExPriceSource", cfg.priceSource || "capacity");
    setField("botExPriceFloorPct", cfg.priceFloorPct ?? 0);
    setField("botExCommissionPct", cfg.commissionPct ?? 0.14);
    setField("botExSafeMarginPct", Number(cfg.safeMarginPct ?? 0).toFixed(priceDecimalsFor(window.botActivePair)));
    if(window.botExUpdateSafeMarginHint) window.botExUpdateSafeMarginHint();
    setField("botExMinCompetitorCapital", cfg.minCompetitorCapital ?? "");
    const payTypes = cfg.competePayTypes;
    setField("botExCompetePayType", (payTypes && payTypes.length > 0 && payTypes[0] === "__match_ad__") ? "match" : "all");
    setField("botCircuitBreakPct", cfg.circuitBreakPct || 3);
    setField("botMinAdPriceDiffPct", cfg.minAdPriceDiffPct ?? 0.1);
    setField("botCycleInterval", cfg.cycleInterval ?? 10);
    var chatCb = document.getElementById("botChatBotEnabled");
    if(chatCb) chatCb.checked = !!cfg.chatBotEnabled;
    setField("botExOperatorWhatsapp", cfg.operatorWhatsapp || "");
    // Show/hide strategy-specific fields
    var g = document.getElementById("botExchangeConfigGrid");
    if(g){
      var t = g.querySelector("#botExTop1DiffLabel");
      var s = g.querySelector("#botExSpreadPctLabel");
      if(t) t.style.display = (cfg.strategy || "top1") === "spread" ? "none" : "";
      if(s) s.style.display = (cfg.strategy || "top1") === "top1" ? "none" : "";
    }
  }

  function updateBotConfig(config){
    if(!config) return;
  }

  // Un capacity activo puede quedar con livePendingClp <= 1 (el motor de
  // Capacity ya lo vio en $0) un ratico antes de voltearse a "finished" de
  // verdad -- mientras tanto no debe seguir siendo la fuente del precio. Ver
  // el mismo criterio del lado del servidor en getActiveCapacity()
  // (lib/p2p-bot/engine.ts).
  function isCapacityExhausted(c){
    return c.livePendingClp != null && Number(c.livePendingClp) <= 1;
  }

  // Bug real confirmado en vivo (dic 2026): un anuncio de Binance en VES
  // (ONZE) con "Precio fuente: Capacity" mostraba precio/proveedor de un
  // capacity CLP (ej. "zenna", $1041) -- ninguna de estas dos funciones
  // filtraba por moneda, tomaban el capacity activo MÁS VIEJO sin importar
  // si era CLP o VES. P2PCapacity.fiat ya existe (default "CLP") desde el
  // soporte VES; acá faltaba usarlo. El parámetro `fiat` es opcional y
  // default "CLP" para no tocar ningún llamado existente que no lo pasa
  // (configuración a nivel de exchange, que hoy sigue siendo CLP-only).
  function getAdFiat(realId){
    var el = document.querySelector('[data-ad-real-id="' + realId + '"]');
    return (el && el.getAttribute('data-ad-fiat')) || 'CLP';
  }

  function getActiveCapacityBuyPrice(fiat){
    const cache = window.__p2pCapacityCache;
    const wantFiat = fiat || 'CLP';
    if(cache && Array.isArray(cache)){
      const sorted = cache.slice().sort(function(a,b){
        return new Date(a.createdAt || a.date || 0).getTime() - new Date(b.createdAt || b.date || 0).getTime();
      });
      const active = sorted.find(c => c.buyPrice && (c.fiat || 'CLP') === wantFiat && c.status !== "finished" && c.status !== "_capital" && !isCapacityExhausted(c));
      if(active?.buyPrice) return Number(active.buyPrice);
    }
    return null;
  }

  function findActiveCapacityFrom(arr, fiat){
    if(!Array.isArray(arr) || arr.length === 0) return null;
    var wantFiat = fiat || 'CLP';
    var sorted = arr.slice().sort(function(a,b){
      return new Date(a.createdAt || a.date || 0).getTime() - new Date(b.createdAt || b.date || 0).getTime();
    });
    return sorted.find(function(c){ return c.buyPrice && (c.fiat || 'CLP') === wantFiat && c.status !== "finished" && c.status !== "_capital" && !isCapacityExhausted(c); }) || null;
  }

  function renderBotLogs(logs){
    const container = document.getElementById("botLogContainer");
    if(!container) return;
    if(!logs || !logs.length){
      container.innerHTML = '<div style="color:#64748b;font-size:12px;text-align:center;padding:20px 0;">Sin actividad registrada</div>';
      return;
    }
    container.innerHTML = logs.map(l => `
      <div class="bot-log-entry ${l.level}">
        <span class="bot-log-time">${new Date(l.createdAt).toLocaleString("es-CL",{hour:"2-digit",minute:"2-digit",second:"2-digit"})}</span>
        ${l.exchange ? `<span class="bot-log-exchange">${l.exchange.toUpperCase()}</span>` : ""}
        <span class="bot-log-msg">${l.message}</span>
      </div>
    `).join("");
  }

  function renderBotOrders(orders){
    const container = document.getElementById("botOrdersContainer");
    if(!container) return;
    if(!orders || !orders.length){
      container.innerHTML = '<div style="color:#64748b;font-size:12px;text-align:center;padding:20px 0;">Sin ordenes registradas</div>';
      return;
    }
    const recent = orders.slice(0, 8);
    container.innerHTML = recent.map(o => {
      const color = o.status === "completed" ? "#34d399" : o.status === "pending" ? "#fbbf24" : "#ef4444";
      const label = o.status === "completed" ? "Completada" : o.status === "pending" ? "En curso" : "Cancelada";
      const isSell = o.tradeType === "SELL";
      return `
      <div style="display:flex;justify-content:space-between;align-items:center;padding:7px 8px;border-bottom:1px solid rgba(148,163,184,.04);font-size:11px;">
        <div style="display:flex;align-items:center;gap:6px;min-width:0;flex:1;">
          <span style="color:${isSell ? "#ef4444" : "#34d399"};font-weight:700;">${isSell ? "S" : "B"}</span>
          <span style="color:#e2e8f0;font-weight:600;">${fmt(o.amount)}</span>
          <span style="color:#64748b;">@</span>
          <span style="color:#cbd5e1;">${fmt(o.unitPrice)}</span>
        </div>
        <div style="display:flex;align-items:center;gap:6px;flex-shrink:0;">
          <span style="color:${color};font-size:10px;background:${color}1a;padding:1px 6px;border-radius:4px;">${label}</span>
          <span style="color:#64748b;font-size:10px;">${o.counterparty ? escHtml(o.counterparty) : ""}</span>
        </div>
      </div>`;
    }).join("");
  }

  window.botSaveExchangeConfig = async function(){
    const ex = botSelectedExchange;
    const strategy = document.getElementById("botExStrategy").value;
    const top1Diff = parseFloat(document.getElementById("botExTop1Diff").value) || 0.1;
    const spreadPct = parseFloat(document.getElementById("botExSpreadPct").value) || 0.5;
    const priceSource = document.getElementById("botExPriceSource").value;
    const priceFloorPct = parseFloat(document.getElementById("botExPriceFloorPct").value) || 0;
    const commissionPct = parseFloat(document.getElementById("botExCommissionPct").value) || 0;
    const safeMarginPct = parseFloat(document.getElementById("botExSafeMarginPct").value) || 0;
    const minV = document.getElementById("botExMinCompetitorCapital").value;
    const minCompetitorCapital = minV ? parseFloat(minV) : null;
    const competePayType = document.getElementById("botExCompetePayType").value;
    const competePayTypes = competePayType === "all" ? null : ["__match_ad__"];
    const circuitBreakPct = parseFloat(document.getElementById("botCircuitBreakPct").value) || 3;
    const cycleInterval = Math.round(parseFloat(document.getElementById("botCycleInterval").value)) || 10;
    const minAdPriceDiffPct = parseFloat(document.getElementById("botMinAdPriceDiffPct").value) || 0.1;
    const chatBotEnabled = document.getElementById("botChatBotEnabled").checked;
    const operatorWhatsappInp = document.getElementById("botExOperatorWhatsapp");
    const operatorWhatsapp = operatorWhatsappInp ? operatorWhatsappInp.value.trim().replace(/[^0-9]/g,'') : undefined;

    var _r = Math.random().toString(36).slice(2);
    await fetch("/api/p2p/bot/exchange-config?_=" + _r, {
      method:"PUT",
      credentials:"include",
      headers:{"Content-Type":"application/json"},
      body: JSON.stringify({ exchange: ex, label: botActiveLabel || "ONZE", strategy, top1Diff, spreadPct, priceSource, priceFloorPct, commissionPct, safeMarginPct, minCompetitorCapital, competePayTypes, circuitBreakPct, minAdPriceDiffPct, cycleInterval, chatBotEnabled, operatorWhatsapp })
    });
    var cb = document.getElementById("botChatBotEnabled");
    if(cb) cb.checked = chatBotEnabled;
    botUpdateBuyPrice();
    window.botRefreshExchange(true);
    // Start/stop chat-only cycle based on toggle
    var cycleEntry = getBotCycleEntry(botActiveLabel || "ONZE");
    if(chatBotEnabled && !cycleEntry.timer && !cycleEntry.chatTimer){
      botStartChatCycle();
    }else if(!chatBotEnabled && cycleEntry.chatTimer){
      clearTimeout(cycleEntry.chatTimer);
      cycleEntry.chatTimer = null;
      cycleEntry.chatActive = false;
    }
  };

  async function loadCredentials(exchange){
    const fields = document.getElementById("botCredFields");
    const status = document.getElementById("botCredStatus");
    if(!fields) return;

    if(exchange === "binance"){
      fields.innerHTML = `
        <form id="cred-form-binance" autocomplete="off">
        <label>API Key <input id="botCredApiKey" type="text" autocomplete="off" style="-webkit-text-security:disc" placeholder="Binance API Key" form="cred-form-binance"></label>
        <label>Secret Key <input id="botCredSecret" type="text" autocomplete="off" style="-webkit-text-security:disc" placeholder="Binance Secret Key" form="cred-form-binance"></label>
        <button class="btn" type="button" style="margin-bottom:4px;" onclick="window.botSaveCredentials()">Guardar</button>
        </form>
      `;
      try{
        const r = await fetch("/api/binance/credentials?label=" + encodeURIComponent(botActiveLabel || "ONZE"), { credentials:"include" });
        const d = await r.json();
        if(d?.ok && d?.credentials){
          document.getElementById("botCredApiKey").placeholder = "Ya configurada (" + (d.credentials.apiKeyMasked || "") + ") -- escribe para reemplazarla";
          document.getElementById("botCredSecret").placeholder = "Ya configurada (" + (d.credentials.secretKeyMasked || "") + ") -- escribe para reemplazarla";
          status.innerHTML = d.credentials.testStatus === "success"
            ? '<span style="color:#34d399;">Conectado</span>'
            : d.credentials.testStatus === "failed"
              ? '<span style="color:#fb7185;">Error</span>'
              : '<span style="color:#94a3b8;">Sin probar</span>';
        }else status.innerHTML = '<span style="color:#94a3b8;">No configurado</span>';
      }catch(e){ status.innerHTML = '<span style="color:#94a3b8;">Sin configurar</span>'; }
    }else if(exchange === "bybit"){
      fields.innerHTML = `
        <form id="cred-form-bybit" autocomplete="off">
        <label>API Key <input id="botCredApiKey" type="text" autocomplete="off" style="-webkit-text-security:disc" placeholder="Bybit API Key" form="cred-form-bybit"></label>
        <label>Secret Key <input id="botCredSecret" type="text" autocomplete="off" style="-webkit-text-security:disc" placeholder="Bybit Secret Key" form="cred-form-bybit"></label>
        <button class="btn" type="button" style="margin-bottom:4px;" onclick="window.botSaveCredentials()">Guardar</button>
        </form>
      `;
      try{
        const r = await fetch("/api/p2p/bot/bybit-credentials?label=" + encodeURIComponent(botActiveLabel || "ONZE"), { credentials:"include" });
        const d = await r.json();
        if(d?.ok && d?.credentials){
          document.getElementById("botCredApiKey").placeholder = "Ya configurada (" + (d.credentials.apiKeyMasked || "") + ") -- escribe para reemplazarla";
          document.getElementById("botCredSecret").placeholder = "Ya configurada (" + (d.credentials.secretKeyMasked || "") + ") -- escribe para reemplazarla";
          status.innerHTML = d.credentials.testStatus === "success"
            ? '<span style="color:#34d399;">Conectado</span>'
            : d.credentials.testStatus === "failed"
              ? '<span style="color:#fb7185;">Error</span>'
              : '<span style="color:#94a3b8;">Sin probar</span>';
        }else status.innerHTML = '<span style="color:#94a3b8;">No configurado</span>';
      }catch(e){ status.innerHTML = '<span style="color:#94a3b8;">Sin configurar</span>'; }
    }else if(exchange === "okx"){
      fields.innerHTML = `
        <form id="cred-form-okx" autocomplete="off">
        <label>API Key <input id="botCredApiKey" type="text" autocomplete="off" style="-webkit-text-security:disc" placeholder="OKX API Key" form="cred-form-okx"></label>
        <label>Secret Key <input id="botCredSecret" type="text" autocomplete="off" style="-webkit-text-security:disc" placeholder="OKX Secret Key" form="cred-form-okx"></label>
        <label>Passphrase <input id="botCredPassphrase" type="text" autocomplete="off" style="-webkit-text-security:disc" placeholder="OKX Passphrase" form="cred-form-okx"></label>
        <button class="btn" type="button" style="margin-bottom:4px;" onclick="window.botSaveCredentials()">Guardar</button>
        </form>
      `;
      try{
        const r = await fetch("/api/p2p/bot/okx-credentials?label=" + encodeURIComponent(botActiveLabel || "ONZE"), { credentials:"include" });
        const d = await r.json();
        if(d?.ok && d?.credentials){
          document.getElementById("botCredApiKey").placeholder = "Ya configurada (" + (d.credentials.apiKeyMasked || "") + ") -- escribe para reemplazarla";
          document.getElementById("botCredSecret").placeholder = "Ya configurada (" + (d.credentials.secretKeyMasked || "") + ") -- escribe para reemplazarla";
          document.getElementById("botCredPassphrase").placeholder = "Ya configurada (" + (d.credentials.passphraseMasked || "") + ") -- escribe para reemplazarla";
          status.innerHTML = d.credentials.testStatus === "success"
            ? '<span style="color:#34d399;">Conectado</span>'
            : d.credentials.testStatus === "failed"
              ? '<span style="color:#fb7185;">Error</span>'
              : '<span style="color:#94a3b8;">Sin probar</span>';
        }else status.innerHTML = '<span style="color:#94a3b8;">No configurado</span>';
      }catch(e){ status.innerHTML = '<span style="color:#94a3b8;">Sin configurar</span>'; }
    }
  }

  window.botSaveCredentials = async function(){
    const ex = botSelectedExchange;
    const apiKey = document.getElementById("botCredApiKey").value.trim();
    const secretKey = document.getElementById("botCredSecret").value.trim();
    if(!apiKey || !secretKey){
      document.getElementById("botCredStatus").innerHTML = '<span style="color:#fb7185;">Completa los campos requeridos</span>';
      return;
    }

    // Pedido explícito del usuario (dic 2026): ONZE/ZINPLE ahora separa
    // también Bybit y OKX -- cada cuenta guarda sus propias credenciales,
    // según la que esté seleccionada en el switcher en ese momento.
    const lbl = botActiveLabel || "ONZE";
    let url, body;
    if(ex === "binance"){
      url = "/api/binance/credentials";
      body = { apiKey, secretKey, test: true, label: lbl };
    }else if(ex === "bybit"){
      url = "/api/p2p/bot/bybit-credentials";
      body = { apiKey, secretKey, test: true, label: lbl };
    }else if(ex === "okx"){
      const passphrase = document.getElementById("botCredPassphrase")?.value.trim();
      url = "/api/p2p/bot/okx-credentials";
      body = { apiKey, secretKey, passphrase, test: true, label: lbl };
    }

    const res = await fetch(url, {
      method:"POST", credentials:"include",
      headers:{"Content-Type":"application/json"},
      body: JSON.stringify(body)
    });
    const data = await res.json();
    const ok = data?.ok || data?.testResult?.ok;
    if(ok) document.getElementById("botCredStatus").innerHTML = '<span style="color:#34d399;">Conectado correctamente</span>';
    else document.getElementById("botCredStatus").innerHTML = '<span style="color:#fb7185;">Error al conectar</span>';
  };

  async function botUpdateBuyPrice(){
    // "esta pantalla ya no es necesaria tenerla" (dic 2026, pedido explícito
    // del usuario): la tarjeta botBuyPriceCard se sacó del markup, pero esta
    // función sigue haciendo trabajo real más abajo (sincroniza
    // botExPriceFloorPct en modo Capacity y refresca botCostBadge_* por
    // anuncio) -- por eso ya NO se corta temprano si la tarjeta no existe,
    // antes eso también saltaba esa parte real.
    const card = document.getElementById("botBuyPriceCard");
    const label = document.getElementById("botBuyPriceLabel");
    const value = document.getElementById("botBuyPriceValue");
    const provider = document.getElementById("botBuyPriceProvider");
    const hasCard = !!(card && label && value && provider);

    // Read from exchange-level fields (defaults)
    const sourceEl = document.getElementById("botExPriceSource");
    if(!sourceEl){
      if(hasCard) card.style.display = "none";
      return;
    }

    let basePrice = null;
    let priceSource = "";
    const sourceVal = sourceEl.value;

    if(sourceVal === "manual"){
      const inp = document.getElementById("botExPriceFloorPct");
      const manualPrice = inp ? parseFloat(inp.value) : null;
      if(manualPrice !== null && !isNaN(manualPrice)){
        basePrice = manualPrice;
        priceSource = "Manual";
      }
    }

    if(basePrice === null){
      // Capacity mode
      let cache = window.__p2pCapacityCache;
      if(!cache || !Array.isArray(cache) || cache.length === 0){
        try {
          const res = await fetch('/api/p2p/capacity', { credentials: 'include' });
          const data = await res.json();
          if(data?.ok && Array.isArray(data.items)){
            cache = data.items;
          }
        } catch(e) {}
      }
      if(cache && Array.isArray(cache)){
        const active = findActiveCapacityFrom(cache);
        if(active?.buyPrice){
          basePrice = Number(active.buyPrice);
          priceSource = active.provider || active.country || "Capacity";
          // Show capacity price in the input field for reference
          const floorInput = document.getElementById("botExPriceFloorPct");
          if(floorInput) floorInput.value = basePrice.toFixed(priceDecimalsFor(window.botActivePair));
        }
      }
    }

    if(hasCard){
      if(basePrice !== null && !isNaN(basePrice)){
        card.style.display = "inline-flex";
        const exchange = botSelectedExchange || "binance";
        const exCostDecimals = priceDecimalsFor(window.botActivePair);
        if(exchange === "binance"){
          const commissionPct = parseFloat(document.getElementById("botExCommissionPct")?.value || "0.14");
          const realCost = basePrice * (1 + commissionPct / 100);
          label.textContent = "COSTO REAL (con comisi\u00F3n)";
          value.textContent = realCost.toFixed(exCostDecimals);
          provider.textContent = priceSource ? `${priceSource} + ${commissionPct}% comisi\u00F3n` : '';
        }else{
          label.textContent = "PRECIO MINIMO VENTA";
          value.textContent = basePrice.toFixed(exCostDecimals);
          provider.textContent = priceSource;
        }
      }else{
        card.style.display = "none";
      }
    }

    // Refresh all per-ad cost badges
    document.querySelectorAll('[id^="botCostBadge_"]').forEach(function(el){
      var rid = el.id.replace('botCostBadge_', '');
      if(rid) window.botUpdateAdCostBadge(rid);
    });
  }
  window.botUpdateBuyPrice = botUpdateBuyPrice;

  // "Libro de ventas" -- ranking en vivo de quién vende más en Bybit/OKX
  // (dic 2026, pedido explícito del usuario, ver AGENTS.md). Solo lectura:
  // lee /api/p2p/bot/seller-ledger, que a su vez lee las fotos que el ciclo
  // del bot ya viene guardando solo (lib/p2p-bot/seller-ledger.ts). No
  // existe reconstrucción del pasado -- la ventana elegida solo tiene datos
  // desde que esto se activó hacia adelante.
  async function botLoadSellerLedger(windowSel){
    const body = document.getElementById("sellerLedgerBody");
    if(!body) return;
    // Bug real confirmado en vivo (dic 2026): acá se borraba todo el
    // contenido y se ponía "Cargando..." en CADA refresco automático (cada
    // ~20s, ver botRefreshSellerLedgerIfVisible), aunque ya hubiera una
    // tabla con datos reales en pantalla -- el fetch es rápido (milisegundos),
    // así que el usuario veía la tabla completa desaparecer y volver a
    // aparecer de golpe en cada ciclo, un parpadeo constante. Ahora
    // "Cargando..." solo se muestra la PRIMERA vez (cuando todavía no hay
    // nada en pantalla); en los refrescos siguientes la tabla vieja se queda
    // visible tal cual hasta que la nueva está lista para reemplazarla.
    if(!body.dataset.loadedOnce) body.innerHTML = '<div style="color:#64748b;font-size:13px;text-align:center;padding:20px 0;">Cargando...</div>';
    body.dataset.loadedOnce = "1";
    try{
      const exchange = botSelectedExchange;
      const label = botActiveLabel || "ZINPLE";
      const res = await fetch(`/api/p2p/bot/seller-ledger?exchange=${encodeURIComponent(exchange)}&label=${encodeURIComponent(label)}&fiat=CLP&window=${encodeURIComponent(windowSel)}`);
      const data = await res.json();
      if(!data.ok){
        body.innerHTML = `<div style="color:#f87171;font-size:13px;text-align:center;padding:20px 0;">${data.error || "Error cargando libro de ventas"}</div>`;
        return;
      }
      const rows = data.rows || [];
      if(rows.length === 0){
        body.innerHTML = '<div style="color:#64748b;font-size:13px;text-align:center;padding:20px 0;">Todavía no hay suficientes fotos del mercado en esta ventana -- se va llenando solo con el tiempo.</div>';
        return;
      }
      const maxSold = Math.max(...rows.map(r => r.usdtSoldInWindow), 1);
      body.innerHTML = `
        <div style="overflow-x:auto;">
        <table style="width:100%;border-collapse:collapse;font-size:11px;white-space:nowrap;background:transparent;">
          <thead>
            <tr style="color:#94a3b8;text-transform:uppercase;letter-spacing:.04em;font-size:10px;">
              <th style="text-align:left;padding:0 6px 6px 4px;background:transparent;color:#94a3b8;font-weight:600;border-bottom:1px solid rgba(148,163,184,.15);">Vendedor</th>
              <th style="text-align:right;padding:0 6px 6px;background:transparent;color:#94a3b8;font-weight:600;border-bottom:1px solid rgba(148,163,184,.15);">USDT</th>
              <th style="text-align:right;padding:0 6px 6px;background:transparent;color:#94a3b8;font-weight:600;border-bottom:1px solid rgba(148,163,184,.15);">Parte</th>
              <th style="text-align:right;padding:0 6px 6px;background:transparent;color:#94a3b8;font-weight:600;border-bottom:1px solid rgba(148,163,184,.15);">Anuncios</th>
              <th style="text-align:right;padding:0 6px 6px;background:transparent;color:#94a3b8;font-weight:600;border-bottom:1px solid rgba(148,163,184,.15);">Precio medio</th>
              <th style="text-align:right;padding:0 6px 6px;background:transparent;color:#94a3b8;font-weight:600;border-bottom:1px solid rgba(148,163,184,.15);">Vendido</th>
              <th style="text-align:right;padding:0 4px 6px;background:transparent;color:#94a3b8;font-weight:600;border-bottom:1px solid rgba(148,163,184,.15);">Órdenes</th>
            </tr>
          </thead>
          <tbody>
            ${rows.map((r, i) => {
              const barPct = r.usdtSoldInWindow > 0 ? Math.max(2, Math.round((r.usdtSoldInWindow / maxSold) * 100)) : 0;
              return `
                <tr style="${i > 0 ? 'border-top:1px solid rgba(148,163,184,.1);' : ''}">
                  <td style="padding:6px 6px 6px 4px;max-width:120px;overflow:hidden;text-overflow:ellipsis;background:transparent;border-bottom:none;">
                    <span style="color:${r.isSelf ? '#4ade80' : '#e2e8f0'};font-weight:${r.isSelf ? '700' : '500'};">${i + 1}. ${r.nickName || r.sellerKey}</span>
                    ${r.isSelf ? '<span style="background:#166534;color:#bbf7d0;font-size:9px;padding:1px 5px;border-radius:4px;margin-left:4px;">TÚ</span>' : ''}
                    <div style="background:rgba(148,163,184,.12);border-radius:3px;height:3px;overflow:hidden;margin-top:3px;">
                      <div style="width:${barPct}%;height:100%;background:${r.isSelf ? '#22c55e' : '#60a5fa'};"></div>
                    </div>
                  </td>
                  <td style="text-align:right;padding:6px;font-family:ui-monospace,monospace;color:#e2e8f0;background:transparent;border-bottom:none;">${r.currentAvailableUsdt.toLocaleString('es-CL', {maximumFractionDigits:0})}</td>
                  <td style="text-align:right;padding:6px;color:#94a3b8;background:transparent;border-bottom:none;">${r.sharePct}%</td>
                  <td style="text-align:right;padding:6px;color:#94a3b8;background:transparent;border-bottom:none;">${r.currentAdsCount}</td>
                  <td style="text-align:right;padding:6px;font-family:ui-monospace,monospace;color:#94a3b8;background:transparent;border-bottom:none;">${r.currentAvgPrice ? r.currentAvgPrice.toLocaleString('es-CL', {maximumFractionDigits:2}) : '—'}</td>
                  <td style="text-align:right;padding:6px;font-family:ui-monospace,monospace;color:${r.isRoughEstimate ? '#94a3b8' : '#e2e8f0'};background:transparent;border-bottom:none;" title="${r.isRoughEstimate ? 'Estimado aproximado: OKX recrea el anuncio al venderse, así que no se ve la baja real de USDT -- se calcula como órdenes nuevas × tamaño típico de orden del anuncio.' : ''}">${r.usdtSoldInWindow > 0 ? (r.isRoughEstimate ? '~' : '') + r.usdtSoldInWindow.toLocaleString('es-CL') : '—'}</td>
                  <td style="text-align:right;padding:6px 4px;color:#94a3b8;background:transparent;border-bottom:none;">${r.ordersInWindow || '—'}</td>
                </tr>`;
            }).join("")}
          </tbody>
        </table>
        </div>
        <div style="margin-top:10px;font-size:11px;color:#64748b;">USDT/Parte/Anuncios/Precio medio = foto en vivo del mercado (como aparece ahora). Vendido/Órdenes en TU fila = dato 100% real (tus órdenes reales). En el resto = estimado por fotos del mercado cada 1 min -- puede quedar por debajo de lo real si ese vendedor repone su anuncio rápido (ningún exchange expone el historial real de otra cuenta). Los valores con "~" (solo en OKX) son un estimado más aproximado: OKX recrea el anuncio en cada venta, así que ahí se calcula como órdenes nuevas × tamaño típico de orden del anuncio. Se va llenando solo con el tiempo.</div>
      `;
    }catch(e){
      body.innerHTML = `<div style="color:#f87171;font-size:13px;text-align:center;padding:20px 0;">${e.message}</div>`;
    }
  }

  // Pantalla fija (no modal) al lado de Credenciales -- ver botSelectExchange
  // y el markup de #botSellerLedgerSection. Se refresca sola mientras está
  // visible, mismo patrón que Actividad/Ordenes (ver botRefreshExchange),
  // pero con un freno propio de 20s -- las fotos del mercado solo cambian
  // cada 5 min (ver lib/p2p-bot/seller-ledger.ts), no hace falta pedir más
  // seguido que eso.
  window.__sellerLedgerWindow = window.__sellerLedgerWindow || "24h";
  let __sellerLedgerLastFetchAt = 0;
  const SELLER_LEDGER_REFRESH_MS = 20000;

  window.botSellerLedgerSetWindow = function(w){
    window.__sellerLedgerWindow = w;
    document.querySelectorAll(".seller-ledger-window-btn").forEach(b => {
      const active = b.dataset.window === w;
      b.style.background = active ? "rgba(168,85,247,.25)" : "transparent";
      b.style.borderColor = active ? "rgba(168,85,247,.8)" : "rgba(168,85,247,.35)";
    });
    __sellerLedgerLastFetchAt = Date.now();
    botLoadSellerLedger(w);
  };

  window.botRefreshSellerLedgerIfVisible = function(force){
    const section = document.getElementById("botSellerLedgerSection");
    if(!section || section.style.display === "none") return;
    const now = Date.now();
    if(!force && now - __sellerLedgerLastFetchAt < SELLER_LEDGER_REFRESH_MS) return;
    __sellerLedgerLastFetchAt = now;
    if(force){
      // Repinta los botones activos (recién se hizo visible la sección).
      document.querySelectorAll(".seller-ledger-window-btn").forEach(b => {
        const active = b.dataset.window === window.__sellerLedgerWindow;
        b.style.background = active ? "rgba(168,85,247,.25)" : "transparent";
        b.style.borderColor = active ? "rgba(168,85,247,.8)" : "rgba(168,85,247,.35)";
      });
    }
    botLoadSellerLedger(window.__sellerLedgerWindow);
  };

  window.botOpenPanel = function(){
    const modal = document.getElementById("botPanelModal");
    if(!modal) return;
    modal.style.display = "block";
    document.getElementById("botPanelExchangeLabel").textContent = botSelectedExchange.charAt(0).toUpperCase() + botSelectedExchange.slice(1);
    botSwitchPanelTab('orders');
    loadPanelAds();
    loadPanelAccounts();
  };

  window.botClosePanel = function(){
    if(botPanelSimpleEditMode){
      var sub = document.querySelector(".bot-panel-sub");
      if(sub) sub.style.display = "";
      var modalHead = document.querySelector("#botPanelModal .modal-head");
      if(modalHead) modalHead.style.display = "";
      document.getElementById("botPanelExchangeLabel").textContent = botSelectedExchange.charAt(0).toUpperCase() + botSelectedExchange.slice(1);
      var adsList = document.getElementById("botPanelAdsList");
      if(adsList) adsList.style.display = "";
      window.botSwitchPanelTab('orders');
      document.getElementById("botPanelAdForm").style.display = "none";
      botPanelSimpleEditMode = false;
    }
    const modal = document.getElementById("botPanelModal");
    if(modal) modal.style.display = "none";
  };

  window.botSwitchPanelTab = function(tab){
    document.querySelectorAll(".bot-panel-tab").forEach(t => t.classList.toggle("active", t.dataset.paneltab === tab));
    document.querySelectorAll(".bot-panel-tab-content").forEach(c => c.style.display = "none");
    const map = { orders:"botPanelOrders", ads:"botPanelAds", accounts:"botPanelAccounts", security:"botPanelSecurity", skipo:"botPanelSkipo" };
    const el = document.getElementById(map[tab]);
    if(el) el.style.display = "";
    if(tab === "orders"){ loadPanelOrders(); }
    else if(tab === "ads"){ loadPanelAds(); }
    else if(tab === "accounts"){ loadPanelAccounts(); }
    else if(tab === "security"){ window.botLoadPanelSecurity(); }
    else if(tab === "skipo"){ window.skipoStartRefresh(); }
    if(tab !== "skipo") window.skipoStopRefresh();
  };

  let botOrdersMainTab = "active";
  let botOrdersFilter = "unpaid";
  let botOrdersSearchQuery = "";

  // Botones Venta/Compra de "Panel P2P" (pedido explícito del usuario, dic
  // 2026: no le aparecían las órdenes de Compra VES -- resultó ser que
  // fetchLiveOrders() en live.ts solo pedía el lado SELL a Binance, ver
  // engine.ts/live.ts para ese arreglo de raíz). Default "SELL" a propósito,
  // mismo criterio que botAdsSideFilter/botCycleSideFilter: si nadie toca el
  // botón nuevo, el panel se ve EXACTO como antes.
  window.botOrdersSideFilter = window.botOrdersSideFilter || "SELL";
  window.botSetOrdersSideFilter = function(side){
    window.botOrdersSideFilter = (side === "BUY") ? "BUY" : "SELL";
    document.querySelectorAll(".bot-orders-side-btn").forEach(function(btn){
      const active = btn.getAttribute("data-side") === window.botOrdersSideFilter;
      const isBuyBtn = btn.getAttribute("data-side") === "BUY";
      btn.classList.toggle("active", active);
      btn.style.color = isBuyBtn ? "#fb7185" : "#34d399";
      btn.style.background = active ? (isBuyBtn ? "rgba(251,113,133,.14)" : "rgba(52,211,153,.14)") : "transparent";
      btn.style.borderColor = active ? (isBuyBtn ? "rgba(251,113,133,.4)" : "rgba(52,211,153,.4)") : (isBuyBtn ? "rgba(251,113,133,.25)" : "rgba(52,211,153,.25)");
    });
    applyOrdersDisplay();
  };

  window.botSwitchOrdersTab = function(tab){
    botOrdersMainTab = tab;
    botOrdersFilter = tab === "active" ? "unpaid" : "all";
    // Reset search visibility
    document.getElementById("botOrdersSearchBox").style.display = "none";
    document.getElementById("botOrdersSearchInput").value = "";
    document.getElementById("botOrdersFilterDropdown").style.display = "none";
    botOrdersSearchQuery = "";
    document.querySelectorAll(".bot-orders-main-tab").forEach(t => t.classList.toggle("active", t.dataset.ordersTab === tab));
    document.getElementById("botOrdersActiveFilters").style.display = tab === "active" ? "" : "none";
    document.getElementById("botOrdersHistoryFilters").style.display = tab === "history" ? "" : "none";
    document.getElementById("botOrdersHistoryIcons").style.display = tab === "history" ? "flex" : "none";
    // Show filter pills by default for history
    if(tab === "history"){
      document.getElementById("botOrdersFilterPills").style.display = "";
    }
    document.querySelectorAll("#botOrdersActiveFilters .bot-orders-filter, #botOrdersHistoryFilters .bot-orders-filter").forEach(b => b.classList.remove("active"));
    const defaultFilter = tab === "active" ? "unpaid" : "all";
    document.querySelector(`.bot-orders-filter[data-filter="${defaultFilter}"]`)?.classList.add("active");
    botApplyOrdersFilters();
  };

  window.botToggleOrdersSearch = function(){
    const box = document.getElementById("botOrdersSearchBox");
    const input = document.getElementById("botOrdersSearchInput");
    const isVisible = box.style.display !== "none";
    box.style.display = isVisible ? "none" : "";
    if(isVisible){
      input.value = "";
      botOrdersSearchQuery = "";
      botApplyOrdersFilters();
    } else {
      setTimeout(() => input.focus(), 50);
    }
  };

  window.botToggleOrdersFilters = function(){
    const dropdown = document.getElementById("botOrdersFilterDropdown");
    dropdown.style.display = dropdown.style.display === "none" ? "" : "none";
  };

  window.botToggleDateRange = function(){
    const val = document.getElementById("botFilterDateRange").value;
    document.getElementById("botFilterDateCustom").style.display = val === "custom" ? "grid" : "none";
    botApplyOrdersFilters();
  };

  window.botResetOrdersFilters = function(){
    document.getElementById("botFilterType").value = "all";
    document.getElementById("botFilterFiat").value = "all";
    document.getElementById("botFilterCoin").value = "all";
    document.getElementById("botFilterDateRange").value = "all";
    document.getElementById("botFilterDateCustom").style.display = "none";
    document.getElementById("botFilterDateFrom").value = "";
    document.getElementById("botFilterDateTo").value = "";
    botApplyOrdersFilters();
  };

  window.botPopulateFilterDropdowns = function(){
    const orders = window.botPanelOrdersData || [];
    const fiats = [...new Set(orders.map(o => o.fiat).filter(Boolean))].sort();
    const coins = [...new Set(orders.map(o => o.asset).filter(Boolean))].sort();
    const fiatSel = document.getElementById("botFilterFiat");
    const coinSel = document.getElementById("botFilterCoin");
    const currentFiat = fiatSel.value;
    const currentCoin = coinSel.value;
    fiatSel.innerHTML = '<option value="all">Todas</option>' + fiats.map(f => '<option value="' + f + '" ' + (f === currentFiat ? 'selected' : '') + '>' + f + '</option>').join("");
    coinSel.innerHTML = '<option value="all">Todas</option>' + coins.map(c => '<option value="' + c + '" ' + (c === currentCoin ? 'selected' : '') + '>' + c + '</option>').join("");
  };

  window.botSetOrdersFilter = function(filter){
    botOrdersFilter = filter;
    const parentId = botOrdersMainTab === "active" ? "botOrdersActiveFilters" : "botOrdersHistoryFilters";
    document.querySelectorAll(`#${parentId} .bot-orders-filter`).forEach(b => b.classList.remove("active"));
    document.querySelector(`#${parentId} .bot-orders-filter[data-filter="${filter}"]`)?.classList.add("active");
    botApplyOrdersFilters();
  };

  window.botApplyOrdersFilters = function(){
    botOrdersSearchQuery = (document.getElementById("botOrdersSearchInput")?.value || "").toLowerCase();
    applyOrdersDisplay();
  };

  function applyOrdersDisplay(){
    const container = document.getElementById("botPanelOrdersList");
    if(!container) return;
    // Pedido explícito del usuario (dic 2026): botones Venta/Compra arriba de
    // "En curso" -- a diferencia del <select> "Tipo" de los filtros
    // avanzados (que solo existía dentro de "Procesadas"), este filtro aplica
    // en las DOS pestañas (En curso y Procesadas) por igual.
    const sideFilter = window.botOrdersSideFilter || "SELL";
    const allOrders = (window.botPanelOrdersData || []).filter(o => o.tradeType === sideFilter);
    let filtered;

    if(botOrdersMainTab === "active"){
      const activeStatuses = botOrdersFilter === "unpaid" ? ["pending"]
        : botOrdersFilter === "paid" ? ["paid"]
        : ["appealed"];
      filtered = allOrders.filter(o => activeStatuses.includes(o.status));
    } else {
      if(botOrdersFilter === "all"){
        filtered = allOrders.filter(o => o.status === "completed" || o.status === "cancelled" || o.status === "appealed");
      } else {
        filtered = allOrders.filter(o => o.status === botOrdersFilter);
      }

      // Advanced filters (only for Procesadas)
      const filterType = document.getElementById("botFilterType")?.value || "all";
      const filterFiat = document.getElementById("botFilterFiat")?.value || "all";
      const filterCoin = document.getElementById("botFilterCoin")?.value || "all";
      const filterDateRange = document.getElementById("botFilterDateRange")?.value || "all";
      const filterDateFrom = document.getElementById("botFilterDateFrom")?.value || "";
      const filterDateTo = document.getElementById("botFilterDateTo")?.value || "";

      if(filterType !== "all") filtered = filtered.filter(o => o.tradeType === filterType);
      if(filterFiat !== "all") filtered = filtered.filter(o => o.fiat === filterFiat);
      if(filterCoin !== "all") filtered = filtered.filter(o => o.asset === filterCoin);

      if(filterDateRange === "month" || filterDateRange === "quarter"){
        const cutoff = Date.now() - (filterDateRange === "month" ? 30 : 90) * 24 * 60 * 60 * 1000;
        filtered = filtered.filter(o => Number(o.createdAt || 0) >= cutoff);
      } else if(filterDateRange === "custom"){
        if(filterDateFrom){
          const from = new Date(filterDateFrom).getTime();
          filtered = filtered.filter(o => Number(o.createdAt || 0) >= from);
        }
        if(filterDateTo){
          const to = new Date(filterDateTo).getTime() + 86400000; // end of day
          filtered = filtered.filter(o => Number(o.createdAt || 0) <= to);
        }
      }
    }

    // Apply search
    if(botOrdersSearchQuery){
      filtered = filtered.filter(o =>
        o.orderNumber.toLowerCase().includes(botOrdersSearchQuery) ||
        (o.counterparty || "").toLowerCase().includes(botOrdersSearchQuery)
      );
    }

    // Sort by createdAt descending
    filtered.sort((a, b) => Number(b.createdAt || 0) - Number(a.createdAt || 0));

    // Update filter counts -- bug real confirmado en vivo (sep 2026): esto
    // vivía DESPUÉS del "if(!filtered.length) return" de abajo, así que en
    // cuanto la pestaña actual se quedaba en 0 órdenes (ej. se liberó la
    // única pagada), la función cortaba antes de recontar y el número viejo
    // (ej. "1") quedaba pegado en el chip hasta recargar todo el panel.
    // Ahora se recalcula SIEMPRE, esté vacía o no la lista visible.
    const pendingCount = allOrders.filter(o => o.status === "pending").length;
    const paidCount = allOrders.filter(o => o.status === "paid").length;
    const appealedCount = allOrders.filter(o => o.status === "appealed").length;
    document.querySelectorAll('.bot-filter-count[data-filter="unpaid"]').forEach(el => el.textContent = pendingCount);
    document.querySelectorAll('.bot-filter-count[data-filter="paid"]').forEach(el => el.textContent = paidCount);
    document.querySelectorAll('.bot-filter-count[data-filter="appealed"]').forEach(el => el.textContent = appealedCount);

    // Numerito de "no pagadas" sobre el botón de Órdenes del chat acoplado
    // (pedido explícito del usuario, sep 2026) -- se apoya en el mismo
    // pendingCount de arriba para no duplicar la lógica de conteo.
    const ordersBadge = document.getElementById("botChatOrdersBadge");
    if(ordersBadge) ordersBadge.style.display = pendingCount > 0 ? "" : "none";

    if(!filtered.length){
      const emptyMsg = botOrdersMainTab === "active"
        ? (botOrdersFilter === "unpaid" ? "No hay ordenes sin pagar" : botOrdersFilter === "paid" ? "No hay ordenes pagadas" : "No hay apelaciones")
        : "No se encontraron ordenes";
      container.innerHTML = '<div style="color:#64748b;font-size:12px;text-align:center;padding:20px 0;">' + emptyMsg + '</div>';
      return;
    }

    container.innerHTML = filtered.map(orderCard).join("");
    updateOrderTimers();
  }

  function orderCard(o){
    const isSell = o.tradeType === "SELL";
    const isActive = o.status === "pending" || o.status === "paid" || o.status === "appealed";
    const statusColor = o.status === "completed" ? "#34d399" : o.status === "cancelled" ? "#ef4444" : o.status === "paid" ? "#60a5fa" : o.status === "appealed" ? "#f59e0b" : "#fbbf24";
    const statusBg = o.status === "completed" ? "rgba(52,211,153,.12)" : o.status === "cancelled" ? "rgba(239,68,68,.12)" : o.status === "paid" ? "rgba(96,165,250,.12)" : o.status === "appealed" ? "rgba(245,158,11,.15)" : "rgba(251,191,36,.12)";
    const statusLabel = o.status === "completed" ? "Completada" : o.status === "cancelled" ? "Cancelada" : o.status === "paid" ? "Pagado" : o.status === "appealed" ? "⚠️ Apelada" : "En curso";
    // Unread badge
    const lastReadStr = localStorage.getItem("botChatLastRead_" + o.orderNumber);
    const lastRead = lastReadStr ? Number(lastReadStr) : 0;
    const lastMsgAt = o.lastClientMsgAt ? new Date(o.lastClientMsgAt).getTime() : 0;
    const hasUnread = lastMsgAt > lastRead;
    const dateStr = o.createdAt ? new Date(Number(o.createdAt)).toLocaleDateString("es-CL", { day:"2-digit", month:"short", year:"numeric" }) : "";
    const timeStr = o.createdAt ? new Date(Number(o.createdAt)).toLocaleTimeString("es-CL", { hour:"2-digit", minute:"2-digit" }) : "";
    return `
    <div class="bot-order-card" style="background:rgba(28,29,36,.5);border-radius:10px;padding:0;margin-bottom:8px;border:1px solid ${o.status === "appealed" ? "rgba(245,158,11,.3)" : "rgba(148,163,184,.06)"};${o.status === "appealed" ? "border-left:3px solid #f59e0b;" : ""}overflow:hidden;">
      <!-- Row 1: Trade type + Status -->
      <div style="display:flex;align-items:center;padding:10px 12px 6px;">
        <span style="font-size:13px;font-weight:700;color:${isSell ? "#ef4444" : "#34d399"};">${isSell ? "↗ Venta" : "↙ Compra"}</span>
        <span style="margin-left:auto;font-size:10px;font-weight:700;color:${statusColor};background:${statusBg};padding:2px 8px;border-radius:4px;letter-spacing:.3px;">${statusLabel}</span>
      </div>
      <div style="padding:0 12px 8px;">
        <!-- Cantidad -->
        <div style="display:flex;align-items:center;padding:2px 0;font-size:12px;">
          <span style="color:#64748b;">Cantidad</span>
          <span style="margin-left:auto;color:#e2e8f0;font-weight:600;">$${String(o.fiat||"CLP").toUpperCase()==="VES" ? window.fmt(o.totalPrice, 2) : window.fmtInt(o.totalPrice)} ${o.fiat || "CLP"}</span>
        </div>
        <!-- Precio -->
        <div style="display:flex;align-items:center;padding:2px 0;font-size:12px;">
          <span style="color:#64748b;">Precio</span>
          <span style="margin-left:auto;color:#e2e8f0;font-weight:600;">$${window.fmt(o.unitPrice, priceDecimalsFor(o.fiat))}</span>
        </div>
        <!-- Cantidad total -->
        <div style="display:flex;align-items:center;padding:2px 0;font-size:12px;">
          <span style="color:#64748b;">Cantidad total</span>
          <span style="margin-left:auto;color:#e2e8f0;font-weight:600;">${window.fmt(o.amount)} ${o.asset || "USDT"}</span>
        </div>
        <!-- Orden -->
        <div style="display:flex;align-items:center;padding:2px 0;font-size:12px;">
          <span style="color:#64748b;">Orden</span>
          <span style="margin-left:auto;color:#94a3b8;font-family:monospace;font-size:11px;">${o.orderNumber.slice(-12)}</span>
        </div>
        <!-- Timer (debajo del número de orden) -->
        ${o.status === "pending" ? `<div style="display:flex;justify-content:flex-end;padding:2px 0 4px;">
          <span class="bot-order-timer" data-created="${Number(o.createdAt || 0)}" data-paytime="${Number(o.payTime || 15)}" style="font-size:11px;color:#fbbf24;font-weight:600;font-variant-numeric:tabular-nums;letter-spacing:0.5px;">⏳ --:--</span>
        </div>` : ""}
        ${o.status === "appealed" ? `<div style="display:flex;align-items:center;gap:6px;padding:4px 0 0;font-size:11px;color:#f59e0b;">
          <span>⚠️ Esta orden fue apelada — revisa el chat para más detalles</span>
        </div>` : ""}
      </div>
      <!-- Footer: Chat + Date -->
      <div style="display:flex;align-items:center;padding:6px 12px;border-top:1px solid rgba(148,163,184,.04);background:rgba(0,0,0,.1);">
        <div style="display:flex;align-items:center;gap:4px;flex-wrap:wrap;">
          ${o.status !== "cancelled" ? `
          <button class="btn small ghost" type="button" style="font-size:10px;padding:3px 8px;display:inline-flex;align-items:center;gap:4px;position:relative;" onclick="window.botPanelOpenChat('${escHtml(o.orderNumber)}')">
            <svg viewBox="0 0 24 24" style="width:12px;height:12px;stroke:currentColor;fill:none;stroke-width:2;stroke-linecap:round;stroke-linejoin:round;"><path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z"/></svg>
            ${escHtml(o.counterparty || "Chat")}
            ${hasUnread ? '<span style="position:absolute;top:-2px;right:-2px;width:8px;height:8px;border-radius:50%;background:#60a5fa;box-shadow:0 0 4px rgba(96,165,250,.6);"></span>' : ""}
          </button>` : ""}
          ${o.status === "pending" && botSelectedExchange === "binance" && !botIsOrderVerified(o.orderNumber, o.verified) ? `
          <button id="btn-verify-${escHtml(o.orderNumber)}" class="btn small" type="button" style="font-size:10px;padding:3px 8px;" onclick="window.botPanelVerifyOrder('${escHtml(o.orderNumber)}')">✓ Verificar</button>` : ""}
          ${!isSell && o.fiat === "VES" && botSelectedExchange === "binance" && botIsOrderVerified(o.orderNumber, o.verified) && o.status === "pending" ? `
          <button class="btn small" type="button" style="font-size:10px;padding:3px 8px;background:#fcd535;border:none;color:#1e2329;font-weight:700;" onclick="window.botPanelMarkPaidOrder('${escHtml(o.orderNumber)}')">💰 Marcar pagado</button>` : ""}
          ${!isSell && o.fiat === "VES" && botSelectedExchange === "binance" && botIsOrderVerified(o.orderNumber, o.verified) ? `
          <button class="btn small ghost" type="button" style="font-size:10px;padding:3px 8px;" onclick="window.botPanelShowVesPaymentDetails('${escHtml(o.orderNumber)}')">📋 Detalles</button>` : ""}
          ${isSell && o.status === "paid" ? `
          <button class="btn small danger" type="button" style="font-size:10px;padding:3px 8px;" onclick="window.botPanelReleaseOrder('${escHtml(o.orderNumber)}')">Liberar</button>` : ""}
        </div>
        <span style="margin-left:auto;font-size:10px;color:#64748b;">${dateStr} ${timeStr}</span>
      </div>
    </div>`;
  }

  async function loadPanelOrders(){
    const container = document.getElementById("botPanelOrdersList");
    if(!container) return;
    try{
      const r = await fetch("/api/p2p/bot/orders?limit=50&live=true&exchange=" + botSelectedExchange + "&label=" + encodeURIComponent(botActiveLabel || "ONZE"), { credentials:"include" });
      const d = await r.json();
      window.botPanelOrdersData = d?.ok && d?.orders ? d.orders : [];
      window.botPopulateFilterDropdowns();
      applyOrdersDisplay();
      updateOrderTimers();
    }catch(e){ console.warn("Orders load error:", e); }
  }

  // ─── Real-time polling & timers ───────────────────────────────

  let botOrdersPollInterval = null;
  let botOrdersTimerInterval = null;
  let botSoundEnabled = localStorage.getItem("botSoundEnabled") !== "false"; // Default ON

  function botIsOrderVerified(orderNumber, apiVerified){
    if(apiVerified) return true;
    try{
      const verified = JSON.parse(localStorage.getItem("botVerifiedOrders") || "[]");
      return verified.includes(orderNumber);
    }catch(e){ return false; }
  }

  function botVerifyOrderSave(orderNumber){
    try{
      const verified = JSON.parse(localStorage.getItem("botVerifiedOrders") || "[]");
      if(!verified.includes(orderNumber)){
        verified.push(orderNumber);
        localStorage.setItem("botVerifiedOrders", JSON.stringify(verified));
      }
    }catch(e){}
  }
  let botLastOrderIds = new Set();
  let botAudioContext = null;

  function botInitSound(){
    const btn = document.getElementById("botSoundToggle");
    const icon = document.getElementById("botSoundIcon");
    if(!btn) return;
    if(botSoundEnabled){
      btn.style.color = "#34d399";
      icon.innerHTML = '<path d="M11 5L6 9H2v6h4l5 4V5z"/><path d="M19.07 4.93a10 10 0 0 1 0 14.14M15.54 8.46a5 5 0 0 1 0 7.07"/>';
    } else {
      btn.style.color = "#ef4444";
      icon.innerHTML = '<path d="M11 5L6 9H2v6h4l5 4V5z"/><line x1="23" y1="9" x2="17" y2="15"/><line x1="17" y1="9" x2="23" y2="15"/>';
    }
  }

  window.botToggleSound = function(){
    botSoundEnabled = !botSoundEnabled;
    localStorage.setItem("botSoundEnabled", botSoundEnabled);
    botInitSound();
    if(botSoundEnabled && botAudioContext){
      botAudioContext.resume();
    }
  };

  // Pedido explícito del usuario (sep 2026): el beep de 3 notas (sine,
  // 880-1100-880Hz) no le gustaba, quería algo más parecido a la
  // notificación de WhatsApp -- dos notas cortas tipo "campanita" (onda
  // triangular, más suave que sine puro), cada una con su propio
  // oscilador/ganancia para un decaimiento limpio por nota. Extraído a un
  // helper (botPlayTone) para poder reusarlo con otro sonido distinto
  // cuando una orden pasa a "pagado" (pedido explícito, sep 2026).
  function botPlayTone(notes){
    if(!botSoundEnabled) return;
    try{
      if(!botAudioContext){
        botAudioContext = new (window.AudioContext || window.webkitAudioContext)();
      }
      const ctx = botAudioContext;
      for(const note of notes){
        const osc = ctx.createOscillator();
        const gain = ctx.createGain();
        osc.connect(gain);
        gain.connect(ctx.destination);
        osc.type = "triangle";
        const t0 = ctx.currentTime + note.start;
        osc.frequency.setValueAtTime(note.freq, t0);
        gain.gain.setValueAtTime(0.0001, t0);
        gain.gain.exponentialRampToValueAtTime(note.gain, t0 + 0.015);
        gain.gain.exponentialRampToValueAtTime(0.0001, t0 + note.duration);
        osc.start(t0);
        osc.stop(t0 + note.duration + 0.02);
      }
    }catch(e){ console.warn("Sound error:", e); }
  }

  function botPlayOrderSound(){
    // Dos notas ASCENDENTES (E6 -> A6) para "llegó una orden nueva".
    // Ganancia subida de 0.28/0.24 a 0.9/0.85 (pedido explícito del
    // usuario, sep 2026: "por más que tengo todo el volumen aun suena muy
    // bajo, debe tener mayor potencia el sonido") -- el volumen del sistema
    // no puede compensar una señal generada floja; 0.9 es el tope antes de
    // arriesgar distorsión por clipping (1.0 = ganancia unitaria). Confirmado
    // por el usuario tras probarlo con el botón "Probar sonido" (ya quitado,
    // cumplió su propósito de una sola vez).
    botPlayTone([
      { freq: 1318.5, start: 0, duration: 0.16, gain: 0.9 },
      { freq: 1760, start: 0.13, duration: 0.22, gain: 0.85 },
    ]);
  }

  function botPlayPaidSound(){
    // Dos notas DESCENDENTES, más graves (B5 -> E5), tipo "confirmación" --
    // a propósito muy distinto al de "orden nueva" (que sube de tono) para
    // poder diferenciarlos de oído sin mirar la pantalla. Misma subida de
    // volumen que botPlayOrderSound, mismo pedido.
    botPlayTone([
      { freq: 987.8, start: 0, duration: 0.18, gain: 0.9 },
      { freq: 659.3, start: 0.15, duration: 0.28, gain: 0.85 },
    ]);
  }

  let botLastOrderStatuses = {};
  function botCheckNewOrders(newOrders){
    const currentIds = new Set(newOrders.map(o => o.orderNumber));
    const hadPreviousData = botLastOrderIds.size > 0;
    const newOnes = newOrders.filter(o => !botLastOrderIds.has(o.orderNumber));
    if(newOnes.length > 0 && hadPreviousData){
      botPlayOrderSound();
    }
    // Sonido distinto cuando una orden que YA conocíamos pasa a "pagado"
    // (pedido explícito del usuario, sep 2026) -- para diferenciarlo de la
    // alarma de "orden nueva".
    if(hadPreviousData){
      for(const o of newOrders){
        const prevStatus = botLastOrderStatuses[o.orderNumber];
        if(prevStatus && prevStatus !== "paid" && o.status === "paid"){
          botPlayPaidSound();
          break; // un solo sonido aunque varias pasen a pagado en el mismo ciclo
        }
      }
    }
    botLastOrderIds = currentIds;
    const nextStatuses = {};
    for(const o of newOrders) nextStatuses[o.orderNumber] = o.status;
    botLastOrderStatuses = nextStatuses;
  }

  function botCreateChatOverlay(){
    if(document.getElementById("botOrderChatOverlay")) return;
    const div = document.createElement("div");
    div.id = "botOrderChatOverlay";
    div.style.cssText = "display:none;position:fixed;top:0;left:0;right:0;bottom:0;background:rgba(10,13,20,.85);backdrop-filter:blur(8px);z-index:999999;border-radius:0;overflow:hidden;";
    div.innerHTML = '<div style="display:flex;flex-direction:column;height:100%;max-width:900px;margin:0 auto;">' +
      // Bug real confirmado en vivo (dic 2026): en el chat acoplado de
      // escritorio (400px, ver @media min-width:701px más arriba) esta fila
      // trae MUCHOS botones (Detalles/Marcar pagado/Órdenes/Colapsar/
      // Cerrar/Llamar) -- a 400px no entraban todos en una sola línea y los
      // que sobraban se desbordaban FUERA del fondo sólido del header, hacia
      // la zona transparente del overlay (a propósito transparente en
      // escritorio para poder seguir viendo el resto del panel) -- ahí se
      // veía "colado" el contenido de atrás (BOT/ANUNCIO, Balance, etc.).
      // flex-wrap:wrap deja que los botones que no entran bajen a una
      // segunda línea, siempre dentro del fondo sólido del header.
      '<div style="display:flex;align-items:center;flex-wrap:wrap;row-gap:6px;gap:8px;padding:12px 20px;background:linear-gradient(180deg,rgba(20,28,48,.97),rgba(13,19,35,.97));border-bottom:1px solid rgba(148,163,184,.1);box-shadow:0 1px 0 rgba(255,255,255,.02) inset;">' +
        '<div style="flex:1;min-width:0;">' +
          '<div style="display:flex;align-items:center;gap:6px;">' +
            '<div style="font-size:15px;font-weight:700;color:#f1f5f9;" id="botOrderChatCounterparty">—</div>' +
            '<button id="botChatListToggleBtn" type="button" onclick="window.botToggleChatList()" title="Ver lista de chats" style="display:none;background:none;border:none;color:#94a3b8;cursor:pointer;padding:2px;width:22px;height:22px;align-items:center;justify-content:center;flex-shrink:0;">' +
              '<svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><line x1="4" y1="6" x2="20" y2="6"/><line x1="4" y1="12" x2="20" y2="12"/><line x1="4" y1="18" x2="20" y2="18"/></svg>' +
            '</button>' +
          '</div>' +
          '<div style="font-size:11px;color:#c3cee0;" id="botOrderChatOrderInfo">#0000000000</div>' +
          '<div style="font-size:12px;color:#5eead4;font-weight:600;margin-top:2px;display:none;" id="botOrderChatBuyerName"></div>' +
        '</div>' +
        // Pedido explícito del usuario (dic 2026): este ícono vivía antes
        // pegado al nombre de la contraparte (columna izquierda, que crece
        // y envuelve a 2 líneas con nombres largos) -- en el celular quedaba
        // flotando suelto, desalineado del resto de los botones. Ahora vive
        // en el mismo grupo de íconos de la derecha (Liberar/Órdenes/
        // Colapsar/Cerrar/Llamar), mismo tamaño que esos, para que el header
        // quede ordenado en cualquier ancho de pantalla.
        '<button id="botOrderChatVesDetailsBtn" type="button" title="Ver datos de pago del vendedor" onclick="window.botPanelShowVesPaymentDetailsForCurrentChat()" style="display:none;background:none;border:none;color:#60a5fa;cursor:pointer;padding:4px;width:32px;height:32px;align-items:center;justify-content:center;flex-shrink:0;">' +
          '<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="4" y="2" width="16" height="20" rx="2"/><line x1="8" y1="8" x2="16" y2="8"/><line x1="8" y1="12" x2="16" y2="12"/><line x1="8" y1="16" x2="12" y2="16"/></svg>' +
        '</button>' +
        '<button id="botOrderChatMarkPaidBtn" type="button" onclick="window.botPanelMarkPaidForCurrentChat()" style="display:none;background:#fcd535;border:none;color:#1e2329;font-weight:700;font-size:13px;padding:8px 14px;border-radius:8px;cursor:pointer;white-space:nowrap;">💰 Marcar pagado</button>' +
        '<button id="botOrderChatReleaseBtn" type="button" onclick="window.botPanelReleaseCurrentChatOrder()" style="display:none;background:#fcd535;border:none;color:#1e2329;font-weight:700;font-size:13px;padding:8px 14px;border-radius:8px;cursor:pointer;white-space:nowrap;">Liberar</button>' +
        '<button id="botChatOrdersToggleBtn" type="button" onclick="window.botToggleOrdersPanel()" title="Ver órdenes" style="display:none;position:relative;background:none;border:none;color:#94a3b8;cursor:pointer;padding:4px;width:32px;height:32px;align-items:center;justify-content:center;">' +
          '<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="4" width="18" height="16" rx="2"/><line x1="3" y1="9" x2="21" y2="9"/><line x1="7" y1="14" x2="13" y2="14"/></svg>' +
          '<span id="botChatOrdersBadge" class="bot-filter-count" data-filter="unpaid" style="display:none;position:absolute;top:1px;right:1px;min-width:15px;height:15px;padding:0 3px;border-radius:8px;background:#ef4444;color:#fff;font-size:9px;font-weight:700;line-height:15px;text-align:center;">0</span>' +
        '</button>' +
        '<button id="botChatCollapseBtn" type="button" onclick="window.botToggleChatCollapse()" title="Ocultar el chat sin cerrarlo (sigue abierto, puedes seguir trabajando en el resto del panel)" style="display:none;background:none;border:none;color:#94a3b8;cursor:pointer;padding:4px;width:32px;height:32px;align-items:center;justify-content:center;">' +
          '<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M9 18l6-6-6-6"/></svg>' +
        '</button>' +
        '<button class="close-btn" type="button" onclick="window.botPanelCloseChat()" style="font-size:22px;width:36px;height:36px;">&times;</button>' +
        '<button type="button" onclick="window.botCallOperator()" title="Avisar por WhatsApp al dueño de la cuenta" style="background:none;border:none;color:#34d399;cursor:pointer;font-size:16px;padding:4px;">📞</button>' +
      '</div>' +
      '<div id="botOrderChatMessages" class="bot-chat-canvas" style="flex:1;overflow-y:auto;padding:16px 20px;">' +
        '<div style="color:#64748b;font-size:12px;text-align:center;padding:20px 0;">No hay mensajes previos. El chat se habilitará al conectarse con el exchange.</div>' +
      '</div>' +
      '<div style="display:flex;align-items:flex-end;gap:10px;padding:12px 20px;background:linear-gradient(0deg,rgba(20,28,48,.97),rgba(13,19,35,.97));border-top:1px solid rgba(148,163,184,.1);">' +
        '<input type="file" id="botOrderChatImageInput" accept="image/*" style="display:none;" onchange="window.botPanelSendChatImage(this)">' +
        '<textarea id="botOrderChatInput" rows="1" placeholder="Escribe un mensaje..." onkeydown="if(event.key===\'Enter\' && !event.shiftKey){event.preventDefault();window.botPanelSendChatMessage();}" oninput="this.style.height=\'auto\';this.style.height=Math.min(this.scrollHeight,120)+\'px\';" style="flex:1;padding:10px 14px;border-radius:20px;border:1px solid rgba(148,163,184,.15);background:rgba(28,29,36,.5);color:#f8fafc;font-size:14px;font-family:inherit;outline:none;resize:none;overflow-y:auto;min-height:0;max-height:120px;height:42px;line-height:1.4;"></textarea>' +
        // Adjuntar/enviar imagen (ej. captura de un pago ya guardado) --
        // pedido explícito del usuario (dic 2026), ubicado justo al lado de
        // "Enviar" (no al lado del campo de texto) para que ambos botones
        // de acción queden juntos a la derecha.
        '<button type="button" onclick="document.getElementById(\'botOrderChatImageInput\').click()" title="Enviar imagen" style="background:none;border:none;color:#94a3b8;cursor:pointer;padding:8px;width:40px;height:42px;display:flex;align-items:center;justify-content:center;flex-shrink:0;">' +
          '<svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="3" width="18" height="18" rx="2"/><circle cx="8.5" cy="8.5" r="1.5"/><path d="M21 15l-5-5L5 21"/></svg>' +
        '</button>' +
        '<button class="btn" type="button" onclick="window.botPanelSendChatMessage()" style="border-radius:20px;padding:10px 18px;">Enviar</button>' +
      '</div>' +
    '</div>';
    document.body.appendChild(div);

    // Pestaña flotante para reabrir el chat acoplado cuando está oculto
    // (solo aplica en escritorio, ver CSS de #botChatReopenTab) -- clic
    // vuelve a mostrarlo sin perder nada (mensajes, polling, todo sigue
    // corriendo mientras estaba oculto).
    if(!document.getElementById("botChatReopenTab")){
      const tab = document.createElement("div");
      tab.id = "botChatReopenTab";
      tab.onclick = function(){ window.botToggleChatCollapse(); };
      tab.innerHTML = '💬 <span id="botChatReopenTabName">Chat</span>';
      document.body.appendChild(tab);
    }

    // Lista de chats desplegable a la izquierda del chat acoplado (pedido
    // explícito del usuario, sep 2026) -- para cambiar de conversación sin
    // cerrar la que está abierta. Solo tiene efecto real en escritorio, ver
    // CSS de #botChatListPanel.
    if(!document.getElementById("botChatListPanel")){
      const panel = document.createElement("div");
      panel.id = "botChatListPanel";
      panel.innerHTML =
        '<div id="botChatListHeader"><h3>Chats</h3><button type="button" onclick="window.botToggleChatList(false)" style="background:none;border:none;color:#94a3b8;cursor:pointer;font-size:20px;line-height:1;padding:2px 6px;">&times;</button></div>' +
        '<div id="botChatListItems"></div>';
      document.body.appendChild(panel);
    }

    // Panel de "Órdenes" desplegable a la izquierda del chat acoplado
    // (pedido explícito del usuario, sep 2026) -- reusa la pestaña
    // "Ordenes" COMPLETA del panel P2P (filtros, Liberar, etc.) moviendo
    // ese mismo nodo del DOM hacia acá, en vez de duplicar su HTML/JS.
    if(!document.getElementById("botChatOrdersPanel")){
      const panel = document.createElement("div");
      panel.id = "botChatOrdersPanel";
      panel.innerHTML =
        '<div id="botChatOrdersPanelHeader"><h3>Órdenes</h3><button type="button" onclick="window.botToggleOrdersPanel(false)" style="background:none;border:none;color:#94a3b8;cursor:pointer;font-size:20px;line-height:1;padding:2px 6px;">&times;</button></div>' +
        '<div id="botChatOrdersPanelBody"></div>';
      document.body.appendChild(panel);
    }
  }

  // Oculta/muestra el chat SIN cerrarlo -- pedido explícito del usuario
  // (sep 2026): poder seguir cambiando precio u otra cosa del panel
  // mientras el chat sigue abierto con alguien, en vez de tener que
  // cerrarlo del todo. Solo tiene efecto visual en escritorio (>700px,
  // ver CSS) -- en móvil el chat sigue siendo pantalla completa, no hay
  // nada que acoplar al costado.
  window.botToggleChatCollapse = function(){
    const overlay = document.getElementById("botOrderChatOverlay");
    const tab = document.getElementById("botChatReopenTab");
    if(!overlay) return;
    const collapsed = overlay.classList.toggle("bot-chat-collapsed");
    if(tab){
      tab.classList.toggle("show", collapsed);
      const nameEl = document.getElementById("botChatReopenTabName");
      const counterparty = document.getElementById("botOrderChatCounterparty")?.textContent;
      if(nameEl) nameEl.textContent = counterparty && counterparty !== "—" ? counterparty : "Chat";
    }
    // Si se oculta el chat, no tiene sentido dejar la lista de chats abierta
    // sola al lado -- se cierra junto con él.
    if(collapsed) window.botToggleChatList(false);
  };

  // Lista de chats a la izquierda del chat acoplado -- pedido explícito del
  // usuario (sep 2026): poder cambiar de conversación sin cerrar el chat
  // actual. force=true/false abre/cierra explícito; sin argumento alterna.
  window.botToggleChatList = function(force){
    const panel = document.getElementById("botChatListPanel");
    if(!panel) return;
    const show = force !== undefined ? force : !panel.classList.contains("show");
    panel.classList.toggle("show", show);
    if(show){
      window.botToggleOrdersPanel(false); // los dos paneles no se muestran a la vez
      botRenderChatListItems();
    }
  };

  // Panel de "Órdenes" a la izquierda del chat acoplado -- pedido explícito
  // del usuario (sep 2026), respondió "igual a la pestaña completa" cuando
  // se le preguntó el alcance. En vez de duplicar todo el HTML/JS de la
  // pestaña "Ordenes" (filtros, sub-tabs, Liberar, etc.), se MUEVE ese mismo
  // nodo del DOM (#botPanelOrders) hacia este panel mientras está abierto,
  // y se devuelve a su lugar original dentro del modal al cerrarlo -- así
  // todo el código existente (botSetOrdersFilter, orderCard, etc.), que
  // busca sus elementos por id, sigue funcionando sin tocarlo.
  window.botToggleOrdersPanel = function(force){
    const panel = document.getElementById("botChatOrdersPanel");
    const body = document.getElementById("botChatOrdersPanelBody");
    const ordersTab = document.getElementById("botPanelOrders");
    if(!panel || !body || !ordersTab) return;
    const show = force !== undefined ? force : !panel.classList.contains("show");
    if(show === panel.classList.contains("show")) return;
    panel.classList.toggle("show", show);
    if(show){
      window.botToggleChatList(false); // los dos paneles no se muestran a la vez
      if(!document.getElementById("botPanelOrdersAnchor")){
        const anchor = document.createElement("div");
        anchor.id = "botPanelOrdersAnchor";
        anchor.style.display = "none";
        ordersTab.parentNode.insertBefore(anchor, ordersTab);
      }
      ordersTab.style.display = "";
      body.appendChild(ordersTab);
      loadPanelOrders();
      botStartOrdersPolling();
    } else {
      const anchor = document.getElementById("botPanelOrdersAnchor");
      if(anchor) anchor.parentNode.insertBefore(ordersTab, anchor);
      // Si el modal P2P sigue con la pestaña "Ordenes" activa, se deja tal
      // cual (visible ahí, siguiendo cargando) -- solo se oculta/detiene el
      // polling si nadie más la está mirando.
      const modalOnOrdersTab = document.querySelector('.bot-panel-tab[data-paneltab="orders"]')?.classList.contains("active");
      if(!modalOnOrdersTab){
        ordersTab.style.display = "none";
        botStopOrdersPolling();
      }
    }
  };

  // Caché de nombres reales por orden (pedido explícito del usuario, sep
  // 2026) -- una vez consultado a Binance/Bybit para una orden, se reusa
  // mientras dure la sesión del panel, para no volver a pedirlo cada vez
  // que se abre la lista.
  var botChatListNameCache = {};
  var botChatListRenderGen = 0;

  function botRenderChatListItems(){
    const container = document.getElementById("botChatListItems");
    if(!container) return;
    const orders = window.botPanelOrdersData || [];
    if(!orders.length){
      container.innerHTML = '<div style="color:#64748b;font-size:12px;text-align:center;padding:20px 16px;">Sin chats disponibles</div>';
      return;
    }
    const gen = ++botChatListRenderGen;
    container.innerHTML = orders.map(o => {
      const isActive = o.orderNumber === botPanelChatActiveOrder;
      const name = o.counterparty || "Sin nombre";
      const meta = (o.tradeType === "SELL" ? "Venta" : "Compra") + " " + window.fmt(o.amount) + " USDT" +
        (o.totalPrice ? ' = <span style="color:#fbbf24;font-weight:700;">$' + window.fmtInt(o.totalPrice) + ' ' + (o.fiat || 'CLP') + '</span>' : "") +
        " · #" + escHtml(o.orderNumber?.slice(-10) || "");
      // Punto azul de "mensaje sin leer" -- misma lógica y estilo que ya
      // usa la tarjeta de la lista de órdenes (ver orderCard/hasUnread).
      const lastReadStr = localStorage.getItem("botChatLastRead_" + o.orderNumber);
      const lastRead = lastReadStr ? Number(lastReadStr) : 0;
      const lastMsgAt = o.lastClientMsgAt ? new Date(o.lastClientMsgAt).getTime() : 0;
      const hasUnread = lastMsgAt > lastRead;
      const cachedReal = botChatListNameCache[o.orderNumber];
      // Círculo con la inicial, donde iría la foto -- pedido explícito del
      // usuario (sep 2026), igual a como lo muestra Binance en su propia
      // lista de chats. Usa el nombre real si ya se cargó, si no la
      // primera letra del nombre enmascarado (casi siempre coincide).
      const avatarLetter = escHtml(((cachedReal || name || "?").trim().charAt(0) || "?").toUpperCase());
      return '<div class="bot-chat-list-item' + (isActive ? ' active' : '') + '" data-order="' + escHtml(o.orderNumber) + '" onclick="window.botPanelOpenChat(\'' + o.orderNumber + '\');window.botToggleChatList(false);">' +
        '<div class="bot-chat-avatar">' + avatarLetter +
          (hasUnread ? '<span style="position:absolute;top:-2px;right:-2px;width:10px;height:10px;border-radius:50%;background:#60a5fa;box-shadow:0 0 4px rgba(96,165,250,.6);border:2px solid #0f1420;"></span>' : '') +
        '</div>' +
        '<div class="bot-chat-list-text">' +
          '<span class="name">' + escHtml(name) + (cachedReal ? ' <span class="realname">— ' + escHtml(cachedReal) + '</span>' : '') + '</span>' +
          '<span class="meta">' + meta + '</span>' +
        '</div>' +
      '</div>';
    }).join("");

    // Trae el nombre real de a poco (con pausa entre cada uno) para no
    // saturar el límite de llamadas de Binance/Bybit -- reusa la misma ruta
    // que ya carga el nombre real dentro del chat abierto.
    (async () => {
      for (const o of orders) {
        if (gen !== botChatListRenderGen) return; // la lista se volvió a abrir/cerrar, se corta
        if (botChatListNameCache[o.orderNumber]) continue;
        try {
          const r = await fetch("/api/p2p/bot/chat/buyer-name?orderNo=" + encodeURIComponent(o.orderNumber) + "&exchange=" + botSelectedExchange + "&label=" + encodeURIComponent(botActiveLabel || "ONZE"), { credentials:"include" });
          const d = await r.json();
          if (gen !== botChatListRenderGen) return;
          if (d?.ok && d?.name) {
            botChatListNameCache[o.orderNumber] = d.name;
            const item = container.querySelector('[data-order="' + CSS.escape(o.orderNumber) + '"] .name');
            if (item && !item.querySelector(".realname")) {
              const span = document.createElement("span");
              span.className = "realname";
              span.textContent = " — " + d.name;
              item.appendChild(span);
            }
          }
        } catch(_){}
        await new Promise(res => setTimeout(res, 350));
      }
    })();
  }

  function botStartOrdersPolling(){
    botStopOrdersPolling();
    botCreateChatOverlay();
    // Poll for new orders every 8s
    botOrdersPollInterval = setInterval(async () => {
      const container = document.getElementById("botPanelOrdersList");
      if(!container) return;
      try{
        const r = await fetch("/api/p2p/bot/orders?limit=50&live=true&exchange=" + botSelectedExchange + "&label=" + encodeURIComponent(botActiveLabel || "ONZE"), { credentials:"include" });
        const d = await r.json();
        // Bug real confirmado en vivo (sep 2026): a Hector le seguía sonando
        // la alarma de "orden nueva" sin haber ninguna, incluso después de
        // arreglar el servidor para que ya no tratara "0 órdenes" como un
        // error. Causa: sus llamadas a Binance pasan por el proxy de la IP
        // fija (droplet de Singapur, ver lib/p2p-bot/binance-proxy.ts) --
        // un salto de red extra que a veces sí falla de verdad (no solo
        // "0 órdenes"). Cuando eso pasa, el servidor cae al respaldo de la
        // base de datos local (live:false), que puede traer MENOS órdenes
        // que las reales. Este código no distinguía esa respuesta de
        // respaldo de una respuesta en vivo real, así que la lista se
        // achicaba un instante y, al volver los datos en vivo reales en el
        // siguiente ciclo, las órdenes "de siempre" parecían nuevas y
        // sonaba la alarma sin motivo. Ahora, si la respuesta es de
        // respaldo (live:false), se ignora por completo ese ciclo --se
        // deja la pantalla como estaba hasta el próximo ciclo con datos en
        // vivo de verdad, en vez de arriesgarse a mostrar/alarmar con datos
        // incompletos.
        if(d?.live === false) return;
        const newOrders = d?.ok && d?.orders ? d.orders : [];
        const oldData = window.botPanelOrdersData || [];
        // Check if data changed
        const newKey = JSON.stringify(newOrders.map(o => o.orderNumber + o.status));
        const oldKey = JSON.stringify(oldData.map(o => o.orderNumber + o.status));
        if(newKey !== oldKey){
          window.botPanelOrdersData = newOrders;
          window.botPopulateFilterDropdowns();
          applyOrdersDisplay();
          botCheckNewOrders(newOrders);
        }
      }catch(e){}
    }, 8000);
    // Start timer loop - update every second
    updateOrderTimers(); // Update immediately
    botOrdersTimerInterval = setInterval(updateOrderTimers, 1000);
  }

  function botStopOrdersPolling(){
    if(botOrdersPollInterval){ clearInterval(botOrdersPollInterval); botOrdersPollInterval = null; }
    if(botOrdersTimerInterval){ clearInterval(botOrdersTimerInterval); botOrdersTimerInterval = null; }
  }

  function updateOrderTimers(){
    const timers = document.querySelectorAll(".bot-order-timer");
    if(!timers.length) return;
    const now = Date.now();
    timers.forEach(el => {
      const created = parseInt(el.dataset.created, 10);
      const payTimeMinutes = parseInt(el.dataset.paytime, 10) || 15;
      if(!created) return;
      const elapsed = now - created;
      const payWindowMs = payTimeMinutes * 60 * 1000;
      const remaining = Math.max(0, payWindowMs - elapsed);
      const min = Math.floor(remaining / 60000);
      const sec = Math.floor((remaining % 60000) / 1000);
      if(remaining <= 0){
        el.textContent = "⏰ Expirado";
        el.style.color = "#ef4444";
        return;
      }
      const timeStr = String(min).padStart(2,"0") + ":" + String(sec).padStart(2,"0");
      el.textContent = "⏳ " + timeStr;
      // Warn when less than 3 min
      if(remaining < 180000){
        el.style.color = "#fb7185";
      } else if(remaining < 300000){
        el.style.color = "#fbbf24";
      } else {
        el.style.color = "#fbbf24";
      }
    });
  }

  // Start/stop polling when switching tabs
  const origSwitchPanelTab = window.botSwitchPanelTab;
  window.botSwitchPanelTab = function(tab){
    origSwitchPanelTab(tab);
    if(tab === "orders"){ botStartOrdersPolling(); }
    else { botStopOrdersPolling(); }
  };

  /* ————— Anuncios (Ads) ————— */

  let botPanelAdEditingId = null;
  var botPanelSimpleEditMode = false;

  async function loadPanelAds(){
    const container = document.getElementById("botPanelAdsList");
    if(!container) return;
    try{
      const r = await fetch("/api/p2p/bot/ads?exchange=" + botSelectedExchange + "&label=" + encodeURIComponent(botActiveLabel || "ONZE"), { credentials:"include" });
      const d = await r.json();
      // Bug real confirmado en vivo (sep 2026): a Hector se le "desaparecían"
      // los anuncios -- causa: si esta llamada fallaba por un problema
      // pasajero de conexión (ej. el mismo salto extra por el proxy de la IP
      // fija que ya afectaba las órdenes), el servidor respondía d.ok:false,
      // y este código lo trataba igual que "0 anuncios de verdad", borrando
      // la lista que ya se estaba mostrando bien. Ahora, si la llamada
      // falló (d.ok:false), no se toca nada -- se deja lo que ya había
      // hasta el próximo intento. Solo se muestra "Sin anuncios" cuando el
      // servidor respondió BIEN y de verdad no hay ninguno.
      if(!d?.ok) return;
      if(!d?.ads?.length){
        container.innerHTML = '<div style="color:#64748b;font-size:12px;text-align:center;padding:20px 0;">Sin anuncios para ' + botSelectedExchange + '. Crea uno nuevo.</div>';
        return;
      }
      container.innerHTML = d.ads.map(a => {
        const isLive = a.fromBybit || a.fromBinance;
        const exchangeLabel = a.fromBybit ? 'Bybit' : a.fromBinance ? 'Binance' : null;
        const botEnabled = a.botEnabled === true;
        return `
        <div class="bot-ad-card">
          <div class="ad-header">
            <div>
              <span class="ad-type ${a.tradeType === 'BUY' ? 'buy' : 'sell'}">${a.tradeType === 'BUY' ? 'Compra' : 'Venta'}</span>
              ${a.nickname ? '<span style="font-weight:700;color:#fff;font-size:14px;margin-left:8px;">'+escHtml(a.nickname)+'</span> <span style="color:#64748b;font-size:12px;">('+escHtml(a.asset)+'/'+escHtml(a.fiat)+')</span>' : '<span style="font-weight:700;color:#fff;font-size:14px;margin-left:8px;">'+escHtml(a.asset)+' / '+escHtml(a.fiat)+'</span>'}
              <button class="ad-icon-btn" type="button" onclick="event.stopPropagation();window.renameBotAd(${a.id != null ? a.id : "'" + escHtml(String(a.adId)) + "'"},'${escHtml(a.adId||'')}','${escHtml(a.exchange||'binance')}','${escHtml(a.nickname||'')}')" title="Ponerle nombre a este anuncio" style="width:22px;height:22px;margin-left:4px;">
                <svg viewBox="0 0 24 24" width="12" height="12"><path d="M17 3a2.85 2.85 0 1 1 4 4L7.5 20.5 2 22l1.5-5.5Z"/></svg>
              </button>
              ${isLive ? '<span style="font-size:10px;background:rgba(37,99,235,.2);color:#93c5fd;padding:1px 6px;border-radius:4px;margin-left:4px;">' + exchangeLabel + '</span>' : ''}
              ${botEnabled ? '<span style="font-size:10px;background:rgba(5,150,105,.2);color:#6ee7b7;padding:1px 6px;border-radius:4px;margin-left:4px;">Bot activo</span>' : ''}
            </div>
            <div class="ad-actions">
              <button class="ad-icon-btn" type="button" onclick="window.botPanelEditAd(${a.id != null ? a.id : "'" + escHtml(String(a.adId)) + "'"})" title="Editar anuncio">
                <svg viewBox="0 0 24 24"><path d="M17 3a2.85 2.85 0 1 1 4 4L7.5 20.5 2 22l1.5-5.5Z"/><path d="m15 5 4 4"/></svg>
              </button>
              <span style="display:flex;align-items:center;gap:4px;font-size:10px;font-weight:600;color:${botEnabled ? '#34d399' : '#64748b'};letter-spacing:.3px;text-transform:uppercase;">
                <span>Bot</span>
                <span class="toggle-switch" title="${botEnabled ? 'Apagar bot' : 'Prender bot'}" onclick="event.stopPropagation();toggleBotAdEnabled(${a.id},!${botEnabled},'${escHtml(a.adId||'')}')">
                  <input type="checkbox" ${botEnabled?'checked':''}>
                  <span class="slider"></span>
                </span>
              </span>
              ${a.fromBinance ? (() => {
                const isAdOnline = a.status === 'online' || a.status === 'active';
                // Bybit no tiene esta pausa real -- ver comentario largo en
                // el otro lugar donde se renderiza este mismo botón, más
                // arriba en este archivo. Solo Binance.
                return `
              <span style="display:flex;align-items:center;gap:4px;font-size:10px;font-weight:600;color:${isAdOnline ? '#60a5fa' : '#64748b'};letter-spacing:.3px;text-transform:uppercase;">
                <span>Anuncio</span>
                <span class="toggle-switch toggle-switch-ad" title="${isAdOnline ? 'Apagar anuncio en Binance' : 'Prender anuncio en Binance'}" onclick="event.stopPropagation();window.toggleAdOnline('binance','${escHtml(a.adId||'')}',!${isAdOnline},this)">
                  <input type="checkbox" ${isAdOnline?'checked':''}>
                  <span class="slider"></span>
                </span>
              </span>`;
              })() : ''}
              <button class="ad-icon-btn danger" type="button" onclick="window.botPanelDeleteAd(${a.id},${isLive ? "'" + a.adId + "'" : 'null'})" title="Eliminar anuncio">
                <svg viewBox="0 0 24 24"><path d="M3 6h18"/><path d="M19 6v14c0 1-1 2-2 2H7c-1 0-2-1-2-2V6"/><path d="M8 6V4c0-1 1-2 2-2h4c1 0 2 1 2 2v2"/><line x1="10" y1="11" x2="10" y2="17"/><line x1="14" y1="11" x2="14" y2="17"/></svg>
              </button>
            </div>
          </div>
          <div class="ad-body">
            <span>Precio <span class="val">${fmt(a.price, priceDecimalsFor(a.fiat))} ${escHtml(a.fiat)}</span></span>
            <span>Monto <span class="val">${fmt(a.amount)} ${escHtml(a.asset)}</span></span>
            <span>Limites <span class="val">${fmtInt(a.minAmount)} - ${fmtInt(a.maxAmount)} ${escHtml(a.fiat)}</span></span>
            <span>Metodos <span class="val">${a.paymentMethods && a.paymentMethods.length ? a.paymentMethods.join(', ') : '-'}</span></span>
            <span>Pago max <span class="val">${a.payTime} min</span></span>
            <span>Tipo <span class="val">${a.priceType === 'fixed' ? 'Fijo' : 'Flotante'}</span></span>
          </div>
          <div class="ad-footer">
            <span class="ad-status ${a.status === 'active' ? 'online' : a.status}" title="Estado crudo: ${a.status}">${a.status === 'online' || a.status === 'active' ? 'Activo' : a.status === 'private' ? 'Privado' : 'Desconectado'}</span>
            <span style="font-size:11px;color:#64748b;">${new Date(a.createdAt).toLocaleDateString('es-CL')} ${isLive ? '· Sincronizado' : ''}</span>
          </div>
          
        </div>`;
      }).join("");
    }catch(e){}
  }

  window.botPanelNewAd = function(){
    botPanelAdEditingId = null;
    var initialTradeType = window.botAdsSideFilter === "BUY" ? "BUY" : "SELL";
    var modal = document.getElementById("botPanelModal");
    if(modal && modal.style.display !== "block"){
      window.botOpenPanel();
      setTimeout(function(){ window.botSwitchPanelTab('ads'); }, 50);
      setTimeout(function(){ renderAdForm(null, initialTradeType); }, 100);
    }else{
      renderAdForm(null, initialTradeType);
    }
  };

  window.botPanelEditAd = async function(id){
    botPanelAdEditingId = id;
    botPanelSimpleEditMode = true;
    var sub = document.querySelector(".bot-panel-sub");
    if(sub) sub.style.display = "none";
    document.querySelectorAll(".bot-panel-tab-content").forEach(function(c){
      c.style.display = c.id === "botPanelAds" ? "" : "none";
    });
    var adsList = document.getElementById("botPanelAdsList");
    if(adsList) adsList.style.display = "none";
    try{
      var labelParam = (typeof botActiveLabel !== 'undefined' && botActiveLabel) ? '&label=' + encodeURIComponent(botActiveLabel) : '';
      const r = await fetch("/api/p2p/bot/ads?exchange=" + botSelectedExchange + labelParam, { credentials:"include" });
      const d = await r.json();
      const ad = d?.ads?.find(a => a.id === id);
      if(ad) renderAdForm(ad);
      else renderAdForm();
    }catch(e){ renderAdForm(); }
  };

  window.botSimpleEditAd = async function(id){
    botPanelAdEditingId = id;
    var modal = document.getElementById("botPanelModal");
    if(!modal) return;
    modal.style.display = "block";
    botPanelSimpleEditMode = true;
    var sub = document.querySelector(".bot-panel-sub");
    if(sub) sub.style.display = "none";
    document.querySelectorAll(".bot-panel-tab-content").forEach(function(c){
      c.style.display = c.id === "botPanelAds" ? "" : "none";
    });
    var adsContent = document.getElementById("botPanelAdsList");
    if(adsContent) adsContent.style.display = "none";
    var modalHead = document.querySelector("#botPanelModal .modal-head");
    if(modalHead) modalHead.style.display = "none";
    try{
      var labelParam = (typeof botActiveLabel !== 'undefined' && botActiveLabel) ? '&label=' + encodeURIComponent(botActiveLabel) : '';
      const r = await fetch("/api/p2p/bot/ads?exchange=" + botSelectedExchange + labelParam, { credentials:"include" });
      const d = await r.json();
      const ad = d?.ads?.find(a => a.id === id);
      if(ad) renderAdForm(ad);
      else renderAdForm();
    }catch(e){ renderAdForm(); }
  };

  window.botPanelCancelAdForm = function(){
    var sub = document.querySelector(".bot-panel-sub");
    if(sub) sub.style.display = "";
    var modalHead = document.querySelector("#botPanelModal .modal-head");
    if(modalHead) modalHead.style.display = "";
    document.getElementById("botPanelExchangeLabel").textContent = botSelectedExchange.charAt(0).toUpperCase() + botSelectedExchange.slice(1);
    var adsList = document.getElementById("botPanelAdsList");
    if(adsList){ adsList.style.display = ""; loadPanelAds(); }
    window.botSwitchPanelTab('ads');
    document.getElementById("botPanelAdForm").style.display = "none";
    botPanelAdEditingId = null;
    botPanelSimpleEditMode = false;
  };

  function fmt(n, decimals){
    if(n === "" || n === null || n === undefined) return "";
    n = Number(n);
    if(isNaN(n)) return "";
    // decimals opcional (default 2, igual que siempre) -- dic 2026: VES
    // opera con 3 decimales reales en Binance (priceScale:3, confirmado en
    // vivo), así que el precio de un anuncio VES se muestra con 3 para que
    // el panel no esconda el 3er decimal que el bot sí está mandando.
    var d = decimals != null ? decimals : 2;
    return n.toLocaleString("es-CL", { minimumFractionDigits: d, maximumFractionDigits: d });
  }
  function priceDecimalsFor(fiat){ return String(fiat||"CLP").toUpperCase() === "VES" ? 3 : 2; }
  // Expuesta globalmente (dic 2026) -- otros archivos del panel (Dashboard
  // P2P, Capacity) también necesitan saber cuántos decimales usar según la
  // moneda real de cada venta/anuncio, no solo el motor del bot acá.
  window.priceDecimalsFor = priceDecimalsFor;

  function fmtInt(n){
    if(n === "" || n === null || n === undefined) return "";
    n = Number(n);
    if(isNaN(n)) return "";
    return n.toLocaleString("es-CL", { minimumFractionDigits: 0, maximumFractionDigits: 0 });
  }

  function fmtFlex(n){
    if(n === "" || n === null || n === undefined) return "";
    n = Number(n);
    if(isNaN(n)) return "";
    return n.toLocaleString("es-CL", { minimumFractionDigits: 0, maximumFractionDigits: 2 });
  }

   function fmtPayName(name){
    if(!name) return "";
    // Bybit devuelve cada método de pago como objeto {id, name} (ver
    // app/api/p2p/bot/ads/route.ts) en vez de un string plano como Binance
    // -- sin este desenvolvido, String(name) daba literalmente
    // "[object Object]" en las etiquetas del anuncio de Bybit (sep 2026,
    // confirmado en vivo).
    if(typeof name === "object") name = name.name || name.id || "";
    if(!name) return "";
    var s = String(name)
      .replace(/_/g, " ")
      .replace(/([a-záéíóú])([A-ZÁÉÍÓÚ])/g, "$1 $2")
      .replace(/([A-ZÁÉÍÓÚ])([A-ZÁÉÍÓÚ][a-záéíóú])/g, "$1 $2")
      .replace(/\s+/g, " ")
      .trim()
      .toLowerCase();
    // Split before common Spanish embedded particles (bancode → banco de)
    s = s.replace(/^(banco)(de|del|la|los|las)/i, "$1 $2");
    // Remove trailing "chile" unless word before is "de" (keep "Banco de Chile", strip "Santander Chile")
    var words = s.split(/\s+/);
    if(words.length > 1 && words[words.length-1] === 'chile' && words[words.length-2] !== 'de') {
      words.pop();
      s = words.join(' ');
    }
    // Title case
    return s.replace(/\b\w/g, function(c){ return c.toUpperCase(); });
  }

  function parseFmt(v){
    if(!v) return 0;
    return parseFloat(String(v).replace(/\./g, "").replace(",", ".")) || 0;
  }

  function updateAdEquivalents(){
    const price = parseFmt(document.getElementById("p2pAdPrice")?.value);
    const amount = parseFmt(document.getElementById("p2pAdAmount")?.value);
    const min = parseFmt(document.getElementById("p2pAdMinAmount")?.value);
    const max = parseFmt(document.getElementById("p2pAdMaxAmount")?.value);
    const fiat = document.getElementById("p2pAdFiat")?.value || "CLP";

    const amtEq = document.getElementById("p2pAdAmountEq");
    if(amtEq && price && amount){
      amtEq.textContent = "≈ " + fmtInt(price * amount) + " " + fiat;
      amtEq.style.display = "";
    }else if(amtEq) amtEq.style.display = "none";

    const minEq = document.getElementById("p2pAdMinEq");
    if(minEq && price && min){
      minEq.textContent = "≈ " + fmt(min / price) + " USDT";
      minEq.style.display = "";
    }else if(minEq) minEq.style.display = "none";

    const maxEq = document.getElementById("p2pAdMaxEq");
    if(maxEq && price && max){
      maxEq.textContent = "≈ " + fmt(max / price) + " USDT";
      maxEq.style.display = "";
    }else if(maxEq) maxEq.style.display = "none";
  }

  function formatLiveInt(el){
    if(!el) return;
    const start = el.selectionStart;
    const oldLen = el.value.length;
    const digits = el.value.replace(/\D/g, "");
    if(!digits || digits === "0"){
      el.value = "";
      return;
    }
    el.value = parseInt(digits, 10).toLocaleString("es-CL");
    const diff = el.value.length - oldLen;
    try{ el.setSelectionRange(Math.min(start + diff, el.value.length), Math.min(start + diff, el.value.length)); }catch(e){}
  }

  function formatLiveDecimal(el){
    if(!el) return;
    const start = el.selectionStart;
    const oldLen = el.value.length;
    let raw = el.value.replace(/\./g, "");
    const parts = raw.split(",");
    let intPart = (parts[0] || "").replace(/\D/g, "");
    let decPart = parts.length > 1 ? parts.slice(1).join("").replace(/\D/g, "") : "";
    if(!intPart && !decPart){ el.value = ""; return; }
    const num = parseFloat((intPart || "0") + "." + decPart);
    if(!isNaN(num)){
      const opts = decPart ? { minimumFractionDigits: Math.min(decPart.length, 8), maximumFractionDigits: Math.min(decPart.length, 8) } : { minimumFractionDigits: 0, maximumFractionDigits: 0 };
      el.value = num.toLocaleString("es-CL", opts);
    }
    const diff = el.value.length - oldLen;
    try{ el.setSelectionRange(Math.min(start + diff, el.value.length), Math.min(start + diff, el.value.length)); }catch(e){}
  }

  window.botToggleRadio = function(btn){
    var parent = btn.parentNode;
    parent.querySelectorAll('.af-toggle-btn').forEach(function(b){ b.className = 'af-toggle-btn'; });
    btn.classList.add(btn.dataset.activeClass || 'active-buy');
    var radio = btn.querySelector('input[type="radio"]');
    if(radio) radio.checked = true;
  };

  // Expose to window for inline event handlers
  window.fmt = fmt;
  window.fmtInt = fmtInt;
  window.parseFmt = parseFmt;
  window.updateAdEquivalents = updateAdEquivalents;
  window.formatLiveInt = formatLiveInt;
  window.formatLiveDecimal = formatLiveDecimal;

  function renderAdForm(editAd, initialTradeType){
    const container = document.getElementById("botPanelAdForm");
    if(!container) return;
    const isEdit = !!editAd;
    // initialTradeType: comodidad para que "+ Nuevo anuncio" arranque en
    // Comprar/Vender según la pestaña activa en la sección "Anuncios" (ver
    // window.botAdsSideFilter) -- no afecta la edición de un anuncio
    // existente, que siempre respeta su propio tradeType.
    const tradeType = editAd ? editAd.tradeType : (initialTradeType || "SELL");
    const asset = editAd ? editAd.asset : "USDT";
    const fiat = editAd ? editAd.fiat : (window.botActivePair || "CLP");
    const priceType = editAd ? editAd.priceType : "fixed";
    const price = editAd ? fmt(editAd.price, priceDecimalsFor(fiat)) : "";
    const amount = editAd ? fmt(editAd.amount) : "";
    const minAmount = editAd ? fmtInt(editAd.minAmount) : "";
    const maxAmount = editAd ? fmtInt(editAd.maxAmount) : "";
    const paymentMethods = editAd && editAd.paymentMethods ? editAd.paymentMethods : [];
    const payTime = editAd ? editAd.payTime : 15;
    const status = editAd ? editAd.status : "online";

    container.style.display = "block";
    var buyActive = tradeType === 'BUY' ? 'active-buy' : '';
    var sellActive = tradeType === 'SELL' ? 'active-sell' : '';
    var fixedActive = priceType === 'fixed' ? 'active-buy' : '';
    var floatActive = priceType === 'float' ? 'active-buy' : '';
    var pmChipsHtml = ['Banco Estado','Santander','BCI','Banco Chile','Itau','Mercado Pago','Mach','Tenpo','ScotiaBank','Banco Falabella'].map(function(pm){
      return '<span class="af-pm-chip ' + (paymentMethods.includes(pm) ? 'selected' : '') + '" data-pm="' + escHtml(pm) + '">' + escHtml(pm) + '</span>';
    }).join('');
    container.innerHTML = `
      <div class="bot-panel-form af-pro">
        <div class="af-header">
          <h3>
            ${isEdit ? 'Editar Anuncio' : 'Nuevo Anuncio'}
            <span class="af-badge">${escHtml(asset)}/${escHtml(fiat)}</span>
          </h3>
          <button class="af-close" type="button" onclick="window.botPanelCancelAdForm()">&times;</button>
        </div>

        <div class="af-grid">

          <div class="af-field">
            <label>Tipo</label>
            <div class="af-toggle" id="afToggleTradeType">
              <button class="af-toggle-btn ${buyActive}" data-active-class="active-buy" onclick="window.botToggleRadio(this)">
                <input type="radio" name="p2pAdTradeType" value="BUY" ${tradeType === 'BUY' ? 'checked' : ''}> Comprar
              </button>
              <button class="af-toggle-btn ${sellActive}" data-active-class="active-sell" onclick="window.botToggleRadio(this)">
                <input type="radio" name="p2pAdTradeType" value="SELL" ${tradeType === 'SELL' ? 'checked' : ''}> Vender
              </button>
            </div>
          </div>

          <div class="af-field">
            <label>Estado</label>
            <div class="af-input-wrap">
              <select id="p2pAdStatus" style="padding:8px 10px;border-radius:8px;border:1px solid rgba(148,163,184,.12);background:rgba(28,29,36,.5);color:#f8fafc;font-size:13px;font-family:inherit;width:100%;">
                <option value="online" ${status === 'online' ? 'selected' : ''}>Online (Publico)</option>
                <option value="private" ${status === 'private' ? 'selected' : ''}>Privado</option>
                <option value="offline" ${status === 'offline' ? 'selected' : ''}>Desconectado</option>
              </select>
            </div>
          </div>

          <div class="af-field">
            <label>Moneda</label>
            <input id="p2pAdAsset" type="text" value="${escHtml(asset)}" placeholder="USDT">
          </div>

          <div class="af-field">
            <label>Fiat</label>
            <select id="p2pAdFiat" ${isEdit ? 'disabled title="La moneda de un anuncio ya creado no se puede cambiar acá -- hay que borrarlo y crear uno nuevo en la moneda correcta."' : ''}>
              <option value="CLP" ${fiat === 'CLP' ? 'selected' : ''}>CLP</option>
              <option value="VES" ${fiat === 'VES' ? 'selected' : ''}>VES</option>
            </select>
          </div>

          <div class="af-field">
            <label>Tipo Precio</label>
            <div class="af-toggle" id="afTogglePriceType">
              <button class="af-toggle-btn ${fixedActive}" data-active-class="active-buy" onclick="window.botToggleRadio(this)">
                <input type="radio" name="p2pAdPriceType" value="fixed" ${priceType === 'fixed' ? 'checked' : ''}> Fijo
              </button>
              <button class="af-toggle-btn ${floatActive}" data-active-class="active-buy" onclick="window.botToggleRadio(this)">
                <input type="radio" name="p2pAdPriceType" value="float" ${priceType === 'float' ? 'checked' : ''}> Flotante
              </button>
            </div>
          </div>

          <div class="af-field">
            <label>Precio (${escHtml(fiat)})</label>
            <div class="af-input-wrap">
              <input id="p2pAdPrice" type="text" inputmode="decimal" value="${price}" placeholder="0.00">
              <span class="af-suffix">CLP</span>
            </div>
          </div>

          <div class="af-field">
            <label>Cantidad (${escHtml(asset)})</label>
            <div class="af-input-wrap">
              <input id="p2pAdAmount" type="text" inputmode="decimal" value="${amount}" placeholder="0.00">
              <button class="af-max-btn" type="button" onclick="window.botPanelCheckBalance()" title="Usar saldo disponible">MAX</button>
            </div>
            <span class="af-hint" id="p2pAdAmountEq"></span>
          </div>

          <div class="af-full af-field">
            <label>L\u00EDmites por operaci\u00F3n (${escHtml(fiat)})</label>
            <div class="af-limits">
              <div class="af-limit">
                <input id="p2pAdMinAmount" type="text" inputmode="numeric" value="${minAmount}" placeholder="M\u00EDnimo">
                <span class="af-hint" id="p2pAdMinEq"></span>
              </div>
              <div class="af-limit">
                <input id="p2pAdMaxAmount" type="text" inputmode="numeric" value="${maxAmount}" placeholder="M\u00E1ximo">
                <span class="af-hint" id="p2pAdMaxEq"></span>
              </div>
            </div>
          </div>

          <div class="af-field">
            <label>Duraci\u00F3n de pago</label>
            <div class="af-input-wrap">
              <select id="p2pAdPayTime" style="padding:8px 10px;border-radius:8px;border:1px solid rgba(148,163,184,.12);background:rgba(28,29,36,.5);color:#f8fafc;font-size:13px;font-family:inherit;width:100%;">
                <option value="15" ${payTime == 15 ? 'selected' : ''}>15 minutos</option>
                <option value="30" ${payTime == 30 ? 'selected' : ''}>30 minutos</option>
                <option value="45" ${payTime == 45 ? 'selected' : ''}>45 minutos</option>
                <option value="60" ${payTime == 60 ? 'selected' : ''}>60 minutos</option>
              </select>
            </div>
          </div>

        </div>

        <div class="af-full" style="margin-top:6px;">
          <label style="font-size:10px;font-weight:600;color:#94a3b8;letter-spacing:.3px;text-transform:uppercase;display:block;margin-bottom:6px;">M\u00E9todos de pago</label>
          <div class="af-pm-wrap" id="p2pAdPaymentMethods">
            ${pmChipsHtml}
          </div>
          <div class="af-pm-input" style="margin-top:6px;">
            <input id="p2pAdCustomPm" type="text" placeholder="Agregar metodo...">
            <button class="af-pm-add" type="button" onclick="window.botPanelAddPaymentMethod()">+ Agregar</button>
          </div>
        </div>

        <div class="af-actions">
          <button class="af-btn-cancel" type="button" onclick="window.botPanelCancelAdForm()">Cancelar</button>
          <button class="af-btn-save" type="button" onclick="window.botPanelSaveAd()">Guardar</button>
        </div>
      </div>
    `;

    // Live formatting + equivalents
    const decFields = ["p2pAdPrice","p2pAdAmount"];
    decFields.forEach(id => {
      const el = document.getElementById(id);
      if(!el) return;
      el.addEventListener("input", function(){
        window.formatLiveDecimal(this);
        window.updateAdEquivalents();
      });
    });

    const intFields = ["p2pAdMinAmount","p2pAdMaxAmount"];
    intFields.forEach(id => {
      const el = document.getElementById(id);
      if(!el) return;
      el.addEventListener("input", function(){
        window.formatLiveInt(this);
        window.updateAdEquivalents();
      });
    });

    document.querySelectorAll("#p2pAdPaymentMethods .af-pm-chip").forEach(el => {
      el.onclick = function(){ this.classList.toggle("selected"); };
    });

    setTimeout(window.updateAdEquivalents, 80);
  }

  window.botPanelSaveAd = async function(){
    const tradeType = document.querySelector('input[name="p2pAdTradeType"]:checked')?.value || "SELL";
    const asset = document.getElementById("p2pAdAsset")?.value.trim() || "USDT";
    const fiat = document.getElementById("p2pAdFiat")?.value.trim() || "CLP";
    const priceType = document.querySelector('input[name="p2pAdPriceType"]:checked')?.value || "fixed";
    const price = parseFmt(document.getElementById("p2pAdPrice")?.value);
    const amount = parseFmt(document.getElementById("p2pAdAmount")?.value);
    const minAmount = parseFmt(document.getElementById("p2pAdMinAmount")?.value);
    const maxAmount = parseFmt(document.getElementById("p2pAdMaxAmount")?.value);
    const payTime = parseInt(document.getElementById("p2pAdPayTime")?.value) || 15;
    const status = document.getElementById("p2pAdStatus")?.value || "online";

    const paymentMethods = [];
    document.querySelectorAll("#p2pAdPaymentMethods .af-pm-chip.selected").forEach(el => {
      paymentMethods.push(el.dataset.pm);
    });
    const customPm = document.getElementById("p2pAdCustomPm")?.value?.trim();
    if(customPm) paymentMethods.push(customPm);

    if(!price || !amount){
      onzeAlert("Completa precio y cantidad");
      return;
    }

    const body = {
      id: botPanelAdEditingId || undefined,
      exchange: botSelectedExchange,
      label: botActiveLabel || "ONZE",
      tradeType,
      asset,
      fiat,
      priceType,
      price,
      amount,
      minAmount,
      maxAmount,
      paymentMethods,
      payTime,
      status,
      isActive: true,
    };

    try{
      const r = await fetch("/api/p2p/bot/ads", {
        method:"POST", credentials:"include",
        headers:{"Content-Type":"application/json"},
        body: JSON.stringify(body)
      });
      const d = await r.json();
      if(d?.ok){
        botPanelAdEditingId = null;
        document.getElementById("botPanelAdForm").style.display = "none";
        if(botPanelSimpleEditMode){
          var sub = document.querySelector(".bot-panel-sub");
          if(sub) sub.style.display = "";
          var modalHead = document.querySelector("#botPanelModal .modal-head");
          if(modalHead) modalHead.style.display = "";
          document.getElementById("botPanelExchangeLabel").textContent = botSelectedExchange.charAt(0).toUpperCase() + botSelectedExchange.slice(1);
          var adsList = document.getElementById("botPanelAdsList");
          if(adsList) adsList.style.display = "";
          window.botSwitchPanelTab('ads');
          botPanelSimpleEditMode = false;
          loadPanelAds();
        }else{
          loadPanelAds();
        }
        window.botLoadAds();
      }else{
        onzeAlert("Error: " + (d?.error || "Desconocido"));
      }
    }catch(e){
      onzeAlert("Error al guardar anuncio");
    }
  };

  window.botPanelDeleteAd = async function(id, adId){
    if(!(await onzeConfirm("Eliminar este anuncio?"))) return;
    try{
      let url = "/api/p2p/bot/ads?id=" + id;
      if(adId) url += "&adId=" + encodeURIComponent(adId) + "&exchange=" + botSelectedExchange;
      await fetch(url, { method:"DELETE", credentials:"include" });
      loadPanelAds();
      window.botLoadAds();
    }catch(e){}
  };

  window.botPanelToggleAd = async function(id, isActive){
    try{
      await fetch("/api/p2p/bot/ads", {
        method:"POST", credentials:"include",
        headers:{"Content-Type":"application/json"},
        body: JSON.stringify({ id, exchange: botSelectedExchange, isActive, label: botActiveLabel || "ONZE" })
      });
      loadPanelAds();
    }catch(e){}
  };

  window.toggleBotManaged = async function(id){
    try{
      const r = await fetch("/api/p2p/bot/ads?exchange=" + botSelectedExchange + "&label=" + encodeURIComponent(botActiveLabel || "ONZE"), { credentials:"include" });
      const d = await r.json();
      const ad = d?.ads?.find(a => a.id === id);
      if(!ad) return;
      await fetch("/api/p2p/bot/ads", {
        method:"POST", credentials:"include",
        headers:{"Content-Type":"application/json"},
        body: JSON.stringify({ id, exchange: botSelectedExchange, botManaged: !ad.botManaged, label: botActiveLabel || "ONZE" })
      });
      loadPanelAds();
    }catch(e){}
  };

  /* Per-ad bot config */
  window.toggleBotAdEnabled = async function(id, enabled, adId){
    try{
      const body = { id, exchange: botSelectedExchange, botEnabled: enabled, botManaged: enabled, label: botActiveLabel || "ONZE" };
      if (adId) body.adId = adId;
      const r = await fetch("/api/p2p/bot/ads", {
        method:"POST", credentials:"include",
        headers:{"Content-Type":"application/json"},
        body: JSON.stringify(body)
      });
      if(!r.ok) console.warn("[P2P Bot] toggleBotAdEnabled error: HTTP", r.status, r.statusText);
      loadPanelAds();
    }catch(e){ console.warn("[P2P Bot] toggleBotAdEnabled error:", e); }
  };

  // Botón independiente "prender/apagar anuncio" (pedido explícito del
  // usuario, sep 2026 -- extendido a Bybit sep 2026): distinto del switch
  // "Bot" de arriba -- este NO toca la gestión del bot para nada, solo
  // prende/apaga el anuncio en el exchange (igual que el switch on/off de
  // la propia app). El precio sigue actualizándose igual mientras el
  // anuncio esté apagado, tal como pasa hoy cuando se apaga manualmente
  // desde la app.
  window.toggleAdOnline = async function(exchange, adId, online, switchEl){
    if(switchEl){ switchEl.style.opacity = '0.5'; switchEl.style.pointerEvents = 'none'; }
    try{
      const r = await fetch("/api/p2p/bot/ads", {
        method:"PUT", credentials:"include",
        headers:{"Content-Type":"application/json"},
        body: JSON.stringify({ exchange, adId, adOnline: online, label: botActiveLabel || "ONZE" })
      });
      const d = await r.json().catch(() => null);
      // dic 2026, bug real confirmado en vivo: cuando Binance rechaza el
      // cambio (ej. límite de velocidad de cuenta, anuncio sin saldo para
      // salir online) esto solo quedaba en console.warn -- el usuario veía
      // el botón sin hacer nada, parecía "de adorno", sin ninguna pista de
      // qué pasó de verdad. Ahora se lo decimos directo.
      if(!r.ok || !d?.ok){
        console.warn("[P2P Bot] toggleAdOnline error:", d?.error || r.status);
        if(typeof showToast === 'function') showToast('No se pudo cambiar el anuncio: ' + (d?.error || ('error ' + r.status)));
      }
    }catch(e){
      console.warn("[P2P Bot] toggleAdOnline error:", e);
      if(typeof showToast === 'function') showToast('No se pudo cambiar el anuncio: ' + (e?.message || e));
    }
    // Este switch aparece en dos pantallas distintas (la principal con la
    // configuración, y la lista dentro del modal de anuncios) -- refresca
    // las dos, la que no aplique simplemente no hace nada (container null).
    if(typeof window.botLoadAds === 'function') window.botLoadAds();
    if(typeof loadPanelAds === 'function') loadPanelAds();
  };

  // Nombre propio por anuncio (pedido explícito del usuario, sep 2026):
  // puramente cosmético para distinguir anuncios del mismo exchange/cuenta
  // de un vistazo -- no se manda a Binance/Bybit, solo vive en Neon.
  window.renameBotAd = async function(id, adId, exchange, currentNickname){
    const next = prompt("Nombre para este anuncio (ej. \"Todos los bancos\", \"Banco Estado\"):", currentNickname || "");
    if(next === null) return; // canceló
    const body = { exchange: exchange || botSelectedExchange, nickname: next.trim(), label: botActiveLabel || "ONZE" };
    if (typeof id === "number" || (typeof id === "string" && /^\d+$/.test(id))) body.id = id;
    if (adId) body.adId = adId;
    try{
      const r = await fetch("/api/p2p/bot/ads", {
        method:"POST", credentials:"include",
        headers:{"Content-Type":"application/json"},
        body: JSON.stringify(body)
      });
      if(!r.ok) console.warn("[P2P Bot] renameBotAd error: HTTP", r.status, r.statusText);
    }catch(e){ console.warn("[P2P Bot] renameBotAd error:", e); }
    if(typeof window.botLoadAds === 'function') window.botLoadAds();
    if(typeof loadPanelAds === 'function') loadPanelAds();
  };

  window.saveBotAdConfig = async function(id, field, value, adId){
    const body = { id, exchange: botSelectedExchange, label: botActiveLabel || "ONZE" };
    if (adId) body.adId = adId;
    if(field === 'botCompetePayTypes'){
      body[field] = value === 'match' ? ['__match_ad__'] : ['all'];
    } else {
      body[field] = value === '' ? null : (field === 'botStrategy' || field === 'botPriceSource' || field === 'botRelevoRole' ? value : Number(value));
    }
    try{
      const r = await fetch("/api/p2p/bot/ads", {
        method:"POST", credentials:"include",
        headers:{"Content-Type":"application/json"},
        body: JSON.stringify(body)
      });
      if(!r.ok) console.warn("[P2P Bot] saveBotAdConfig error: HTTP", r.status, r.statusText);
    }catch(e){ console.warn("[P2P Bot] saveBotAdConfig error:", e); }
  };
  /* end per-ad bot config */

  window.botPanelAddPaymentMethod = function(){
    const input = document.getElementById("p2pAdCustomPm");
    if(!input || !input.value.trim()) return;
    const val = input.value.trim();
    const container = document.getElementById("p2pAdPaymentMethods");
    if(!container) return;
    const chip = document.createElement("span");
    chip.className = "af-pm-chip selected";
    chip.dataset.pm = val;
    chip.textContent = val;
    chip.onclick = function(){ this.classList.toggle('selected'); };
    container.appendChild(chip);
    input.value = "";
  };

  window.botPanelCheckBalance = async function(){
    try{
      const r = await fetch("/api/p2p/bot/balance?exchange=" + botSelectedExchange + "&label=" + encodeURIComponent(botActiveLabel || "ONZE"), { credentials:"include" });
      const d = await r.json();
      if(d?.ok && d?.available !== undefined && d?.available > 0){
        document.getElementById("p2pAdAmount").value = fmt(d.available);
        updateAdEquivalents();
      }else{
        onzeAlert("No se pudo leer el saldo. " + (d?.error || d?.message || "API del exchange no disponible"));
      }
    }catch(e){
      onzeAlert("Error al consultar saldo");
    }
  };

  /* ————— Cuentas Bancarias (Accounts) ————— */

  async function loadPanelAccounts(){
    const container = document.getElementById("botPanelAccountsList");
    if(!container) return;
    try{
      const r = await fetch("/api/p2p/bot/accounts", { credentials:"include" });
      const d = await r.json();
      if(!d?.ok || !d?.accounts){
        container.innerHTML = '<div style="color:#64748b;font-size:12px;grid-column:1/-1;text-align:center;padding:12px;">Error al cargar</div>';
        return;
      }
      // Bug real confirmado en vivo (dic 2026): Bybit es una sola cuenta real
      // (sin ONZE/ZINPLE separados como Binance -- ver botSelectedExchange
      // === "binance" en los otros lugares que muestran el tag de cuenta,
      // ej. cerca de la línea 6064/7083), pero esta pestaña igual guardaba
      // las cuentas bancarias con el label ONZE/ZINPLE que estuviera activo
      // en el switcher global al momento de agregarlas -- 3 cuentas de Bybit
      // quedaron guardadas como "ONZE" mientras el motor/chat de Bybit
      // siempre opera como "ZINPLE" (ver cycle-stats.ts), así que el chat
      // automático nunca las encontraba y le preguntaba al comprador "¿a qué
      // cuenta deseas transferir?" sin poder listar ninguna opción. Para
      // Bybit se fuerza "ZINPLE" siempre, sin importar qué botón ONZE/ZINPLE
      // esté marcado en ese momento.
      // Separación CLP/VES (dic 2026, pedido explícito del usuario): antes
      // esta lista solo filtraba por exchange+label, así que una cuenta
      // venezolana (Mercantil, Banesco, etc.) se iba a mezclar en la misma
      // lista que las cuentas chilenas de la misma cuenta ONZE/ZINPLE. Ahora
      // respeta el mismo interruptor CLP/VES (window.botActivePair) que ya
      // usan Anuncios y Ciclo de Ventas.
      const acctFiat = window.botActivePair || "CLP";
      // Bug real confirmado en vivo (dic 2026, mismo patrón que Bybit más
      // arriba): VES SIEMPRE opera bajo label "ONZE" (ver ves-kyc-chat.ts,
      // que directamente ignora cualquier label que no sea "ONZE") -- no es
      // una elección real como sí lo es CLP entre ONZE/ZINPLE. La única
      // cuenta VES guardada (Mercantil) había quedado como "ZINPLE" por
      // error (se agregó con ese botón activo) y el chat automático de VES
      // nunca la encontraba. Se fuerza "ONZE" para VES, igual que se fuerza
      // "ZINPLE" para Bybit.
      const acctLabel = botSelectedExchange === "bybit" ? "ZINPLE" : (acctFiat === "VES" ? "ONZE" : (botActiveLabel || "ONZE"));
      const hintEl = document.getElementById("botPanelAccountsLabelHint");
      if(hintEl) hintEl.textContent = acctLabel;
      const fiatHintEl = document.getElementById("botPanelAccountsFiatHint");
      if(fiatHintEl) fiatHintEl.textContent = acctFiat === "VES" ? "de Venezuela (VES)" : "bancarias (CLP)";
      const rutLabelEl = document.getElementById("botPanelAcctRutLabel");
      if(rutLabelEl) rutLabelEl.textContent = acctFiat === "VES" ? "Cédula/RIF" : "RUT";
      const rutInputEl = document.getElementById("botPanelAcctRut");
      if(rutInputEl) rutInputEl.placeholder = acctFiat === "VES" ? "V-12.345.678" : "12.345.678-9";
      const filtered = d.accounts.filter(a => a.exchange === botSelectedExchange && a.label === acctLabel && a.isActive && (a.fiat || "CLP") === acctFiat);
      if(!filtered.length){
        container.innerHTML = '<div style="color:#64748b;font-size:12px;grid-column:1/-1;text-align:center;padding:12px;">Sin cuentas ' + acctFiat + ' guardadas para ' + botSelectedExchange + ' (' + escHtml(acctLabel) + ')</div>';
        return;
      }
      container.innerHTML = filtered.map(a => {
        let infoStr = "";
        let bankTitle = "";
        try{
          const info = typeof a.accountInfo === "string" ? JSON.parse(a.accountInfo) : (a.accountInfo || {});
          bankTitle = [info.bank, info.holder].filter(Boolean).join(" - ");
          const parts = [];
          if(info.bank) parts.push("Banco: " + info.bank);
          if(info.holder) parts.push("Titular: " + info.holder);
          if(info.rut) parts.push((acctFiat === "VES" ? "Cédula/RIF: " : "RUT: ") + info.rut);
          if(info.accountType) parts.push("Tipo: " + info.accountType);
          if(info.accountNumber) parts.push("Nro: " + info.accountNumber);
          if(info.email) parts.push("Email: " + info.email);
          infoStr = parts.join("<br>");
        }catch(e){}
        const isUnavailable = !!a.unavailable;
        return `
        <div class="bot-account-card"${isUnavailable ? ' style="border-color:rgba(220,38,38,0.5);background:rgba(220,38,38,0.06);"' : ''}>
          <div class="acct-label">${escHtml(bankTitle || a.label)}${isUnavailable ? ' <span style="color:#dc2626;font-weight:800;font-size:11px;">🚨 NO DISPONIBLE</span>' : ''}</div>
          <div class="acct-detail">${infoStr || escHtml(a.accountType || '')}</div>
          <div class="acct-actions">
            <button class="acct-icon-btn" type="button" title="Editar" onclick="window.botPanelEditAccount(${a.id})">✏️</button>
            <button class="acct-icon-btn ${isUnavailable ? 'is-ok' : 'is-warn'}" type="button" title="${isUnavailable ? 'Marcar disponible' : 'Marcar no disponible'}" onclick="window.botPanelToggleAccountUnavailable(${a.id}, ${!isUnavailable})">${isUnavailable ? '✅' : '🚫'}</button>
            <button class="acct-icon-btn is-danger" type="button" title="Eliminar" onclick="window.botPanelDeleteAccount(${a.id})">🗑️</button>
          </div>
        </div>
      `}).join("");
    }catch(e){}
  }

  let botPanelAccountEditingId = null;

  window.botPanelSaveAccount = async function(){
    const bank = document.getElementById("botPanelAcctBank").value.trim();
    const holder = document.getElementById("botPanelAcctHolder").value.trim();
    const rut = document.getElementById("botPanelAcctRut").value.trim();
    const accountType = document.getElementById("botPanelAcctType").value.trim() || "otro";
    const accountNumber = document.getElementById("botPanelAcctNumber").value.trim();
    const email = document.getElementById("botPanelAcctEmail").value.trim();
    if(!bank || !holder || !accountNumber){
      onzeAlert("Completa banco, titular y numero de cuenta");
      return;
    }

    // fiat: se guarda la moneda activa (CLP/VES) al crear -- igual que
    // P2PCapacity.fiat, no cambia después de creada (dic 2026, separación
    // de cuentas CLP/VES pedida por el usuario). Al editar una cuenta
    // existente, el id ya manda y el endpoint no toca este campo.
    const fiat = window.botActivePair || "CLP";
    // label = ONZE/ZINPLE (misma cuenta activa que el resto del panel), no el
    // nombre del banco — así el chatbot solo ofrece las cuentas de la cuenta
    // que realmente está corriendo esa orden. Bybit es cuenta única y
    // siempre corre como "ZINPLE", y VES siempre corre como "ONZE" (ver
    // mismo comentario en loadPanelAccounts más arriba) -- se fuerza acá
    // también para que una cuenta nueva nunca se guarde bajo el label
    // equivocado.
    const label = botSelectedExchange === "bybit" ? "ZINPLE" : (fiat === "VES" ? "ONZE" : (botActiveLabel || "ONZE"));
    const accountInfo = { bank, holder, rut, accountType, accountNumber, email };

    const body = {
      id: botPanelAccountEditingId || undefined,
      exchange: botSelectedExchange,
      label,
      accountType,
      accountInfo,
      fiat,
    };

    await fetch("/api/p2p/bot/accounts", {
      method:"POST", credentials:"include",
      headers:{"Content-Type":"application/json"},
      body: JSON.stringify(body)
    });

    document.getElementById("botPanelAcctBank").value = "";
    document.getElementById("botPanelAcctHolder").value = "";
    document.getElementById("botPanelAcctRut").value = "";
    document.getElementById("botPanelAcctType").value = "";
    document.getElementById("botPanelAcctNumber").value = "";
    document.getElementById("botPanelAcctEmail").value = "";
    botPanelAccountEditingId = null;
    loadPanelAccounts();
  };

  window.botPanelEditAccount = async function(id){
    botPanelAccountEditingId = id;
    try{
      const r = await fetch("/api/p2p/bot/accounts?exchange=" + botSelectedExchange, { credentials:"include" });
      const d = await r.json();
      const acct = d?.accounts?.find(a => a.id === id);
      if(acct){
        document.getElementById("botPanelAcctBank").value = "";
        document.getElementById("botPanelAcctHolder").value = "";
        document.getElementById("botPanelAcctRut").value = "";
        document.getElementById("botPanelAcctType").value = acct.accountType || "";
        document.getElementById("botPanelAcctNumber").value = "";
        document.getElementById("botPanelAcctEmail").value = "";
        try{
          const info = typeof acct.accountInfo === "string" ? JSON.parse(acct.accountInfo) : (acct.accountInfo || {});
          if(info.bank) document.getElementById("botPanelAcctBank").value = info.bank;
          if(info.holder) document.getElementById("botPanelAcctHolder").value = info.holder;
          if(info.rut) document.getElementById("botPanelAcctRut").value = info.rut;
          if(info.accountNumber) document.getElementById("botPanelAcctNumber").value = info.accountNumber;
          if(info.email) document.getElementById("botPanelAcctEmail").value = info.email;
        }catch(e){}
        document.getElementById("botPanelAcctBank").focus();
      }
    }catch(e){}
  };

  window.botPanelDeleteAccount = async function(id){
    await fetch("/api/p2p/bot/accounts?id=" + id, { method:"DELETE", credentials:"include" });
    loadPanelAccounts();
  };

  // Botón de emergencia (ago 2026): marca/desmarca una cuenta como "no
  // disponible" sin borrarla. El bot deja de ofrecerla a compradores nuevos
  // y manda un aviso corto antes del saludo en cualquier orden nueva
  // mientras quede marcada así.
  window.botPanelToggleAccountUnavailable = async function(id, unavailable){
    await fetch("/api/p2p/bot/accounts", {
      method: "POST",
      credentials: "include",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ id, unavailable }),
    });
    loadPanelAccounts();
  };

  let botPanelChatActiveOrder = null;
  let botPanelChatRefreshInterval = null;
  let botPanelChatLastMsgTime = 0;

  // botPanelChatActiveOrder es una variable interna (no vive en window), así
  // que un onclick="..." en el HTML del botón (que corre en el scope global
  // de la página, no acá) no puede leerla directo -- bug real encontrado al
  // probar el botón "Liberar" del chat (sep 2026): el click no hacía nada.
  window.botPanelReleaseCurrentChatOrder = function(){
    if(!botPanelChatActiveOrder) return;
    window.botPanelReleaseOrder(botPanelChatActiveOrder);
  };

  // Mismo motivo que botPanelReleaseCurrentChatOrder de arriba -- el botón
  // "Marcar pagado" del header del chat necesita el orderNumber de la
  // variable interna, no de window.
  window.botPanelMarkPaidForCurrentChat = function(){
    if(!botPanelChatActiveOrder) return;
    window.botPanelMarkPaidOrder(botPanelChatActiveOrder);
  };

  // Mismo motivo que botPanelReleaseCurrentChatOrder de arriba -- el botón
  // "Detalles" del chat (ícono junto al nombre) necesita el orderNumber de
  // la variable interna, no de window.
  window.botPanelShowVesPaymentDetailsForCurrentChat = function(){
    if(!botPanelChatActiveOrder) return;
    window.botPanelShowVesPaymentDetails(botPanelChatActiveOrder);
  };

  function renderChatMessageHtml(m){
    if(m.type === "system" || m.type === "auto_reply" && m.self === false){
      return '<div style="display:flex;justify-content:center;margin-bottom:8px;"><div style="background:rgba(148,163,184,.06);color:#94a3b8;padding:4px 12px;border-radius:12px;font-size:11px;text-align:center;">' + escHtml(m.content) + '</div></div>';
    }
    if(m.type === "image"){
      const time = m.createTime ? new Date(Number(m.createTime)).toLocaleTimeString("es-CL",{hour:"2-digit",minute:"2-digit"}) : "";
      const isSelf = m.self;
      const sender = isSelf ? "Tú" : (m.fromNickName || "Contraparte");
      const imgUrl = m.imageUrl || m.thumbnailUrl;
      const proxyUrl = "/api/p2p/bot/chat/image?url=" + encodeURIComponent(imgUrl);
      return '<div style="display:flex;flex-direction:column;align-items:' + (isSelf ? 'flex-end' : 'flex-start') + ';margin-bottom:8px;">' +
        '<div style="font-size:10px;color:#64748b;margin-bottom:3px;padding:0 4px;">' + escHtml(sender) + ' subió un comprobante</div>' +
        '<div onclick="window.botOpenImagePreview(\'' + encodeURIComponent(imgUrl) + '\')" style="width:200px;border-radius:12px;overflow:hidden;border:1px solid rgba(148,163,184,.12);cursor:pointer;">' +
        '<img src="' + proxyUrl + '" alt="Comprobante de pago" style="width:100%;display:block;" loading="lazy">' +
        '</div>' +
        '<div style="font-size:9px;color:#64748b;margin-top:2px;">' + time + '</div></div>';
    }
    const time = m.createTime ? new Date(Number(m.createTime)).toLocaleTimeString("es-CL",{hour:"2-digit",minute:"2-digit"}) : "";
    const isSelf = m.self;
    const sender = isSelf ? "Tú" : (m.fromNickName || "Contraparte");
    return '<div style="display:flex;flex-direction:column;align-items:' + (isSelf ? 'flex-end' : 'flex-start') + ';margin-bottom:10px;">' +
      '<div style="font-size:10px;color:#64748b;margin-bottom:3px;padding:0 4px;">' + escHtml(sender) + '</div>' +
      '<div class="bot-chat-bubble" style="background:' + (isSelf ? 'linear-gradient(135deg,#2f6ff0,#2451c9)' : '#1c2438') + ';color:' + (isSelf ? '#fff' : '#e7ecf5') + ';padding:9px 14px;border-radius:' + (isSelf ? '16px 16px 3px 16px' : '16px 16px 16px 3px') + ';font-size:13px;line-height:1.45;max-width:85%;word-wrap:break-word;border:1px solid ' + (isSelf ? 'transparent' : 'rgba(148,163,184,.1)') + ';white-space:pre-wrap;min-width:120px;">' +
      escHtml(m.content) +
      '<div style="font-size:9px;color:' + (isSelf ? 'rgba(255,255,255,.55)' : '#7c8aa3') + ';margin-top:3px;text-align:right;">' + time + '</div></div></div>';
  }

  window.botOpenImagePreview = function(imgUrl){
    if(!imgUrl) return;
    const url = decodeURIComponent(imgUrl);
    const proxyUrl = "/api/p2p/bot/chat/image?url=" + encodeURIComponent(url);
    const overlay = document.createElement("div");
    overlay.style.cssText = "position:fixed;top:0;left:0;right:0;bottom:0;background:rgba(0,0,0,.85);z-index:99999999;display:flex;align-items:center;justify-content:center;cursor:pointer;";
    overlay.onclick = () => overlay.remove();
    const img = document.createElement("img");
    img.src = proxyUrl;
    img.style.cssText = "max-width:90vw;max-height:90vh;min-width:min(320px,90vw);border-radius:8px;box-shadow:0 8px 40px rgba(0,0,0,.5);";
    overlay.appendChild(img);
    document.body.appendChild(overlay);
  };

  window.botPanelOpenChat = async function(orderNumber){
    if(botPanelChatRefreshInterval) clearInterval(botPanelChatRefreshInterval);
    botPanelChatRefreshInterval = null;
    botPanelChatLastMsgTime = 0;

    // Mark as read
    localStorage.setItem("botChatLastRead_" + orderNumber, String(Date.now()));

    botPanelChatActiveOrder = orderNumber;
    const orders = window.botPanelOrdersData || [];
    const order = orders.find(o => o.orderNumber === orderNumber);
    document.getElementById("botOrderChatCounterparty").textContent = order?.counterparty || "—";
    document.getElementById("botOrderChatOrderInfo").innerHTML =
      (order?.tradeType === "SELL" ? "Venta" : "Compra") + " " +
      (order ? window.fmt(order.amount) + " USDT x " + window.fmt(order.unitPrice, priceDecimalsFor(order.fiat)) + ' = <span style="color:#fbbf24;font-weight:700;">$' + window.fmtInt(order.totalPrice) + ' ' + (order.fiat || 'CLP') + '</span>' : "") +
      " · #" + (orderNumber?.slice(-10) || "");
    document.getElementById("botOrderChatInput").value = "";

    // Botón "Liberar" en el chat, igual al que muestra la propia app de
    // Binance cuando el comprador ya pagó (pedido explícito del usuario,
    // sep 2026) -- reusa exactamente el mismo flujo de confirmación por
    // clave/huella que ya existe en la lista de órdenes, no un mecanismo
    // nuevo. Solo se muestra con status "paid", igual que Binance.
    // Bug real confirmado en vivo (dic 2026): esto nunca chequeó tradeType --
    // en una orden de COMPRA (nosotros somos el comprador, ej. Compra VES)
    // "Liberar" no tiene ningún sentido (ahí solo "Marcar pagado" aplica,
    // liberar el USDT es trabajo del VENDEDOR del otro lado). Ahora exige
    // además tradeType==="SELL" (nosotros vendiendo, el único caso real
    // donde ONZE libera activos).
    const releaseBtn = document.getElementById("botOrderChatReleaseBtn");
    if(releaseBtn) releaseBtn.style.display = (order?.status === "paid" && order?.tradeType === "SELL") ? "" : "none";

    // Botón "Marcar pagado" (Compra VES: nosotros pagamos) -- solo mientras
    // la orden sigue pendiente de pago y ya está verificada (igual criterio
    // que el botón "Detalles").
    const markPaidBtn = document.getElementById("botOrderChatMarkPaidBtn");
    if(markPaidBtn){
      const showMarkPaid = order?.tradeType === "BUY" && order?.fiat === "VES" && order?.status === "pending" && botIsOrderVerified(orderNumber, order?.verified);
      markPaidBtn.style.display = showMarkPaid ? "" : "none";
    }

    // Ícono "Detalles" (datos de pago del vendedor) -- solo Compra VES ya
    // verificada (ver botIsOrderVerified / botPanelVerifyOrder).
    const vesDetailsBtn = document.getElementById("botOrderChatVesDetailsBtn");
    if(vesDetailsBtn){
      const showVesDetails = order?.tradeType === "BUY" && order?.fiat === "VES" && botIsOrderVerified(orderNumber, order?.verified);
      vesDetailsBtn.style.display = showVesDetails ? "inline-flex" : "none";
    }

    // Nombre real del comprador (ej. "MAMANI CHOQUE NOEMI") -- el mismo dato
    // que Binance/Bybit ya muestran en su propia app ("Nombre del
    // comprador"), para validar el pago sin depender del teléfono. Pedido
    // explícito del usuario (sep 2026). Se pide apenas se abre el chat, sin
    // esperar a que el comprador marque "pagado" -- confirmado en vivo que
    // Binance ya lo entrega desde el inicio de la orden.
    const buyerNameEl = document.getElementById("botOrderChatBuyerName");
    if(buyerNameEl){ buyerNameEl.style.display = "none"; buyerNameEl.textContent = ""; }
    fetch("/api/p2p/bot/chat/buyer-name?orderNo=" + encodeURIComponent(orderNumber) + "&exchange=" + botSelectedExchange + "&label=" + encodeURIComponent(botActiveLabel || "ONZE"), { credentials:"include" })
      .then(r => r.json())
      .then(d => {
        if(botPanelChatActiveOrder !== orderNumber) return; // el usuario ya cambió de orden
        if(d?.ok && d?.name && buyerNameEl){
          buyerNameEl.textContent = "👤 " + d.name;
          buyerNameEl.style.display = "";
        }
      }).catch(() => {});

    const msgContainer = document.getElementById("botOrderChatMessages");
    msgContainer.innerHTML = '<div data-chat-placeholder style="color:#64748b;font-size:12px;text-align:center;padding:20px 0;">Cargando mensajes...</div>';
    const overlayEl = document.getElementById("botOrderChatOverlay");
    overlayEl.style.display = "";
    overlayEl.classList.remove("bot-chat-collapsed");
    document.getElementById("botChatReopenTab")?.classList.remove("show");

    // Fetch real chat messages from Binance API
    try{
      const r = await fetch("/api/p2p/bot/chat?orderNo=" + encodeURIComponent(orderNumber) + "&exchange=" + botSelectedExchange + "&label=" + encodeURIComponent(botActiveLabel || "ONZE"), { credentials:"include" });
      const d = await r.json();
      if(d?.ok && d?.messages?.length){
        msgContainer.innerHTML = d.messages.map(renderChatMessageHtml).join("");
        botPanelChatLastMsgTime = Math.max(...d.messages.map(m => Number(m.createTime)));
        msgContainer.scrollTop = msgContainer.scrollHeight;
      } else {
        msgContainer.innerHTML = '<div data-chat-placeholder style="color:#64748b;font-size:12px;text-align:center;padding:20px 0;">No hay mensajes previos.</div>';
      }
    } catch(e){
      msgContainer.innerHTML = '<div data-chat-placeholder style="color:#fb7185;font-size:12px;text-align:center;padding:20px 0;">Error al cargar mensajes: ' + escHtml(e.message) + '</div>';
    }

    // Auto-refresh every 5 seconds (reload all messages each time)
    botPanelChatRefreshInterval = setInterval(async () => {
      if(!botPanelChatActiveOrder) return;
      try{
        // Update counterparty name if order status changed (paid reveals real name)
        const updatedOrders = window.botPanelOrdersData || [];
        const updatedOrder = updatedOrders.find(o => o.orderNumber === botPanelChatActiveOrder);
        if(updatedOrder?.counterparty){
          const currentName = document.getElementById("botOrderChatCounterparty").textContent;
          if(updatedOrder.counterparty !== currentName && updatedOrder.counterparty !== "—"){
            document.getElementById("botOrderChatCounterparty").textContent = updatedOrder.counterparty;
          }
        }
        const releaseBtn2 = document.getElementById("botOrderChatReleaseBtn");
        if(releaseBtn2) releaseBtn2.style.display = (updatedOrder?.status === "paid" && updatedOrder?.tradeType === "SELL") ? "" : "none";
        const markPaidBtn2 = document.getElementById("botOrderChatMarkPaidBtn");
        if(markPaidBtn2){
          const showMarkPaid2 = updatedOrder?.tradeType === "BUY" && updatedOrder?.fiat === "VES" && updatedOrder?.status === "pending" && botIsOrderVerified(botPanelChatActiveOrder, updatedOrder?.verified);
          markPaidBtn2.style.display = showMarkPaid2 ? "" : "none";
        }
        const vesDetailsBtn2 = document.getElementById("botOrderChatVesDetailsBtn");
        if(vesDetailsBtn2){
          const showVesDetails2 = updatedOrder?.tradeType === "BUY" && updatedOrder?.fiat === "VES" && botIsOrderVerified(botPanelChatActiveOrder, updatedOrder?.verified);
          vesDetailsBtn2.style.display = showVesDetails2 ? "inline-flex" : "none";
        }

        // Fetch all messages and replace entire content (avoids filtering/sync issues)
        const r2 = await fetch("/api/p2p/bot/chat?orderNo=" + encodeURIComponent(botPanelChatActiveOrder) + "&exchange=" + botSelectedExchange + "&label=" + encodeURIComponent(botActiveLabel || "ONZE"), { credentials:"include" });
        const d2 = await r2.json();
        if(!d2?.ok || !d2?.messages?.length) return;
        const container = document.getElementById("botOrderChatMessages");
        if(!container) return;
        const html = d2.messages.map(renderChatMessageHtml).join("");
        // Only update if content actually changed (prevents flicker)
        if(container.innerHTML !== html){
          container.innerHTML = html;
          container.scrollTop = container.scrollHeight;
        }

        // Reintento silencioso del nombre real -- por si la primera llamada
        // (al abrir el chat) falló momentáneamente (ej. límite de Binance).
        // No pisa un nombre que ya se mostró con éxito.
        const buyerNameEl2 = document.getElementById("botOrderChatBuyerName");
        if(buyerNameEl2 && buyerNameEl2.style.display === "none"){
          fetch("/api/p2p/bot/chat/buyer-name?orderNo=" + encodeURIComponent(botPanelChatActiveOrder) + "&exchange=" + botSelectedExchange + "&label=" + encodeURIComponent(botActiveLabel || "ONZE"), { credentials:"include" })
            .then(r => r.json())
            .then(d => {
              if(botPanelChatActiveOrder && d?.ok && d?.name && buyerNameEl2){
                buyerNameEl2.textContent = "👤 " + d.name;
                buyerNameEl2.style.display = "";
              }
            }).catch(() => {});
        }
      } catch(_){}
    }, 5000);
  };

  window.botPanelCloseChat = function(){
    // Pedido explícito del usuario (sep 2026): en escritorio, la X ya no
    // cierra el chat del todo -- lo oculta igual que la flecha de
    // "minimizar" (deja la pestañita "Chat" a la izquierda de la pantalla),
    // para poder volver a entrar sin tener que ir a Panel P2P > Ordenes a
    // buscar de nuevo la orden. En el teléfono (pantalla completa) la X
    // sigue cerrando todo como siempre, porque ahí no hay pestañita a la
    // que volver.
    const isDesktop = window.matchMedia("(min-width: 701px)").matches;
    if(isDesktop && botPanelChatActiveOrder){
      const overlayEl = document.getElementById("botOrderChatOverlay");
      if(!overlayEl.classList.contains("bot-chat-collapsed")) window.botToggleChatCollapse();
      return;
    }
    if(botPanelChatRefreshInterval) clearInterval(botPanelChatRefreshInterval);
    botPanelChatRefreshInterval = null;
    const overlayEl = document.getElementById("botOrderChatOverlay");
    overlayEl.style.display = "none";
    overlayEl.classList.remove("bot-chat-collapsed");
    document.getElementById("botChatReopenTab")?.classList.remove("show");
    document.getElementById("botChatListPanel")?.classList.remove("show");
    document.getElementById("botChatOrdersPanel")?.classList.remove("show");
    botPanelChatActiveOrder = null;
    botPanelChatLastMsgTime = 0;
  };

  // Punto de entrada ÚNICO y SIEMPRE presente al chat -- pedido explícito
  // del usuario (sep 2026): antes, la única forma de volver a un chat sin
  // ir a Panel P2P > Ordenes era la pestañita "Chat" que solo aparecía
  // DESPUÉS de haber abierto al menos una conversación esa sesión. Ahora,
  // el botón flotante verde (antes de WhatsApp, ver el <a id="waFloatBtn">)
  // llama a esto en la vista admin/escritorio: si ya hay un chat abierto
  // (aunque esté minimizado), lo vuelve a mostrar; si no hay ninguno
  // todavía (recién entrando a la web), abre el chat acoplado vacío + la
  // lista para elegir con quién chatear directamente.
  window.botOpenMainChatEntry = async function(){
    botCreateChatOverlay();
    const overlay = document.getElementById("botOrderChatOverlay");
    if(botPanelChatActiveOrder){
      if(overlay.classList.contains("bot-chat-collapsed")) window.botToggleChatCollapse();
    } else {
      overlay.style.display = "";
      overlay.classList.remove("bot-chat-collapsed");
      document.getElementById("botChatReopenTab")?.classList.remove("show");
      // Se espera a que carguen las órdenes ANTES de pintar la lista --
      // si no, como recién se está entrando a la web y todavía no hay
      // nada en window.botPanelOrdersData, la lista se pintaba vacía y no
      // se volvía a pintar sola cuando los datos llegaban un instante
      // después.
      await loadPanelOrders();
      botStartOrdersPolling();
      window.botToggleChatList(true);
    }
  };

  window.botPanelSendChatMessage = async function(){
    if(!botPanelChatActiveOrder) return;
    const input = document.getElementById("botOrderChatInput");
    if(!input || !input.value.trim()) return;
    const msgContainer = document.getElementById("botOrderChatMessages");
    if(!msgContainer) return;
    const text = input.value.trim();
    input.value = "";
    input.style.height = "auto";
    // Show message instantly (optimistic)
    const placeholder = msgContainer.querySelector('[data-chat-placeholder]');
    if(placeholder) msgContainer.innerHTML = "";
    msgContainer.innerHTML += '<div data-msg="' + escHtml(text).slice(0, 50) + '" style="display:flex;justify-content:flex-end;margin-bottom:10px;"><div class="bot-chat-bubble" style="background:linear-gradient(135deg,#2f6ff0,#2451c9);color:#fff;padding:9px 14px;border-radius:16px 16px 3px 16px;font-size:13px;line-height:1.45;max-width:85%;word-wrap:break-word;">' + escHtml(text) + '<div style="font-size:9px;color:rgba(255,255,255,.55);margin-top:3px;text-align:right;">' + new Date().toLocaleTimeString("es-CL",{hour:"2-digit",minute:"2-digit"}) + '</div></div></div>';
    window._lastSentText = text;
    msgContainer.scrollTop = msgContainer.scrollHeight;
    // Send in background
    try{
      const r = await fetch("/api/p2p/bot/orders", {
        method:"POST", credentials:"include",
        headers:{"Content-Type":"application/json"},
        body: JSON.stringify({ action: "chat", orderNumber: botPanelChatActiveOrder, exchange: botSelectedExchange, message: text })
      });
      const d = await r.json();
      if(!d?.ok){
        const errEl = document.createElement("div");
        errEl.style.cssText = "color:#ef4444;font-size:11px;text-align:center;padding:6px;background:rgba(239,68,68,.08);border-radius:6px;margin-bottom:6px;";
        errEl.textContent = "❌ Error al enviar: " + (d?.error || "No se pudo enviar el mensaje");
        msgContainer.appendChild(errEl);
        msgContainer.scrollTop = msgContainer.scrollHeight;
      }
    } catch(e){
      const errEl = document.createElement("div");
      errEl.style.cssText = "color:#ef4444;font-size:11px;text-align:center;padding:6px;background:rgba(239,68,68,.08);border-radius:6px;margin-bottom:6px;";
      errEl.textContent = "❌ Error de conexión al enviar mensaje";
      msgContainer.appendChild(errEl);
      msgContainer.scrollTop = msgContainer.scrollHeight;
    }
  };

  // Enviar una imagen al chat de la orden (ej. captura de un comprobante de
  // pago ya guardado) -- pedido explícito del usuario (dic 2026). Mismo
  // patrón optimista que botPanelSendChatMessage: se muestra de una en el
  // chat (como miniatura local, vía URL.createObjectURL) y se sube/envía en
  // segundo plano.
  window.botPanelSendChatImage = async function(input){
    const file = input.files && input.files[0];
    input.value = "";
    if(!file || !botPanelChatActiveOrder) return;
    const msgContainer = document.getElementById("botOrderChatMessages");
    if(!msgContainer) return;
    const placeholder = msgContainer.querySelector('[data-chat-placeholder]');
    if(placeholder) msgContainer.innerHTML = "";

    const localUrl = URL.createObjectURL(file);
    const wrapId = "img-send-" + Date.now();
    msgContainer.innerHTML += '<div id="' + wrapId + '" style="display:flex;justify-content:flex-end;margin-bottom:10px;">' +
      '<div style="background:linear-gradient(135deg,#2f6ff0,#2451c9);padding:4px;border-radius:16px 16px 3px 16px;max-width:70%;">' +
        '<img src="' + localUrl + '" style="display:block;max-width:100%;max-height:220px;border-radius:13px 13px 2px 13px;object-fit:cover;">' +
        '<div data-status style="font-size:9px;color:rgba(255,255,255,.75);margin-top:3px;text-align:right;padding:0 4px 2px;">Enviando…</div>' +
      '</div>' +
    '</div>';
    msgContainer.scrollTop = msgContainer.scrollHeight;

    try{
      const fd = new FormData();
      fd.append("image", file);
      fd.append("orderNumber", botPanelChatActiveOrder);
      fd.append("exchange", botSelectedExchange);
      fd.append("label", botActiveLabel || "ONZE");
      const r = await fetch("/api/p2p/bot/chat/send-image", { method: "POST", credentials: "include", body: fd });
      const d = await r.json();
      const statusEl = document.querySelector("#" + wrapId + " [data-status]");
      if(d?.ok){
        if(statusEl) statusEl.textContent = new Date().toLocaleTimeString("es-CL",{hour:"2-digit",minute:"2-digit"});
      } else {
        if(statusEl){ statusEl.textContent = "❌ " + (d?.error || "No se pudo enviar"); statusEl.style.color = "#fecaca"; }
      }
    } catch(e){
      const statusEl = document.querySelector("#" + wrapId + " [data-status]");
      if(statusEl){ statusEl.textContent = "❌ Error de conexión al enviar"; statusEl.style.color = "#fecaca"; }
    }
  };

  // Pedido explícito del usuario (sep 2026): reemplaza la lupa de diagnóstico
  // Playwright (ya no servía para nada, era de cuando se armó la integración
  // del chat) por un acceso rápido para avisarle al dueño real de la cuenta
  // (vía WhatsApp) cuando el operador necesita que libere una orden a mano
  // -- ver FUND_PWD_MAX_USD en binance-adapter.ts: Binance no permite
  // liberar automático (con contraseña de fondos) órdenes de más de $500 USD.
  window.botCallOperator = async function(){
    try{
      const label = botActiveLabel || "ONZE";
      const r = await fetch("/api/p2p/bot/exchange-config?label=" + encodeURIComponent(label), { credentials:"include" });
      const d = await r.json();
      const number = d?.configs?.[botSelectedExchange]?.operatorWhatsapp;
      if(!number){
        onzeAlert("Todavía no has configurado un WhatsApp para " + label + ". Ve a Seguridad y agrégalo.");
        return;
      }
      window.open("https://wa.me/" + number, "_blank");
    }catch(e){ console.warn("[P2P Bot] botCallOperator error:", e); }
  };

  window.botPanelAcceptOrder = async function(orderNumber){
    if(!(await onzeConfirm("Aceptar orden #" + orderNumber + "?"))) return;
    try{
      await fetch("/api/p2p/bot/orders", {
        method:"POST", credentials:"include",
        headers:{"Content-Type":"application/json"},
        body: JSON.stringify({ action: "accept", orderNumber, exchange: botSelectedExchange })
      });
      loadPanelOrders();
    }catch(e){}
  };

  window.botPanelVerifyOrder = async function(orderNumber){
    const btn = document.getElementById("btn-verify-" + orderNumber);
    if(btn){
      btn.textContent = "⏳ Verificando...";
      btn.disabled = true;
      btn.style.opacity = "0.7";
    }
    try{
      const r = await fetch("/api/p2p/bot/orders", {
        method:"POST", credentials:"include",
        headers:{"Content-Type":"application/json"},
        // label agregado (dic 2026) -- lo usa el servidor solo para el flujo
        // nuevo de VES (ver orders/route.ts); el flujo de CLP de siempre
        // sigue igual, no lee este campo para nada.
        body: JSON.stringify({ action: "verify", orderNumber, exchange: botSelectedExchange, label: botActiveLabel || "ONZE" })
      });
      const d = await r.json();
      if(d?.ok){
        botVerifyOrderSave(orderNumber);
        if(btn){
          btn.textContent = "✓ Verificado";
          btn.style.background = "rgba(52,211,153,.2)";
          btn.style.color = "#34d399";
          btn.style.borderColor = "rgba(52,211,153,.3)";
        }
        setTimeout(() => applyOrdersDisplay(), 800);
        // Pedido explícito del usuario (dic 2026): en Compra VES, al verificar
        // quiere ver YA los datos de pago del vendedor, sin tener que tocar
        // "Detalles" aparte.
        if(Array.isArray(d.paymentDetails) && d.paymentDetails.length){
          window.botRenderVesPaymentModal(d.paymentDetails);
        }
      } else {
        if(btn){
          btn.textContent = "✓ Verificar";
          btn.disabled = false;
          btn.style.opacity = "1";
        }
        onzeAlert("❌ Error: " + (d.error || "Desconocido"));
      }
    }catch(e){ 
      if(btn){
        btn.textContent = "✓ Verificar";
        btn.disabled = false;
        btn.style.opacity = "1";
      }
      onzeAlert("❌ Error de red");
    }
  };

  // Botón "Detalles" (Compra VES) -- los datos ya quedaron guardados al
  // verificar (ver getCounterpartyPaymentDetails en ves-kyc-chat.ts), así
  // que acá solo se leen de la base, sin volver a llamar a Binance.
  window.botPanelShowVesPaymentDetails = async function(orderNumber){
    try{
      const r = await fetch("/api/p2p/bot/orders?action=ves-payment-details&orderNumber=" + encodeURIComponent(orderNumber), { credentials:"include" });
      const d = await r.json();
      if(d?.ok && Array.isArray(d.paymentDetails)){
        window.botRenderVesPaymentModal(d.paymentDetails);
      } else {
        onzeAlert("❌ " + (d.error || "No se pudieron cargar los datos de pago"));
      }
    }catch(e){ onzeAlert("❌ Error de red"); }
  };

  // Datos tal cual los devolvió Binance (ver getCounterpartyPaymentDetails) --
  // nunca se reformatean acá, solo se muestran con un botón de copiar por
  // campo para minimizar el riesgo de transcribir mal un número de cuenta.
  window.botRenderVesPaymentModal = function(details){
    const rows = details.map((d, i) => `
      <div style="display:flex;align-items:center;gap:8px;padding:8px 0;border-bottom:1px solid rgba(148,163,184,.1);">
        <div style="flex:1;min-width:0;">
          <div style="font-size:10px;color:#64748b;text-transform:uppercase;letter-spacing:.3px;">${escHtml(d.label)}</div>
          <div style="font-size:13px;color:#e2e8f0;font-family:monospace;word-break:break-all;">${escHtml(d.value)}</div>
        </div>
        <button class="btn small ghost" type="button" data-copy-val="${escHtml(d.value)}" style="font-size:10px;padding:3px 8px;flex-shrink:0;" onclick="window.botCopyVesDetail(this)">Copiar</button>
      </div>`).join("");
    const allText = details.map(d => `${d.label}: ${d.value}`).join("\n");
    botCycleModalShell("botVesPaymentModal", "📋 Datos de pago del vendedor", `
      <div style="max-height:60vh;overflow-y:auto;margin-bottom:12px;">${rows}</div>
      <div style="display:flex;gap:8px;">
        <button class="btn small" type="button" data-copy-val="${escHtml(allText)}" style="flex:1;" onclick="window.botCopyVesDetail(this)">Copiar todo</button>
        <button class="btn small ghost" type="button" onclick="document.getElementById('botVesPaymentModal').remove()">Cerrar</button>
      </div>
    `);
  };

  window.botCopyVesDetail = function(btn){
    const val = btn.getAttribute("data-copy-val") || "";
    navigator.clipboard.writeText(val).then(() => {
      const original = btn.textContent;
      btn.textContent = "✓ Copiado";
      setTimeout(() => { btn.textContent = original; }, 1200);
    }).catch(() => onzeAlert("❌ No se pudo copiar"));
  };

  window.botPanelReleaseOrder = function(orderNumber){
    window._releaseOrderNumber = orderNumber;
    window._releaseAction = "release";
    const label = document.getElementById("releaseAuthOrderLabel");
    if(label) label.textContent = orderNumber;
    const labelWrap = document.getElementById("releaseAuthOrderLabelWrap");
    if(labelWrap) labelWrap.style.display = "";
    const titlePrefix = document.getElementById("releaseAuthTitlePrefix");
    if(titlePrefix) titlePrefix.textContent = "Liberar orden";
    const actionText = document.getElementById("releaseAuthActionText");
    if(actionText) actionText.textContent = "Confirma con tu clave o tu huella para liberar los activos de esta orden. Esta acción es irreversible.";
    const pinInput = document.getElementById("releaseAuthPin");
    if(pinInput) pinInput.value = "";
    const msg = document.getElementById("releaseAuthMsg");
    if(msg){ msg.textContent = ""; }
    const modal = document.getElementById("releaseAuthModal");
    if(modal) modal.style.display = "flex";
  };

  // "Marcar pagado" (Compra VES: nosotros pagamos y avisamos a Binance +
  // al vendedor por chat) -- reusa el mismo modal de PIN/huella que
  // "Liberar", solo cambia la acción que se manda al backend y los textos.
  window.botPanelMarkPaidOrder = function(orderNumber){
    window._releaseOrderNumber = orderNumber;
    window._releaseAction = "markPaid";
    const label = document.getElementById("releaseAuthOrderLabel");
    if(label) label.textContent = orderNumber;
    const labelWrap = document.getElementById("releaseAuthOrderLabelWrap");
    if(labelWrap) labelWrap.style.display = "";
    const titlePrefix = document.getElementById("releaseAuthTitlePrefix");
    if(titlePrefix) titlePrefix.textContent = "Marcar pagado";
    const actionText = document.getElementById("releaseAuthActionText");
    if(actionText) actionText.textContent = "Confirma con tu clave o tu huella para marcar esta orden como pagada y avisarle al vendedor por el chat.";
    const pinInput = document.getElementById("releaseAuthPin");
    if(pinInput) pinInput.value = "";
    const msg = document.getElementById("releaseAuthMsg");
    if(msg){ msg.textContent = ""; }
    const modal = document.getElementById("releaseAuthModal");
    if(modal) modal.style.display = "flex";
  };

  window.botCloseReleaseAuthModal = function(){
    const modal = document.getElementById("releaseAuthModal");
    if(modal) modal.style.display = "none";
    // dic 2026, pedido explícito del usuario: si este modal se abrió para
    // confirmar un cambio de Seguridad (ver botGetSettingsAuthToken más
    // abajo) y se cierra sin completar (Cancelar/X), hay que avisarle a
    // quien está esperando (await) que no hubo autorización -- si no, el
    // caller quedaría colgado para siempre esperando una respuesta.
    if(typeof window._settingsAuthResolve === 'function'){
      const resolve = window._settingsAuthResolve;
      window._settingsAuthResolve = null;
      resolve({ ok:false });
    }
  };

  window.botFinishRelease = async function(orderNumber, token){
    const action = window._releaseAction || "release";
    // dic 2026, pedido explícito del usuario: el mismo modal de PIN/huella
    // que ya usan "Liberar" y "Marcar pagado" ahora también sirve para
    // confirmar cambios de Seguridad (guardar contraseña de fondos,
    // cambiar el PIN, registrar una huella nueva) -- antes esas 3 pantallas
    // SOLO aceptaban huella, sin alternativa de PIN, lo que dejaba sin
    // salida a cualquiera que entrara desde un dispositivo sin la huella ya
    // registrada (ej. el celular, cuando la huella se registró en la
    // compu). Acá no se llama a /api/p2p/bot/orders -- solo se le devuelve
    // el token ya verificado a quien esté esperando (botGetSettingsAuthToken).
    if(action === "settingsAuth"){
      // Importante: resolver (y limpiar _settingsAuthResolve) ANTES de
      // llamar a botCloseReleaseAuthModal -- esa función también resuelve
      // la promesa (con ok:false) si todavía queda un resolver pendiente,
      // para el caso de "se cerró sin completar". Si se llamara primero acá,
      // se pisaría el resultado real (ok:true) con un falso "cancelado".
      if(typeof window._settingsAuthResolve === 'function'){
        const resolve = window._settingsAuthResolve;
        window._settingsAuthResolve = null;
        resolve({ ok:true, token });
      }
      window.botCloseReleaseAuthModal();
      return;
    }
    const msg = document.getElementById("releaseAuthMsg");
    if(msg){ msg.textContent = action === "markPaid" ? "Marcando como pagado..." : "Liberando..."; msg.style.color = "#94a3b8"; }
    try{
      const r = await fetch("/api/p2p/bot/orders", {
        method:"POST", credentials:"include",
        headers:{"Content-Type":"application/json"},
        body: JSON.stringify({ action, orderNumber, exchange: botSelectedExchange, label: botActiveLabel, token })
      });
      const d = await r.json();
      if(!d.ok){
        if(msg){ msg.textContent = d.error || (action === "markPaid" ? "No se pudo marcar como pagado" : "No se pudo liberar"); msg.style.color = "#fb7185"; }
        return;
      }
      window.botCloseReleaseAuthModal();
      loadPanelOrders();
    }catch(e){
      if(msg){ msg.textContent = "Error de red"; msg.style.color = "#fb7185"; }
    }
  };

  window.botReleaseAuthWithPin = async function(){
    const orderNumber = window._releaseOrderNumber;
    const pin = (document.getElementById("releaseAuthPin").value || "").trim();
    const msg = document.getElementById("releaseAuthMsg");
    if(!/^\d{4}$/.test(pin)){ msg.textContent = "Ingresa los 4 dígitos"; msg.style.color = "#fb7185"; return; }
    msg.textContent = "Verificando..."; msg.style.color = "#94a3b8";
    try{
      const r = await fetch("/api/security/pin/verify", {
        method:"POST", credentials:"include",
        headers:{"Content-Type":"application/json"},
        body: JSON.stringify({ pin, orderNumber })
      });
      const d = await r.json();
      if(!d.ok){ msg.textContent = d.error || "Clave incorrecta"; msg.style.color = "#fb7185"; return; }
      await window.botFinishRelease(orderNumber, d.token);
    }catch(e){ msg.textContent = "Error de red"; msg.style.color = "#fb7185"; }
  };

  window.botReleaseAuthWithFingerprint = async function(){
    const orderNumber = window._releaseOrderNumber;
    const msg = document.getElementById("releaseAuthMsg");
    if(!window.SimpleWebAuthnBrowser){ msg.textContent = "Huella no disponible en este navegador"; msg.style.color = "#fb7185"; return; }
    msg.textContent = "Esperando tu huella..."; msg.style.color = "#94a3b8";
    try{
      const optRes = await fetch("/api/security/webauthn/auth-options", {
        method:"POST", credentials:"include",
        headers:{"Content-Type":"application/json"},
        body: JSON.stringify({ orderNumber })
      });
      const optData = await optRes.json();
      if(!optData.ok){ msg.textContent = optData.error || "No se pudo iniciar la verificación"; msg.style.color = "#fb7185"; return; }
      const authResp = await window.SimpleWebAuthnBrowser.startAuthentication({ optionsJSON: optData.options });
      const verifyRes = await fetch("/api/security/webauthn/auth-verify", {
        method:"POST", credentials:"include",
        headers:{"Content-Type":"application/json"},
        body: JSON.stringify({ orderNumber, response: authResp })
      });
      const verifyData = await verifyRes.json();
      if(!verifyData.ok){ msg.textContent = verifyData.error || "Huella no verificada"; msg.style.color = "#fb7185"; return; }
      await window.botFinishRelease(orderNumber, verifyData.token);
    }catch(e){
      msg.textContent = (e && e.name === "NotAllowedError") ? "Cancelado" : "Error al verificar huella";
      msg.style.color = "#fb7185";
    }
  };

  /* ————— Seguridad: PIN + huella ————— */

  window.botLoadPanelSecurity = async function(){
    const pinStatus = document.getElementById("botSecPinStatus");
    const credsList = document.getElementById("botSecCredsList");
    if(pinStatus) pinStatus.textContent = "Cargando...";
    try{
      const r = await fetch("/api/security/pin", { credentials:"include" });
      const d = await r.json();
      if(pinStatus){
        pinStatus.textContent = d.ok && d.configured ? "✅ Clave configurada" : "⚠️ Todavía no has configurado una clave";
        pinStatus.style.color = d.ok && d.configured ? "#8df0b2" : "#ffd36e";
      }
    }catch(e){
      if(pinStatus) pinStatus.textContent = "No se pudo cargar el estado de la clave";
    }
    try{
      const label = botActiveLabel || "ONZE";
      const fundLabelEl = document.getElementById("botSecFundPwdLabel");
      if(fundLabelEl) fundLabelEl.textContent = label;
      const whatsappLabelEl = document.getElementById("botSecWhatsappLabel");
      if(whatsappLabelEl) whatsappLabelEl.textContent = label;
      const waInp = document.getElementById("botExOperatorWhatsapp");
      if(waInp){
        const wr = await fetch("/api/p2p/bot/exchange-config?label=" + encodeURIComponent(label), { credentials:"include" });
        const wd = await wr.json();
        waInp.value = wd?.configs?.[botSelectedExchange]?.operatorWhatsapp || "";
      }
      const fr = await fetch("/api/security/binance-fund-password?label=" + encodeURIComponent(label), { credentials:"include" });
      const fd = await fr.json();
      const fundStatus = document.getElementById("botSecFundPwdStatus");
      if(fundStatus){
        fundStatus.textContent = fd.ok && fd.configured ? "✅ Configurada" : "⚠️ Todavía no has configurado tu contraseña de fondos";
        fundStatus.style.color = fd.ok && fd.configured ? "#8df0b2" : "#ffd36e";
      }
    }catch(e){
      const fundStatus = document.getElementById("botSecFundPwdStatus");
      if(fundStatus) fundStatus.textContent = "No se pudo cargar el estado";
    }
    try{
      const r2 = await fetch("/api/security/webauthn/credentials", { credentials:"include" });
      const d2 = await r2.json();
      window._botSecHasCredential = !!(d2.ok && d2.credentials?.length);
      if(credsList){
        if(!d2.ok || !d2.credentials?.length){
          credsList.innerHTML = '<div style="font-size:12px;color:#64748b;">Sin huellas registradas todavía.</div>';
        } else {
          credsList.innerHTML = d2.credentials.map(c => {
            const date = new Date(c.createdAt).toLocaleString("es-CL");
            return `<div style="display:flex;justify-content:space-between;align-items:center;background:rgba(28,29,36,.5);border:1px solid rgba(148,163,184,.1);border-radius:8px;padding:6px 10px;font-size:12px;">
              <span>${c.deviceLabel || "Dispositivo"} <span style="color:#64748b;">— ${date}</span></span>
              <button class="btn small danger" type="button" style="font-size:10px;padding:2px 8px;" onclick="window.botPanelDeleteFingerprint(${c.id})">Eliminar</button>
            </div>`;
          }).join("");
        }
      }
    }catch(e){
      if(credsList) credsList.innerHTML = '<div style="font-size:12px;color:#fb7185;">No se pudo cargar la lista.</div>';
    }
  };

  // Si ya hay al menos una huella registrada, cambiar el PIN, guardar la
  // contraseña de fondos o agregar OTRA huella exige confirmar primero --
  // antes SOLO se podía confirmar con una huella ya existente, lo que
  // dejaba trabado a cualquiera que entrara desde un dispositivo sin esa
  // huella (ej. el celular, cuando la huella se registró en la compu: el
  // navegador no encuentra ninguna "llave de acceso" propia de ese
  // dispositivo y Binance... digo, el propio teléfono, corta ahí). Dic
  // 2026, pedido explícito del usuario: reusa el MISMO modal de PIN/huella
  // que ya usan "Liberar" y "Marcar pagado" (ver botPanelReleaseOrder más
  // arriba) -- así la clave de 4 dígitos (que ya existía y funcionaba para
  // esos 2 botones) queda disponible acá también, como alternativa real a
  // la huella. Si todavía no hay ninguna huella (primera configuración), no
  // hay nada que verificar y devuelve null sin pedir nada.
  window.botGetSettingsAuthToken = async function(msg){
    if(!window._botSecHasCredential) return { ok:true, token: null };
    window._releaseOrderNumber = "__security_settings__";
    window._releaseAction = "settingsAuth";
    const titlePrefix = document.getElementById("releaseAuthTitlePrefix");
    if(titlePrefix) titlePrefix.textContent = "Confirmar cambio de seguridad";
    const labelWrap = document.getElementById("releaseAuthOrderLabelWrap");
    if(labelWrap) labelWrap.style.display = "none";
    const actionText = document.getElementById("releaseAuthActionText");
    if(actionText) actionText.textContent = "Confirma con tu clave o tu huella para continuar.";
    const pinInput = document.getElementById("releaseAuthPin");
    if(pinInput) pinInput.value = "";
    const modalMsg = document.getElementById("releaseAuthMsg");
    if(modalMsg) modalMsg.textContent = "";
    const modal = document.getElementById("releaseAuthModal");
    if(modal) modal.style.display = "flex";
    return new Promise((resolve) => { window._settingsAuthResolve = resolve; });
  };

  window.botPanelSaveFundPassword = async function(){
    const fundPassword = (document.getElementById("botSecFundPwdNew").value || "").trim();
    const msg = document.getElementById("botSecFundPwdMsg");
    if(!fundPassword){ msg.textContent = "Ingresa la contraseña de fondos"; msg.style.color = "#fb7185"; return; }
    const auth = await window.botGetSettingsAuthToken(msg);
    if(!auth.ok) return;
    msg.textContent = "Guardando..."; msg.style.color = "#94a3b8";
    try{
      const r = await fetch("/api/security/binance-fund-password", {
        method:"POST", credentials:"include",
        headers:{"Content-Type":"application/json"},
        body: JSON.stringify({ label: botActiveLabel || "ONZE", fundPassword, token: auth.token })
      });
      const d = await r.json();
      if(!d.ok){ msg.textContent = d.error || "No se pudo guardar"; msg.style.color = "#fb7185"; return; }
      msg.textContent = "✅ Contraseña de fondos guardada"; msg.style.color = "#8df0b2";
      document.getElementById("botSecFundPwdNew").value = "";
      window.botLoadPanelSecurity();
    }catch(e){ msg.textContent = "Error de red"; msg.style.color = "#fb7185"; }
  };

  window.botPanelSavePin = async function(){
    const pin = (document.getElementById("botSecPinNew").value || "").trim();
    const confirmPin = (document.getElementById("botSecPinConfirm").value || "").trim();
    const msg = document.getElementById("botSecPinMsg");
    if(!/^\d{4}$/.test(pin)){ msg.textContent = "La clave debe ser exactamente 4 dígitos"; msg.style.color = "#fb7185"; return; }
    if(pin !== confirmPin){ msg.textContent = "Las claves no coinciden"; msg.style.color = "#fb7185"; return; }
    const auth = await window.botGetSettingsAuthToken(msg);
    if(!auth.ok) return;
    msg.textContent = "Guardando..."; msg.style.color = "#94a3b8";
    try{
      const r = await fetch("/api/security/pin", {
        method:"POST", credentials:"include",
        headers:{"Content-Type":"application/json"},
        body: JSON.stringify({ pin, token: auth.token })
      });
      const d = await r.json();
      if(!d.ok){ msg.textContent = d.error || "No se pudo guardar"; msg.style.color = "#fb7185"; return; }
      msg.textContent = "✅ Clave guardada"; msg.style.color = "#8df0b2";
      document.getElementById("botSecPinNew").value = "";
      document.getElementById("botSecPinConfirm").value = "";
      window.botLoadPanelSecurity();
    }catch(e){ msg.textContent = "Error de red"; msg.style.color = "#fb7185"; }
  };

  window.botPanelRegisterFingerprint = async function(){
    const msg = document.getElementById("botSecCredMsg");
    if(!window.SimpleWebAuthnBrowser){ msg.textContent = "Este navegador no soporta huella/Face ID"; msg.style.color = "#fb7185"; return; }
    const auth = await window.botGetSettingsAuthToken(msg);
    if(!auth.ok) return;
    msg.textContent = "Sigue las instrucciones de tu dispositivo..."; msg.style.color = "#94a3b8";
    try{
      const optRes = await fetch("/api/security/webauthn/register-options", { method:"POST", credentials:"include" });
      const optData = await optRes.json();
      if(!optData.ok){ msg.textContent = optData.error || "No se pudo iniciar el registro"; msg.style.color = "#fb7185"; return; }
      const regResp = await window.SimpleWebAuthnBrowser.startRegistration({ optionsJSON: optData.options });
      const deviceLabel = (navigator.userAgentData?.platform || navigator.platform || "Dispositivo");
      const verifyRes = await fetch("/api/security/webauthn/register-verify", {
        method:"POST", credentials:"include",
        headers:{"Content-Type":"application/json"},
        body: JSON.stringify({ response: regResp, deviceLabel, token: auth.token })
      });
      const verifyData = await verifyRes.json();
      if(!verifyData.ok){ msg.textContent = verifyData.error || "No se pudo registrar"; msg.style.color = "#fb7185"; return; }
      msg.textContent = "✅ Huella registrada"; msg.style.color = "#8df0b2";
      window.botLoadPanelSecurity();
    }catch(e){
      msg.textContent = (e && e.name === "NotAllowedError") ? "Cancelado" : "Error al registrar";
      msg.style.color = "#fb7185";
    }
  };

  window.botPanelDeleteFingerprint = async function(id){
    if(!(await onzeConfirm("¿Eliminar esta huella registrada?"))) return;
    try{
      await fetch("/api/security/webauthn/credentials", {
        method:"DELETE", credentials:"include",
        headers:{"Content-Type":"application/json"},
        body: JSON.stringify({ id })
      });
      window.botLoadPanelSecurity();
    }catch(e){}
  };

  /* ————— Skipo (cotizar/comprar USDT al mayor) ————— */

  let skipoRefreshInterval = null;
  window._skipoLastQuote = null;

  window.skipoStartRefresh = function(){
    window.skipoLoadBalances();
    window.skipoRefreshPrice();
    if(skipoRefreshInterval) return;
    skipoRefreshInterval = setInterval(window.skipoRefreshPrice, 5000);
  };
  window.skipoStopRefresh = function(){
    if(skipoRefreshInterval){ clearInterval(skipoRefreshInterval); skipoRefreshInterval = null; }
    skipoStopPriceCountdown();
  };

  // Cuenta regresiva del precio en pantalla, sincronizada con el refresco
  // real cada 5s — mismo temporizador que usa Skipo de verdad para la
  // validez de sus cotizaciones (confirmado por el usuario). Se reinicia
  // cada vez que el precio se actualiza de verdad, nunca queda
  // desincronizada del refresco real.
  var skipoPriceCountdownInterval = null;
  function skipoStopPriceCountdown(){
    if(skipoPriceCountdownInterval){ clearInterval(skipoPriceCountdownInterval); skipoPriceCountdownInterval = null; }
  }
  function skipoStartPriceCountdown(){
    skipoStopPriceCountdown();
    let secondsLeft = 5;
    const el = document.getElementById("skipoPriceCountdown");
    if(!el) return;
    el.textContent = secondsLeft;
    skipoPriceCountdownInterval = setInterval(function(){
      secondsLeft--;
      if(secondsLeft < 0) secondsLeft = 5;
      el.textContent = secondsLeft;
    }, 1000);
  }

  // Formatea el monto en CLP con puntos de miles mientras se escribe (ej.
  // "1.000.000") — el input es de texto, no numérico, así que se guarda el
  // dígito crudo aparte y se muestra ya formateado.
  window.skipoFormatClpInput = function(el){
    const raw = (el.value || "").replace(/\D/g, "");
    el.value = raw ? Number(raw).toLocaleString("es-CL") : "";
  };
  window.skipoGetClpValue = function(){
    const el = document.getElementById("skipoBuyClp");
    return (el && el.value || "").replace(/\D/g, "");
  };

  window.skipoLoadBalances = async function(){
    try{
      const r = await fetch("/api/admin/skipo/balance", { credentials:"include" });
      const d = await r.json();
      if(!d.ok) return;
      const clp = (d.balances||[]).find(b => b.currency === "CLP");
      const usdt = (d.balances||[]).find(b => b.currency === "USDT");
      const clpEl = document.getElementById("skipoBalanceClp");
      const usdtEl = document.getElementById("skipoBalanceUsdt");
      if(clpEl) clpEl.textContent = clp ? Number(clp.balance).toLocaleString("es-CL") + " CLP" : "—";
      if(usdtEl) usdtEl.textContent = usdt ? Number(usdt.balance).toLocaleString("es-CL", {minimumFractionDigits:2, maximumFractionDigits:2}) + " USDT" : "—";
    }catch(e){}
  };

  // Cotiza un monto de referencia SOLO para mostrar la tasa en la tarjeta —
  // no confirma nada. Cada 5s, igual al temporizador real de Skipo.
  window.skipoRefreshPrice = async function(){
    const rateEl = document.getElementById("skipoCurrentRate");
    const msgEl = document.getElementById("skipoPriceMsg");
    try{
      const r = await fetch("/api/admin/skipo/quote", {
        method:"POST", credentials:"include",
        headers:{"Content-Type":"application/json"},
        body: JSON.stringify({ quantity: "100000", qtyCurrencyId: "CLP", side: "BUY" })
      });
      const d = await r.json();
      if(!d.ok){ if(msgEl) msgEl.textContent = d.error || "No se pudo cotizar"; return; }
      if(rateEl) rateEl.textContent = Number(d.quote.rate).toLocaleString("es-CL", {minimumFractionDigits:2, maximumFractionDigits:2}) + " CLP";
      if(msgEl) msgEl.textContent = "";
      skipoStartPriceCountdown();
    }catch(e){
      if(msgEl) msgEl.textContent = "Error de red";
    }
  };

  var skipoQuoteCountdown = null;

  function skipoStopCountdown(){
    if(skipoQuoteCountdown){ clearInterval(skipoQuoteCountdown); skipoQuoteCountdown = null; }
  }

  // Deja el panel inline listo para una nueva compra — ya no hay modal que
  // cerrar, solo se resetea el formulario.
  window.skipoResetBuyForm = function(){
    skipoStopCountdown();
    const clpInput = document.getElementById("skipoBuyClp");
    const quoteBox = document.getElementById("skipoQuoteBox");
    const msg = document.getElementById("skipoBuyMsg");
    const btn = document.getElementById("skipoBuyBtn");
    if(clpInput) clpInput.value = "";
    if(quoteBox) quoteBox.style.display = "none";
    if(msg) msg.textContent = "";
    if(btn) btn.disabled = false;
    window._skipoLastQuote = null;
  };

  // Un solo click: cotiza y confirma de inmediato — pedido explícito del
  // usuario (jul 2026), sin PIN ni huella para este flujo puntual. El
  // temporizador es informativo (misma ventana de validez que muestra la
  // web de Skipo), la confirmación llega antes de que se agote.
  window.skipoBuy = async function(){
    const clp = window.skipoGetClpValue();
    const msg = document.getElementById("skipoBuyMsg");
    const btn = document.getElementById("skipoBuyBtn");
    if(!clp || Number(clp) < 500){ msg.textContent = "Ingresa al menos 500 CLP"; msg.style.color = "#fb7185"; return; }

    btn.disabled = true;
    skipoStopCountdown();
    msg.textContent = "Cotizando..."; msg.style.color = "#94a3b8";
    document.getElementById("skipoQuoteBox").style.display = "none";

    try{
      const qr = await fetch("/api/admin/skipo/quote", {
        method:"POST", credentials:"include",
        headers:{"Content-Type":"application/json"},
        body: JSON.stringify({ quantity: clp, qtyCurrencyId: "CLP", side: "BUY" })
      });
      const qd = await qr.json();
      if(!qd.ok){ msg.textContent = qd.error || "No se pudo cotizar"; msg.style.color = "#fb7185"; btn.disabled = false; return; }

      const quote = qd.quote;
      window._skipoLastQuote = quote;
      document.getElementById("skipoQuoteUsdt").textContent = Number(quote.baseQty).toLocaleString("es-CL",{minimumFractionDigits:2,maximumFractionDigits:8}) + " USDT";
      document.getElementById("skipoQuoteRate").textContent = "a " + Number(quote.rate).toLocaleString("es-CL",{minimumFractionDigits:2,maximumFractionDigits:2}) + " CLP/USDT";
      document.getElementById("skipoQuoteBox").style.display = "";

      let secondsLeft = 5;
      const timerEl = document.getElementById("skipoQuoteTimer");
      timerEl.textContent = secondsLeft + "s";
      timerEl.style.color = "#fbbf24";
      skipoQuoteCountdown = setInterval(function(){
        secondsLeft--;
        if(secondsLeft <= 0){ skipoStopCountdown(); timerEl.textContent = "0s"; timerEl.style.color = "#fb7185"; return; }
        timerEl.textContent = secondsLeft + "s";
      }, 1000);

      msg.textContent = "Confirmando compra..."; msg.style.color = "#94a3b8";
      const cr = await fetch("/api/admin/skipo/confirm", {
        method:"POST", credentials:"include",
        headers:{"Content-Type":"application/json"},
        body: JSON.stringify({ ordId: quote.ordId })
      });
      const cd = await cr.json();
      skipoStopCountdown();
      if(!cd.ok){ msg.textContent = cd.error || "No se pudo confirmar"; msg.style.color = "#fb7185"; btn.disabled = false; return; }

      msg.textContent = "✅ Compra confirmada"; msg.style.color = "#8df0b2";
      window.skipoLoadBalances();
      setTimeout(window.skipoResetBuyForm, 1500);
    }catch(e){
      skipoStopCountdown();
      msg.textContent = "Error de red"; msg.style.color = "#fb7185"; btn.disabled = false;
    }
  };

  window.botRefreshExchange = botRefreshExchange;

  function escHtml(str){
    if(!str) return "";
    return String(str).replace(/&/g,"&amp;").replace(/</g,"&lt;").replace(/>/g,"&gt;").replace(/"/g,"&quot;");
  }

  // Lado elegido en el selector Venta/Compra de "🔄 Ciclo de...". Default
  // "SELL" a propósito -- mismo criterio que window.botAdsSideFilter: si
  // nadie toca el selector nuevo, el panel se comporta EXACTO como antes.
  window.botCycleSideFilter = window.botCycleSideFilter || "SELL";
  window.botSetCycleSideFilter = function(side){
    window.botCycleSideFilter = (side === "BUY") ? "BUY" : "SELL";
    document.querySelectorAll(".bot-cycle-side-btn").forEach(function(btn){
      const active = btn.getAttribute("data-side") === window.botCycleSideFilter;
      const isBuyBtn = btn.getAttribute("data-side") === "BUY";
      btn.classList.toggle("active", active);
      // Mismo criterio que el selector de Anuncios: Venta siempre verde,
      // Compra siempre roja, esté o no seleccionada -- solo el relleno/borde
      // más marcado indica cuál está activa ahora mismo.
      btn.style.color = isBuyBtn ? "#fb7185" : "#34d399";
      btn.style.background = active ? (isBuyBtn ? "rgba(251,113,133,.14)" : "rgba(52,211,153,.14)") : "transparent";
      btn.style.borderColor = active ? (isBuyBtn ? "rgba(251,113,133,.4)" : "rgba(52,211,153,.4)") : (isBuyBtn ? "rgba(251,113,133,.25)" : "rgba(52,211,153,.25)");
    });
    const titleEl = document.getElementById("botCycleSectionTitle");
    if(titleEl) titleEl.textContent = window.botCycleSideFilter === "BUY" ? "Ciclo de Compra" : "Ciclo de Ventas";
    const usdtLabelEl = document.getElementById("botCycleUsdtLabel");
    if(usdtLabelEl) usdtLabelEl.textContent = window.botCycleSideFilter === "BUY" ? "USDT comprados" : "USDT vendidos";
    // "Compra Manual" (sep 2026, pedido explícito del usuario): antes esto
    // ocultaba "CLP manual" y "+ Venta Manual" en el Ciclo de Compra -- el
    // usuario notó que sin eso "CLP gastado" y "Total CLP" siempre mostraban
    // el mismo número (nunca había nada manual que sumar) y pidió agregar
    // la opción de compra manual. El mecanismo (tabla y endpoint
    // /api/p2p/cycle/manual-sale) ya era genérico -- no dependía del side --
    // así que solo hacía falta dejar de ocultarlo acá.
    const manualTileEl = document.getElementById("botCycleManualClpTile");
    if(manualTileEl) manualTileEl.style.display = "";
    const addBtnLabelEl = document.getElementById("botCycleAddSaleBtn");
    if(addBtnLabelEl) addBtnLabelEl.textContent = window.botCycleSideFilter === "BUY" ? "+ Compra Manual" : "+ Venta Manual";
    const exportBuyBtn = document.getElementById("botCycleExportBuyBtn");
    if(exportBuyBtn) exportBuyBtn.style.display = window.botCycleSideFilter === "BUY" ? "" : "none";
    botCycleRefresh();
  };

  let botCycleLastRefreshAt = 0;
  // Bug real confirmado en vivo (sep 2026): /api/p2p/cycle/status hace hasta
  // 5 llamadas SEGUIDAS (no en paralelo) a Binance más una consulta de TODOS
  // los ciclos históricos -- y esta función la llamaba cada 1s desde el
  // timer del bot (scheduleBotCycle), sin ningún freno propio, aunque el
  // "Ciclo de Ventas" no necesita esa frescura de subsegundo. Resultado:
  // trabajo pesado corriendo todo el día de fondo, compitiendo con las
  // acciones reales del usuario (por eso "cerrar ciclo"/"ver historial" se
  // sentían lentos) y sumando costo de CPU en Vercel sin necesidad. El
  // parámetro `force` (true por default) deja las llamadas disparadas por
  // una acción real del usuario (cerrar, iniciar, sacar venta, etc.)
  // siempre inmediatas -- solo el tick del timer pasa force=false.
  const BOT_CYCLE_REFRESH_THROTTLE_MS = 12000;
  // Bug real confirmado en vivo (dic 2026): 2 ventas manuales cargadas
  // seguidas (o cualquier par de llamadas a botCycleRefresh que se pisen en
  // el tiempo) podían disparar 2 pedidos en simultáneo a
  // /api/p2p/cycle/status y /api/p2p/cycle/combined-totals -- cada uno hace
  // su propia consulta en vivo a Binance, con duración variable, así que no
  // hay garantía de que respondan en el mismo orden en que se pidieron. Si
  // el pedido VIEJO (ej. disparado por el tick del timer justo antes de
  // cargar la venta, todavía reflejando el total de ANTES) tardaba más y
  // llegaba DESPUÉS del pedido nuevo (ya con la venta recién agregada), pisaba
  // la pantalla con el total viejo -- y como no hay garantía de que otro
  // refresco llegue pronto (el tick normal está frenado a 12s), quedaba
  // pegado así hasta que el usuario recargaba la página a mano. Mismo
  // arreglo que ya se usó para los anuncios (__botAdsLoadSeq): un contador
  // de "pedido más reciente" -- una respuesta vieja nunca pisa una más nueva.
  window.__botCycleRefreshSeq = window.__botCycleRefreshSeq || 0;

  // Soporte Venezuela (dic 2026): "Ciclo de Ventas" para VES, pedido
  // explícito del usuario -- acá el ciclo NO es un P2PCycle con botón de
  // Iniciar/Cerrar manual. Es la vida de un capacity VES: nace activo
  // (automático al completarse una venta, o creado a mano -- ver
  // createVesAutoCapacity en engine.ts), compite mientras tenga saldo, y se
  // completa solo cuando el motor de Capacity detecta que ya no le queda
  // nada pendiente. La ganancia ("lo que se obtuvo por lo que se compró y
  // por lo que se vendió") es el mismo cálculo que ya usa Capacity >
  // Completados (item.profitClp de calculateP2PCapacityStats) -- se reusa
  // tal cual para que el número de acá y el que queda guardado al
  // completarse sean SIEMPRE el mismo, sin una segunda fórmula que se pueda
  // desincronizar.
  function botCycleRefreshVes(){
    const startBtn = document.getElementById("botCycleStartBtn");
    const addBtn = document.getElementById("botCycleAddSaleBtn");
    const closeBtn = document.getElementById("botCycleCloseBtn");
    const labelEl = document.getElementById("botCycleLabel");
    const emptyHintClp = document.getElementById("botCycleEmptyHint");
    const infoClp = document.getElementById("botCycleInfo");
    const vesEmptyHint = document.getElementById("botCycleVesEmptyHint");
    const vesInfo = document.getElementById("botCycleVesInfo");
    const combinedEl = document.getElementById("botCycleCombinedSummary");
    const accountingBtn = document.getElementById("botCycleVesAccountingBtn");

    if(startBtn) startBtn.style.display = "none";
    if(closeBtn) closeBtn.style.display = "none";
    if(emptyHintClp) emptyHintClp.style.display = "none";
    if(infoClp) infoClp.style.display = "none";
    if(combinedEl) combinedEl.style.display = "none";
    if(accountingBtn) accountingBtn.style.display = "";
    if(addBtn){
      addBtn.style.display = "";
      addBtn.disabled = false;
      addBtn.textContent = "+ Venta Manual";
    }

    const stats = (typeof window.calculateP2PCapacityStats === "function") ? window.calculateP2PCapacityStats("VES") : null;
    const capacities = stats?.capacities || [];
    // Mismo criterio que getActiveCapacity() del lado del servidor
    // (lib/p2p-bot/engine.ts): el más viejo activo que todavía tenga saldo
    // pendiente (tolerancia de 1 VES por redondeo).
    const active = capacities.find(c => c.status === "active" && Number(c.pendingClp || 0) > 1);

    if(!active){
      if(labelEl){
        labelEl.textContent = "Inactivo";
        labelEl.style.background = "rgba(148,163,184,.12)";
        labelEl.style.color = "#94a3b8";
      }
      if(vesInfo) vesInfo.style.display = "none";
      if(vesEmptyHint) vesEmptyHint.style.display = "";
      return;
    }

    if(labelEl){
      labelEl.textContent = "Activo · VES";
      labelEl.style.background = "rgba(0,255,136,.14)";
      labelEl.style.color = "#00ff88";
    }
    if(vesEmptyHint) vesEmptyHint.style.display = "none";
    if(vesInfo) vesInfo.style.display = "block";

    const fmtVes = (n) => Math.round(Number(n || 0)).toLocaleString("es-CL") + " VES";
    const bought = Number(active.capacityClp || active.totalCost || 0);
    const profit = Number(active.profitClp || 0);

    const providerEl = document.getElementById("botCycleVesProvider");
    if(providerEl) providerEl.textContent = active.provider || "—";
    const boughtEl = document.getElementById("botCycleVesBought");
    if(boughtEl) boughtEl.textContent = fmtVes(bought);
    const usdtSoldEl = document.getElementById("botCycleVesUsdtSold");
    if(usdtSoldEl) usdtSoldEl.textContent = Number(active.usedUsdt || 0).toFixed(2) + " USDT";
    const soldEl = document.getElementById("botCycleVesSold");
    if(soldEl) soldEl.textContent = fmtVes(active.clpReceived);
    const remainingEl = document.getElementById("botCycleVesRemaining");
    if(remainingEl) remainingEl.textContent = fmtVes(active.pendingClp);
    const profitEl = document.getElementById("botCycleVesProfit");
    if(profitEl){
      profitEl.textContent = (profit >= 0 ? "+" : "") + fmtVes(profit);
      profitEl.style.color = profit >= 0 ? "#34d399" : "#fb7185";
    }
  }

  async function botCycleRefresh(force = true){
    if(!force){
      const now = Date.now();
      if(now - botCycleLastRefreshAt < BOT_CYCLE_REFRESH_THROTTLE_MS) return;
    }
    botCycleLastRefreshAt = Date.now();
    // Soporte Venezuela (dic 2026): /api/p2p/cycle/status (P2PCycle) es
    // 100% CLP -- para VES el "Ciclo de Ventas" se arma con los capacitys
    // VES (ver botCycleRefreshVes), que ya vienen de calculateP2PCapacityStats
    // en vez de pedirle nada nuevo al servidor. Corta acá, sin tocar ninguna
    // de las variables/llamadas de abajo (son todas del camino CLP).
    if((window.botActivePair || "CLP") === "VES"){
      botCycleRefreshVes();
      return;
    }
    // Volviendo de VES a CLP: esconder la vista de capacity VES, la de CLP
    // de abajo ya se encarga de mostrarse/ocultarse sola según corresponda.
    const vesInfoEl = document.getElementById("botCycleVesInfo");
    if(vesInfoEl) vesInfoEl.style.display = "none";
    const vesEmptyHintEl = document.getElementById("botCycleVesEmptyHint");
    if(vesEmptyHintEl) vesEmptyHintEl.style.display = "none";
    const vesAccountingBtnEl = document.getElementById("botCycleVesAccountingBtn");
    if(vesAccountingBtnEl) vesAccountingBtnEl.style.display = "none";
    const mySeq = ++window.__botCycleRefreshSeq;
    // Bug real confirmado en vivo (jul 2026): esta función se llama cada
    // ~300ms mientras el bot está corriendo (scheduleBotCycle). Si el
    // usuario cambia de pestaña Binance/Bybit justo mientras una de esas
    // llamadas está en vuelo, las respuestas pueden llegar DESORDENADAS --
    // una respuesta VIEJA (ej. de Binance) puede llegar DESPUÉS de una más
    // nueva (ej. de Bybit) y pintar en pantalla los datos de una cuenta
    // etiquetados con el nombre de la OTRA (el ciclo activo de Binance
    // apareciendo bajo el rótulo "Activo · BYBIT"). Se capturan la cuenta y
    // el exchange pedidos en este llamado puntual, y si para cuando la
    // respuesta llega el usuario ya cambió de pestaña, se descarta sin
    // tocar el DOM -- la próxima llamada (unos 300ms después) va a traer los
    // datos correctos de la pestaña actual de todos modos.
    const requestedLabel = botActiveLabel || "ONZE";
    const requestedExchange = botSelectedExchange || "binance";
    const requestedSide = window.botCycleSideFilter || "SELL";
    const lbl = "?label=" + encodeURIComponent(requestedLabel) + "&exchange=" + encodeURIComponent(requestedExchange) + "&side=" + encodeURIComponent(requestedSide);
    try{
      const res = await fetch("/api/p2p/cycle/status" + lbl, { credentials:"include" });
      const data = await res.json();
      if(!data?.ok) return;
      if(mySeq !== window.__botCycleRefreshSeq) return; // respuesta vieja -- ya se pidió otra después, se descarta
      if((botActiveLabel || "ONZE") !== requestedLabel || (botSelectedExchange || "binance") !== requestedExchange || (window.botCycleSideFilter || "SELL") !== requestedSide) return;
      const cycle = data.active;
      const startBtn = document.getElementById("botCycleStartBtn");
      const addBtn = document.getElementById("botCycleAddSaleBtn");
      const closeBtn = document.getElementById("botCycleCloseBtn");
      const info = document.getElementById("botCycleInfo");
      const labelEl = document.getElementById("botCycleLabel");
      const emptyHint = document.getElementById("botCycleEmptyHint");
      if(cycle){
        startBtn.style.display = "none";
        addBtn.style.display = "";
        addBtn.disabled = false;
        addBtn.textContent = requestedSide === "BUY" ? "+ Compra Manual" : "+ Venta Manual";
        closeBtn.style.display = "";
        closeBtn.disabled = false;
        info.style.display = "block";
        if(emptyHint) emptyHint.style.display = "none";
        // ONZE/ZINPLE solo tiene sentido en Binance -- en Bybit/OKX (cuenta
        // única) mostrar el nombre del exchange en vez del label interno.
        const cycleTag = botSelectedExchange === "binance" ? (cycle.label || "ONZE") : botSelectedExchange.toUpperCase();
        labelEl.textContent = "Activo · " + cycleTag;
        labelEl.style.background = "rgba(0,255,136,.14)";
        labelEl.style.color = "#00ff88";
        const clpLabelEl = document.getElementById("botCycleClpLabel");
        if(clpLabelEl) clpLabelEl.textContent = requestedSide === "BUY" ? "CLP gastado" : "CLP " + (botSelectedExchange || "binance").charAt(0).toUpperCase() + (botSelectedExchange || "binance").slice(1);
        const manualTileEl2 = document.getElementById("botCycleManualClpTile");
        if(manualTileEl2) manualTileEl2.style.display = "";
        const usdtLabelEl2 = document.getElementById("botCycleUsdtLabel");
        if(usdtLabelEl2) usdtLabelEl2.textContent = requestedSide === "BUY" ? "USDT comprados" : "USDT vendidos";
        document.getElementById("botCycleStartTime").textContent = new Date(cycle.startTime).toLocaleString();
        document.getElementById("botCycleUsdt").textContent = Number(cycle.totalUsdt || 0).toFixed(2);
        document.getElementById("botCycleBinanceClp").textContent = "$" + Math.round(Number(cycle.totalBinanceClp || 0)).toLocaleString();
        document.getElementById("botCycleManualClp").textContent = "$" + Math.round(Number(cycle.totalManualClp || 0)).toLocaleString();
        const totalClpNum = Number(cycle.totalBinanceClp || 0) + Number(cycle.totalManualClp || 0);
        document.getElementById("botCycleTotalClp").textContent = "$" + Math.round(totalClpNum).toLocaleString();
        document.getElementById("botCycleMinClose").textContent = cycle.minCloseBalance
          ? (requestedSide === "BUY" ? "$" + Math.round(Number(cycle.minCloseBalance)).toLocaleString() + " CLP" : Number(cycle.minCloseBalance).toFixed(2) + " USDT")
          : "—";
        window.__botCycleActiveMinClose = cycle.minCloseBalance ? Number(cycle.minCloseBalance) : 0;

        // Chip de "ventas apartadas" (botón "Sacar del ciclo", ago 2026)
        const setAsideChipEl = document.getElementById("botCycleSetAsideChip");
        if(setAsideChipEl){
          const n = Number(data.setAsideCount || 0);
          if(n > 0){
            setAsideChipEl.style.display = "inline-block";
            setAsideChipEl.textContent = "🅿️ " + n + " apartada" + (n === 1 ? "" : "s") + " · $" + Math.round(Number(data.setAsideTotalClp || 0)).toLocaleString();
          }else{
            setAsideChipEl.style.display = "none";
            const listEl2 = document.getElementById("botCycleSetAsideList");
            if(listEl2) listEl2.style.display = "none";
          }
        }

        // Lista de órdenes que van entrando en este ciclo
        const ordersListEl = document.getElementById("botCycleOrdersList");
        if(ordersListEl){
          const orders = data.orders || [];
          if(orders.length){
            ordersListEl.innerHTML = orders.map(o => {
              const t = o.executedAt || o.createTime;
              const tMs = o.executedAt ? new Date(o.executedAt).getTime() : (Number(t) || 0);
              const dateStr = t ? new Date(Number(t) || t).toLocaleString("es-CL", { day:"2-digit", month:"2-digit", hour:"2-digit", minute:"2-digit" }) : "—";
              const orderNumber = o.orderNumber || o.orderNo || "";
              const setAsideBtn = orderNumber ? "<button onclick=\"window.botCycleSetAside('" + orderNumber + "', " + (Number(o.amount) || 0) + ", " + Math.round(Number(o.totalPrice) || 0) + ", " + tMs + ")\" title='Sacar del ciclo activo' style='margin-left:8px;background:rgba(251,191,36,.12);border:1px solid rgba(251,191,36,.3);color:#fbbf24;border-radius:6px;padding:2px 7px;font-size:10px;cursor:pointer;'>Sacar</button>" : "";
              return "<div style='display:flex;justify-content:space-between;align-items:center;padding:7px 10px;border-bottom:1px solid rgba(148,163,184,.08);font-size:11px;'>" +
                "<span style='color:#94a3b8;'>" + dateStr + "</span>" +
                "<span style='color:#e2e8f0;'>" + Number(o.amount || 0).toFixed(2) + " USDT</span>" +
                "<span style='color:#fbbf24;font-weight:700;'>$" + Math.round(Number(o.totalPrice || 0)).toLocaleString() + "</span>" +
                setAsideBtn +
              "</div>";
            }).join("");
          }else{
            ordersListEl.innerHTML = "<div style='color:#64748b;font-size:11px;text-align:center;padding:12px 0;'>Sin órdenes todavía</div>";
          }
        }

        const listEl = document.getElementById("botCycleManualList");
        if(cycle.manualSales?.length){
          listEl.style.display = "block";
          listEl.innerHTML = "<div style='font-weight:700;color:#cbd5e1;margin-bottom:6px;font-size:11px;text-transform:uppercase;letter-spacing:.3px;'>Ventas manuales</div>" +
            cycle.manualSales.map(s =>
              "<div style='display:flex;justify-content:space-between;align-items:center;padding:5px 0;border-bottom:1px solid rgba(148,163,184,.08);'>" +
                "<span>" + escHtml(s.concept) + "</span>" +
                "<span style='display:flex;align-items:center;gap:6px;'>" +
                  "<span style='color:#fbbf24;font-weight:700;'>$" + Math.round(Number(s.amountClp)).toLocaleString() + "</span>" +
                  "<button class=\"icon-btn-sm\" type=\"button\" onclick=\"window.deleteCycleManualSale(" + s.id + ")\" title=\"Borrar esta venta manual\">" +
                    "<svg viewBox=\"0 0 24 24\"><path d=\"M3 6h18\"/><path d=\"M19 6v14c0 1-1 2-2 2H7c-1 0-2-1-2-2V6\"/><path d=\"M8 6V4c0-1 1-2 2-2h4c1 0 2 1 2 2v2\"/><line x1=\"10\" y1=\"11\" x2=\"10\" y2=\"17\"/><line x1=\"14\" y1=\"11\" x2=\"14\" y2=\"17\"/></svg>" +
                  "</button>" +
                "</span>" +
              "</div>"
            ).join("");
        }else{
          listEl.style.display = "none";
        }
      }else{
        startBtn.style.display = "";
        addBtn.style.display = "none";
        addBtn.disabled = false;
        closeBtn.style.display = "none";
        closeBtn.disabled = false;
        info.style.display = "none";
        if(emptyHint) emptyHint.style.display = "";
        labelEl.textContent = "Inactivo";
        labelEl.style.background = "rgba(148,163,184,.12)";
        labelEl.style.color = "#94a3b8";
        // Bug real confirmado en vivo (sep 2026): esta rama nunca tocaba
        // listEl -- al cerrar un ciclo, sus ventas manuales quedaban
        // visibles en pantalla (del ciclo YA cerrado) hasta que se
        // iniciaba el ciclo siguiente, que recién ahí las limpiaba.
        const listEl2 = document.getElementById("botCycleManualList");
        if(listEl2) listEl2.style.display = "none";
      }

      // Resumen combinado Binance+Bybit -- solo tiene sentido en Venta
      // (pedido explícito del usuario, sep 2026). Fuera de la promesa
      // principal para no atrasar el resto del refresco si esta llamada
      // tarda; mismo chequeo de "¿sigue siendo la pestaña actual?" antes
      // de tocar el DOM.
      const combinedEl = document.getElementById("botCycleCombinedSummary");
      // Soporte Venezuela (dic 2026): este resumen combinado es parte de
      // "Ciclo de Ventas", que hoy es 100% CLP (sus 3 tarjetas dicen "CLP"
      // fijo en el HTML, y /api/p2p/cycle/combined-totals no sabe de VES
      // todavía -- extenderlo es trabajo aparte, deliberado). Mientras tanto,
      // con VES elegido arriba se oculta en vez de seguir mostrando los
      // totales de CLP como si fueran de Venezuela (bug real confirmado en
      // vivo por el usuario). Con CLP elegido, sigue exactamente igual que
      // siempre.
      if(requestedSide === "BUY" || (window.botActivePair || "CLP") !== "CLP"){
        if(combinedEl) combinedEl.style.display = "none";
      }else{
        botCycleRefreshCombinedSummary(requestedLabel, mySeq);
      }
    }catch(e){
      // Si el fetch falla (red caída, timeout, etc.) no hay que dejar el
      // botón "Cerrar ciclo"/"+ Venta Manual" trabado en disabled para
      // siempre -- eso fue puesto por botCycleClearStaleSummary() al
      // cambiar de pestaña, justo para este rato de espera. Reactivar acá
      // asegura que un fallo de red no bloquee cerrar un ciclo real.
      if(mySeq === window.__botCycleRefreshSeq){
        const addBtnErr = document.getElementById("botCycleAddSaleBtn");
        if(addBtnErr) addBtnErr.disabled = false;
        const closeBtnErr = document.getElementById("botCycleCloseBtn");
        if(closeBtnErr) closeBtnErr.disabled = false;
      }
    }
  }

  async function botCycleRefreshCombinedSummary(requestedLabel, mySeq){
    try{
      // Bug real confirmado en vivo (oct 2026): el parámetro "label" de este
      // endpoint SOLO afecta la búsqueda del lado Binance (Bybit no tiene
      // label -- el servidor siempre usa "ONZE" para Bybit, ver
      // combined-totals/route.ts). Pero mientras se está mirando Bybit/OKX,
      // botActiveLabel se FUERZA a "ONZE" (ver botSelectExchange), aunque la
      // cuenta de Binance con el ciclo real activo sea ZINPLE -- entonces
      // "CLP Binance" del resumen combinado siempre daba $0 al mirar Bybit
      // si el ciclo real de Binance estaba bajo ZINPLE. Se usa siempre el
      // label de Binance REAL (el que queda guardado en localStorage al
      // cambiar de pestaña ONZE/ZINPLE), sin importar qué exchange se esté
      // mirando ahora mismo -- no el forzado que llega en requestedLabel.
      const realBinanceLabel = localStorage.getItem("botActiveLabel") || "ONZE";
      const res = await fetch("/api/p2p/cycle/combined-totals?label=" + encodeURIComponent(realBinanceLabel), { credentials:"include" });
      const data = await res.json();
      if(!data?.ok) return;
      if(mySeq !== undefined && mySeq !== window.__botCycleRefreshSeq) return; // ya se pidió un refresco más nuevo -- esta respuesta quedó vieja
      if((localStorage.getItem("botActiveLabel") || "ONZE") !== realBinanceLabel || (window.botCycleSideFilter || "SELL") === "BUY") return;
      const combinedEl = document.getElementById("botCycleCombinedSummary");
      if(!combinedEl) return;
      combinedEl.style.display = "block";
      document.getElementById("botCycleCombinedBinance").textContent = "$" + Math.round(Number(data.binanceTotal || 0)).toLocaleString();
      document.getElementById("botCycleCombinedBybit").textContent = "$" + Math.round(Number(data.bybitTotal || 0)).toLocaleString();
      document.getElementById("botCycleCombinedOkx").textContent = "$" + Math.round(Number(data.okxTotal || 0)).toLocaleString();
      document.getElementById("botCycleCombinedTotal").textContent = "$" + Math.round(Number(data.combinedTotal || 0)).toLocaleString();
    }catch(e){}
  }

  function botCycleModalShell(id, titleHtml, bodyHtml){
    let modal = document.getElementById(id);
    if(modal) modal.remove();
    modal = document.createElement("div");
    modal.id = id;
    // z-index subido (dic 2026): el panel de "Órdenes" y el overlay del chat
    // usan 999998/999999 -- con 9999 este modal (ej. "Datos de pago del
    // vendedor") quedaba tapado detrás de ellos, confirmado en vivo.
    // dic 2026, bug real confirmado en vivo: se puso un "9" de más (9999999
    // en vez de 999999) -- quedó POR ENCIMA de #onzeConfirmModal (z-index
    // 1000000, ver onze-panel.html), el diálogo compartido de confirmar que
    // window.onzeConfirm()/onzeAlert() dispara. Cualquier modal que llame a
    // onzeConfirm() desde acá (ej. "Activar Estrategia Relevo") dejaba el
    // diálogo de confirmar tapado DETRÁS de sí mismo, invisible -- fácil
    // terminar tocando algo sin querer. 999999 queda igual de arriba que el
    // overlay del chat, pero por debajo de #onzeConfirmModal.
    modal.style.cssText = "position:fixed;top:0;left:0;right:0;bottom:0;background:rgba(0,0,0,.7);z-index:999999;display:flex;align-items:flex-start;justify-content:center;overflow-y:auto;padding:20px;";
    modal.innerHTML = `
      <div style="background:#0d2137;border:1px solid #2a4a6a;border-radius:16px;padding:24px;max-width:420px;width:90%;">
        <h3 style="color:#00d4ff;margin-bottom:8px;">${titleHtml}</h3>
        ${bodyHtml}
      </div>
    `;
    document.body.appendChild(modal);
    modal.addEventListener("mousedown", (e) => { if(e.target === modal) modal.remove(); });
    return modal;
  }

  window.botCycleStart = function(){
    const lbl = botActiveLabel || "ONZE";
    const currentExchange = botSelectedExchange || "binance";
    const side = window.botCycleSideFilter || "SELL";
    const cuentaTag = currentExchange === "binance" ? lbl : currentExchange.toUpperCase();
    const isBuy = side === "BUY";
    const modalTitle = isBuy ? "▶ Iniciar ciclo de compra" : "▶ Iniciar ciclo de ventas";
    // Para Compra, el auto-cierre es un límite de CLP GASTADO en el ciclo (ej.
    // un cupo diario de banco) -- al llegar ahí, el ciclo se cierra Y el
    // anuncio de Compra se apaga y se oculta en Binance (pedido explícito del
    // usuario, sep 2026). Para Venta sigue siendo el saldo mínimo en USDT,
    // sin ningún cambio de comportamiento.
    const minLabel = isBuy ? "Monto CLP para auto-cierre" : "Monto mínimo USDT para auto-cierre";
    const minHint = isBuy
      ? "Cuando el CLP gastado en este ciclo llegue a este monto, el ciclo se cierra solo y el anuncio de Compra se apaga y se oculta en Binance. Deja 0 para no autocerrar."
      : "Cuando el saldo del bot baje a este nivel, el ciclo se cerrará solo. Deja 0 para cerrarlo solo al llegar a 0.";

    // Bug real confirmado en vivo (dic 2026): mismo problema que ya se
    // arregló en "Cerrar ciclo" -- este modal esperaba (await) hasta 4
    // llamadas en paralelo a /api/p2p/cycle/status (una consulta EN VIVO a
    // Binance cada una) ANTES de mostrar siquiera el cartel. Si Binance
    // tardaba (o, peor, se colgaba por la conexión muerta que se arregló en
    // binance-adapter.ts), el usuario podía quedarse más de un minuto sin ver
    // nada en pantalla tras apretar "Iniciar Ciclo". El modal ahora se abre
    // al instante (no necesita ningún dato en vivo, solo el nombre de la
    // cuenta) y el chequeo de "también iniciar en" se hace DESPUÉS, de
    // fondo, agregándose al modal ya abierto cuando responde.
    const showExtraCheck = !isBuy;

    botCycleModalShell("botCycleStartModal", modalTitle, `
      <p style="color:#aaa;font-size:13px;margin-bottom:16px;">
        Cuenta: <strong style="color:#fff;">${escHtml(cuentaTag)}</strong><br>
        Se contarán las ventas P2P y manuales desde este momento hasta que cierres el ciclo.
      </p>
      <label style="display:block;color:#aaa;font-size:12px;margin-bottom:4px;">${minLabel}</label>
      <p style="color:#64748b;font-size:11px;margin-bottom:8px;">${minHint}</p>
      <input id="botCycleStartMinInput" type="text" inputmode="decimal" value="${isBuy ? "" : "90"}" placeholder="${isBuy ? "Ej: 8000000" : ""}"
        style="width:100%;box-sizing:border-box;padding:10px;background:#071828;border:1px solid #1a3a5a;border-radius:6px;color:#fff;margin-bottom:8px;">
      <div id="botCycleStartExtraWrap">${showExtraCheck ? `<p style="color:#64748b;font-size:12px;margin:14px 0 6px;">Revisando si hay otra cuenta para iniciar junto…</p>` : ""}</div>
      <p id="botCycleStartErr" style="color:#fca5a5;font-size:12px;margin:8px 0;display:none;"></p>
      <div style="display:flex;gap:10px;justify-content:flex-end;margin-top:8px;">
        <button onclick="document.getElementById('botCycleStartModal').remove()"
          style="padding:10px 16px;background:#2a4a6a;color:#fff;border:none;border-radius:6px;cursor:pointer;">Cancelar</button>
        <button onclick="window.botCycleStartConfirm()"
          style="padding:10px 16px;background:#00ff88;color:#000;border:none;border-radius:6px;cursor:pointer;font-weight:bold;">Iniciar</button>
      </div>
    `);
    setTimeout(() => document.getElementById("botCycleStartMinInput")?.focus(), 50);

    if (showExtraCheck) botCycleLoadStartExtraChecks(currentExchange);
  };

  // Separado de botCycleStart (dic 2026) para que el modal se pueda abrir sin
  // esperar esto -- ver comentario arriba. Actualiza #botCycleStartExtraWrap
  // adentro del modal cuando las respuestas llegan, solo si el modal sigue
  // abierto (el usuario pudo haberlo cerrado o ya haber iniciado el ciclo).
  async function botCycleLoadStartExtraChecks(currentExchange){
    // Pedido explícito del usuario (oct 2026): el mismo mecanismo de
    // "también cerrar" al cerrar ciclo, pero al revés -- al INICIAR, mostrar
    // casillas para los otros exchanges que todavía NO tengan un ciclo de
    // venta activo (si ya está abierto, no hay nada que iniciar ahí, así que
    // no aparece casilla). Sin marcar ninguna, se inicia solo el exchange
    // desde el que se apretó "Iniciar Ciclo" -- igual que antes. Solo aplica
    // a Venta, igual que el cierre múltiple.
    //
    // dic 2026, pedido explícito del usuario (de nuevo): antes Binance se
    // chequeaba SIEMPRE bajo las 2 etiquetas (ONZE y ZINPLE) sin importar la
    // pestaña activa -- esto hacía que, mirando ZINPLE desde Bybit u OKX,
    // apareciera igual una casilla de "Binance · ONZE" mezclada en el
    // cartel. El usuario confirmó que esto NO es lo que quiere: en ZINPLE
    // solo debe aparecer ZINPLE, para TODOS los exchanges (Binance incluido),
    // tanto acá como en "Cerrar ciclo" (ver botCycleLoadCloseExtraChecks,
    // mismo cambio). Si de verdad hace falta iniciar el ciclo de Binance
    // ONZE, se hace directo desde la pestaña Binance/ONZE -- esa cuenta
    // sigue ahí, solo que ya no aparece mezclada bajo la pestaña ZINPLE.
    const activeTabLabel = botActiveLabel || "ONZE";
    const candidates = [];
    ["binance", "bybit", "okx"].forEach(ex => {
      if (ex === currentExchange) return;
      candidates.push({ exchange: ex, label: activeTabLabel });
    });
    const checks = await Promise.all(candidates.map(async ({ exchange: ex, label: exLabel }) => {
      try{
        const r = await fetch("/api/p2p/cycle/status?label=" + encodeURIComponent(exLabel) + "&exchange=" + encodeURIComponent(ex) + "&side=SELL&basicOnly=1", { credentials:"include" });
        const d = await r.json();
        return (d?.ok && !d?.active) ? { exchange: ex, label: exLabel } : null;
      }catch(e){ return null; }
    }));
    const wrap = document.getElementById("botCycleStartExtraWrap");
    if (!wrap) return; // el usuario ya cerró el modal (o ya inició el ciclo) -- no hay nada que actualizar
    const closedOnes = checks.filter(Boolean);
    if (!closedOnes.length) { wrap.innerHTML = ""; return; }
    const rows = closedOnes.map(a => {
      const name = a.exchange.charAt(0).toUpperCase() + a.exchange.slice(1);
      return `<label style="display:flex;align-items:center;gap:8px;padding:8px 10px;background:rgba(28,29,36,.4);border:1px solid rgba(148,163,184,.12);border-radius:8px;margin-bottom:6px;cursor:pointer;">
        <input type="checkbox" class="botCycleStartAlsoCheck" value="${a.exchange}" data-label="${escHtml(a.label)}" style="width:16px;height:16px;">
        <span style="flex:1;font-size:13px;color:#e2e8f0;">${name} · ${escHtml(a.label)}</span>
      </label>`;
    }).join("");
    wrap.innerHTML = `
      <p style="color:#94a3b8;font-size:12px;margin:14px 0 6px;">También iniciar ciclo en: (se usa el mismo monto de arriba)</p>
      ${rows}
    `;
  }

  window.botCycleStartConfirm = async function(){
    const lbl = botActiveLabel || "ONZE";
    const errEl = document.getElementById("botCycleStartErr");
    const minClose = parseFloat(document.getElementById("botCycleStartMinInput")?.value || "0") || 0;
    const currentExchange = botSelectedExchange || "binance";
    const side = window.botCycleSideFilter || "SELL";
    const extraTargets = Array.from(document.querySelectorAll(".botCycleStartAlsoCheck:checked")).map(el => ({ exchange: el.value, label: el.getAttribute("data-label") || "ONZE" }));
    const targets = [{ exchange: currentExchange, label: lbl }, ...extraTargets];
    const confirmBtn = document.querySelector('[onclick="window.botCycleStartConfirm()"]');
    if(confirmBtn){ confirmBtn.disabled = true; confirmBtn.textContent = "Iniciando..."; }
    // Bug real confirmado en vivo (dic 2026): esto era secuencial -- mandaba
    // un POST, esperaba su respuesta completa, y recién ahí mandaba el
    // siguiente. Cada POST toma su propio candado de Postgres por
    // tenant+exchange+label (no hay ningún candado COMPARTIDO entre cuentas
    // distintas, a diferencia de lo que sugería el comentario viejo), así
    // que no hay ninguna razón real para esperar uno antes de mandar el
    // otro. Si cualquiera de los 3 se demoraba (ej. conexión a la base de
    // datos ocupada en ese instante), el cartel entero se quedaba esperando
    // -- aunque el primero YA hubiera abierto su ciclo de verdad -- hasta
    // que el usuario recargaba la página y ahí sí lo veía. Ahora los 3 se
    // mandan AL MISMO TIEMPO (Promise.allSettled, nunca se cortan entre sí
    // por el error de uno) con un límite de 20s cada uno -- si alguno se
    // cuelga de verdad, falla solo y avisa, en vez de trabar todo el cartel.
    const results = await Promise.allSettled(targets.map(async (target) => {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 20000);
      try{
        const res = await fetch("/api/p2p/cycle/start", {
          method:"POST", credentials:"include",
          headers:{"Content-Type":"application/json"},
          body: JSON.stringify({ label: target.label, exchange: target.exchange, side, minCloseBalance: minClose }),
          signal: controller.signal,
        });
        const data = await res.json();
        return { target, data };
      } finally {
        clearTimeout(timer);
      }
    }));

    const failed = [];
    let startedCount = 0;
    results.forEach((r, i) => {
      const target = targets[i];
      if(r.status === "fulfilled" && r.value.data?.ok){
        startedCount++;
      } else {
        const msg = r.status === "fulfilled" ? (r.value.data?.error || "Error al iniciar ciclo") : "Error al iniciar ciclo";
        const prefix = target.exchange !== currentExchange ? (target.exchange.charAt(0).toUpperCase() + target.exchange.slice(1) + ": ") : "";
        failed.push(prefix + msg);
      }
    });

    if(confirmBtn){ confirmBtn.disabled = false; confirmBtn.textContent = "Iniciar"; }
    // Bug real confirmado en vivo (dic 2026, reportado por el usuario: "hace
    // toda su función bien pero se queda así... tengo que actualizar la
    // página"): el ciclo SÍ queda creado en el servidor, pero este
    // botCycleRefresh() puede perder la carrera contra el refresco
    // automático del bot (scheduleBotCycle, corre cada ~300ms mientras el
    // BOT está prendido en esa cuenta) -- si ese otro refresco pisa
    // window.__botCycleRefreshSeq justo entre que esta llamada arranca y
    // responde, botCycleRefresh descarta la respuesta por "vieja" (ver el
    // chequeo de mySeq) aunque en los datos reales el ciclo ya esté activo.
    // Un segundo intento corto (800ms después) autocorrige sin que el
    // usuario tenga que recargar la página.
    setTimeout(botCycleRefresh, 800);
    if(failed.length){
      if(errEl){ errEl.textContent = failed.join(" · "); errEl.style.display = "block"; }
      if(startedCount) botCycleRefresh();
      return;
    }
    document.getElementById("botCycleStartModal")?.remove();
    botCycleRefresh();
  };

  // Pedido explícito del usuario (ago 2026): poder editar el monto mínimo de
  // auto-cierre del ciclo YA ACTIVO en cualquier momento, no solo al
  // iniciarlo -- tanto en la cuenta propia (ONZE) como en la de Hector, cada
  // una con su propio ciclo aislado por tenant.
  window.botCycleEditMinClose = function(){
    const current = Number(window.__botCycleActiveMinClose || 0);
    const isBuy = window.botCycleSideFilter === "BUY";
    const minLabel = isBuy ? "Monto CLP para auto-cierre" : "Monto mínimo USDT para auto-cierre";
    const minHint = isBuy
      ? "Cuando el CLP gastado en este ciclo llegue a este monto, el ciclo se cierra solo y el anuncio de Compra se apaga y se oculta en Binance."
      : "Cuando el saldo del bot baje a este nivel, el ciclo se cerrará solo.";
    botCycleModalShell("botCycleEditMinCloseModal", "✏️ Editar auto-cierre", `
      <p style="color:#aaa;font-size:13px;margin-bottom:16px;">
        ${minHint}
      </p>
      <label style="display:block;color:#aaa;font-size:12px;margin-bottom:4px;">${minLabel}</label>
      <input id="botCycleEditMinInput" type="text" inputmode="decimal" value="${current}"
        style="width:100%;box-sizing:border-box;padding:10px;background:#071828;border:1px solid #1a3a5a;border-radius:6px;color:#fff;margin-bottom:8px;">
      <p id="botCycleEditMinErr" style="color:#fca5a5;font-size:12px;margin-bottom:8px;display:none;"></p>
      <div style="display:flex;gap:10px;justify-content:flex-end;margin-top:8px;">
        <button onclick="document.getElementById('botCycleEditMinCloseModal').remove()"
          style="padding:10px 16px;background:#2a4a6a;color:#fff;border:none;border-radius:6px;cursor:pointer;">Cancelar</button>
        <button onclick="window.botCycleEditMinCloseConfirm()"
          style="padding:10px 16px;background:#00ff88;color:#000;border:none;border-radius:6px;cursor:pointer;font-weight:bold;">Guardar</button>
      </div>
    `);
    setTimeout(() => { const el = document.getElementById("botCycleEditMinInput"); el?.focus(); el?.select(); }, 50);
  };

  window.botCycleEditMinCloseConfirm = async function(){
    const lbl = botActiveLabel || "ONZE";
    const errEl = document.getElementById("botCycleEditMinErr");
    const raw = document.getElementById("botCycleEditMinInput")?.value;
    const minClose = parseFloat(raw || "");
    if(raw === "" || isNaN(minClose) || minClose < 0){
      if(errEl){ errEl.textContent = "Ingresa un monto válido (0 o mayor)"; errEl.style.display = "block"; }
      return;
    }
    try{
      const res = await fetch("/api/p2p/cycle/min-close", {
        method:"POST", credentials:"include",
        headers:{"Content-Type":"application/json"},
        body: JSON.stringify({ label: lbl, exchange: botSelectedExchange || "binance", side: window.botCycleSideFilter || "SELL", minCloseBalance: minClose })
      });
      const data = await res.json();
      if(!data.ok){
        if(errEl){ errEl.textContent = data.error || "Error al guardar"; errEl.style.display = "block"; }
        return;
      }
      document.getElementById("botCycleEditMinCloseModal")?.remove();
      botCycleRefresh();
    }catch(e){
      if(errEl){ errEl.textContent = "Error al guardar"; errEl.style.display = "block"; }
    }
  };

  window.botCycleAddSale = function(){
    // Soporte Venezuela (dic 2026): este modal registra un monto suelto
    // directo en el ciclo CLP (P2PCycle.totalManualClp), sin tocar ningún
    // capacity -- no sirve para VES, donde una venta manual tiene que
    // FIFO-asignarse al capacity activo igual que una venta real de Binance.
    // Para eso ya existe showManualSaleModal (Capacity > + manual), que ya
    // es fiat-aware (lee window.botActivePair) -- se reusa tal cual.
    if((window.botActivePair || "CLP") === "VES"){
      if(typeof window.showManualSaleModal === "function") window.showManualSaleModal("binance");
      return;
    }
    const isBuySale = window.botCycleSideFilter === "BUY";
    botCycleModalShell("botCycleAddSaleModal", isBuySale ? "+ Compra manual" : "+ Venta manual", `
      <p style="color:#aaa;font-size:13px;margin-bottom:16px;">
        ${isBuySale
          ? "Registra una compra que no pasó por el anuncio (ej. USDT comprado directo a una persona) dentro del ciclo activo."
          : "Registra una venta que no pasó por Binance (ej. pago directo a un cliente) dentro del ciclo activo."}
      </p>
      <label style="display:block;color:#aaa;font-size:12px;margin-bottom:4px;">Concepto</label>
      <input id="botCycleSaleConceptInput" type="text" placeholder="Ej: PayPal - Juan Pérez"
        style="width:100%;box-sizing:border-box;padding:10px;background:#071828;border:1px solid #1a3a5a;border-radius:6px;color:#fff;margin-bottom:12px;">
      <label style="display:block;color:#aaa;font-size:12px;margin-bottom:4px;">Monto en CLP</label>
      <input id="botCycleSaleAmountInput" type="text" inputmode="decimal" placeholder="Ej: 150.000" oninput="this.value=this.value.replace(/[^0-9]/g,'').replace(/\\B(?=(\\d{3})+(?!\\d))/g,'.');"
        style="width:100%;box-sizing:border-box;padding:10px;background:#071828;border:1px solid #1a3a5a;border-radius:6px;color:#fff;margin-bottom:8px;">
      <p id="botCycleSaleErr" style="color:#fca5a5;font-size:12px;margin-bottom:8px;display:none;"></p>
      <div style="display:flex;gap:10px;justify-content:flex-end;margin-top:8px;">
        <button onclick="document.getElementById('botCycleAddSaleModal').remove()"
          style="padding:10px 16px;background:#2a4a6a;color:#fff;border:none;border-radius:6px;cursor:pointer;">Cancelar</button>
        <button onclick="window.botCycleAddSaleConfirm()"
          style="padding:10px 16px;background:#00ff88;color:#000;border:none;border-radius:6px;cursor:pointer;font-weight:bold;">Agregar</button>
      </div>
    `);
    setTimeout(() => document.getElementById("botCycleSaleConceptInput")?.focus(), 50);
  };

  window.botCycleAddSaleConfirm = async function(){
    const errEl = document.getElementById("botCycleSaleErr");
    const showErr = (msg) => { if(errEl){ errEl.textContent = msg; errEl.style.display = "block"; } };
    const concept = (document.getElementById("botCycleSaleConceptInput")?.value || "").trim();
    const amountClp = Number((document.getElementById("botCycleSaleAmountInput")?.value || "").replace(/[^0-9]/g, ""));
    if(!concept){ showErr("Ingresa un concepto"); return; }
    if(!amountClp || amountClp <= 0){ showErr("Ingresa un monto válido"); return; }
    try{
      const res = await fetch("/api/p2p/cycle/status?label=" + encodeURIComponent(botActiveLabel || "ONZE") + "&exchange=" + encodeURIComponent(botSelectedExchange || "binance") + "&side=" + encodeURIComponent(window.botCycleSideFilter || "SELL"), { credentials:"include" });
      const status = await res.json();
      if(!status?.ok || !status?.active){ showErr("No hay ciclo activo"); return; }
      const addRes = await fetch("/api/p2p/cycle/manual-sale", {
        method:"POST", credentials:"include",
        headers:{"Content-Type":"application/json"},
        body: JSON.stringify({ cycleId: status.active.id, concept, amountClp })
      });
      const addData = await addRes.json();
      if(!addData.ok){ showErr(addData.error || "Error al agregar venta manual"); return; }
      document.getElementById("botCycleAddSaleModal")?.remove();
      botCycleRefresh();
    }catch(e){ showErr("Error al agregar venta manual"); }
  };

  window.botCycleClose = function(){
    const lbl = botActiveLabel || "ONZE";
    const currentExchange = botSelectedExchange || "binance";
    const side = window.botCycleSideFilter || "SELL";
    // Bug real confirmado en vivo (dic 2026): este modal esperaba (await) a
    // que /api/p2p/cycle/status respondiera para el exchange actual Y, para
    // Venta, a otras hasta 4 llamadas más en paralelo (Binance hace una
    // consulta EN VIVO a la API de Binance por cada llamada -- ver
    // computeCycleOrderStats) ANTES de siquiera mostrar el modal. El panel
    // ya tiene estos mismos totales pintados en pantalla (botCycleRefresh los
    // actualiza solo, como mucho hace 12s, o al instante tras cualquier
    // acción real) -- no hace falta pedirlos de nuevo para mostrar el mismo
    // número. Se usa directo lo que ya está en el DOM (instantáneo) y el
    // modal se abre sin esperar nada de red; el chequeo de "¿cerrar también
    // en otro exchange?" (el único que de verdad necesita red) se hace
    // DESPUÉS, de fondo, y se agrega al modal ya abierto cuando esté listo.
    const totalUsdt = document.getElementById("botCycleUsdt")?.textContent || "—";
    const totalClp = document.getElementById("botCycleTotalClp")?.textContent?.replace(/^\$/, "") || "—";
    const closeModalTitle = side === "BUY" ? "■ Cerrar ciclo de compra" : "■ Cerrar ciclo de ventas";

    // Pedido explícito del usuario (oct 2026): poder elegir, en el momento de
    // cerrar, cuáles OTROS exchanges cerrar junto con este -- antes solo se
    // preguntaba Binance<->Bybit, uno detrás del otro con un cartel aparte, y
    // OKX quedaba afuera por completo. El exchange desde el que se abre este
    // cartel SIEMPRE se cierra (no tiene casilla); los otros 2 -- si tienen
    // un ciclo de venta activo -- aparecen como casillas opcionales, sin
    // marcar por defecto, y el usuario decide a cuáles suma el cierre. Solo
    // aplica a Venta (Compra se queda igual que antes, sin esta opción).
    const showExtraCheck = side === "SELL";

    botCycleModalShell("botCycleCloseModal", closeModalTitle, `
      <p style="color:#aaa;font-size:13px;margin-bottom:16px;">
        Se calcularán los totales finales de este ciclo y quedará archivado.
      </p>
      <div style="display:flex;gap:8px;margin-bottom:16px;">
        <div class="bot-cycle-tile" style="flex:1;"><div class="bot-cycle-tile-label">USDT vendidos</div><div class="bot-cycle-tile-value">${totalUsdt}</div></div>
        <div class="bot-cycle-tile" style="flex:1;border-color:rgba(0,212,255,.25);"><div class="bot-cycle-tile-label">Total CLP</div><div class="bot-cycle-tile-value" style="color:#00d4ff;">$${totalClp}</div></div>
      </div>
      <div id="botCycleCloseExtraWrap">${showExtraCheck ? `<p style="color:#64748b;font-size:12px;margin:14px 0 6px;">Revisando si hay otra cuenta con ciclo activo…</p>` : ""}</div>
      <p id="botCycleCloseErr" style="color:#fca5a5;font-size:12px;margin:8px 0;display:none;"></p>
      <div style="display:flex;gap:10px;justify-content:flex-end;margin-top:14px;">
        <button onclick="document.getElementById('botCycleCloseModal').remove()"
          style="padding:10px 16px;background:#2a4a6a;color:#fff;border:none;border-radius:6px;cursor:pointer;">Cancelar</button>
        <button onclick="window.botCycleCloseConfirm()"
          style="padding:10px 16px;background:rgba(239,68,68,.85);color:#fff;border:none;border-radius:6px;cursor:pointer;font-weight:bold;">Cerrar ciclo</button>
      </div>
    `);

    if (showExtraCheck) botCycleLoadCloseExtraChecks(currentExchange);
  };

  // Separado de botCycleClose (dic 2026) para que el modal se pueda abrir sin
  // esperar esto -- ver comentario arriba. Actualiza #botCycleCloseExtraWrap
  // adentro del modal una vez que las respuestas llegan, solo si el modal
  // sigue abierto (el usuario pudo haberlo cerrado mientras tanto).
  async function botCycleLoadCloseExtraChecks(currentExchange){
    // dic 2026, pedido explícito del usuario (reemplaza el criterio
    // anterior): antes acá se chequeaban LAS DOS etiquetas (ONZE y ZINPLE)
    // para cada exchange, a propósito, para no dejar plata huérfana sin
    // ofrecer cerrarla junto. El usuario confirmó en vivo que esto no es lo
    // que quiere: mirando la pestaña ZINPLE (desde Bybit u OKX), aparecía
    // igual una opción de "Binance · ONZE" mezclada en el cartel de cierre.
    // Ahora se respeta SOLO la pestaña activa (botActiveLabel), para TODOS
    // los exchanges -- igual que "Iniciar ciclo" (ver
    // botCycleLoadStartExtraChecks, mismo cambio). Un ciclo de Binance ONZE
    // que necesite cerrarse se cierra directo desde su propia pestaña
    // Binance/ONZE -- sigue existiendo, solo que ya no aparece mezclado acá.
    const activeTabLabel = botActiveLabel || "ONZE";
    const candidates = [];
    ["binance", "bybit", "okx"].forEach(ex => {
      if (ex === currentExchange) return;
      candidates.push({ exchange: ex, label: activeTabLabel });
    });
    const checks = await Promise.all(candidates.map(async ({ exchange: ex, label: exLabel }) => {
      try{
        const r = await fetch("/api/p2p/cycle/status?label=" + encodeURIComponent(exLabel) + "&exchange=" + encodeURIComponent(ex) + "&side=SELL&basicOnly=1", { credentials:"include" });
        const d = await r.json();
        return (d?.ok && d?.active) ? { exchange: ex, label: exLabel, cycle: d.active } : null;
      }catch(e){ return null; }
    }));
    const wrap = document.getElementById("botCycleCloseExtraWrap");
    if (!wrap) return; // el usuario ya cerró el modal -- no hay nada que actualizar

    // Pedido explícito del usuario (dic 2026): una cuenta con ciclo activo
    // pero en $0 (ej. Binance·ONZE, sin credenciales activas hace meses,
    // nunca va a acumular nada) es puro ruido en esta lista -- no aporta
    // nada marcarla para cerrar junto. Se filtra acá, DESPUÉS de calcular
    // el monto real de cada una (nunca antes de chequear status.active --
    // seguimos necesitando saber si existe para no ocultar una que sí
    // tenga plata real en $0 por casualidad... pero $0 real tampoco
    // cambia nada al cerrarla, así que no hay pérdida de información).
    const activeWithClp = checks.filter(Boolean).map(a => ({
      ...a,
      clpNum: Math.round(Number(a.cycle.totalBinanceClp || 0) + Number(a.cycle.totalManualClp || 0)),
    })).filter(a => a.clpNum > 0);
    if (!activeWithClp.length) { wrap.innerHTML = ""; return; }
    const rows = activeWithClp.map(a => {
      const name = a.exchange.charAt(0).toUpperCase() + a.exchange.slice(1);
      const clp = a.clpNum.toLocaleString();
      return `<label style="display:flex;align-items:center;gap:8px;padding:8px 10px;background:rgba(28,29,36,.4);border:1px solid rgba(148,163,184,.12);border-radius:8px;margin-bottom:6px;cursor:pointer;">
        <input type="checkbox" class="botCycleCloseAlsoCheck" value="${a.exchange}" data-label="${escHtml(a.label)}" style="width:16px;height:16px;">
        <span style="flex:1;font-size:13px;color:#e2e8f0;">${name} · ${escHtml(a.label)}</span>
        <span style="font-size:12px;color:#00d4ff;font-weight:700;">$${clp}</span>
      </label>`;
    }).join("");
    wrap.innerHTML = `
      <p style="color:#94a3b8;font-size:12px;margin:14px 0 6px;">También tienen un ciclo de ventas activo. ¿Cerrar también?</p>
      ${rows}
    `;
  }

  window.botCycleCloseConfirm = async function(){
    const errEl = document.getElementById("botCycleCloseErr");
    const closedExchange = botSelectedExchange || "binance";
    const closedLabel = botActiveLabel || "ONZE";
    const closedSide = window.botCycleSideFilter || "SELL";
    const extraTargets = Array.from(document.querySelectorAll(".botCycleCloseAlsoCheck:checked")).map(el => ({ exchange: el.value, label: el.getAttribute("data-label") || "ONZE" }));
    const targets = [{ exchange: closedExchange, label: closedLabel }, ...extraTargets];
    const closedCycles = [];
    // Bug real confirmado en vivo (dic 2026): cerrando varias cuentas juntas,
    // un POST sin ningún límite de tiempo (ej. Bybit) podía quedarse
    // esperando una respuesta que nunca llega -- el cartel se quedaba
    // "pegado" para siempre, sin ningún mensaje, aunque la cuenta anterior
    // del loop (ej. OKX) ya se hubiera cerrado de verdad. Se agrega un
    // límite de 20s por pedido (igual que ya se hizo para "Iniciar Ciclo")
    // y feedback visual en el botón -- SIGUE siendo secuencial a propósito
    // (no Promise.all): cada POST toca el motor de capacity del mismo
    // tenant, mandarlos todos a la vez multiplicaría las chances de
    // pisarse con el motor automático corriendo de fondo.
    const confirmBtn = document.querySelector('[onclick="window.botCycleCloseConfirm()"]');
    if(confirmBtn){ confirmBtn.disabled = true; confirmBtn.textContent = "Cerrando..."; }
    try{
      for (const target of targets) {
        const controller = new AbortController();
        const timer = setTimeout(() => controller.abort(), 20000);
        let res, data;
        try{
          res = await fetch("/api/p2p/cycle/close", {
            method:"POST", credentials:"include",
            headers:{"Content-Type":"application/json"},
            body: JSON.stringify({ label: target.label, exchange: target.exchange, side: closedSide }),
            signal: controller.signal,
          });
          data = await res.json();
        } finally {
          clearTimeout(timer);
        }
        if(!data.ok){
          const prefix = target.exchange !== closedExchange ? (target.exchange.charAt(0).toUpperCase() + target.exchange.slice(1) + ": ") : "";
          if(errEl){ errEl.textContent = prefix + (data.error || "Error al cerrar ciclo"); errEl.style.display = "block"; }
          // Lo que ya se cerró en este loop queda cerrado (no hay rollback) --
          // se refleja igual para que el usuario vea qué sí se alcanzó a
          // cerrar antes del error.
          if(confirmBtn){ confirmBtn.disabled = false; confirmBtn.textContent = "Cerrar ciclo"; }
          if (closedCycles.length) botCycleRefresh();
          return;
        }
        closedCycles.push({ exchange: target.exchange, label: target.label, cycle: data.cycle });
      }
      document.getElementById("botCycleCloseModal")?.remove();
      window.botCycleShowCloseResult(closedCycles);
      botCycleRefresh();
    }catch(e){
      if(confirmBtn){ confirmBtn.disabled = false; confirmBtn.textContent = "Cerrar ciclo"; }
      const timedOut = e?.name === "AbortError";
      if(errEl){
        errEl.textContent = timedOut
          ? "Tardó demasiado y se canceló -- revisá si alguna cuenta ya quedó cerrada antes de reintentar."
          : "Error al cerrar ciclo";
        errEl.style.display = "block";
      }
      // Aunque el último intento se haya colgado/cancelado, lo que ya se
      // cerró antes en este mismo loop (ej. OKX) sí quedó guardado de
      // verdad en el servidor -- refrescar para que el panel lo refleje en
      // vez de dejarlo con el estado viejo hasta que el usuario recargue.
      if (closedCycles.length) botCycleRefresh();
    }
  };

  function botCycleOrderRow(label, orderNumber, clp){
    if(!orderNumber) return `<div class="bot-cycle-tile" style="flex:1;"><div class="bot-cycle-tile-label">${label}</div><div class="bot-cycle-tile-value" style="font-size:12px;color:#64748b;">Sin órdenes</div></div>`;
    return `<div class="bot-cycle-tile" style="flex:1;">
      <div class="bot-cycle-tile-label">${label}</div>
      <div class="bot-cycle-tile-value" style="font-size:12px;">#${escHtml(String(orderNumber))}</div>
      <div style="font-size:12px;color:#fbbf24;font-weight:700;margin-top:2px;">$${Math.round(Number(clp || 0)).toLocaleString()}</div>
    </div>`;
  }

  // Acepta tanto un solo ciclo cerrado (objeto) como una lista de
  // { exchange, label, cycle } -- cierre múltiple (oct 2026, ver
  // botCycleCloseConfirm): cada exchange cerrado se muestra en su propio
  // bloque, uno debajo del otro, con su propio USDT/CLP/primera/última orden.
  window.botCycleShowCloseResult = function(cycleOrList){
    const entries = Array.isArray(cycleOrList)
      ? cycleOrList
      : [{ exchange: botSelectedExchange || "binance", label: botActiveLabel || "ONZE", cycle: cycleOrList }];
    const blocks = entries.map(({ exchange, label, cycle }) => {
      const totalUsdt = Number(cycle.totalUsdt || 0).toFixed(2);
      const totalClp = Math.round(Number(cycle.totalBinanceClp || 0) + Number(cycle.totalManualClp || 0)).toLocaleString();
      const name = exchange.charAt(0).toUpperCase() + exchange.slice(1);
      const heading = entries.length > 1
        ? `<div style="font-size:12px;font-weight:700;color:#00ff88;text-transform:uppercase;letter-spacing:.3px;margin-bottom:8px;">${name} · ${escHtml(label)}</div>`
        : "";
      return `<div style="${entries.length > 1 ? "padding:12px;background:rgba(28,29,36,.4);border:1px solid rgba(148,163,184,.1);border-radius:10px;margin-bottom:10px;" : ""}">
        ${heading}
        <div style="display:flex;gap:8px;margin-bottom:10px;">
          <div class="bot-cycle-tile" style="flex:1;"><div class="bot-cycle-tile-label">USDT vendidos</div><div class="bot-cycle-tile-value">${totalUsdt}</div></div>
          <div class="bot-cycle-tile" style="flex:1;border-color:rgba(0,212,255,.25);"><div class="bot-cycle-tile-label">Total CLP</div><div class="bot-cycle-tile-value" style="color:#00d4ff;">$${totalClp}</div></div>
        </div>
        <div style="display:flex;gap:8px;">
          ${botCycleOrderRow("Primera orden", cycle.firstOrderNumber, cycle.firstOrderClp)}
          ${botCycleOrderRow("Última orden", cycle.lastOrderNumber, cycle.lastOrderClp)}
        </div>
      </div>`;
    }).join("");
    const title = entries.length > 1 ? `✅ ${entries.length} ciclos cerrados` : "✅ Ciclo cerrado";
    botCycleModalShell("botCycleResultModal", title, `
      <div style="margin-bottom:6px;">${blocks}</div>
      <div style="display:flex;justify-content:flex-end;">
        <button onclick="document.getElementById('botCycleResultModal').remove()"
          style="padding:10px 16px;background:#00ff88;color:#000;border:none;border-radius:6px;cursor:pointer;font-weight:bold;">Cerrar</button>
      </div>
    `);
  };

  let botCycleHistoryCache = [];

  window.botCycleShowHistory = async function(){
    // Soporte Venezuela (dic 2026): para VES el "historial de ciclos" ES el
    // historial de capacitys VES completados -- ya existe y ya muestra
    // ganancia por capacity (ver openCompletedCapacitiesModal, filtra por
    // window.botActivePair). No tiene sentido pedir /api/p2p/cycle/status
    // (ese endpoint no sabe de VES).
    if((window.botActivePair || "CLP") === "VES"){
      if(typeof window.openCompletedCapacitiesModal === "function") window.openCompletedCapacitiesModal();
      return;
    }
    const lbl = botActiveLabel || "ONZE";
    let cycles = [];
    try{
      const res = await fetch("/api/p2p/cycle/status?historyOnly=1&label=" + encodeURIComponent(lbl) + "&exchange=" + encodeURIComponent(botSelectedExchange || "binance") + "&side=" + encodeURIComponent(window.botCycleSideFilter || "SELL"), { credentials:"include" });
      const data = await res.json();
      cycles = data?.recent || [];
    }catch(e){}
    botCycleHistoryCache = cycles;
    const exLabel = (botSelectedExchange || "binance").charAt(0).toUpperCase() + (botSelectedExchange || "binance").slice(1);
    const rows = cycles.length ? cycles.map(c => {
      const totalClp = Math.round(Number(c.totalBinanceClp || 0) + Number(c.totalManualClp || 0)).toLocaleString();
      const binanceClp = Math.round(Number(c.totalBinanceClp || 0)).toLocaleString();
      const manualClp = Math.round(Number(c.totalManualClp || 0)).toLocaleString();
      const dateFmt = (d) => d ? new Date(d).toLocaleDateString("es-CL", { day: "2-digit", month: "2-digit" }) : "—";
      const timeFmt = (d) => d ? new Date(d).toLocaleTimeString("es-CL", { hour: "2-digit", minute: "2-digit" }) : "—";
      const sameDay = c.startTime && c.endTime && dateFmt(c.startTime) === dateFmt(c.endTime);
      const dateRangeLabel = sameDay
        ? `${dateFmt(c.startTime)} · ${timeFmt(c.startTime)} → ${timeFmt(c.endTime)}`
        : `${dateFmt(c.startTime)} ${timeFmt(c.startTime)} → ${dateFmt(c.endTime)} ${timeFmt(c.endTime)}`;
      return `<div style="background:rgba(28,29,36,.5);border:1px solid rgba(148,163,184,.1);border-radius:10px;padding:12px;margin-bottom:10px;">
        <div style="display:flex;justify-content:space-between;align-items:flex-start;gap:8px;margin-bottom:10px;">
          <div>
            <div style="font-size:10px;color:#64748b;font-weight:600;text-transform:uppercase;letter-spacing:.3px;">Ciclo #${c.displayNumber ?? c.id}</div>
            <div style="font-size:12px;color:#cbd5e1;margin-top:2px;">${dateRangeLabel}</div>
          </div>
          <div style="display:flex;gap:6px;flex-shrink:0;">
            <button onclick="window.botCycleShowDetail(${c.id})" title="Ver detalle completo"
              style="padding:5px 9px;background:rgba(0,212,255,.14);border:1px solid rgba(0,212,255,.3);color:#5fd4ff;border-radius:6px;cursor:pointer;font-size:12px;">👁</button>
            <button onclick="window.botCycleDelete(${c.id})" title="Eliminar este ciclo"
              style="padding:5px 9px;background:rgba(239,68,68,.14);border:1px solid rgba(239,68,68,.3);color:#fca5a5;border-radius:6px;cursor:pointer;font-size:12px;">🗑</button>
          </div>
        </div>
        <div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(90px,1fr));gap:6px;margin-bottom:10px;">
          <div class="bot-cycle-tile" style="padding:7px 10px;"><div class="bot-cycle-tile-label">USDT</div><div class="bot-cycle-tile-value" style="font-size:13px;">${Number(c.totalUsdt || 0).toFixed(2)}</div></div>
          <div class="bot-cycle-tile" style="padding:7px 10px;"><div class="bot-cycle-tile-label">CLP ${exLabel}</div><div class="bot-cycle-tile-value" style="font-size:13px;">$${binanceClp}</div></div>
          <div class="bot-cycle-tile" style="padding:7px 10px;"><div class="bot-cycle-tile-label">CLP Manual</div><div class="bot-cycle-tile-value" style="font-size:13px;">$${manualClp}</div></div>
          <div class="bot-cycle-tile" style="padding:7px 10px;border-color:rgba(0,212,255,.25);"><div class="bot-cycle-tile-label">Total CLP</div><div class="bot-cycle-tile-value" style="font-size:13px;color:#00d4ff;">$${totalClp}</div></div>
        </div>
        <div style="display:flex;justify-content:space-between;font-size:11px;color:#64748b;border-top:1px solid rgba(148,163,184,.08);padding-top:8px;">
          <span>Primera: <strong style="color:#94a3b8;">#${escHtml(String(c.firstOrderNumber || "—"))}</strong></span>
          <span>Última: <strong style="color:#94a3b8;">#${escHtml(String(c.lastOrderNumber || "—"))}</strong></span>
        </div>
      </div>`;
    }).join("") : `<p style="color:#64748b;font-size:13px;">Todavía no hay ciclos cerrados para ${escHtml(botSelectedExchange === "binance" ? lbl : exLabel)}.</p>`;
    const historyModalTitle = window.botCycleSideFilter === "BUY" ? "📜 Historial de ciclos (Compra)" : "📜 Historial de ciclos (Venta)";
    botCycleModalShell("botCycleHistoryModal", historyModalTitle, `
      <div style="max-height:440px;overflow-y:auto;margin-bottom:16px;">${rows}</div>
      <div style="display:flex;justify-content:space-between;">
        ${cycles.length ? `<button onclick="window.botCycleDeleteAll()"
          style="padding:10px 16px;background:rgba(239,68,68,.14);border:1px solid rgba(239,68,68,.3);color:#fca5a5;border-radius:6px;cursor:pointer;font-weight:700;">Vaciar historial</button>` : `<span></span>`}
        <button onclick="document.getElementById('botCycleHistoryModal').remove()"
          style="padding:10px 16px;background:#2a4a6a;color:#fff;border:none;border-radius:6px;cursor:pointer;">Cerrar</button>
      </div>
    `);
  };

  // "Exportar Compras" (sep 2026, pedido explícito del usuario): su
  // trabajadora necesita facturar todo lo que entra por Compra y para eso
  // necesita buscar/descargar las compras reales (con número de orden) de
  // un rango de fechas -- no solo del ciclo activo, un rango puede cruzar
  // varios ciclos ya cerrados. Solo para Compra (pedido explícito: "la
  // venta como está ya está bien"). El backend (buy-export/route.ts) ya
  // junta y filtra las órdenes de todos los ciclos de Compra que caigan en
  // el rango -- acá solo se pide, se muestra, y se arma el CSV.
  window.botCycleExportBuy = function(){
    const today = new Date();
    const first = new Date(today.getFullYear(), today.getMonth(), 1);
    const pad = (n) => String(n).padStart(2, "0");
    const toIsoDate = (d) => d.getFullYear() + "-" + pad(d.getMonth() + 1) + "-" + pad(d.getDate());
    botCycleModalShell("botCycleExportModal", "⬇️ Exportar Compras", `
      <p style="color:#aaa;font-size:13px;margin-bottom:14px;">
        Busca las compras reales (con número de orden) de un rango de fechas, para llevar la contabilidad. No incluye compras manuales.
      </p>
      <div style="display:flex;gap:8px;margin-bottom:12px;">
        <div style="flex:1;">
          <label style="display:block;color:#aaa;font-size:12px;margin-bottom:4px;">Desde</label>
          <input id="botCycleExportFrom" type="date" value="${toIsoDate(first)}"
            style="width:100%;box-sizing:border-box;padding:9px;background:#071828;border:1px solid #1a3a5a;border-radius:6px;color:#fff;">
        </div>
        <div style="flex:1;">
          <label style="display:block;color:#aaa;font-size:12px;margin-bottom:4px;">Hasta</label>
          <input id="botCycleExportTo" type="date" value="${toIsoDate(today)}"
            style="width:100%;box-sizing:border-box;padding:9px;background:#071828;border:1px solid #1a3a5a;border-radius:6px;color:#fff;">
        </div>
      </div>
      <button onclick="window.botCycleExportSearch()" class="btn small" style="width:100%;margin-bottom:14px;font-weight:700;">🔍 Buscar</button>
      <div id="botCycleExportResults"></div>
      <div style="display:flex;justify-content:flex-end;margin-top:14px;">
        <button onclick="document.getElementById('botCycleExportModal').remove()"
          style="padding:10px 16px;background:#2a4a6a;color:#fff;border:none;border-radius:6px;cursor:pointer;">Cerrar</button>
      </div>
    `);
    window.botCycleExportSearch();
  };

  window.__botCycleExportData = null;
  window.botCycleExportSearch = async function(){
    const resEl = document.getElementById("botCycleExportResults");
    if(!resEl) return;
    const fromStr = document.getElementById("botCycleExportFrom")?.value;
    const toStr = document.getElementById("botCycleExportTo")?.value;
    if(!fromStr || !toStr){ resEl.innerHTML = "<p style='color:#fca5a5;font-size:12px;'>Elige ambas fechas.</p>"; return; }
    const fromMs = new Date(fromStr + "T00:00:00").getTime();
    const toMs = new Date(toStr + "T23:59:59.999").getTime();
    if(!(toMs >= fromMs)){ resEl.innerHTML = "<p style='color:#fca5a5;font-size:12px;'>El rango de fechas es inválido.</p>"; return; }
    resEl.innerHTML = "<p style='color:#64748b;font-size:12px;'>Buscando...</p>";
    try{
      const url = "/api/p2p/cycle/buy-export?label=" + encodeURIComponent(botActiveLabel || "ONZE") + "&exchange=" + encodeURIComponent(botSelectedExchange || "binance") + "&from=" + fromMs + "&to=" + toMs;
      const r = await fetch(url, { credentials:"include" });
      const data = await r.json();
      if(!data?.ok){ resEl.innerHTML = "<p style='color:#fca5a5;font-size:12px;'>" + escHtml(data?.error || "Error al buscar") + "</p>"; return; }
      window.__botCycleExportData = data;
      if(!data.orders || !data.orders.length){
        resEl.innerHTML = "<p style='color:#64748b;font-size:12px;'>No hay compras en ese rango.</p>";
        return;
      }
      const rows = data.orders.map(o => {
        const d = o.createTime ? new Date(o.createTime).toLocaleString("es-CL", { day:"2-digit", month:"2-digit", year:"numeric", hour:"2-digit", minute:"2-digit" }) : "—";
        return "<div style='display:flex;justify-content:space-between;gap:8px;padding:6px 10px;border-bottom:1px solid rgba(148,163,184,.08);font-size:11px;'>" +
          "<span style='color:#94a3b8;'>" + d + "</span>" +
          "<span style='color:#cbd5e1;'>#" + escHtml(String(o.orderNumber)) + "</span>" +
          "<span style='color:#e2e8f0;'>" + Number(o.amount || 0).toFixed(2) + " USDT</span>" +
          "<span style='color:#34d399;font-weight:700;'>$" + Math.round(Number(o.totalPrice || 0)).toLocaleString() + "</span>" +
        "</div>";
      }).join("");
      resEl.innerHTML = `
        <div style="max-height:260px;overflow-y:auto;border:1px solid rgba(148,163,184,.12);border-radius:8px;background:rgba(8,15,28,.35);margin-bottom:10px;">${rows}</div>
        <div style="display:grid;grid-template-columns:repeat(3,1fr);gap:8px;margin-bottom:12px;">
          <div class="bot-cycle-tile"><div class="bot-cycle-tile-label">Órdenes</div><div class="bot-cycle-tile-value">${data.count}</div></div>
          <div class="bot-cycle-tile"><div class="bot-cycle-tile-label">Total USDT</div><div class="bot-cycle-tile-value">${Number(data.totalUsdt || 0).toFixed(2)}</div></div>
          <div class="bot-cycle-tile" style="border-color:rgba(0,212,255,.25);"><div class="bot-cycle-tile-label">Total CLP</div><div class="bot-cycle-tile-value" style="color:#00d4ff;">$${Math.round(Number(data.totalClp || 0)).toLocaleString()}</div></div>
        </div>
        <button onclick="window.botCycleExportDownloadCsv()" class="btn small" style="width:100%;font-weight:700;background:linear-gradient(135deg,#059669,#047857);border:none;color:#fff;">⬇ Descargar CSV</button>
      `;
    }catch(e){
      resEl.innerHTML = "<p style='color:#fca5a5;font-size:12px;'>Error al buscar.</p>";
    }
  };

  // El CSV se arma en el navegador a partir de los mismos datos que ya
  // trajo la búsqueda -- no hace falta un endpoint aparte ni una librería de
  // Excel: un .csv con BOM se abre directo en Excel (tildes y ñ incluidos)
  // y es exactamente lo que pidió el usuario: número de orden, USDT, CLP,
  // más el total CLP al final.
  window.botCycleExportDownloadCsv = function(){
    const data = window.__botCycleExportData;
    if(!data || !data.orders || !data.orders.length) return;
    const fromStr = document.getElementById("botCycleExportFrom")?.value || "";
    const toStr = document.getElementById("botCycleExportTo")?.value || "";
    const esc = (v) => '"' + String(v).replace(/"/g, '""') + '"';
    const lines = [["Fecha", "Numero de orden", "USDT", "CLP"].map(esc).join(",")];
    data.orders.forEach(o => {
      const d = o.createTime ? new Date(o.createTime).toLocaleString("es-CL") : "";
      lines.push([d, o.orderNumber || "", Number(o.amount || 0).toFixed(2), Math.round(Number(o.totalPrice || 0))].map(esc).join(","));
    });
    lines.push(["", "", "", ""].map(esc).join(","));
    lines.push(["TOTAL", "", Number(data.totalUsdt || 0).toFixed(2), Math.round(Number(data.totalClp || 0))].map(esc).join(","));
    const csv = "﻿" + lines.join("\r\n");
    const blob = new Blob([csv], { type: "text/csv;charset=utf-8;" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = "compras_" + (botActiveLabel || "ONZE") + "_" + fromStr + "_a_" + toStr + ".csv";
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(url);
  };

  // Contabilidad VES (dic 2026, pedido explícito del usuario, para su
  // declaración anual de impuestos en Venezuela): mismo patrón que
  // botCycleExportBuy/Search/DownloadCsv de arriba (CLP), pero leyendo
  // /api/p2p/ves-accounting-export -- Entrada = vendo USDT, me entran Bs.
  // Salida = compro USDT, pago con Bs. Ver el comentario completo de esa
  // definición en el endpoint.
  //
  // Pedido explícito del usuario (10 dic 2026): mostrar Entradas y Salidas
  // en dos columnas separadas, no todo mezclado en una sola lista
  // cronológica -- más fácil de leer para su declaración.
  window.botCycleVesAccounting = function(){
    const today = new Date();
    const first = new Date(today.getFullYear(), today.getMonth(), 1);
    const pad = (n) => String(n).padStart(2, "0");
    const toIsoDate = (d) => d.getFullYear() + "-" + pad(d.getMonth() + 1) + "-" + pad(d.getDate());
    botCycleModalShell("botCycleVesAccountingModal", "📊 Contabilidad VES", `
      <p style="color:#aaa;font-size:13px;margin-bottom:14px;">
        Entradas (vendo USDT, recibo Bs) y Salidas (compro USDT, pago Bs) en el rango, con número de orden, USDT y VES de cada una -- para tu declaración mensual/anual.
      </p>
      <div style="display:flex;gap:8px;margin-bottom:12px;">
        <div style="flex:1;">
          <label style="display:block;color:#aaa;font-size:12px;margin-bottom:4px;">Desde</label>
          <input id="botCycleVesAcctFrom" type="date" value="${toIsoDate(first)}"
            style="width:100%;box-sizing:border-box;padding:9px;background:#071828;border:1px solid #1a3a5a;border-radius:6px;color:#fff;">
        </div>
        <div style="flex:1;">
          <label style="display:block;color:#aaa;font-size:12px;margin-bottom:4px;">Hasta</label>
          <input id="botCycleVesAcctTo" type="date" value="${toIsoDate(today)}"
            style="width:100%;box-sizing:border-box;padding:9px;background:#071828;border:1px solid #1a3a5a;border-radius:6px;color:#fff;">
        </div>
      </div>
      <button onclick="window.botCycleVesAccountingSearch()" class="btn small" style="width:100%;margin-bottom:14px;font-weight:700;">🔍 Buscar</button>
      <div id="botCycleVesAcctResults"></div>
      <div style="display:flex;justify-content:flex-end;margin-top:14px;">
        <button onclick="document.getElementById('botCycleVesAccountingModal').remove()"
          style="padding:10px 16px;background:#2a4a6a;color:#fff;border:none;border-radius:6px;cursor:pointer;">Cerrar</button>
      </div>
    `);
    window.botCycleVesAccountingSearch();
  };

  window.__botCycleVesAcctData = null;
  window.botCycleVesAccountingSearch = async function(){
    const resEl = document.getElementById("botCycleVesAcctResults");
    if(!resEl) return;
    const fromStr = document.getElementById("botCycleVesAcctFrom")?.value;
    const toStr = document.getElementById("botCycleVesAcctTo")?.value;
    if(!fromStr || !toStr){ resEl.innerHTML = "<p style='color:#fca5a5;font-size:12px;'>Elige ambas fechas.</p>"; return; }
    const fromMs = new Date(fromStr + "T00:00:00").getTime();
    const toMs = new Date(toStr + "T23:59:59.999").getTime();
    if(!(toMs >= fromMs)){ resEl.innerHTML = "<p style='color:#fca5a5;font-size:12px;'>El rango de fechas es inválido.</p>"; return; }
    resEl.innerHTML = "<p style='color:#64748b;font-size:12px;'>Buscando...</p>";
    try{
      const url = "/api/p2p/ves-accounting-export?from=" + fromMs + "&to=" + toMs;
      const r = await fetch(url, { credentials:"include" });
      const data = await r.json();
      if(!data?.ok){ resEl.innerHTML = "<p style='color:#fca5a5;font-size:12px;'>" + escHtml(data?.error || "Error al buscar") + "</p>"; return; }
      window.__botCycleVesAcctData = data;
      if(!data.rows || !data.rows.length){
        resEl.innerHTML = "<p style='color:#64748b;font-size:12px;'>Sin movimientos VES en ese rango.</p>";
        return;
      }
      const renderRow = (row) => {
        const d = row.date ? new Date(row.date).toLocaleString("es-CL", { day:"2-digit", month:"2-digit", year:"numeric", hour:"2-digit", minute:"2-digit" }) : "—";
        return "<div style='padding:7px 10px;border-bottom:1px solid rgba(148,163,184,.08);font-size:11px;'>" +
          "<div style='color:#94a3b8;'>" + d + "</div>" +
          "<div style='color:#cbd5e1;overflow-wrap:anywhere;'>" + escHtml(row.referencia) + "</div>" +
          "<div style='display:flex;justify-content:space-between;margin-top:2px;'>" +
            "<span style='color:#e2e8f0;'>" + Number(row.usdt || 0).toFixed(2) + " USDT</span>" +
            "<span style='color:#fbbf24;font-weight:700;'>" + Math.round(Number(row.ves || 0)).toLocaleString("es-CL") + " VES</span>" +
          "</div>" +
        "</div>";
      };
      const entradas = data.rows.filter(r => r.tipo === "Entrada");
      const salidas = data.rows.filter(r => r.tipo === "Salida");
      const entradasHtml = entradas.length ? entradas.map(renderRow).join("") : "<p style='color:#64748b;font-size:11px;padding:10px;'>Sin entradas en este rango.</p>";
      const salidasHtml = salidas.length ? salidas.map(renderRow).join("") : "<p style='color:#64748b;font-size:11px;padding:10px;'>Sin salidas en este rango.</p>";
      const t = data.totals || {};
      resEl.innerHTML = `
        <div style="display:flex;gap:10px;margin-bottom:10px;">
          <div style="flex:1;min-width:0;">
            <div style="font-weight:700;color:#34d399;font-size:11px;text-transform:uppercase;letter-spacing:.3px;margin-bottom:6px;">↓ Entradas (${entradas.length})</div>
            <div style="max-height:260px;overflow-y:auto;border:1px solid rgba(52,211,153,.2);border-radius:8px;background:rgba(8,15,28,.35);">${entradasHtml}</div>
          </div>
          <div style="flex:1;min-width:0;">
            <div style="font-weight:700;color:#fb7185;font-size:11px;text-transform:uppercase;letter-spacing:.3px;margin-bottom:6px;">↑ Salidas (${salidas.length})</div>
            <div style="max-height:260px;overflow-y:auto;border:1px solid rgba(251,113,133,.2);border-radius:8px;background:rgba(8,15,28,.35);">${salidasHtml}</div>
          </div>
        </div>
        <div style="display:grid;grid-template-columns:repeat(3,1fr);gap:8px;margin-bottom:12px;">
          <div class="bot-cycle-tile"><div class="bot-cycle-tile-label">Entradas VES</div><div class="bot-cycle-tile-value" style="color:#34d399;">${Math.round(Number(t.entradaVes || 0)).toLocaleString("es-CL")}</div></div>
          <div class="bot-cycle-tile"><div class="bot-cycle-tile-label">Salidas VES</div><div class="bot-cycle-tile-value" style="color:#fb7185;">${Math.round(Number(t.salidaVes || 0)).toLocaleString("es-CL")}</div></div>
          <div class="bot-cycle-tile" style="border-color:rgba(0,212,255,.25);"><div class="bot-cycle-tile-label">Neto VES</div><div class="bot-cycle-tile-value" style="color:#00d4ff;">${Math.round(Number(t.netoVes || 0)).toLocaleString("es-CL")}</div></div>
        </div>
        <div style="display:flex;gap:8px;">
          <button onclick="window.botCycleVesAccountingDownloadXlsx()" class="btn small" style="flex:1;font-weight:700;background:linear-gradient(135deg,#059669,#047857);border:none;color:#fff;">⬇ Excel</button>
          <button onclick="window.botCycleVesAccountingDownloadCsv()" class="btn small" style="flex:1;font-weight:700;background:#1e3a52;border:1px solid rgba(148,163,184,.25);color:#fff;">⬇ CSV</button>
        </div>
      `;
    }catch(e){
      resEl.innerHTML = "<p style='color:#fca5a5;font-size:12px;'>Error al buscar.</p>";
    }
  };

  // Generador de .xlsx real, sin librerías externas (pedido explícito del
  // usuario, dic 2026: "es posible que esto se convierta en un excel?").
  // Un .xlsx es un .zip con unos XML adentro -- se arma el zip a mano con
  // compresión "stored" (sin comprimir, válido igual por spec de ZIP) y los
  // 5 archivos mínimos que Excel/Numbers necesitan para abrirlo. Mismo
  // criterio que getImageDimensions en binance-adapter.ts: escribir el
  // formato a mano en vez de sumar una dependencia nueva para esto.
  function onzeCrc32(bytes){
    if(!onzeCrc32._table){
      const t = new Uint32Array(256);
      for(let n = 0; n < 256; n++){
        let c = n;
        for(let k = 0; k < 8; k++) c = (c & 1) ? (0xEDB88320 ^ (c >>> 1)) : (c >>> 1);
        t[n] = c >>> 0;
      }
      onzeCrc32._table = t;
    }
    let crc = 0xFFFFFFFF;
    for(let i = 0; i < bytes.length; i++) crc = onzeCrc32._table[(crc ^ bytes[i]) & 0xFF] ^ (crc >>> 8);
    return (crc ^ 0xFFFFFFFF) >>> 0;
  }
  function onzeDosDateTime(d){
    d = d || new Date();
    const dosTime = ((d.getHours() & 0x1F) << 11) | ((d.getMinutes() & 0x3F) << 5) | (Math.floor(d.getSeconds() / 2) & 0x1F);
    const dosDate = (((d.getFullYear() - 1980) & 0x7F) << 9) | (((d.getMonth() + 1) & 0xF) << 5) | (d.getDate() & 0x1F);
    return { dosTime, dosDate };
  }
  function buildZipStored(files, mimeType){
    const encoder = new TextEncoder();
    const { dosTime, dosDate } = onzeDosDateTime();
    const localParts = [];
    const centralParts = [];
    let offset = 0;
    for(const f of files){
      const nameBytes = encoder.encode(f.name);
      const data = f.data;
      const crc = onzeCrc32(data);
      const size = data.length;
      const local = new Uint8Array(30 + nameBytes.length);
      const lv = new DataView(local.buffer);
      lv.setUint32(0, 0x04034b50, true);
      lv.setUint16(4, 20, true);
      lv.setUint16(6, 0, true);
      lv.setUint16(8, 0, true);
      lv.setUint16(10, dosTime, true);
      lv.setUint16(12, dosDate, true);
      lv.setUint32(14, crc, true);
      lv.setUint32(18, size, true);
      lv.setUint32(22, size, true);
      lv.setUint16(26, nameBytes.length, true);
      lv.setUint16(28, 0, true);
      local.set(nameBytes, 30);
      localParts.push(local, data);

      const central = new Uint8Array(46 + nameBytes.length);
      const cv = new DataView(central.buffer);
      cv.setUint32(0, 0x02014b50, true);
      cv.setUint16(4, 20, true);
      cv.setUint16(6, 20, true);
      cv.setUint16(8, 0, true);
      cv.setUint16(10, 0, true);
      cv.setUint16(12, dosTime, true);
      cv.setUint16(14, dosDate, true);
      cv.setUint32(16, crc, true);
      cv.setUint32(20, size, true);
      cv.setUint32(24, size, true);
      cv.setUint16(28, nameBytes.length, true);
      cv.setUint16(30, 0, true);
      cv.setUint16(32, 0, true);
      cv.setUint16(34, 0, true);
      cv.setUint16(36, 0, true);
      cv.setUint32(38, 0, true);
      cv.setUint32(42, offset, true);
      central.set(nameBytes, 46);
      centralParts.push(central);

      offset += local.length + data.length;
    }
    const centralOffset = offset;
    const centralSize = centralParts.reduce((s, p) => s + p.length, 0);
    const end = new Uint8Array(22);
    const ev = new DataView(end.buffer);
    ev.setUint32(0, 0x06054b50, true);
    ev.setUint16(4, 0, true);
    ev.setUint16(6, 0, true);
    ev.setUint16(8, files.length, true);
    ev.setUint16(10, files.length, true);
    ev.setUint32(12, centralSize, true);
    ev.setUint32(16, centralOffset, true);
    ev.setUint16(20, 0, true);
    return new Blob([...localParts, ...centralParts, end], { type: mimeType || "application/zip" });
  }
  function onzeXmlEsc(s){
    return String(s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&apos;");
  }
  function onzeColLetter(n){
    let s = "", num = n + 1;
    while(num > 0){
      const rem = (num - 1) % 26;
      s = String.fromCharCode(65 + rem) + s;
      num = Math.floor((num - 1) / 26);
    }
    return s;
  }
  // Índices de estilo de xl/styles.xml (ver buildVesXlsxStylesXml) -- cada
  // uno es una entrada de <cellXfs>. Una celda "estilizada" se representa
  // como {v: valor, s: índice} en vez de un valor plano; buildXlsxBlobFromRows
  // soporta ambas formas, y el export a CSV simplemente ignora el estilo.
  const VES_XLSX_STYLE = {
    title: 1, sectionEntradas: 2, sectionSalidas: 3, colHeader: 4,
    resumenHeader: 5, boldLabel: 6, numVes: 7, numUsdt: 8, numVesBold: 9,
  };
  function vesCell(v, s){ return { v, s }; }

  function buildVesXlsxStylesXml(){
    return '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
      + '<styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">'
      + '<numFmts count="2">'
        + '<numFmt numFmtId="164" formatCode="#,##0"/>'
        + '<numFmt numFmtId="165" formatCode="#,##0.00"/>'
      + '</numFmts>'
      + '<fonts count="3">'
        + '<font><sz val="11"/><name val="Calibri"/></font>'
        + '<font><b/><sz val="11"/><name val="Calibri"/></font>'
        + '<font><b/><sz val="14"/><name val="Calibri"/></font>'
      + '</fonts>'
      + '<fills count="6">'
        + '<fill><patternFill patternType="none"/></fill>'
        + '<fill><patternFill patternType="gray125"/></fill>'
        + '<fill><patternFill patternType="solid"><fgColor rgb="FFD1FAE5"/><bgColor indexed="64"/></patternFill></fill>'
        + '<fill><patternFill patternType="solid"><fgColor rgb="FFFCE4E4"/><bgColor indexed="64"/></patternFill></fill>'
        + '<fill><patternFill patternType="solid"><fgColor rgb="FFF1F5F9"/><bgColor indexed="64"/></patternFill></fill>'
        + '<fill><patternFill patternType="solid"><fgColor rgb="FFDCEEFB"/><bgColor indexed="64"/></patternFill></fill>'
      + '</fills>'
      + '<borders count="2">'
        + '<border><left/><right/><top/><bottom/><diagonal/></border>'
        + '<border><left/><right/><top/><bottom style="thin"><color rgb="FF94A3B8"/></bottom><diagonal/></border>'
      + '</borders>'
      + '<cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs>'
      + '<cellXfs count="10">'
        + '<xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/>'
        + '<xf numFmtId="0" fontId="2" fillId="0" borderId="0" xfId="0" applyFont="1"/>'
        + '<xf numFmtId="0" fontId="1" fillId="2" borderId="0" xfId="0" applyFont="1" applyFill="1"/>'
        + '<xf numFmtId="0" fontId="1" fillId="3" borderId="0" xfId="0" applyFont="1" applyFill="1"/>'
        + '<xf numFmtId="0" fontId="1" fillId="4" borderId="1" xfId="0" applyFont="1" applyFill="1" applyBorder="1"/>'
        + '<xf numFmtId="0" fontId="1" fillId="5" borderId="0" xfId="0" applyFont="1" applyFill="1"/>'
        + '<xf numFmtId="0" fontId="1" fillId="0" borderId="0" xfId="0" applyFont="1"/>'
        + '<xf numFmtId="164" fontId="0" fillId="0" borderId="0" xfId="0" applyNumberFormat="1"/>'
        + '<xf numFmtId="165" fontId="0" fillId="0" borderId="0" xfId="0" applyNumberFormat="1"/>'
        + '<xf numFmtId="164" fontId="1" fillId="0" borderId="0" xfId="0" applyFont="1" applyNumberFormat="1"/>'
      + '</cellXfs>'
      + '<cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles>'
      + '</styleSheet>';
  }

  function buildXlsxBlobFromRows(rows, merges){
    let rowsXml = "";
    rows.forEach((row, rIdx) => {
      const r = rIdx + 1;
      let cellsXml = "";
      row.forEach((cell, cIdx) => {
        let val = cell, styleIdx = 0;
        if(cell && typeof cell === "object" && "v" in cell){ val = cell.v; styleIdx = cell.s || 0; }
        if(val === null || val === undefined || val === "") return;
        const ref = onzeColLetter(cIdx) + r;
        const sAttr = styleIdx ? ` s="${styleIdx}"` : "";
        if(typeof val === "number" && isFinite(val)){
          cellsXml += `<c r="${ref}"${sAttr}><v>${val}</v></c>`;
        }else{
          cellsXml += `<c r="${ref}"${sAttr} t="inlineStr"><is><t xml:space="preserve">${onzeXmlEsc(val)}</t></is></c>`;
        }
      });
      if(cellsXml) rowsXml += `<row r="${r}">${cellsXml}</row>`;
    });
    const cols = `<cols><col min="1" max="1" width="24" customWidth="1"/><col min="2" max="2" width="24" customWidth="1"/><col min="3" max="3" width="12" customWidth="1"/><col min="4" max="4" width="16" customWidth="1"/></cols>`;
    const mergeCellsXml = (merges && merges.length) ? `<mergeCells count="${merges.length}">${merges.map(ref => `<mergeCell ref="${ref}"/>`).join("")}</mergeCells>` : "";
    const sheet = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">${cols}<sheetData>${rowsXml}</sheetData>${mergeCellsXml}</worksheet>`;
    const contentTypes = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/><Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/><Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/></Types>`;
    const rootRels = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/></Relationships>`;
    const workbook = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets><sheet name="Contabilidad VES" sheetId="1" r:id="rId1"/></sheets></workbook>`;
    const workbookRels = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/><Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/></Relationships>`;
    const encoder = new TextEncoder();
    return buildZipStored([
      { name: "[Content_Types].xml", data: encoder.encode(contentTypes) },
      { name: "_rels/.rels", data: encoder.encode(rootRels) },
      { name: "xl/workbook.xml", data: encoder.encode(workbook) },
      { name: "xl/_rels/workbook.xml.rels", data: encoder.encode(workbookRels) },
      { name: "xl/styles.xml", data: encoder.encode(buildVesXlsxStylesXml()) },
      { name: "xl/worksheets/sheet1.xml", data: encoder.encode(sheet) },
    ], "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet");
  }

  // Pedido explícito del usuario (10 dic 2026): Entradas y Salidas separadas
  // en secciones propias (no mezcladas por fecha) con un resumen entre las
  // dos, un título legible con el nombre real del negocio ("AKI Transfer",
  // no un slug técnico), poder elegir el formato de descarga (Excel o CSV)
  // en vez de quedar casado a uno solo, y que el Excel se vea ordenado
  // (encabezados en negrita, secciones con color, columnas con ancho
  // legible) en vez de texto plano sin formato -- se arman las mismas
  // filas una sola vez y cada botón las vuelca en su propio formato.
  function buildVesAccountingSheetRows(){
    const data = window.__botCycleVesAcctData;
    if(!data || !data.rows || !data.rows.length) return null;
    const fromStr = document.getElementById("botCycleVesAcctFrom")?.value || "";
    const toStr = document.getElementById("botCycleVesAcctTo")?.value || "";
    const prettyDate = (isoYmd) => {
      const parts = String(isoYmd).split("-");
      return parts.length === 3 ? parts[2] + "/" + parts[1] + "/" + parts[0] : isoYmd;
    };
    const entradas = data.rows.filter(r => r.tipo === "Entrada");
    const salidas = data.rows.filter(r => r.tipo === "Salida");
    const t = data.totals || {};
    const fmtDate = (iso) => iso ? new Date(iso).toLocaleString("es-VE") : "";

    const S = VES_XLSX_STYLE;
    const sheetRows = [];
    const merges = [];
    const pushMergedLabel = (text, style) => {
      merges.push("A" + (sheetRows.length + 1) + ":D" + (sheetRows.length + 1));
      sheetRows.push([vesCell(text, style)]);
    };

    pushMergedLabel("Contabilidad AKI Transfer — Desde " + prettyDate(fromStr) + " Hasta " + prettyDate(toStr), S.title);
    sheetRows.push([]);
    pushMergedLabel("ENTRADAS (vendo USDT, recibo Bs)", S.sectionEntradas);
    sheetRows.push([vesCell("Fecha", S.colHeader), vesCell("Referencia", S.colHeader), vesCell("USDT", S.colHeader), vesCell("VES", S.colHeader)]);
    entradas.forEach(row => sheetRows.push([fmtDate(row.date), row.referencia || "", vesCell(Number(row.usdt || 0), S.numUsdt), vesCell(Math.round(Number(row.ves || 0)), S.numVes)]));
    sheetRows.push(["", vesCell("Total Entradas", S.boldLabel), "", vesCell(Math.round(Number(t.entradaVes || 0)), S.numVesBold)]);
    sheetRows.push([]);
    pushMergedLabel("SALIDAS (compro USDT, pago Bs)", S.sectionSalidas);
    sheetRows.push([vesCell("Fecha", S.colHeader), vesCell("Referencia", S.colHeader), vesCell("USDT", S.colHeader), vesCell("VES", S.colHeader)]);
    salidas.forEach(row => sheetRows.push([fmtDate(row.date), row.referencia || "", vesCell(Number(row.usdt || 0), S.numUsdt), vesCell(Math.round(Number(row.ves || 0)), S.numVes)]));
    sheetRows.push(["", vesCell("Total Salidas", S.boldLabel), "", vesCell(Math.round(Number(t.salidaVes || 0)), S.numVesBold)]);
    sheetRows.push([]);
    pushMergedLabel("RESUMEN", S.resumenHeader);
    sheetRows.push([vesCell("Entradas VES", S.boldLabel), "", "", vesCell(Math.round(Number(t.entradaVes || 0)), S.numVesBold)]);
    sheetRows.push([vesCell("Salidas VES", S.boldLabel), "", "", vesCell(Math.round(Number(t.salidaVes || 0)), S.numVesBold)]);
    sheetRows.push([vesCell("Neto VES", S.boldLabel), "", "", vesCell(Math.round(Number(t.netoVes || 0)), S.numVesBold)]);

    return { sheetRows, merges, fromStr, toStr };
  }

  window.botCycleVesAccountingDownloadXlsx = function(){
    const built = buildVesAccountingSheetRows();
    if(!built) return;
    const blob = buildXlsxBlobFromRows(built.sheetRows, built.merges);
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = "AKI_Transfer_contabilidad_ves_" + built.fromStr + "_a_" + built.toStr + ".xlsx";
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(url);
  };

  window.botCycleVesAccountingDownloadCsv = function(){
    const built = buildVesAccountingSheetRows();
    if(!built) return;
    const plain = (cell) => (cell && typeof cell === "object" && "v" in cell) ? cell.v : cell;
    const esc = (v) => '"' + String(v ?? "").replace(/"/g, '""') + '"';
    const lines = built.sheetRows.map(row => row.map(plain).map(esc).join(","));
    const csvContent = "﻿" + lines.join("\r\n");
    const blob = new Blob([csvContent], { type: "text/csv;charset=utf-8;" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = "AKI_Transfer_contabilidad_ves_" + built.fromStr + "_a_" + built.toStr + ".csv";
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(url);
  };

  window.botCycleShowDetail = async function(id){
    const c = botCycleHistoryCache.find(x => x.id === id);
    if(!c){ onzeAlert("No se encontró el detalle de este ciclo."); return; }
    const totalClp = Math.round(Number(c.totalBinanceClp || 0) + Number(c.totalManualClp || 0));
    const start = c.startTime ? new Date(c.startTime).toLocaleString() : "—";
    const end = c.endTime ? new Date(c.endTime).toLocaleString() : "—";
    const durationMs = (c.startTime && c.endTime) ? (new Date(c.endTime) - new Date(c.startTime)) : null;
    const durationLabel = durationMs != null ? formatDurationMs(durationMs) : "—";
    const manualSales = c.manualSales || [];
    const manualRows = manualSales.length ? manualSales.map(s => `
      <div style="display:flex;justify-content:space-between;padding:5px 0;border-bottom:1px solid rgba(148,163,184,.08);font-size:12px;">
        <span>${escHtml(s.concept)}</span>
        <span style="color:#fbbf24;font-weight:700;">$${Math.round(Number(s.amountClp)).toLocaleString()}</span>
      </div>`).join("") : `<p style="color:#64748b;font-size:12px;">Sin ventas manuales en este ciclo.</p>`;
    const cuentaTag = botSelectedExchange === "binance" ? (c.label || "ONZE") : botSelectedExchange.toUpperCase();
    const exLabelDetail = (botSelectedExchange || "binance").charAt(0).toUpperCase() + (botSelectedExchange || "binance").slice(1);
    botCycleModalShell("botCycleDetailModal", `📋 Detalle del ciclo #${c.displayNumber ?? c.id}`, `
      <div style="display:flex;flex-direction:column;gap:4px;margin-bottom:14px;font-size:12px;color:#94a3b8;">
        <div><strong style="color:#e2e8f0;">Cuenta:</strong> ${escHtml(cuentaTag)}</div>
        <div><strong style="color:#e2e8f0;">Inicio:</strong> ${start}</div>
        <div><strong style="color:#e2e8f0;">Fin:</strong> ${end}</div>
        <div><strong style="color:#e2e8f0;">Duración:</strong> ${durationLabel}</div>
      </div>
      <div style="display:grid;grid-template-columns:1fr 1fr;gap:8px;margin-bottom:14px;">
        <div class="bot-cycle-tile"><div class="bot-cycle-tile-label">USDT vendidos</div><div class="bot-cycle-tile-value">${Number(c.totalUsdt || 0).toFixed(2)}</div></div>
        <div class="bot-cycle-tile" style="border-color:rgba(0,212,255,.25);"><div class="bot-cycle-tile-label">Total CLP</div><div class="bot-cycle-tile-value" style="color:#00d4ff;">$${totalClp.toLocaleString()}</div></div>
        <div class="bot-cycle-tile"><div class="bot-cycle-tile-label">CLP ${exLabelDetail}</div><div class="bot-cycle-tile-value">$${Math.round(Number(c.totalBinanceClp || 0)).toLocaleString()}</div></div>
        <div class="bot-cycle-tile"><div class="bot-cycle-tile-label">CLP manual</div><div class="bot-cycle-tile-value">$${Math.round(Number(c.totalManualClp || 0)).toLocaleString()}</div></div>
      </div>
      <div style="display:flex;gap:8px;margin-bottom:14px;">
        ${botCycleOrderRow("Primera orden", c.firstOrderNumber, c.firstOrderClp)}
        ${botCycleOrderRow("Última orden", c.lastOrderNumber, c.lastOrderClp)}
      </div>
      <div style="margin-bottom:16px;">
        <div style="font-weight:700;color:#cbd5e1;margin-bottom:6px;font-size:11px;text-transform:uppercase;letter-spacing:.3px;">Ventas manuales (${manualSales.length})</div>
        <div style="max-height:150px;overflow-y:auto;">${manualRows}</div>
      </div>
      <div style="margin-bottom:16px;">
        <div style="font-weight:700;color:#cbd5e1;margin-bottom:6px;font-size:11px;text-transform:uppercase;letter-spacing:.3px;">Órdenes del ciclo</div>
        <div id="botCycleDetailOrdersList" style="max-height:220px;overflow-y:auto;">
          <p style="color:#64748b;font-size:12px;">Cargando órdenes...</p>
        </div>
      </div>
      <div style="display:flex;justify-content:flex-end;">
        <button onclick="document.getElementById('botCycleDetailModal').remove()"
          style="padding:10px 16px;background:#2a4a6a;color:#fff;border:none;border-radius:6px;cursor:pointer;">Cerrar</button>
      </div>
    `);

    // Las órdenes reales del ciclo NUNCA se guardaron en la base de datos
    // (P2PCycle solo tiene totales + primera/última orden) -- se recalculan
    // en vivo pidiéndolas a este endpoint nuevo, igual que ya se hace para
    // el ciclo activo. Se carga aparte (no bloquea la apertura del modal)
    // porque puede tardar unos segundos en paginar el historial de Binance.
    //
    // Bug real (sep 2026): este bloque de detalle usaba el mismo id
    // "botCycleOrdersList" que ya existe en la vista del ciclo ACTIVO
    // (siempre presente en el fondo de la página). getElementById devuelve
    // el PRIMERO en orden del documento -- como ese otro está antes en la
    // página, el fetch de acá actualizaba el elemento equivocado y este
    // modal se quedaba pegado en "Cargando órdenes..." para siempre. Se
    // renombró el id del modal a "botCycleDetailOrdersList" (único) para
    // que ya no choque.
    try {
      // Timeout de seguridad -- caso real (ago 2026): sin esto, si la
      // petición se demoraba de más (navegador ocupado con el polling del
      // bot cada ~300ms, o Binance lento) el modal se quedaba en "Cargando
      // órdenes..." para siempre, sin ningún error ni forma de reintentar.
      const abortCtrl = new AbortController();
      const timeoutId = setTimeout(() => abortCtrl.abort(), 15000);
      let ordersRes;
      try {
        ordersRes = await fetch("/api/p2p/cycle/orders?id=" + encodeURIComponent(id), { credentials: "include", signal: abortCtrl.signal });
      } finally {
        clearTimeout(timeoutId);
      }
      const ordersData = await ordersRes.json();
      const listEl = document.getElementById("botCycleDetailOrdersList");
      if (!listEl) return; // el usuario ya cerró el modal
      if (!ordersData?.ok) {
        listEl.innerHTML = `<p style="color:#f87171;font-size:12px;">No se pudo cargar la lista de órdenes.</p>`;
        return;
      }
      const orders = ordersData.orders || [];
      if (!orders.length) {
        listEl.innerHTML = `<p style="color:#64748b;font-size:12px;">Sin órdenes registradas en este ciclo.</p>`;
        return;
      }
      listEl.innerHTML = orders.map(o => `
        <div style="display:flex;justify-content:space-between;align-items:center;padding:6px 0;border-bottom:1px solid rgba(148,163,184,.08);font-size:12px;">
          <div>
            <div style="color:#e2e8f0;font-family:monospace;">${escHtml(String(o.orderNumber || "—"))}</div>
            <div style="color:#64748b;font-size:10px;">${o.createTime ? new Date(o.createTime).toLocaleString() : "—"}</div>
          </div>
          <div style="text-align:right;">
            <div style="color:#00d4ff;font-weight:700;">$${Math.round(Number(o.totalPrice) || 0).toLocaleString()}</div>
            <div style="color:#94a3b8;font-size:10px;">${Number(o.amount || 0).toFixed(2)} USDT</div>
          </div>
        </div>`).join("");
    } catch (e) {
      const listEl = document.getElementById("botCycleDetailOrdersList");
      if (listEl) listEl.innerHTML = `<p style="color:#f87171;font-size:12px;">No se pudo cargar la lista de órdenes.</p>`;
    }
  };

  function formatDurationMs(ms){
    if(!Number.isFinite(ms) || ms < 0) return "—";
    const totalMin = Math.floor(ms / 60000);
    const h = Math.floor(totalMin / 60);
    const m = totalMin % 60;
    if(h > 0) return `${h}h ${m}min`;
    return `${m}min`;
  }

  window.botCycleDelete = async function(id){
    if(!(await onzeConfirm("¿Eliminar este ciclo del historial? No se puede deshacer."))) return;
    try{
      const res = await fetch("/api/p2p/cycle/delete", {
        method:"POST", credentials:"include",
        headers:{"Content-Type":"application/json"},
        body: JSON.stringify({ id })
      });
      const data = await res.json();
      if(!data.ok){ onzeAlert(data.error || "No se pudo eliminar"); return; }
      window.botCycleShowHistory();
    }catch(e){ onzeAlert("Error al eliminar"); }
  };

  window.botCycleDeleteAll = async function(){
    const lbl = botActiveLabel || "ONZE";
    if(!(await onzeConfirm(`¿Vaciar TODO el historial de ciclos cerrados de ${lbl}? No se puede deshacer.`))) return;
    try{
      const res = await fetch("/api/p2p/cycle/delete", {
        method:"POST", credentials:"include",
        headers:{"Content-Type":"application/json"},
        body: JSON.stringify({ all: true, label: lbl, exchange: botSelectedExchange || "binance", side: window.botCycleSideFilter || "SELL" })
      });
      const data = await res.json();
      if(!data.ok){ onzeAlert(data.error || "No se pudo vaciar"); return; }
      window.botCycleShowHistory();
    }catch(e){ onzeAlert("Error al vaciar historial"); }
  };

  // Botón "Sacar del ciclo" (ago 2026): saca una venta puntual del ciclo
  // activo, queda apartada sin contar en ningún ciclo hasta que se inicie el
  // próximo (ver /api/p2p/cycle/set-aside y start/route.ts).
  window.botCycleSetAside = async function(orderNumber, amount, totalPrice, createTime){
    if(!(await onzeConfirm("¿Sacar esta venta del ciclo activo? Queda apartada hasta que inicies el próximo ciclo."))) return;
    try{
      const res = await fetch("/api/p2p/cycle/set-aside", {
        method: "POST", credentials: "include",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ orderNumber, amount, totalPrice, createTime, label: botActiveLabel || "ONZE", exchange: botSelectedExchange || "binance", side: window.botCycleSideFilter || "SELL" }),
      });
      const data = await res.json();
      if(!data.ok){ onzeAlert(data.error || "No se pudo sacar la venta"); return; }
      botCycleRefresh();
    }catch(e){ onzeAlert("Error al sacar la venta"); }
  };

  window.botCycleToggleSetAsideList = function(){
    const el = document.getElementById("botCycleSetAsideList");
    if(!el) return;
    if(el.style.display === "none"){
      el.style.display = "block";
      window.botCycleLoadSetAsideList();
    }else{
      el.style.display = "none";
    }
  };

  window.botCycleLoadSetAsideList = async function(){
    const el = document.getElementById("botCycleSetAsideList");
    if(!el) return;
    el.innerHTML = "<div style='padding:8px;font-size:11px;color:#94a3b8;'>Cargando...</div>";
    try{
      const lbl = botActiveLabel || "ONZE";
      const ex = botSelectedExchange || "binance";
      const res = await fetch("/api/p2p/cycle/set-aside?label=" + encodeURIComponent(lbl) + "&exchange=" + encodeURIComponent(ex) + "&side=" + encodeURIComponent(window.botCycleSideFilter || "SELL"), { credentials: "include" });
      const data = await res.json();
      const orders = data?.orders || [];
      if(!orders.length){
        el.innerHTML = "<div style='padding:8px;font-size:11px;color:#94a3b8;'>Sin ventas apartadas.</div>";
        return;
      }
      el.innerHTML = orders.map(o => {
        const dateStr = o.createTime ? new Date(o.createTime).toLocaleString("es-CL", { day:"2-digit", month:"2-digit", hour:"2-digit", minute:"2-digit" }) : "—";
        return "<div style='display:flex;justify-content:space-between;align-items:center;padding:7px 10px;border-bottom:1px solid rgba(251,191,36,.12);font-size:11px;'>" +
          "<span style='color:#94a3b8;'>" + dateStr + "</span>" +
          "<span style='color:#e2e8f0;'>" + Number(o.amount || 0).toFixed(2) + " USDT</span>" +
          "<span style='color:#fbbf24;font-weight:700;'>$" + Math.round(Number(o.totalPrice || 0)).toLocaleString() + "</span>" +
          "<span style='display:flex;gap:5px;'>" +
          "<button onclick=\"window.botCycleReturnSetAside(" + o.id + ")\" title='Devolver al ciclo activo' style='background:linear-gradient(145deg,#06200f,#030f08);border:1px solid rgba(52,211,153,.35);color:#aef7d4;border-radius:6px;padding:2px 7px;font-size:10px;cursor:pointer;'>Devolver</button>" +
          "<button onclick=\"window.botCycleDiscardSetAside(" + o.id + ")\" title='Eliminar (no la reclama ningún ciclo)' style='background:rgba(239,68,68,.12);border:1px solid rgba(239,68,68,.3);color:#fca5a5;border-radius:6px;padding:2px 7px;font-size:10px;cursor:pointer;'>🗑️</button>" +
          "</span>" +
        "</div>";
      }).join("");
    }catch(e){
      el.innerHTML = "<div style='padding:8px;font-size:11px;color:#f87171;'>Error al cargar.</div>";
    }
  };

  window.botCycleReturnSetAside = async function(id){
    try{
      await fetch("/api/p2p/cycle/set-aside?id=" + id, { method: "DELETE", credentials: "include" });
      window.botCycleLoadSetAsideList();
      botCycleRefresh();
    }catch(e){ onzeAlert("Error al devolver la venta"); }
  };

  window.botCycleDiscardSetAside = async function(id){
    if(!(await onzeConfirm("¿Eliminar esta venta apartada? No se sumará a este ciclo ni al próximo -- no se puede deshacer."))) return;
    try{
      await fetch("/api/p2p/cycle/set-aside?id=" + id + "&mode=discard", { method: "DELETE", credentials: "include" });
      window.botCycleLoadSetAsideList();
      botCycleRefresh();
    }catch(e){ onzeAlert("Error al eliminar la venta"); }
  };

  function initP2PBot(){
    try{ console.log("[P2P Bot] init started"); }catch(e){}

    addP2PBotStyles();
    buildP2PBotView();
    // Corrige el botón ONZE/ZINPLE que aparece resaltado por defecto en el HTML
    // (venía "active" hardcodeado en el template) — recién ahora existen los
    // botones en el DOM, por eso este ajuste no puede ir antes de esta línea.
    // Sin esto, el botón ONZE se ve seleccionado aunque en realidad se esté
    // mostrando la cuenta ZINPLE (que sí puede estar corriendo), y parece que
    // "ONZE está ejecutando" cuando en verdad son datos de ZINPLE.
    document.querySelectorAll(".bot-acct-btn").forEach(function(b){
      b.classList.toggle("active", b.getAttribute("data-label") === botActiveLabel);
    });
    // Mismo ajuste que arriba, para el switcher CLP/VES (oct 2026, soporte VES).
    document.querySelectorAll(".bot-pair-btn[data-pair]").forEach(function(b){
      b.classList.toggle("active", b.getAttribute("data-pair") === botActivePair);
    });
    addP2PBotNavButton();
    setTimeout(function(){ window.botSelectExchange('binance'); }, 100);
    setTimeout(window.botRefreshExchange, 500);
    setTimeout(botCycleRefresh, 800);
    setTimeout(function(){
      var chatCb = document.getElementById("botChatBotEnabled");
      var initEntry = getBotCycleEntry(botActiveLabel || "ONZE");
      if(chatCb?.checked && !initEntry.timer && !initEntry.chatTimer) botStartChatCycle();
    }, 1500);
    setTimeout(botInitSound, 1000);
  }

  if(document.readyState === "loading"){
    document.addEventListener("DOMContentLoaded", ()=>{
      setTimeout(initP2PBot, 500);
    });
  }else{
    setTimeout(initP2PBot, 500);
  }
})();
