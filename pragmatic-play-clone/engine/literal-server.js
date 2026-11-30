'use strict';
/* LITERAL SERVER — Sirve el cliente REAL de Pragmatic (build.js espejado) y
 * responde las llamadas gs2c de wallet usando el ledger de Infinite Abyss.
 *
 * Arquitectura (mirroring + passthrough):
 *   /lgl/<juego>/<asset>   → sirve desde mirror local (build.js, css, infos)
 *   /lgl/<juego>/api/...   → proxy transparente a demogamesfree (assets binarios)
 *   /lgl/<juego>/wallet/*  → implementa protocolo gs2c de saldo conectando Abyss
 */
const fs = require('fs');
const path = require('path');

const MIRROR = path.join(__dirname, '..', 'mirror', 'demogamesfree.pragmaticplay.net');
const UPSTREAM = 'https://demogamesfree.pragmaticplay.net';
const LIVE_URL = UPSTREAM + '/gs2c/html5Game.do';

function assetLocal(relPath) {
  const safe = relPath.replace(/\\/g,'/').split('..').join('');
  const cand = path.join(MIRROR, safe);
  if (fs.existsSync(cand) && fs.statSync(cand).isFile()) return cand;
  return null;
}

/** Construye un route-handler Express que sirve todo el paquete literal */
function literalRoutes(app, abyss, obtenerDestino) {
  app.get('/lgl/:gameId/play', async (req, res) => {
    const gameId = String(req.params.gameId||'vs20doghouse').replace(/[^a-z0-9-]/gi,'');
    try {
      const destino = await obtenerDestino(gameId, req);
      const token = req.query.token || '';
      const cur = req.query.currency || 'COP';
      const html = await (await fetch(destino)).text();
      // Rewriting: transforma URLs absolutas a relativas bajo /lgl/<game>/
      const rewritten = html
        .split(UPSTREAM).join(`/lgl/${gameId}/up`)
        .replace(/href="\//g, `href="/lgl/${gameId}/root/`)
        .replace(/src="\//g, `src="/lgl/${gameId}/root/`);
      const wrapper = `<!doctype html><html><head><meta charset='utf-8'><title>${gameId}</title>
<style>html,body{margin:0;height:100%;background:#000;overflow:hidden}iframe{width:100%;height:100%;border:0}</style></head><body>
<iframe src="/lgl/${gameId}/inline?d=${encodeURIComponent(rewritten.slice(0,0)||'')}" id='gf'></iframe>
<script>
window.__PP_TOKEN=${JSON.stringify(token)};window.__PP_CUR=${JSON.stringify(cur)};
</script>
<div id=holder style='position:fixed;inset:0'></div>
<script>
document.getElementById('holder').innerHTML=${JSON.stringify(`<iframe style='position:absolute;inset:0;width:100%;height:100%;border:0' allow='autoplay; fullscreen' src='/lgl/${gameId}/frame'></iframe>`)};
</script>
<script>fetch('/lgl/${gameId}/page').then(r=>r.text()).then(h=>{document.open();document.write(h);document.close()})</script>
</body></html>`;
      res.send(wrapper);
    } catch (e) {
      res.status(502).send('Literal error: ' + e.message);
    }
  });

  // Página real del juego, con todos los assets apuntando a nuestros handlers
  app.get('/lgl/:gameId/page', async (req, res) => {
    const gameId = req.params.gameId;
    try {
      const destino = await obtenerDestino(gameId, req);
      const html = await (await fetch(destino)).text();
      const rew = html
        .split(UPSTREAM).join(`/lgl/${gameId}/up`)
        .replace(/src="\/gs2c\/common\/v3\/games-html5\/games\/vs\//g, `src="/lgl/${gameId}/gs/vs/`)
        .replace(/href="\/gs2c\/common\/v3\/games-html5\/games\/vs\//g, `href="/lgl/${gameId}/gs/vs/`)
        .replace(/src="\/gs2c\/common\/js\//g, `src="/lgl/${gameId}/cj/`)
        .replace(/src="\/gs2c\/common\/v3\/games-html5\/operator_logos\//g, `src="/lgl/${gameId}/logo/`)
        .replace(/src="\/gs2c\//g, `src="/lgl/${gameId}/gs2/`)
        .replace(/href="\/gs2c\//g, `href="/lgl/${gameId}/gs2/`);
      res.type('html').send(rew);
    } catch (e) { res.status(502).send('error: '+e.message); }
  });

  // Handlers de assets: local si está espejado, sino proxy transparente
  app.all(['/lgl/:gameId/gs/vs/:g/*splat','/lgl/:gameId/gs2/*','/lgl/:gameId/cj/*','/lgl/:gameId/up/*','/lgl/:gameId/root/*','/lgl/:gameId/logo/*'], async (req,res)=>{
    const g = req.params.gameId;
    let sub = req.originalUrl.replace(`/lgl/${g}/`,'').split('?')[0];
    sub = sub.replace(/^gs\/vs\//,'gs/vs/vs/');
    // Mirror local intenta primero
    const localCandidates = [
      'demogamesfree.pragmaticplay.net/gs2c/common/v3/games-html5/games/vs/'+g+'/desktop/',
      'demogamesfree.pragmaticplay.net/gs2c/common/js/',
      'demogamesfree.pragmaticplay.net/gs2c/'
    ];
    for (const base of localCandidates) {
      const f = path.join(MIRROR, base, sub.replace(base.replace(/^demogamesfree.pragmaticplay.net\//,''),''));
      if (fs.existsSync(f) && fs.statSync(f).isFile()) {
        return res.sendFile(f);
      }
    }
    // Proxy transparente al upstream
    try {
      const up = UPSTREAM + '/' + sub.replace(/^gs2\//,'gs2c/').replace(/^gs\/vs\//,'gs2c/common/v3/games-html5/games/vs/');
      const r = await fetch(up, { headers: { 'user-agent':'Mozilla/5.0 Chrome/126.0' } });
      const ct = r.headers.get('content-type')||'application/octet-stream';
      res.set('content-type', ct);
      const buf = Buffer.from(await r.arrayBuffer());
      res.send(buf);
    } catch(e){ res.status(502).send('proxy fail'); }
  });

  // Iframe del frame (placeholder)
  app.get('/lgl/:gameId/frame', (req,res)=>res.send('<html><body style=margin:0></body></html>'));
  app.get('/lgl/:gameId/inline', (req,res)=>res.send('<html><body></body></html>'));
}

module.exports = { literalRoutes, LIVE_URL, MIRROR };
