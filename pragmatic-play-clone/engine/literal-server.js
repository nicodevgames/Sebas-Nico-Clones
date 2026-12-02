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

  // ---- MONEY BRIDGE: intercepta SIEMPRE gameService bajo /ppg/ ----
  app.post(/\/ppg\/[^/]+\/(up\/)?gs2c\/ge\/v[34]\/gameService/, async (req, res) => {
    try {
      const gameId = (req.originalUrl.match(/\/ppg\/([^/]+)\//) || [])[1] || 'vs20doghouse';
      const abyssToken = req.query.token || req.headers['x-abyss-token'] || '';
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

  // ---- Página del juego: reescritura de URL absolutas a /ppg/ ----
  app.get('/ppg/:gameId/page', async (req, res) => {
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
            'if(typeof window.sendToGame==="function"&&window.UHT_GAME_CONFIG_SRC&&Object.keys(window.UHT_GAME_CONFIG_SRC).length===0&&window.UHT_SCRIPTS&&window.UHT_SCRIPTS.length>0){' +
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
            '}}catch(e){}},8000);});</script>';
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

  // ---- Wrappers placeholders (compatibilidad) ----
  app.get('/ppg/:gameId/frame', (req,res)=>res.send('<html><body style=margin:0></body></html>'));
  app.get('/ppg/:gameId/inline', (req,res)=>res.send('<html><body></body></html>'));
}

module.exports = { literalRoutes, LIVE_URL: UPSTREAM + '/gs2c/html5Game.do', MIRROR, gs2cBridge };
