// Escaparate animado de Inicio -- escena de "oficina" vigilada por cámara
// de seguridad, con 3 robots trabajando (dic 2026, pedido explícito del
// usuario: "esto quiero cambiarlo asi como a una escena donde estan varios
// bot trabajando... q sea dinamico uno camina el otro trabaja... es como q
// esta pantalla fuera la camara de seguridad de esa oficina imaginaria").
//
// Rehecha una vez más (mismo día) tras feedback del usuario: "se ve todo un
// poco desordenado... me imaginaba algo mas tipo video, 4k, cinematico".
// Dos cambios de fondo:
// 1) La escena ya NO cubre todo el hero -- vive en un recuadro tipo
//    "monitor" a la derecha (.onze-cctv-box-* en onze-panel.html), así que
//    nunca más pisa el texto/íconos de la izquierda (esa superposición era
//    la causa real del desorden, no el estilo del dibujo).
// 2) Más "cine" sin poder generar video real (no hay herramienta de
//    imagen/video fotorrealista conectada acá, así que se logra con
//    técnicas de luz: degradés con volumen en vez de rellenos planos,
//    resplandor ambiental de color detrás de cada robot, brillo del
//    monitor que se derrama sobre el escritorio/piso, y un leve
//    balanceo/zoom de cámara (muy sutil) en toda la escena para que se
//    sienta "video en vivo" y no una ilustración estática con sprites
//    moviéndose encima.
//
// Sigue siendo: 2 escritorios con monitores (Binance/Bybit, los 2 exchanges
// con bot de precios real) + un robot OKX que camina de un lado al otro
// (OKX no tiene bot de precios, solo ventas manuales -- el que "camina" en
// vez de trabajar en un monitor es intencional). El HUD de cámara (esquinas,
// REC, cronómetro) vive en el HTML/CSS (ver public/onze-panel.html,
// .onze-cctv-*) -- acá solo se dibuja la escena.
//
// Puramente visual/decorativo -- no toca ningún dato real, no llama a
// ninguna API, y no depende de nada del resto del panel: si este archivo
// fallara por completo, el resto de la web sigue funcionando exactamente
// igual (todo el código corre con chequeos de existencia de elementos).
(function () {
  "use strict";

  var reduceMotion = !!(window.matchMedia && window.matchMedia("(prefers-reduced-motion: reduce)").matches);
  var dpr = Math.max(1, window.devicePixelRatio || 1);

  // Crea la escena animada de "oficina" para el <canvas> con el id dado.
  // A diferencia de la versión anterior, el canvas YA NO se estira al
  // tamaño del padre (.hero completo) -- ahora mide su PROPIO recuadro
  // (definido por CSS vía top/right/bottom/left en .onze-hero-canvas),
  // que es el recuadro tipo "monitor" más chico a la derecha.
  function createOfficeScene(canvasId) {
    var canvas = null, ctx = null, rafId = null;
    var canvasW = 0, canvasH = 0;
    var startTime = null;

    function resizeCanvas() {
      if (!canvas) return;
      var rect = canvas.getBoundingClientRect();
      canvasW = Math.max(1, rect.width);
      canvasH = Math.max(1, rect.height);
      canvas.width = Math.round(canvasW * dpr);
      canvas.height = Math.round(canvasH * dpr);
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    }

    function roundRect(x, y, w, h, r) {
      ctx.beginPath();
      ctx.moveTo(x + r, y);
      ctx.arcTo(x + w, y, x + w, y + h, r);
      ctx.arcTo(x + w, y + h, x, y + h, r);
      ctx.arcTo(x, y + h, x, y, r);
      ctx.arcTo(x, y, x + w, y, r);
      ctx.closePath();
    }

    function hexToRgba(hex, a) {
      var m = /^#?([a-f\d]{2})([a-f\d]{2})([a-f\d]{2})$/i.exec(hex);
      if (!m) return "rgba(255,255,255," + a + ")";
      return "rgba(" + parseInt(m[1], 16) + "," + parseInt(m[2], 16) + "," + parseInt(m[3], 16) + "," + a + ")";
    }

    // Resplandor ambiental de color detrás de un punto (rim-light tipo
    // neón) -- se dibuja ANTES del elemento real para que quede detrás.
    function drawGlow(x, y, radius, accent, alpha) {
      var g = ctx.createRadialGradient(x, y, 0, x, y, radius);
      g.addColorStop(0, hexToRgba(accent, alpha));
      g.addColorStop(1, hexToRgba(accent, 0));
      ctx.fillStyle = g;
      ctx.fillRect(x - radius, y - radius, radius * 2, radius * 2);
    }

    // Robot simple: cabeza + cuerpo + antena + ojos que parpadean, con
    // degradé (da volumen en vez de verse plano) y resplandor ambiental
    // de color propio. "legs" (si viene con patas) se dibujan con un
    // vaivén para el ciclo de caminata; sin patas, el robot "flota"
    // apoyado sobre su escritorio.
    function drawRobot(x, y, scale, accent, t, opts) {
      opts = opts || {};
      var bodyW = 30 * scale, bodyH = 24 * scale;
      var headW = 22 * scale, headH = 18 * scale;
      var bob = Math.sin(t * 1.8 + (opts.phase || 0)) * 2 * scale;
      var cx = x, cy = y + bob;

      drawGlow(cx, cy - bodyH * 0.3, bodyW * 2.1, accent, 0.16);

      ctx.save();
      if (opts.flip) { ctx.translate(cx, 0); ctx.scale(-1, 1); ctx.translate(-cx, 0); }

      // sombra en el piso
      if (opts.legs) {
        ctx.beginPath();
        ctx.fillStyle = "rgba(0,0,0,.4)";
        ctx.ellipse(cx, y + bodyH * 0.95, bodyW * 0.55, 4 * scale, 0, 0, Math.PI * 2);
        ctx.fill();
      }

      // patas (solo robot caminante)
      if (opts.legs) {
        var swing = Math.sin(t * 9) * 0.5;
        ctx.strokeStyle = "#3a3d46";
        ctx.lineWidth = 4 * scale;
        ctx.lineCap = "round";
        ctx.beginPath();
        ctx.moveTo(cx - 7 * scale, cy + bodyH * 0.45);
        ctx.lineTo(cx - 7 * scale + swing * 6 * scale, cy + bodyH * 0.9);
        ctx.stroke();
        ctx.beginPath();
        ctx.moveTo(cx + 7 * scale, cy + bodyH * 0.45);
        ctx.lineTo(cx + 7 * scale - swing * 6 * scale, cy + bodyH * 0.9);
        ctx.stroke();
      }

      // cuerpo (degradé top-light para dar volumen, no plano)
      var bodyGrad = ctx.createLinearGradient(0, cy - bodyH / 2, 0, cy + bodyH / 2);
      bodyGrad.addColorStop(0, "#3d4049");
      bodyGrad.addColorStop(1, "#1d1f26");
      ctx.fillStyle = bodyGrad;
      ctx.strokeStyle = accent;
      ctx.lineWidth = 1.4 * scale;
      roundRect(cx - bodyW / 2, cy - bodyH / 2, bodyW, bodyH, 6 * scale);
      ctx.fill();
      ctx.stroke();

      // panel de pecho (tenue, color de acento, con leve brillo)
      ctx.fillStyle = hexToRgba(accent, 0.2);
      ctx.shadowColor = accent;
      ctx.shadowBlur = 4 * scale;
      roundRect(cx - bodyW * 0.32, cy - bodyH * 0.12, bodyW * 0.64, bodyH * 0.38, 2.5 * scale);
      ctx.fill();
      ctx.shadowBlur = 0;

      // cabeza (mismo degradé de volumen)
      var headY = cy - bodyH / 2 - headH * 0.72;
      var headGrad = ctx.createLinearGradient(0, headY - headH / 2, 0, headY + headH / 2);
      headGrad.addColorStop(0, "#44474f");
      headGrad.addColorStop(1, "#24262e");
      ctx.fillStyle = headGrad;
      ctx.strokeStyle = accent;
      roundRect(cx - headW / 2, headY - headH / 2, headW, headH, 5 * scale);
      ctx.fill();
      ctx.stroke();

      // antena
      ctx.beginPath();
      ctx.strokeStyle = accent;
      ctx.lineWidth = 1.2 * scale;
      ctx.moveTo(cx, headY - headH / 2);
      ctx.lineTo(cx, headY - headH / 2 - 7 * scale);
      ctx.stroke();
      ctx.beginPath();
      ctx.fillStyle = accent;
      ctx.arc(cx, headY - headH / 2 - 8 * scale, 1.6 * scale, 0, Math.PI * 2);
      ctx.fill();

      // ojos (parpadeo periódico)
      var blink = (Math.sin(t * 1.3 + (opts.phase || 0) * 3) > 0.985) ? 0.12 : 1;
      ctx.fillStyle = accent;
      ctx.shadowColor = accent;
      ctx.shadowBlur = 6 * scale;
      ctx.beginPath();
      ctx.ellipse(cx - 5 * scale, headY, 2.3 * scale, 2.3 * scale * blink, 0, 0, Math.PI * 2);
      ctx.fill();
      ctx.beginPath();
      ctx.ellipse(cx + 5 * scale, headY, 2.3 * scale, 2.3 * scale * blink, 0, 0, Math.PI * 2);
      ctx.fill();
      ctx.shadowBlur = 0;

      ctx.restore();
      return { cx: x, topY: headY - headH / 2 - bob };
    }

    function drawDesk(x, floorY, deskW, accent, t, phase) {
      var deskH = 9, legH = 22;

      // brillo del monitor derramándose sobre el escritorio/piso (detrás
      // de todo lo demás, sensación de luz real, no solo un recuadro)
      var glow = 0.55 + 0.35 * Math.max(0, Math.sin(t * 2.2 + phase));
      drawGlow(x, floorY - legH - deskH, deskW * 1.4, accent, 0.14 * glow);

      // patas
      ctx.strokeStyle = "rgba(148,163,184,.25)";
      ctx.lineWidth = 3;
      ctx.beginPath();
      ctx.moveTo(x - deskW / 2 + 6, floorY);
      ctx.lineTo(x - deskW / 2 + 6, floorY - legH);
      ctx.moveTo(x + deskW / 2 - 6, floorY);
      ctx.lineTo(x + deskW / 2 - 6, floorY - legH);
      ctx.stroke();
      // tablero (degradé leve)
      var deskGrad = ctx.createLinearGradient(0, floorY - legH - deskH, 0, floorY - legH);
      deskGrad.addColorStop(0, "#24272f");
      deskGrad.addColorStop(1, "#15171d");
      ctx.fillStyle = deskGrad;
      roundRect(x - deskW / 2, floorY - legH - deskH, deskW, deskH, 3);
      ctx.fill();
      ctx.strokeStyle = "rgba(148,163,184,.2)";
      ctx.lineWidth = 1;
      ctx.stroke();
      // monitor (parpadeo tipo "cotizando en vivo")
      var monW = deskW * 0.46, monH = deskW * 0.3;
      var monY = floorY - legH - deskH - monH;
      ctx.fillStyle = "#0a0c11";
      roundRect(x - monW / 2, monY, monW, monH, 3);
      ctx.fill();
      ctx.strokeStyle = hexToRgba(accent, 0.85);
      ctx.lineWidth = 1.2;
      ctx.shadowColor = accent;
      ctx.shadowBlur = 5;
      ctx.stroke();
      ctx.shadowBlur = 0;
      ctx.fillStyle = hexToRgba(accent, glow * 0.45);
      roundRect(x - monW / 2 + 2, monY + 2, monW - 4, monH - 4, 2);
      ctx.fill();
      return { x: x, screenTopY: monY };
    }

    // Globo de chat (el robot "cierra la venta por chat" de a ratos).
    function drawChatBubble(x, y, alpha) {
      if (alpha <= 0.02) return;
      ctx.save();
      ctx.globalAlpha = alpha;
      ctx.fillStyle = "#e2e8f0";
      roundRect(x - 15, y - 15, 30, 15, 5);
      ctx.fill();
      ctx.beginPath();
      ctx.moveTo(x - 4, y);
      ctx.lineTo(x, y + 6);
      ctx.lineTo(x + 2, y);
      ctx.closePath();
      ctx.fill();
      ctx.fillStyle = "#1c1d24";
      ctx.font = "700 9px system-ui";
      ctx.textAlign = "center";
      ctx.fillText("•••", x, y - 5);
      ctx.restore();
    }

    function drawScene(t) {
      ctx.clearRect(0, 0, canvasW, canvasH);

      // Leve balanceo/zoom de cámara, MUY sutil (como una cámara de
      // seguridad real que nunca está 100% quieta) -- sensación de video
      // en vivo en vez de ilustración estática con sprites encima.
      ctx.save();
      var driftX = Math.sin(t * 0.12) * canvasW * 0.006;
      var driftY = Math.cos(t * 0.09) * canvasH * 0.006;
      var driftZoom = 1 + Math.sin(t * 0.07) * 0.012;
      ctx.translate(canvasW / 2, canvasH / 2);
      ctx.scale(driftZoom, driftZoom);
      ctx.translate(-canvasW / 2 + driftX, -canvasH / 2 + driftY);

      var floorY = canvasH * 0.64;

      // pared
      var wallGrad = ctx.createLinearGradient(0, 0, 0, floorY);
      wallGrad.addColorStop(0, "#0c0e14");
      wallGrad.addColorStop(1, "#171a22");
      ctx.fillStyle = wallGrad;
      ctx.fillRect(0, 0, canvasW, floorY);

      // ventana con lucecitas de ciudad (arriba a la derecha)
      var winW = Math.min(110, canvasW * 0.26), winH = floorY * 0.4;
      var winX = canvasW * 0.94 - winW, winY = canvasH * 0.07;
      ctx.fillStyle = "#070910";
      roundRect(winX, winY, winW, winH, 6);
      ctx.fill();
      ctx.strokeStyle = "rgba(148,163,184,.25)";
      ctx.lineWidth = 2;
      ctx.stroke();
      for (var i = 0; i < 10; i++) {
        var lx = winX + 8 + (i * 23) % (winW - 14);
        var ly = winY + 8 + (i * 31) % (winH - 14);
        ctx.fillStyle = "rgba(255,221,150," + (0.2 + 0.4 * Math.abs(Math.sin(i * 12.9898))) + ")";
        ctx.fillRect(lx, ly, 2.4, 2.4);
      }

      // piso
      var floorGrad = ctx.createLinearGradient(0, floorY, 0, canvasH);
      floorGrad.addColorStop(0, "#12151c");
      floorGrad.addColorStop(1, "#080a0f");
      ctx.fillStyle = floorGrad;
      ctx.fillRect(0, floorY, canvasW, canvasH - floorY);
      ctx.strokeStyle = "rgba(148,163,184,.14)";
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(0, floorY);
      ctx.lineTo(canvasW, floorY);
      ctx.stroke();

      var deskW = Math.max(60, Math.min(110, canvasW * 0.22));
      var desk1X = canvasW * 0.27, desk2X = canvasW * 0.73;
      var binance = "#f0b90b", bybit = "#f7a600", okx = "#cbd5e1";

      var d1 = drawDesk(desk1X, floorY, deskW, binance, t, 0);
      var d2 = drawDesk(desk2X, floorY, deskW, bybit, t, 1.4);

      var scale = Math.max(0.75, Math.min(1.15, canvasW / 420));
      drawRobot(d1.x, d1.screenTopY + 17 * scale, scale, binance, t, { phase: 0 });
      var bybitInfo = drawRobot(d2.x, d2.screenTopY + 17 * scale, scale, bybit, t, { phase: 2.1 });

      // chat burbuja sobre el robot de Bybit cada ~6s, ~2s visible
      var cyclePos = (t % 6) / 6;
      var bubbleAlpha = cyclePos < 0.32 ? Math.min(1, (0.32 - cyclePos) / 0.08) * Math.min(1, cyclePos / 0.05) : 0;
      drawChatBubble(bybitInfo.cx + 13 * scale, bybitInfo.topY - 3, bubbleAlpha);

      // robot OKX caminando de un escritorio al otro (ping-pong)
      var walkMin = desk1X + deskW * 0.75, walkMax = desk2X - deskW * 0.75;
      var speed = 0.14;
      var raw = (t * speed) % 2;
      var pos = raw <= 1 ? raw : 2 - raw;
      var eased = pos * pos * (3 - 2 * pos);
      var walkX = walkMin + (walkMax - walkMin) * eased;
      var facingRight = raw <= 1;
      drawRobot(walkX, floorY - 18 * scale, scale * 0.9, okx, t, { legs: true, flip: !facingRight, phase: 4 });

      ctx.restore();
      rafId = requestAnimationFrame(loop);
    }

    function loop(now) {
      if (startTime === null) startTime = now;
      drawScene((now - startTime) / 1000);
    }

    function start() {
      if (!canvas) {
        canvas = document.getElementById(canvasId);
        if (!canvas) return;
        ctx = canvas.getContext("2d");
      }
      if (rafId) return; // ya corriendo
      resizeCanvas();
      if (reduceMotion) {
        drawScene(0);
        return;
      }
      rafId = requestAnimationFrame(loop);
    }

    function stop() {
      if (rafId) { cancelAnimationFrame(rafId); rafId = null; }
    }

    return {
      sync: function (active) { if (active) start(); else stop(); },
      resize: function (active) { if (active) resizeCanvas(); },
    };
  }

  // ── Inicio ──
  var heroNet = createOfficeScene("onzeHeroCanvas");

  // Cronómetro "REC" del HUD de cámara de seguridad (dic 2026) -- cuenta
  // desde que se cargó el panel, puramente decorativo, independiente de si
  // la vista Inicio está activa o no.
  (function initCctvTimer() {
    var startedAt = Date.now();
    function tick() {
      var el = document.getElementById("onzeCctvTimer");
      if (!el) return;
      var secs = Math.floor((Date.now() - startedAt) / 1000);
      var hh = String(Math.floor(secs / 3600)).padStart(2, "0");
      var mm = String(Math.floor((secs % 3600) / 60)).padStart(2, "0");
      var ss = String(secs % 60).padStart(2, "0");
      el.textContent = hh + ":" + mm + ":" + ss;
    }
    tick();
    setInterval(tick, 1000);
  })();

  function isInicioActive() {
    var view = document.getElementById("view-inicio");
    return !!(view && view.classList.contains("active") && document.visibilityState === "visible");
  }

  function syncHero() { heroNet.sync(isInicioActive()); }

  function initHeroObserver() {
    var view = document.getElementById("view-inicio");
    if (!view) { setTimeout(initHeroObserver, 300); return; }
    new MutationObserver(syncHero).observe(view, { attributes: true, attributeFilter: ["class"] });
    syncHero();
  }

  document.addEventListener("visibilitychange", syncHero);
  window.addEventListener("resize", function () {
    syncHero();
    heroNet.resize(isInicioActive());
  });

  // ── Inclinación 3D de las tarjetas rápidas (Inicio) ──
  function initTilt() {
    if (reduceMotion) return;
    var cards = document.querySelectorAll("#view-inicio .quick-card-tilt");
    for (var i = 0; i < cards.length; i++) {
      (function (card) {
        card.addEventListener("mousemove", function (e) {
          var rect = card.getBoundingClientRect();
          var px = (e.clientX - rect.left) / rect.width - 0.5;
          var py = (e.clientY - rect.top) / rect.height - 0.5;
          var maxTilt = 8;
          card.style.transform = "rotateX(" + (-py * maxTilt).toFixed(2) + "deg) rotateY(" + (px * maxTilt).toFixed(2) + "deg)";
        });
        card.addEventListener("mouseleave", function () {
          card.style.transform = "rotateX(0deg) rotateY(0deg)";
        });
      })(cards[i]);
    }
  }

  // ── Brillo que sigue al mouse dentro del hero (pedido explícito: "más
  //    producción", sep 2026) -- reacciona a la posición real del cursor,
  //    no es una animación automática, así que no depende de reduceMotion. ──
  function initSpotlight() {
    var hero = document.getElementById("onzeHero");
    if (!hero) return;
    hero.addEventListener("mousemove", function (e) {
      var rect = hero.getBoundingClientRect();
      var mx = ((e.clientX - rect.left) / rect.width) * 100;
      var my = ((e.clientY - rect.top) / rect.height) * 100;
      hero.style.setProperty("--onze-mx", mx.toFixed(1) + "%");
      hero.style.setProperty("--onze-my", my.toFixed(1) + "%");
    });
  }

  function init() {
    initHeroObserver();
    initTilt();
    initSpotlight();
  }

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", init);
  } else {
    init();
  }
})();
