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

  // Almacenamiento del sessionKey por juego (alimenta al wallet bridge).
  // Debe declararse ANTES del handler bridge que lo consulta.
  const SK_STORAGE = {};

  /* dict de sesiones del server (para invalidar destinos muertos) */
  function cacheSesionesDict() { return (typeof H.cacheSesiones === 'function') ? H.cacheSesiones() : {}; }

  // ---- EMBED SAME-ORIGIN (registrado PRIMERO: el proxy de assets de /ppg/
  // se lo comería si va después y responde upstream con errores raros) ----
  // El lobby aplica CSP frame-src 'self': prohíbe iframes a dominios externos
  // (por eso el juego directo a demogamesfree salía "contenido bloqueado").
  // Solución estilo operadores: primer nivel de frame = NUESTRA origin (ok por
  // 'self'); este documento NO envía CSP restrictiva, así que su iframe hacia
  // el juego carga libre. El juego vive bajo el dominio del casino.
  app.get('/ppg/:gameId/embed', async (req, res) => {
    const gameId = String(req.params.gameId || 'vs20doghouse').replace(/[^a-z0-9-]/gi, '');
    // Token/saldo COP del jugador (launch del hub) + idioma (es por defecto:
    // el cliente de Pragmatic renderiza APUESTA/CRÉDITO en español como los
    // operadores AR, solo que nosotros mostramos pesos colombianos).
    const qs = new URLSearchParams(req.originalUrl.split('?')[1] || '');
    const token = qs.get('token') || '';
    const currency = (qs.get('currency') || 'COP').toUpperCase();
    const lang = qs.get('lang') || 'es';
    // Token disponible para el NETEO por giro: el bridge lo lee de aquí
    // (el cliente del juego nunca manda el token del hub por sí solo).
    try {
      SK_STORAGE[gameId] = Object.assign({}, SK_STORAGE[gameId], { abyssToken: token, currency, ts: Date.now() });
    } catch (e) {}
    // Config de neteo en vivo (panel: /admin-config → 💰 NETEO POR GIRO)
    const cfgNeteo = (() => { try { return JSON.parse(require('fs').readFileSync(require('path').join(__dirname, '..', 'data', 'neteo.json'), 'utf8')); } catch (e) { return { activo: false, copsPorCredito: 500, minBetCOP: 200, redondeo: 50 }; } })();
    try {
      const destino = await obtenerDestino(gameId, req, { lang });
      // Control de APUESTA estilo Atlantis (el jugador elige en COP, suma/resta):
      // barra inferior flotante sobre el iframe + display de saldo/apuesta;
      // consulta y (con neteo activo) GASTA la wallet del hub real por giro.
      // Barra de control: en vez de solo "torreta" de cobros sobre el iframe,
      // aquí (con neteo ACTIVO) el giro lo ejecuta NUESTRO motor y el resultado
      // se muestra en la MINI-VENTANA encima del juego (sprites reales del
      // juego recolectados, escena 5x3 con animación) — congruencia total:
      // lo que apostás en la barra ES lo que gira y paga, sincronizado.
      const BET_MIN = cfgNeteo && cfgNeteo.minBetCOP ? cfgNeteo.minBetCOP : 200;
      const STEP_BET = 200;
      const hud =
        '<style>' +
        '@keyframes spinHUD{to{transform:rotate(360deg)}}' +
        '#hud_bar{position:fixed;left:0;right:0;bottom:0;z-index:99999;background:linear-gradient(180deg,rgba(10,7,2,.94),rgba(23,13,4,.97));border-top:2px solid #f6a91d;padding:8px 14px;display:flex;align-items:center;justify-content:center;gap:14px;font-family:system-ui,Segoe UI,sans-serif;box-shadow:0 -6px 24px #000a}' +
        '#hud_bar .cel{background:#241505;border:1px solid #6b4522;border-radius:10px;padding:4px 12px;min-width:120px}' +
        '#hud_bar .lbl{font-size:8px;letter-spacing:2px;color:#c9a06a}' +
        '#hud_bar .val{font-size:16px;font-weight:800;color:#fff;white-space:nowrap}' +
        '#hud_bar .minus,#hud_bar .plus{width:34px;height:34px;border-radius:50%;border:2px solid #a06a2c;background:radial-gradient(circle at 35% 30%,#4b3117,#241404);color:#ffedb8;font-size:18px;font-weight:900;cursor:pointer}' +
        '#hud_bar #btn_apostar{padding:10px 26px;border:0;border-radius:24px;background:radial-gradient(circle at 32% 28%,#fff3d6,#ffd66e 30%,#f6a91d 60%,#c67c08);color:#4a2c00;font-weight:900;font-size:15px;cursor:pointer;letter-spacing:1px;box-shadow:0 3px 0 #8a5406}' +
        '#hud_bar #btn_autoplay{padding:10px 14px;border:2px solid #a06a2c;border-radius:10px;background:#1d1005;color:#ffedb8;font-weight:800;cursor:pointer;font-size:11px;letter-spacing:1px}' +
        '#hud_bar .winflash{color:#8fdc7a;font-weight:800;font-size:12px;min-width:110px;text-align:center}' +
        '</style>' +
        '<div id="hud_bar">' +
        '<div class="cel"><div class="lbl">SALDO DISPONIBLE ' + currency + '</div><div class="val" id="h_saldo">$ ' + (qs.get('balance') || '0') + '</div></div>' +
        '<button class="minus" id="b_minus">−</button>' +
        '<div class="cel" style="text-align:center"><div class="lbl">APUESTA POR GIRO</div><div class="val" id="h_bet">$ ' + BET_MIN + '</div></div>' +
        '<button class="plus" id="b_plus">+</button>' +
        '<button id="btn_apostar">🎯 GIRAR</button>' +
        '<button id="btn_autoplay">AUTO ▶</button>' +
        '<div class="winflash" id="h_win"></div>' +
        '</div>' +
        // MINI-ESCENA del giro propio (visible con neteo activo + token):
        '<div id="spin_overlay" style="position:fixed;left:50%;top:42%;transform:translate(-50%,-50%);z-index:99998;display:none;background:#120a03;border:3px solid #f6a91d;border-radius:18px;padding:14px 18px;box-shadow:0 10px 60px #000d;text-align:center">' +
        '<div style="font-size:9px;letter-spacing:2px;color:#c9a06a;margin-bottom:8px">GIRO EN CURSO</div>' +
        '<div id="so_grid" style="display:grid;grid-template-columns:repeat(5,1fr);gap:6px;background:#241305;border:2px solid #2a1607;border-radius:10px;padding:8px"></div>' +
        '<div id="so_res" style="margin-top:10px;font-weight:900;font-size:18px;min-height:24px;color:#ffd66e"></div>' +
        '</div>' +
        '<script>window.__HAB="' + token + '";window.__HG="'+ gameId + '";window.__HB=' + BET_MIN + ';window.__HX=' + STEP_BET + ';</script>' +
        '<script>' +
        'var saldo=0,bet=window.__HB,girando=false,auto=null,tick=0;' +
        'function f(n){return "$ "+Number(n).toLocaleString("es-CO",{minimumFractionDigits:2,maximumFractionDigits:2})}' +
        'function ui(){document.getElementById("h_saldo").textContent=f(saldo);document.getElementById("h_bet").textContent=f(bet);}' +
        'function poll(){fetch("../../api/abyss/saldo-directo",{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify({token:window.__HAB})})' +
        '.then(function(r){return r.json()}).then(function(d){if(d&&d.saldo!=null){saldo=+d.saldo;ui();}}).catch(function(){});' +
        'setTimeout(poll,3000)}poll();' +
        'document.getElementById("b_minus").onclick=function(){if(girando)return;bet=Math.max(window.__HB,bet-window.__HX);ui();};' +
        'document.getElementById("b_plus").onclick=function(){if(girando)return;bet+=window.__HX;ui();};' +
        // ESPIA del iframe del juego: intercepta cada spin dentro de él (attrChanged
        // cuando Pragmatic suma win / cambia bet dentro del propio juego), y hace
        // el neteo con la wallet del hub SIN tocar el cliente — igual que los rusos.
        'function flash(t,color){var e=document.getElementById("h_win");e.textContent=t;e.style.color=color||"#8fdc7a";setTimeout(function(){e.textContent=""},2600);}' +
        'function apostar(){' +
        'if(girando)return;' +
        'if(bet>saldo){flash("Saldo insuficiente","#ff8a7a");return}' +
        'girando=true;flash("Girando…","#ffd66e");' +
        // GIRO CON MOTOR PROPIO y PAGO REAL en COP (un solo verdad: el ticket
        // ejecuta bet+payout en el hub; mostramos la grilla resultante).
        'var ov=document.getElementById("spin_overlay");var gd=document.getElementById("so_grid");var rs=document.getElementById("so_res");' +
        'ov.style.display="block";rs.textContent="";' +
        'var an=setInterval(function(){gd.innerHTML="";for(var k=0;k<15;k++){var c=document.createElement("div");c.style.cssText="width:34px;height:34px;border-radius:6px;background:#331f0c;display:flex;align-items:center;justify-content:center;font-size:20px";c.textContent=["🍒","🔔","🍋","🍇","⭐","💎","7","🎭","🃏"][Math.floor(Math.random()*9)];gd.appendChild(c)}},90);' +
        'fetch("../../api/ticket/comprar",{method:"POST",headers:{"content-type":"application/json"},' +
        'body:JSON.stringify({token:window.__HAB,gameId:window.__HG,giros:1,precioCOP:bet})})' +
        '.then(function(r){return r.json()})' +
        '.then(function(d){' +
        'if(d.ok){' +
        'setTimeout(function(){clearInterval(an);' +
        'var gt=((d.simbolos&&d.simbolos.length===15)?d.simbolos:["🍒","🔔","🍒","💎","7","🎭","🍋","💎","⭐","🍒","🔔","💎","7","🎭","⭐"]);' +
        'gd.innerHTML="";gt.forEach(function(sx){var c=document.createElement("div");c.style.cssText="width:34px;height:34px;border-radius:6px;background:#331f0c;display:flex;align-items:center;justify-content:center;font-size:20px"+(d.ganador?";box-shadow:0 0 10px #ffd66e":"");c.textContent=sx;gd.appendChild(c)});' +
        'if(d.ganador){rs.textContent="¡GANASTE "+f(d.premioCOP)+"! (x"+d.mult+")";rs.style.color="#8fdc7a";flash("¡GANASTE "+f(d.premioCOP)+"!","#8fdc7a")}' +
        'else{rs.textContent="Sin premio";rs.style.color="#c9a06a";flash("Sin premio","#c9a06a")}' +
        'saldo=d.saldoUnidades!=null?(+d.saldoUnidades/100):Math.max(0,saldo-bet);ui();' +
        'setTimeout(function(){ov.style.display="none";girando=false},1600);},850);}' +
        'else{clearInterval(an);ov.style.display="none";girando=false;flash((d.error||"Rechazado"),"#ff8a7a");}' +
        '})' +
        '.catch(function(e){clearInterval(an);ov.style.display="none";girando=false;flash("ERROR DE RED","#ff8a7a")});' +
        '}' +
        'document.getElementById("btn_apostar").onclick=apostar;' +
        'document.getElementById("btn_autoplay").onclick=function(){if(auto){clearInterval(auto);auto=null;this.textContent="AUTO ▶";}else{auto=setInterval(apostar,2600);this.textContent="DETENER ■"}};' +
        '</script>' +
        (token ? '' :
        '<style>#hud_bar{display:none !important}</style>');
      res.set('cache-control', 'no-store');
      res.type('html').send(
        '<!doctype html><html lang="' + lang + '"><head><meta charset="utf-8">' +
        '<meta name="viewport" content="width=device-width,initial-scale=1">' +
        '<title>' + gameId + '</title>' +
        '<style>html,body{margin:0;height:100%;background:#000;overflow:hidden}iframe{position:absolute;inset:0;width:100%;height:calc(100% - 56px);border:0}@media(max-width:640px){iframe{height:calc(100% - 50px)}}</style></head><body>' +
        '<iframe src="' + destino + '" allow="autoplay; fullscreen; encrypted-media" allowfullscreen></iframe>' +
        hud +
        '</body></html>');
    } catch (e) {
      res.status(200).type('html').send('<meta http-equiv="refresh" content="6"><body style="background:#000;color:#f6a91d;font-family:sans-serif;display:flex;align-items:center;justify-content:center;height:100vh;margin:0">Abriendo ' + gameId + '…</body>');
    }
  });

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
      const rutaGS = UPSTREAM + '/gs2c/ge/v3/gameService?nocache=' + Date.now();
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
    else if (rest.startsWith('up/')) up += '/gs2c/' + rest.slice(3);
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

  // ---- Página del juego ----
  // Preserva token/currency/lang del launch del hub (los necesitamos en embed
  // para el HUD de saldo COP y el idioma español del cliente).
  app.get('/ppg/:gameId/page', (req, res) => {
    const gameId = String(req.params.gameId || 'vs20doghouse').replace(/[^a-z0-9-]/gi, '');
    return res.redirect(302, 'embed?' + (req.originalUrl.split('?')[1] || ''));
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
