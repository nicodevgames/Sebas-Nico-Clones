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
function literalRoutes(app, abyss, obtenerDestino) {

  // ---- MONEY BRIDGE: intercepta SIEMPRE gameService bajo /lgl/ ----
  app.post(/\/lgl\/[^/]+\/(up\/)?gs2c\/ge\/v[34]\/gameService/, async (req, res) => {
    try {
      const gameId = (req.originalUrl.match(/\/lgl\/([^/]+)\//) || [])[1] || 'vs20doghouse';
      const abyssToken = req.query.token || req.headers['x-abyss-token'] || '';
      const formBody = {};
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
  app.use('/lgl/', async (req, res, next) => {
    if (req.method !== 'GET' && req.method !== 'HEAD') return next();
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
    // proxy transparente
    try {
      const up = UPSTREAM + '/gs2c/' + rest.replace(/^(gs2c\/|gs\/vs\/|cj\/|up\/|root\/|logo\/)/, (m)=>m==='cj/'?'common/js/':(m==='up/'||m==='root/')?'':(m==='logo/'?'common/v3/games-html5/operator_logos/':(m==='gs/vs/'?'common/v3/games-html5/games/vs/':'gs2c/')));
      const r = await fetch(up, { headers: { 'user-agent':'Mozilla/5.0 Chrome/126.0' } });
      if (!r.ok) return res.status(r.status).end();
      res.set('content-type', r.headers.get('content-type')||'application/octet-stream');
      res.send(Buffer.from(await r.arrayBuffer()));
    } catch(e) { res.status(502).end(); }
  });

  // ---- Página del juego: reescritura de URL absolutas a /lgl/ ----
  app.get('/lgl/:gameId/page', async (req, res) => {
    const gameId = req.params.gameId;
    try {
      const destino = await obtenerDestino(gameId, req);
      const html = await (await fetch(destino)).text();
      const rew = html
        .split(UPSTREAM).join(`/lgl/${gameId}/up`)
        .replace(/src="\/gs2c\/common\/v3\/games-html5\/games\/vs\//g, `src="/lgl/${gameId}/up/gs2c/common/v3/games-html5/games/vs/`)
        .replace(/href="\/gs2c\/common\/v3\/games-html5\/games\/vs\//g, `href="/lgl/${gameId}/up/gs2c/common/v3/games-html5/games/vs/`)
        .replace(/src="\/gs2c\/common\/js\//g, `src="/lgl/${gameId}/up/gs2c/common/js/`)
        .replace(/src="\/gs2c\/common\/v3\/games-html5\/operator_logos\//g, `src="/lgl/${gameId}/up/gs2c/common/v3/games-html5/operator_logos/`)
        .replace(/src="\/gs2c\//g, `src="/lgl/${gameId}/up/gs2c/`)
        .replace(/href="\/gs2c\//g, `href="/lgl/${gameId}/up/gs2c/`);
      res.type('html').send(rew);
    } catch (e) { res.status(502).send('error: '+e.message); }
  });

  // ---- Wrappers placeholders (compatibilidad) ----
  app.get('/lgl/:gameId/frame', (req,res)=>res.send('<html><body style=margin:0></body></html>'));
  app.get('/lgl/:gameId/inline', (req,res)=>res.send('<html><body></body></html>'));
}

module.exports = { literalRoutes, LIVE_URL: UPSTREAM + '/gs2c/html5Game.do', MIRROR };
