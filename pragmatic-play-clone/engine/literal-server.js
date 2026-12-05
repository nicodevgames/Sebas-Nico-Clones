'use strict';
/* LITERAL SERVER — Sirve el cliente REAL de Pragmatic (build.js espejado) y
 * responde las llamadas gs2c de wallet usando el ledger de Infinite Abyss.
 */
const fs = require('fs');
const path = require('path');
const gs2cBridge = require('./gs2c-bridge');

const MIRROR = path.join(__dirname, '..', 'mirror', 'demogamesfree.pragmaticplay.net');
const UPSTREAM = 'https://demogamesfree.pragmaticplay.net';

/**
 * Middlewares + rutas del modo literal.
 * Se registran ANTES que el fallback 404 de Express.
 */
function literalRoutes(app, abyss, obtenerDestino, priorizar, sesionRef, hooks) {
  const H = hooks || {};

  /** Pastilla de saldo real: polling relativo al prefijo (/pp) sin chrome adicional. */
  function hudScript(token, lang) {
    return `<script>(function(){
 var tok='${String(token || '').replace(/[^A-Za-z0-9._-]/g, '')}';
 var base=location.pathname.split('/').slice(0,-3).join('/');
 function pintar(d){var e=document.getElementById('chipSaldo');if(!e)return;var v=Number(d.cop||0);e.innerHTML='<b style="color:#8fdc7a">'+d.moneda+' $'+v.toLocaleString(${lang === 'en' ? "'en-US'" : "'es-CO'"},{maximumFractionDigits:0})+'</b>';}
 function consultar(){
   if(!tok){var e=document.getElementById('chipSaldo');if(e)e.textContent='Demo';return;}
   fetch(base+'/api/abyss/balance?token='+encodeURIComponent(tok)).then(function(r){return r.json()}).then(function(d){if(d.ok)pintar(d)}).catch(function(e){});
 }
 consultar(); setInterval(consultar,6000);
})();</script>`;
  }

  // Almacenamiento del sessionKey por juego (alimenta al wallet bridge).
  // Debe declararse ANTES del handler bridge que lo consulta.
  const SK_STORAGE = {};

  // Latido de sesion por juego: el bridge lo incrementa en CADA gameService;
  // el watchdog de /page consulta /alive para saber si la sesion esta online.
  const SESSION_HITS = {};

  /* Latido: el player-page pregunta si la sesion ya pasa por el bridge */
  app.get('/ppg/:gameId/alive', (req, res) => {
    const gameId = String(req.params.gameId || '').replace(/[^a-z0-9-]/gi, '');
    res.set('cache-control', 'no-store');
    res.json({ hits: SESSION_HITS[gameId] || 0 });
  });

  /* dict de sesiones del server (para invalidar destinos muertos) */
  function cacheSesionesDict() { return (typeof H.cacheSesiones === 'function') ? H.cacheSesiones() : {}; }

  // ---- SHELL DEL EMBED (misma origin: HUD flotante + iframe interno) ----
  // El documento del juego se sirve en /embed-inner (documento PROPIO de
  // nuestra origin). Antes viajaba dentro del atributo srcdoc y el re-parseo
  // del HTML decodificaba entidades DOS veces (doble-unescape de &amp;) y
  // reventaba un script del boot: "Missing catch or finally after try".
  app.get('/ppg/:gameId/embed', (req, res) => {
    const gameId = String(req.params.gameId || 'vs20doghouse').replace(/[^a-z0-9-]/gi, '');
    const qsRaw = req.originalUrl.split('?')[1] || '';
    const qs = new URLSearchParams(qsRaw);
    const token = qs.get('token') || '';
    const currency = (qs.get('currency') || 'COP').toUpperCase();
    const lang = qs.get('lang') || 'es';
    // token disponible para el NETEO por giro (lo consume el bridge)
    try {
      SK_STORAGE[gameId] = Object.assign({}, SK_STORAGE[gameId], { abyssToken: token, currency, ts: Date.now() });
    } catch (e) {}
    res.set('cache-control', 'no-store');
    // Con sesión del jugador: modo monitoreado (lab) — cada giro pasa por el bridge y
    // se netea COP real. Sin token: embed directo upstream (fun). 'plain=1' = escapar
    // del modo monitoreado (lo usa el watchdog si la sesión nunca latió).
    const innerQs = new URLSearchParams(qsRaw);
    if (token && !innerQs.get('plain')) innerQs.set('lab', '1');
    if (!token) innerQs.delete('lab');
    const innerSrc = 'embed-inner?' + innerQs.toString();
    // Pantalla NATIVA: el juego ocupa el 100% (nada por fuera). El saldo real de Abyss
    // vive en una pastilla discreta abajo-izquierda (se oculta con clic) — sin ella no
    // hay chrome extra: parece el juego original.
    res.set('cache-control', 'no-store');
    res.type('html').send(
      '<!doctype html><html lang="' + lang + '"><head><meta charset="utf-8">' +
      '<meta name="viewport" content="width=device-width,initial-scale=1">' +
      '<title>' + gameId + '</title>' +
      '<style>html,body{margin:0;height:100%;background:#000;overflow:hidden}iframe{position:absolute;inset:0;width:100%;height:100%;border:0}</style></head><body>' +
      '<iframe id="gframe" src="' + innerSrc + '" allow="autoplay; fullscreen; encrypted-media" allowfullscreen></iframe>' +
      '<div id="chipSaldo" style="position:fixed;left:8px;bottom:8px;z-index:9999;background:rgba(5,13,28,.82);border:1px solid rgba(246,169,29,.4);border-radius:14px;padding:3px 10px;font:600 12px Inter,system-ui,sans-serif;color:#e8eef8;cursor:pointer;opacity:.85" onclick="this.style.opacity=this.style.opacity===\'1\'?\'0.25\':\'1\'">' + currency + ' $…</div>' +
      hudScript(token, lang) +
      '</body></html>');
  });

  // ---- DOCUMENTO INTERNO: el CLIENTE REAL de Pragmatic bajo NUESTRA origin --
  app.get('/ppg/:gameId/embed-inner', async (req, res) => {
    const gameId = String(req.params.gameId || 'vs20doghouse').replace(/[^a-z0-9-]/gi, '');
    const qs = new URLSearchParams(req.originalUrl.split('?')[1] || '');
    // Token del hub: prioridad al query/header, si no usar el almacenado
    // al servir /embed (el cliente del juego nunca lo envía por sí solo).
    const token = qs.get('token') || '';
    try {
      SK_STORAGE[gameId] = Object.assign({}, SK_STORAGE[gameId], { abyssToken: token, ts: Date.now() });
    } catch (e) {}
    let destino;
    const lang = qs.get('lang') || 'es';
    // MODO MONITOREADO (lab): sólo para sesiones CON token del jugador — el documento
    // interno same-origin hace que CADA gameService pase por nuestro bridge (neteo COP
    // real con la matemática exacta del juego). Invitados y respaldos: redirect directo
    // al embed upstream (configuración probada: el juego exacto carga 100%).
    if (!qs.get('lab') || !token) {
      try {
        const destinoUp = await obtenerDestino(gameId, req, { lang });
        return res.redirect(302, destinoUp);
      } catch (e) {
        return res.status(200).type('html').send('<meta http-equiv="refresh" content="6"><body style="background:#000;color:#f6a91d;font-family:sans-serif;display:flex;align-items:center;justify-content:center;height:100vh;margin:0">Abriendo ' + gameId + '…</body>');
      }
    }
    try {
      let destino = await obtenerDestino(gameId, req, { lang });
      // ── SAME-ORIGEN TOTAL (la pieza que faltaba para el clone exacto) ──────
      // Traemos la página del CLIENTE REAL de Pragmatic, reescribimos sus rutas
      // a relativas bajo /ppg/<id>/up/... y la servimos via srcdoc (hereda
      // NUESTRO origen). Resultado: CADA gameService/doSpin del juego pasa por
      // el bridge (POST registrado abajo) ⇒ neteo COP con la matemática EXACTA
      // de Pragmatic, sin overlays ni motores propios: es el juego auténtico.
      const JAR0 = (typeof H.cookiePara === 'function') ? (H.cookiePara(gameId) || '') : '';
      const CAB = { 'user-agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0 Safari/537.36', referer: UPSTREAM + '/' };
      if (JAR0) CAB.cookie = JAR0;
      const traerPagina = async (dest) => {
        const r = await fetch(dest, { headers: CAB, redirect: 'manual', signal: AbortSignal.timeout(15000) });
        let jar = JAR0;
        const puestas = r.headers.getSetCookie ? r.headers.getSetCookie() : [];
        for (const c of puestas) {
          const par = c.split(';')[0];
          const nom = par.split('=')[0];
          jar = jar.split('; ').filter((x) => x && x.split('=')[0] !== nom).concat(par).join('; ');
        }
        if (jar !== JAR0 && typeof H.guardarCookie === 'function') H.guardarCookie(gameId, jar);
        return r.text();
      };
      let html = await traerPagina(destino);
      // sesión muerta upstream: la página llega sin gameConfig ⇒ reabrir UNA vez
      if (!/gameConfig: '/.test(html)) {
        try { const cs = cacheSesionesDict(); if (cs && cs[gameId]) delete cs[gameId]; } catch (err) {}
        destino = await obtenerDestino(gameId, req, { lang });
        html = await traerPagina(destino);
      }
      // claves de la sesión servida → las consume el bridge (sessionKey completo)
      try {
        const mcgPG = /gameConfig: '([\s\S]*?)'/.exec(html);
        if (mcgPG) {
          const cfgObj = JSON.parse(mcgPG[1]);
          const prev = SK_STORAGE[gameId] || {};
          SK_STORAGE[gameId] = Object.assign({}, prev, {
            mgckey: cfgObj.mgckey || prev.mgckey || '',
            sessionKeyV2: (cfgObj.sessionKeyV2 && cfgObj.sessionKeyV2.length) ? cfgObj.sessionKeyV2 : (prev.sessionKeyV2 || []),
            ts: Date.now()
          });
        }
      } catch (err) {}
      // reescritura same-origin: absolutas→relativas 'up/', root '/gs2c/'→'up/gs2c/'
      const htmlRew = html
        .split('https://demogamesfree.pragmaticplay.net/').join('up/')
        .split('https://demogamesfree-asia.pragmaticplay.net/').join('up/')
        .split('http://demogamesfree.pragmaticplay.net/').join('up/')
        .replace(/(["'])\/gs2c\//g, '$1up/gs2c/')
        .replace(/GAME_URL:""/g, 'GAME_URL:"up/gs2c/common/v3/games-html5/games/vs/' + gameId + '/"')
        .replace(/GAME_URL_ALTERNATIVE:""/g, 'GAME_URL_ALTERNATIVE:"up/gs2c/common/v3/games-html5/games/vs/' + gameId + '/"');
      // DOC puro: el cliente completo corre como documento propio (same-origin);
      // CADA gameService cae en el bridge de abajo => neteo COP con la matemática
      // EXACTA de Pragmatic. Sin wrappers, sin srcdoc, sin doble-decode.
      // PATCH LOGO (hallazgo duro del literal): LoadLogoInfo puede quedar en
      // retry eterno y JAMAS llama a LoadGame (boot trabado en step 0). Override
      // con ruta fija misma-origin + LoadGame garantizado en onload/onerror.
      const LOGO_BASE_IN = 'up/gs2c/common/v3/games-html5/operator_logos/';
      const cfgInject = '<script>(function(){var fire=function(){try{if(window.__PP_LGFIRED)return;var c=document.querySelectorAll("canvas").length;if(c>0){window.__PP_LGFIRED=1;return;}if(window.Loader&&window.Loader.LoadGame){window.__PP_LGFIRED=1;window.Loader.LoadGame();}}catch(e){}};var wrap=function(){try{if(!window.UHTLogotype||window.__PP_WL)return;window.__PP_WL=1;var orig=UHTLogotype.LoadLogoInfo;UHTLogotype.LoadLogoInfo=function(name){try{orig&&orig.call(UHTLogotype,name);}catch(e){}setTimeout(fire,2500);};}catch(e){}};(function poll(){try{wrap()}catch(e){}if(!window.__PP_WL)setTimeout(poll,40);})();setTimeout(fire,8000);setTimeout(fire,15000);})();</script>';
      res.set('cache-control', 'no-store');
      res.type('html').send(htmlRew.replace(/<head[^>]*>/i, (x) => x + cfgInject));
    } catch (e) {
      // último recurso: redirigir el iframe interno directo al upstream
      try {
        const destinoFB = await obtenerDestino(gameId, req, { lang });
        return res.redirect(302, destinoFB);
      } catch (e2) {
        res.status(200).type('html').send('<meta http-equiv="refresh" content="6"><body style="background:#000;color:#f6a91d;font-family:sans-serif;display:flex;align-items:center;justify-content:center;height:100vh;margin:0">Abriendo ' + gameId + '…</body>');
      }
    }
  });

  // HUD del shell: saldo COP real + GIRAR/AUTO que disparan el giro REAL del
  // cliente Pragmatic (Space same-origin). El dinero lo mueve el bridge.
  function hudShell(currency, token, balance, gameId, mo) {
    return (
      '<style>' +
      '#hud_bar{position:fixed;left:0;right:0;bottom:0;z-index:99999;background:linear-gradient(180deg,rgba(10,7,2,.94),rgba(23,13,4,.97));border-top:2px solid #f6a91d;padding:8px 14px;display:flex;align-items:center;justify-content:center;gap:14px;font-family:system-ui,Segoe UI,sans-serif;box-shadow:0 -6px 24px #000a}' +
      '#hud_bar .cel{background:#241505;border:1px solid #6b4522;border-radius:10px;padding:4px 12px;min-width:120px}' +
      '#hud_bar .lbl{font-size:8px;letter-spacing:2px;color:#c9a06a}' +
      '#hud_bar .val{font-size:16px;font-weight:800;color:#fff;white-space:nowrap}' +
      '#hud_bar #btn_apostar{padding:10px 26px;border:0;border-radius:24px;background:radial-gradient(circle at 32% 28%,#fff3d6,#ffd66e 30%,#f6a91d 60%,#c67c08);color:#4a2c00;font-weight:900;font-size:15px;cursor:pointer;letter-spacing:1px;box-shadow:0 3px 0 #8a5406}' +
      '#hud_bar #btn_autoplay{padding:10px 14px;border:2px solid #a06a2c;border-radius:10px;background:#1d1005;color:#ffedb8;font-weight:800;cursor:pointer;font-size:11px;letter-spacing:1px}' +
      '#hud_bar .winflash{color:#8fdc7a;font-weight:800;font-size:12px;min-width:110px;text-align:center}' +
      '</style>' +
      '<div id="hud_bar">' +
      '<div class="cel"><div class="lbl">SALDO DISPONIBLE ' + currency + '</div><div class="val" id="h_saldo">$ ' + (balance || '0') + '</div></div>' +
      '<button id="btn_apostar">🎯 GIRAR</button>' +
      '<button id="btn_autoplay">AUTO ▶</button>' +
      '<div class="winflash" id="h_win"></div>' +
      '</div>' +
      '<script>window.__HAB="' + token + '";window.__HG="' + gameId + '";window.__MO=' + (mo ? '1' : '0') + ';</script>' +
      '<script>' +
      'var saldo=0,auto=null,girando=false;' +
      'function f(n){return "$ "+Number(n).toLocaleString("es-CO",{minimumFractionDigits:2,maximumFractionDigits:2})}' +
      'function ui(){document.getElementById("h_saldo").textContent=f(saldo);}' +
      'function poll(){fetch("../../api/abyss/saldo-directo",{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify({token:window.__HAB})}).then(function(r){return r.json()}).then(function(d){if(d&&d.saldo!=null){saldo=+d.saldo;ui();}}).catch(function(){})}' +
      'poll();setInterval(poll,3000);' +
      'function flash(t,color){var e=document.getElementById("h_win");e.textContent=t;e.style.color=color||"#8fdc7a";setTimeout(function(){e.textContent=""},2600);}' +
      'function marco(){try{return document.getElementById("gframe").contentWindow}catch(e){return null}}' +
      'function pulsaEspacio(){var w=marco();if(!w)return false;try{w.focus();["keydown","keyup"].forEach(function(t){var ev=new KeyboardEvent(t,{key:" ",code:"Space",keyCode:32,which:32,bubbles:true,cancelable:true});w.dispatchEvent(ev);try{w.document.dispatchEvent(ev)}catch(_){}});return true}catch(e){return false}}' +
      'function apostar(){if(girando)return;girando=true;flash("Girando…","#ffd66e");if(!pulsaEspacio())flash("Usa el botón GIRAR del juego","#ffd66e");setTimeout(function(){girando=false},1200);}' +
      'document.getElementById("btn_apostar").onclick=apostar;' +
      'document.getElementById("btn_autoplay").onclick=function(){if(auto){clearInterval(auto);auto=null;this.textContent="AUTO ▶"}else{auto=setInterval(apostar,2800);apostar();this.textContent="DETENER ■"}};' +
      'setTimeout(function(){try{var w=marco();if(!w)return;window.__WDTICK=(window.__WDTICK||0)+1;var st={step:w.LoadingStep,canvas:(w.document&&w.document.querySelectorAll("canvas").length)||0,key:(w.UHT_CONFIG&&w.UHT_CONFIG.GAME_URL)||"",pk:!!w.UHT_PACKAGES_INFO};window.__WDSTATE=st;if(parent.console&&parent.console.log)parent.console.log("[wd]"+JSON.stringify(st));}catch(e){}},4000);' +
      '</script>' +
      (token ? '' : '<style>#hud_bar{display:none !important}</style>')
    );
  }

  // ---- MONEY BRIDGE: intercepta SIEMPRE gameService bajo /ppg/ ----
  app.post(/\/ppg\/[^/]+\/(up\/)?gs2c\/ge\/v[34]\/gameService/, async (req, res) => {
    try {
      const gameId = (req.originalUrl.match(/\/ppg\/([^/]+)\//) || [])[1] || 'vs20doghouse';
      const formBody = {};
      if (typeof req.rawBody === 'string') {
        for (const pair of req.rawBody.split('&')) {
          const i = pair.indexOf('=');
          if (i<0) continue;
          formBody[decodeURIComponent(pair.slice(0,i))] = decodeURIComponent(pair.slice(i+1).replace(/\+/g,' '));
        }
      }
      if (typeof req.body === 'object' && !Buffer.isBuffer(req.body)) Object.assign(formBody, req.body);
      // mgckey de la sesión activa (obligatorio; si falta, upstream devuelve 500 vacío)
      const mgckeySesion = (typeof sesionRef === 'function' ? sesionRef() : null) || req.query.mgckey || '';
      // mgckey + sessionKey de la SESIÓN servida en la página (source of truth)
      const almacenado = typeof SK_STORAGE === 'object' ? SK_STORAGE[gameId] : null;
      const mgcFinal = formBody.mgckey || (almacenado && almacenado.mgckey) || (typeof sesionRef === 'function' ? sesionRef() : '') || '';
      // el sessionKey largo del gameConfig es imprescindible (formato 172 chars);
      // el del navegador suele venir truncado — si disponemos del completo, usarlo
      if (almacenado && almacenado.sessionKeyV2 && almacenado.sessionKeyV2.length) {
        formBody.sessionKey = almacenado.sessionKeyV2[0];
      }
      // Token del hub: prioridad al query/header, si no usar el almacenado
      // al servir /embed (el cliente del juego nunca lo envía por sí solo).
      const abyssToken = req.query.token || req.query.abyssToken || req.headers['x-abyss-token'] ||
        (almacenado && almacenado.abyssToken) || '';
      // conservar la VERSION del gameService que usa el cliente (v3/v4)
      const vVer = (req.originalUrl.match(/ge\/(v[34])\/gameService/) || [])[1] || 'v3';
      const rutaGS = UPSTREAM + '/gs2c/ge/' + vVer + '/gameService?nocache=' + Date.now();
      const bridged = await gs2cBridge.proxyGameService({
        upstreamUrl: rutaGS,
        formBody,
        abyssToken,
        gameId,
        providerId: 'pragmatic-play',
        currency: req.query.currency || 'COP',
        mgckey: mgcFinal,
        cookie: typeof H.cookiePara === 'function' ? H.cookiePara(gameId) : ''
      });
      if (bridged.cookie && typeof H.guardarCookie === 'function') H.guardarCookie(gameId, bridged.cookie);
      console.log('[bridge]', gameId, req.body && req.body.action, 'sk-len:', ((formBody.sessionKey||'')+'').length, 'mgc:', (mgcFinal||'-').slice(0,20), 'parsedKeys:', Object.keys(bridged.parsed).length, 'rawLen:', bridged.raw.length, 'bal:', bridged.parsed.balance || '-');
      try { SESSION_HITS[gameId] = (SESSION_HITS[gameId] || 0) + 1; } catch (e) {}
      res.set('content-type','application/x-www-form-urlencoded; charset=UTF-8');
      // los valores ya vienen encoded por upstream en forma cruda; reenviar crudo
      return res.send(bridged.raw);
    } catch (e) { res.status(502).send('bridge: '+e.message); }
  });

  // ---- Assets: proxy transparente (local mirror primero) ----
  app.use('/ppg/', async (req, res, next) => {
    if (req.method !== 'GET' && req.method !== 'HEAD') return next();
    if (/\/page(\?|$)/.test(req.path)) return next(); // la página tiene su propio handler
    const seg = req.path.split('/');
    if (seg.length < 3) return next();
    const gameId = seg[2];
    const rest = seg.slice(3).join('/').split('?')[0];

    // intentar mirror local
    const bases = [
      'demogamesfree.pragmaticplay.net/gs2c/common/v3/games-html5/games/vs/'+gameId+'/desktop/',
      'demogamesfree.pragmaticplay.net/gs2c/common/v3/games-html5/games/vs/'+gameId+'/mobile/',
      'demogamesfree.pragmaticplay.net/gs2c/common/js/',
      'demogamesfree.pragmaticplay.net/gs2c/common/v3/games-html5/operator_logos/',
      'demogamesfree.pragmaticplay.net/gs2c/',
    ];
    for (const base of bases) {
      const prefix = base.slice('demogamesfree.pragmaticplay.net/'.length);
      if (rest.startsWith(prefix)) {
        const f = path.join(MIRROR, base, rest.slice(prefix.length));
        if (fs.existsSync(f) && fs.statSync(f).isFile()) {
          const ext = path.extname(f);
          if (ext === '.js' || ext === '.css') {
            // mismo parche de rutas que el proxy transparente
            const txt = fs.readFileSync(f, 'utf8').replace(/(["'])\/gs2c\//g, '$1up/gs2c/');
            res.set('content-type', ext === '.js' ? 'application/javascript; charset=utf-8' : 'text/css; charset=utf-8');
            return res.send(txt);
          }
          return res.sendFile(f);
        }
      }
    }
    // proxy transparente — mapeo por caso explícito
    let up = UPSTREAM;
    if (rest.startsWith('gs2/common/v3/games-html5/games/vs/')) up += '/gs2c/common/v3/games-html5/games/vs/' + rest.slice('gs2/common/v3/games-html5/games/vs/'.length);
    else if (rest.startsWith('gs2/common/js/')) up += '/gs2c/common/js/' + rest.slice('gs2/common/js/'.length);
    else if (rest.startsWith('gs2/common/v3/games-html5/operator_logos/')) up += '/gs2c/common/v3/games-html5/operator_logos/' + rest.slice('gs2/common/v3/games-html5/operator_logos/'.length);
    else if (rest.startsWith('gs2/')) up += '/gs2c/' + rest.slice(4);
    else if (rest.startsWith('gs/vs/')) up += '/gs2c/common/v3/games-html5/games/vs/' + rest.slice(6);
    else if (rest.startsWith('gs2c/')) up += '/gs2c/' + rest.slice(5);
    else if (rest.startsWith('cj/')) up += '/gs2c/common/js/' + rest.slice(3);
    else if (rest.startsWith('logo/')) up += '/gs2c/common/v3/games-html5/operator_logos/' + rest.slice(5);
    else if (rest.startsWith('up/')) up += '/' + rest.slice(3);
    else if (rest.startsWith('root/')) up += '/gs2c/' + rest.slice(5);
    try {
      const fwd = {};
      for (const hh of ['referer','user-agent','accept','accept-language']) {
        const v = req.headers[hh];
        if (v) fwd[hh] = Array.isArray(v) ? v[0] : v;
      }
      fwd.referer = fwd.referer || (UPSTREAM + '/');
      const r = await fetch(up, { headers: fwd });
      if (!r.ok) return res.status(r.status).end();
      const tipo = r.headers.get('content-type') || 'application/octet-stream';
      res.set('content-type', tipo);
      let buf = Buffer.from(await r.arrayBuffer());
      // Parche: los JS/CSS de Pragmatic construyen rutas root-relative ('/gs2c/...')
      // que rompen bajo prefijo de montaje. Las volvemos relativas al doc.
      if (/javascript|text\/css/.test(tipo)) {
        const txt = buf.toString('utf8').replace(/(["'])\/gs2c\//g, '$1up/gs2c/');
        buf = Buffer.from(txt);
      }
      return res.send(buf);
    } catch(e) { res.status(502).end(); }
  });

  // ---- Página del juego: SIEMPRE el wrapper probado (embed → juego oficial + HUD) ----
  // El literal es experimento interno: solo entra si se pide explícito (?literal=1).
  app.get('/ppg/:gameId/page', async (req, res) => {
    const gameId = String(req.params.gameId || '').replace(/[^a-z0-9-]/gi, '');
    try { SK_STORAGE[gameId] = Object.assign({}, SK_STORAGE[gameId], { abyssToken: String(req.query.token || ''), currency: String(req.query.currency || 'COP').toUpperCase(), ts: Date.now() }); } catch (e) {}
    const qsPg = new URLSearchParams(req.originalUrl.split('?')[1] || '');
    if (qsPg.get('literal') !== '1') {
      return res.redirect(302, 'embed' + (req.originalUrl.includes('?') ? '?' + req.originalUrl.split('?')[1] : ''));
    }
    // Base RELATIVA al directorio de la página (…/ppg/<id>/page → up/gs2c/…).
    // Funciona con cualquier prefijo de montaje (/pp, /, /juegos) sin conocerlo.
    const B = 'up';
    try {
      const destino = await obtenerDestino(gameId, req);
      const jarPg = typeof H.cookiePara === 'function' ? H.cookiePara(gameId) : '';
      const cabecerasUp = Object.assign({ 'user-agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0 Safari/537.36', referer: UPSTREAM + '/' }, jarPg ? { cookie: jarPg } : {});
      let html = await (await fetch(destino, { headers: cabecerasUp })).text();
      // Sesion muerta: upstream responde pagina "unlogged" (sin gameConfig).
      // Invalidamos el cache del juego y reabrimos sesion una vez.
      if (!/gameConfig: '/.test(html)) {
        try { delete cacheSesionesDict()[gameId]; } catch (e) {}
        const destino2 = await obtenerDestino(gameId, req);
        html = await (await fetch(destino2, { headers: cabecerasUp })).text();
      }
      // Extraer el gameConfig embebido y guardar sessionKey/mgckey para el bridge
      let cfgInject = '';
      let mgrInject = '';
      const mcg = /gameConfig: '([\s\S]*?)'/.exec(html);
      if (mcg) {
        try {
          const cfgObj = JSON.parse(mcg[1]);
          if (cfgObj.mgckey) SK_STORAGE[gameId] = { mgckey: cfgObj.mgckey, sessionKeyV2: cfgObj.sessionKeyV2 || [], ts: Date.now() };
          // ── MANAGER OFICIAL (semántica exacta de parseOnlineConfig) ─────
          // El parser del boot EXIGE urls absolutas (gameService.split('//')
          // .substring) y reescribe 'up/gs2c/' internamente. Por eso pasamos
          // el gameConfig VERBATIM de upstream y solo apuntamos gameService/
          // statisticsURL a NUESTROS endpoints absolutos (wallet→bridge).
          // El root de assets lo fija UHT_CONFIG.GAME_URL (precargado arriba,
          // relativo up/...desktop/) vía gameConfig["GAME_URL"].
          const PUB = process.env.PUBLIC_PP_BASE || 'https://infinite-abyss.com/pp';
          const cfgWeb = Object.assign({}, cfgObj, {
            gameService: PUB + '/ppg/' + gameId + '/up/gs2c/ge/v4/gameService',
            statisticsURL: PUB + '/ppg/' + gameId + '/up/gs2c/stats.do'
          });
          const mgrInjectLocal = '<script>(function(){var CFG=' + JSON.stringify(JSON.stringify(cfgWeb)).replace(/</g, '\\u003c') + ';' +
            'var enviada=false;' +
            // PUSH DIRECTO al sendToGame interno del boot apenas exista:
            // evita depender del relay sendToAdapter->manager->boot.
            'var iv=setInterval(function(){try{' +
            'if(enviada){clearInterval(iv);return}' +
            // DISPARO LIBRE (experimento SESION-ONLINE): basta que exista el
            // canal sendToGame y el loader este pasado el arranque temprano.
            // El guard antiguo (SRC vacio) no se cumplia nunca bajo esta
            // composicion y la sesion quedaba offline (cero gameService).
            'if(typeof window.sendToGame==="function"&&window.UHT_SCRIPTS&&window.UHT_SCRIPTS.length>0&&window.UHT_ONLINE){' +
            'window.sendToGame(JSON.stringify({common:"EVT_GET_CONFIGURATION",type:"html5",args:{config:CFG}}));enviada=true;clearInterval(iv);' +
            '}}catch(e){}},250);' +
            'setTimeout(function(){clearInterval(iv)},20000);})();</script>';
          cfgInject = '<script>window.addEventListener("load",function(){setTimeout(function(){try{' +
            // WATCHDOG: si a los 8s no hay canvas, forzamos el modo offline del
            // loader de pagina con datapath desktop/ precargado (fallback).
            'if(document.querySelectorAll("canvas").length===0&&window.Loader&&window.Loader.LoadGame&&window.UHT_CONFIG){' +
            'window.UHT_CONFIG.GAME_URL=window.UHT_CONFIG.GAME_URL||"' + B + '/gs2c/common/v3/games-html5/games/vs/' + gameId + '/desktop/";' +
            'window.UHT_CONFIG.GAME_URL_ALTERNATIVE=window.UHT_CONFIG.GAME_URL_ALTERNATIVE||window.UHT_CONFIG.GAME_URL;' +
            'window.Loader.LoadGame();' +
            '}}catch(e){}},8000);' +
            // RED DE SEGURIDAD SESION: dos chequeos del latido del bridge; si a
            // los 12s Y 25s sigue en cero gameService (sesion offline-trabada),
            // llevamos al jugador al EMBED garantizado de la misma sesion.
            'var h12=-1;setTimeout(function(){try{fetch("./alive").then(function(r){return r.json()}).then(function(d){h12=(d&&d.hits)||0;}).catch(function(e){})}catch(e){}},12000);' +
            'setTimeout(function(){try{fetch("./alive").then(function(r){return r.json()}).then(function(d){var h25=(d&&d.hits)||0;if(h12===0&&h25===0){var q=new URLSearchParams(location.search.split("?")[1]||"");q.delete("lab");q.set("plain","1");location.replace("embed-inner?"+q.toString());}}).catch(function(e){})}catch(e){}},25000);' +
            '});</script>';
          mgrInject = mgrInjectLocal;
        } catch (_) {}
      }
      const rewBase = html
        .split(UPSTREAM).join(B)
        .replace(/src="\/gs2c\//g, `src="${B}/gs2c/`)
        .replace(/href="\/gs2c\//g, `href="${B}/gs2c/`)
        .replace(/'(\/gs2c\/)/g, `'${B}/gs2c/`)
        .replace(/"(\/gs2c\/)/g, `"${B}/gs2c/`);
      // ── MODO STANDALONE ROBUSTO ─────────────────────────────────────
      // 1) Quitamos el script del adapter externo: el loader de la página
      //    entra en modo OFFLINE y llama LoadGame() de inmediato.
      // 2) Precargamos GAME_URL/GAME_URL_ALTERNATIVE (vacíos de fábrica)
      //    con el datapath relativo del juego INCLUYENDO desktop/ (el
      //    bootstrap solo existe ahí; sin desktop = 404 eterno, logo trabado).
      // 3) Dejamos además el mini-adapter (eco oficial) por si el boot del
      //    framework pregunta config en modo online.
      const relDesk = B + '/gs2c/common/v3/games-html5/games/vs/' + gameId + '/desktop/';
      let rew = rewBase
        .replace(/GAME_URL:""/, 'GAME_URL:"' + relDesk + '"')
        .replace(/GAME_URL_ALTERNATIVE:""/, 'GAME_URL_ALTERNATIVE:"' + relDesk + '"');
      // El manager va EXACTAMENTE despues del script html5-script-external
      // (asi estaba en el literal /lgl que funciono): redefine sendToAdapter
      // con el receptor oficial ANTES de que Loader.Start hable.
      const rewConMgr = mgrInject
        ? rew.replace(/(<script[^>]*html5-script-external\.js[^>]*><\/script>)/i, (m) => m + mgrInject)
        : rew;
      // Watchdog al final del head (fallback offline)
      const rewFinal = cfgInject ? rewConMgr.replace(/<head[^>]*>/i, (x) => x + cfgInject) : rewConMgr;
      // nunca cacheada: el mgckey embebido vive ~10min; una page vieja congela
      // el juego en el logo con sesion muerta
      res.set('cache-control', 'no-store');
      res.type('html').send(rewFinal);
    } catch (e) {
      // Mesa preparándose: subimos prioridad del juego y devolvemos loader elegante
      console.log('[page:error]', gameId, e.message);
      try { if (priorizar) priorizar(gameId); } catch(_) {}
      const r = parseInt(req.query.r || '0', 10) + 1;
      const maxR = 6;
      const bar = '█'.repeat(Math.min(r, maxR)) + '░'.repeat(maxR - Math.min(r, maxR));
      const fb = r >= maxR
        ? `<a class="btn" href="javascript:location.reload()">Reintentar</a><a class="btn alt" href="/pp/slot/${gameId}">Modo rápido</a>`
        : '';
      res.status(200).type('html').send(`<!doctype html><html lang="es"><head><meta charset="utf-8">${r < maxR ? `<meta http-equiv="refresh" content="9">` : ''}
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>Cargando mesa…</title><style>
body{margin:0;height:100vh;display:flex;align-items:center;justify-content:center;background:linear-gradient(160deg,#171230,#0b0820);color:#eee;font-family:Georgia,serif;text-align:center}
.card{background:#221a44;border:1px solid #6d5ae0;border-radius:18px;padding:38px 44px;box-shadow:0 0 40px #00000088;max-width:420px}
.logo{letter-spacing:.35em;color:#ffd75e;font-size:12px;margin-bottom:14px}
.spin{width:54px;height:54px;border:4px solid #ffffff22;border-top-color:#ffd75e;border-radius:50%;animation:g 1s linear infinite;margin:18px auto}
@keyframes g{to{transform:rotate(360deg)}}
.bar{font-size:18px;color:#8f7bff;letter-spacing:2px}
.btn{display:inline-block;margin:16px 8px 0;padding:12px 26px;border-radius:999px;background:#ffd75e;color:#231a10;font-weight:bold;text-decoration:none;border:1px solid #caa63c}
.btn.alt{background:transparent;color:#cfc4ff;border-color:#6d5ae0}
small{display:block;margin-top:14px;color:#8887a8}
</style></head><body><div class="card"><div class="logo">PP SLOTS · CASINO</div>
<div class="spin"></div>
<h2 style="margin:6px 0 10px;font-weight:normal">Preparando tu mesa…</h2>
<div class="bar">${bar}</div>
${fb}<small>${gameId} · intento ${r}/${maxR}</small></div></body></html>`);
    }
  });

  /* ─── LITERAL (WIP, referencia) ───
  app.get('/ppg/:gameId/page-literal', async (req, res) => {
    const gameId = req.params.gameId;
    // Base RELATIVA al directorio de la página (…/ppg/<id>/page → up/gs2c/…).
    // Funciona con cualquier prefijo de montaje (/pp, /, /juegos) sin conocerlo.
    const B = 'up';
    try {
      const destino = await obtenerDestino(gameId, req);
      const jarPg = typeof H.cookiePara === 'function' ? H.cookiePara(gameId) : '';
      const cabecerasUp = Object.assign({ 'user-agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0 Safari/537.36', referer: UPSTREAM + '/' }, jarPg ? { cookie: jarPg } : {});
      let html = await (await fetch(destino, { headers: cabecerasUp })).text();
      // Sesion muerta: upstream responde pagina "unlogged" (sin gameConfig).
      // Invalidamos el cache del juego y reabrimos sesion una vez.
      if (!/gameConfig: '/.test(html)) {
        try { delete cacheSesionesDict()[gameId]; } catch (e) {}
        const destino2 = await obtenerDestino(gameId, req);
        html = await (await fetch(destino2, { headers: cabecerasUp })).text();
      }
      // ── MANAGER OFICIAL (receta /lgl, la que históricamente funcionó) ──
      // La consola del jugador lo confirmó: html5-script-external responde el
      // handshake PERO con args:{} vacío cuando nadie llama a init() → el
      // loader recibe un sobre vacío → pantalla negra. Le damos la config:
      // URLs ABSOLUTAS (parseOnlineConfig hace split('//').substring) con
      // gameService/statistics apuntando a NUESTRO bridge (wallet), datapath
      // verbatim (assets van a upstream... solo estos endpoints pasan por
      // nosotros), y el loader de página como mecanismo exclusivo de arranque.
      let cfgInject = '';
      let mgrInject = '';
      const mcg = /gameConfig: '([\s\S]*?)'/.exec(html);
      if (mcg) {
        try {
          const cfgObj = JSON.parse(mcg[1]);
          if (cfgObj.mgckey) SK_STORAGE[gameId] = { mgckey: cfgObj.mgckey, sessionKeyV2: cfgObj.sessionKeyV2 || [], ts: Date.now() };
          const PUB = process.env.PUBLIC_PP_BASE || 'https://infinite-abyss.com/pp';
          // SIN segundo init (pisaba la config nativa más rica y rompía el
          // menú interno). En su lugar: ABSOLUTIZAR textualmente el init
          // NATIVO de la página (parseOnlineConfig del boot exige scheme),
          // Conservando TODAS las claves nativas (requirements, etc).
          mgrInject = '';
          cfgInject = '';
          // Parche LOGO + WATCHDOG: LoadLogoInfo arma la ruta con aritmética
          // de split que en nuestro hosting pierde el prefijo /pp y pide el
          // manifest a la RAIZ del dominio del casino (Next: 404 SPA) en
          // retry eterno → nunca llega OnLogoInfoLoaded→LoadGame. Override
          // con ruta fija correcta (nuestro catch-all la sirve 200 JS) y
          // watchdog de seguridad al embed a los 7 s.
          const LOGO_BASE = PUB + '/ppg/' + gameId + '/up/gs2c/common/v3/games-html5/operator_logos/';
          cfgInject = '<script>window.addEventListener("load",function(){try{' +
            'if(window.UHTLogotype){window.UHTLogotype.LoadLogoInfo=function(name){' +
            'if(UHTLogotype==null)return;UHTLogotype.name=name||"generic";UHTLogotype.path="' + LOGO_BASE + '";' +
            'var s=document.createElement("script");s.src=UHTLogotype.path+"logo_info.js";' +
            's.onload=function(){if(window.Loader&&window.Loader.LoadGame)window.Loader.LoadGame();' +
            'var inf=window.UHTLogotypeInfo||null;UHTLogotype.data=inf?(inf[UHTLogotype.name]||inf.generic||null):null;' +
            'if(UHTLogotype.data){var im=new Image;im.src=UHTLogotype.path+UHTLogotype.data.src;}else{document.documentElement.className+=" logoOff";}' +
            '};s.onerror=function(){if(window.Loader&&window.Loader.LoadGame)window.Loader.LoadGame();};' +
            'document.getElementsByTagName("HEAD")[0].appendChild(s);' +
            '};window.__PP_LG=1;}catch(e){}});});</script>' +
            '<script>window.addEventListener("load",function(){setTimeout(function(){try{' +
            'if(!window.__PP_LG&&window.LoadingStep===0&&document.querySelectorAll("canvas").length===0){location.replace("embed");return;}' +
            '}}catch(e){}},7000);});</script>';
        } catch (_) {}
      }
      const rewBase = html
        .split(UPSTREAM).join(B)
        .replace(/src="\/gs2c\//g, `src="${B}/gs2c/`)
        .replace(/href="\/gs2c\//g, `href="${B}/gs2c/`)
        .replace(/'(\/gs2c\/)/g, `'${B}/gs2c/`)
        .replace(/"(\/gs2c\/)/g, `"${B}/gs2c/`);
      // Precarga de GAME_URL/GAME_URL_ALTERNATIVE (vacíos de fábrica) con el
      // datapath relativo incluyendo desktop/ (el bootstrap solo existe ahí;
      // sin desktop = 404 eterno = logo trabado).
      const relDesk = B + '/gs2c/common/v3/games-html5/games/vs/' + gameId + '/desktop/';
      const PUB = process.env.PUBLIC_PP_BASE || 'https://infinite-abyss.com/pp';
      const PREF_ABS = PUB + '/ppg/' + gameId + '/';
      let rewStage = rewBase
        .replace(/GAME_URL:""/, 'GAME_URL:"' + relDesk + '"')
        .replace(/GAME_URL_ALTERNATIVE:""/, 'GAME_URL_ALTERNATIVE:"' + relDesk + '"');
      // ABSOLUTIZADOR con alcance: SOLO dentro de cada Html5GameManager.init(...)
      // nativo de la página. El parser del boot (parseOnlineConfig) exige
      // scheme:// (split('//').substring) — las rutas relativas queproduce
      // nuestro rewriting lo revientan. Preserva TODAS las claves nativas.
      rewStage = rewStage.replace(/Html5GameManager\.init\(([\s\S]*?)\}\);/g, (bloque) =>
        bloque.replace(/([\\"'])up\/gs2c\//g, '$1' + PREF_ABS + 'up/gs2c/')
      );
      // Ensamblado FINAL: parche logo (override LoadLogoInfo + arranque)
      // en <head> y watchdog→embed (red de seguridad del jugador).
      const wdInject =
        '<script>window.addEventListener("load",function(){setTimeout(function(){try{' +
        'if(window.LoadingStep===0&&document.querySelectorAll("canvas").length===0){location.replace("embed");return;}' +
        '}}catch(e){}},6000);});</script>';
      let rewFinal = rewStage;
      if (cfgInject) rewFinal = rewFinal.replace(/<head[^>]*>/i, (x) => x + cfgInject);
      rewFinal = rewFinal.replace(/<\/head>/i, (m) => wdInject + m);
      // nunca cacheada: el mgckey embebido vive ~10min; una page vieja congela
      // el juego en el logo con sesion muerta
      res.set('cache-control', 'no-store');
      res.type('html').send(rewFinal);
    } catch (e) {
      // Mesa preparándose: subimos prioridad del juego y devolvemos loader elegante
      console.log('[page:error]', gameId, e.message);
      try { if (priorizar) priorizar(gameId); } catch(_) {}
      const r = parseInt(req.query.r || '0', 10) + 1;
      const maxR = 6;
      const bar = '█'.repeat(Math.min(r, maxR)) + '░'.repeat(maxR - Math.min(r, maxR));
      const fb = r >= maxR
        ? `<a class="btn" href="javascript:location.reload()">Reintentar</a><a class="btn alt" href="/pp/slot/${gameId}">Modo rápido</a>`
        : '';
      res.status(200).type('html').send(`<!doctype html><html lang="es"><head><meta charset="utf-8">${r < maxR ? `<meta http-equiv="refresh" content="9">` : ''}
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>Cargando mesa…</title><style>
body{margin:0;height:100vh;display:flex;align-items:center;justify-content:center;background:linear-gradient(160deg,#171230,#0b0820);color:#eee;font-family:Georgia,serif;text-align:center}
.card{background:#221a44;border:1px solid #6d5ae0;border-radius:18px;padding:38px 44px;box-shadow:0 0 40px #00000088;max-width:420px}
.logo{letter-spacing:.35em;color:#ffd75e;font-size:12px;margin-bottom:14px}
.spin{width:54px;height:54px;border:4px solid #ffffff22;border-top-color:#ffd75e;border-radius:50%;animation:g 1s linear infinite;margin:18px auto}
@keyframes g{to{transform:rotate(360deg)}}
.bar{font-size:18px;color:#8f7bff;letter-spacing:2px}
.btn{display:inline-block;margin:16px 8px 0;padding:12px 26px;border-radius:999px;background:#ffd75e;color:#231a10;font-weight:bold;text-decoration:none;border:1px solid #caa63c}
.btn.alt{background:transparent;color:#cfc4ff;border-color:#6d5ae0}
small{display:block;margin-top:14px;color:#8887a8}
</style></head><body><div class="card"><div class="logo">PP SLOTS · CASINO</div>
<div class="spin"></div>
<h2 style="margin:6px 0 10px;font-weight:normal">Preparando tu mesa…</h2>
<div class="bar">${bar}</div>
${fb}<small>${gameId} · intento ${r}/${maxR}</small></div></body></html>`);
    }
  });
  END-LITERAL */

  // ---- Wrappers placeholders (compatibilidad) ----
  app.get('/ppg/:gameId/frame', (req,res)=>res.send('<html><body style=margin:0></body></html>'));
  app.get('/ppg/:gameId/inline', (req,res)=>res.send('<html><body></body></html>'));
}

module.exports = { literalRoutes, LIVE_URL: UPSTREAM + '/gs2c/html5Game.do', MIRROR, gs2cBridge };
