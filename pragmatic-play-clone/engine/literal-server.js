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
function literalRoutes(app, abyss, obtenerDestino, priorizar) {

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
      const rutaGS = UPSTREAM + '/gs2c/ge/v3/gameService';
      const bridged = await gs2cBridge.proxyGameService({
        upstreamUrl: rutaGS,
        formBody,
        abyssToken,
        gameId,
        providerId: 'pragmatic-play',
        currency: req.query.currency || 'COP',
      });
      res.set('content-type','application/x-www-form-urlencoded; charset=UTF-8');
      const parts = [];
      for (const [k,v] of Object.entries(bridged.parsed)) parts.push(encodeURIComponent(k)+'='+encodeURIComponent(v));
      return res.send(parts.join('&'));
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
        if (fs.existsSync(f) && fs.statSync(f).isFile()) return res.sendFile(f);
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
      res.set('content-type', r.headers.get('content-type')||'application/octet-stream');
      res.send(Buffer.from(await r.arrayBuffer()));
    } catch(e) { res.status(502).end(); }
  });

  // ---- Página del juego: reescritura de URL absolutas a /ppg/ ----
  app.get('/ppg/:gameId/page', async (req, res) => {
    const gameId = req.params.gameId;
    try {
      const destino = await obtenerDestino(gameId, req);
      const html = await (await fetch(destino)).text();
      const rew = html
        .split(UPSTREAM).join(`/ppg/${gameId}/up`)
        .replace(/src="\/gs2c\/common\/v3\/games-html5\/games\/vs\//g, `src="/ppg/${gameId}/up/gs2c/common/v3/games-html5/games/vs/`)
        .replace(/href="\/gs2c\/common\/v3\/games-html5\/games\/vs\//g, `href="/ppg/${gameId}/up/gs2c/common/v3/games-html5/games/vs/`)
        .replace(/src="\/gs2c\/common\/js\//g, `src="/ppg/${gameId}/up/gs2c/common/js/`)
        .replace(/src="\/gs2c\/common\/v3\/games-html5\/operator_logos\//g, `src="/ppg/${gameId}/up/gs2c/common/v3/games-html5/operator_logos/`)
        .replace(/src="\/gs2c\//g, `src="/ppg/${gameId}/up/gs2c/`)
        .replace(/href="\/gs2c\//g, `href="/ppg/${gameId}/up/gs2c/`);
      res.type('html').send(rew);
    } catch (e) {
      // Mesa preparándose: subimos prioridad del juego y devolvemos loader elegante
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

module.exports = { literalRoutes, LIVE_URL: UPSTREAM + '/gs2c/html5Game.do', MIRROR };
