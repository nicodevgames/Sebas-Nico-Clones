'use strict';
/* RUBY PLAY LITERAL (rpmm) — mismo método que /ppg de Pragmatic:
 * 1) /rpmm/<gameId>/page  → trae el launcher oficial, descubre RP_CONFIG.root (CDN del juego),
 *    reescribe el root absoluto a RELATIVO ('.') y sirve la página en NUESTRO origen con el
 *    HUD de saldo real de Infinite Abyss.
 * 2) /rpmm/<gameId>/…     → proxy transparente de assets/API del juego (método/cuerpo/cookie
 *    preservados; en JS reabsolutiza→relativiza para mantener todo same-origin).
 * Registro: instalarRpmm(app, { configsEstudios, segLimpio, raizDatos }).
 */
const fs = require('fs');
const path = require('path');

const RP_ROOTS = {}; // gameId -> root absoluto del CDN (descubierto del launcher)
const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0 Safari/537.36';

function convTextoNeteo(raiz) {
  try { return String(JSON.parse(fs.readFileSync(path.join(raiz, 'data', 'neteo.json'), 'utf8')).copsPorCredito || 500); }
  catch (e) { return '500'; }
}

function hudHtml(token, lang, moneda, raiz) {
  const conv = convTextoNeteo(raiz);
  const fmtFecha = lang === 'en' ? "'en-US'" : "'es-CO'";
  return `
<script>(function(){
 var tok='${String(token || '').replace(/[^A-Za-z0-9._-]/g, '')}';
 var barra=document.createElement('div');
 barra.style.cssText='position:fixed;top:0;left:0;right:0;z-index:99999;height:34px;display:flex;align-items:center;gap:14px;padding:0 14px;background:linear-gradient(180deg,rgba(5,13,28,.97),rgba(5,13,28,.9));border-bottom:1px solid rgba(246,169,29,.35);font:600 13px Inter,system-ui,sans-serif;color:#e8eef8';
 barra.innerHTML='<span style="color:#f6a91d;font-weight:800">&infin; INFINITE ABYSS</span>'
  +'<span id="rpSaldo" style="margin-left:auto">${moneda} $&hellip;</span>'
  +'<span style="opacity:.75">1 cr&eacute;dito&nbsp;=&nbsp;$${conv} ${moneda}</span>';
 document.body.appendChild(barra);
 function pintar(d){var v=Number(d.cop||0);document.getElementById('rpSaldo').innerHTML='<b style="color:#8fdc7a">'+d.moneda+' $'+v.toLocaleString(${fmtFecha},{maximumFractionDigits:0})+'</b>';}
 function consultar(){
   if(!tok){document.getElementById('rpSaldo').textContent='Modo demo';return;}
   fetch('/api/abyss/balance?token='+encodeURIComponent(tok)).then(function(r){return r.json()}).then(function(d){if(d.ok)pintar(d)}).catch(function(e){});
 }
 consultar(); setInterval(consultar,6000);
})();</script>`;
}
function instalarRpmm(app, deps) {
  const { configsEstudios, segLimpio, raizDatos } = deps;

  const launcherDe = (gameId) => {
    const est = (configsEstudios() || {})['ruby-play'];
    const juego = est && (est.juegos || []).find((x) => segLimpio(x.id) === gameId);
    return juego && juego.demo ? juego.demo : null;
  };

  app.get(['/rpmm/:gameId/page', '/rpmm/:gameId/embed'], async (req, res) => {
    const gameId = segLimpio(req.params.gameId);
    const qs = new URLSearchParams(req.originalUrl.split('?')[1] || '');
    const lang = qs.get('lang') || 'es';
    const moneda = (qs.get('currency') || 'COP').toUpperCase();
    const token = qs.get('token') || '';
    try {
      const launcher = launcherDe(gameId);
      if (!launcher) return res.status(404).type('html').send('<body style="background:#0b0e17;color:#f6a91d;font-family:sans-serif;padding:40px">Juego RP desconocido</body>');
      const sep = launcher.includes('?') ? '&' : '?';
      const r = await fetch(`${launcher}${sep}lang=${encodeURIComponent(lang)}&currency=${encodeURIComponent(moneda)}`, { headers: { 'user-agent': UA }, signal: AbortSignal.timeout(15000) });
      let html = await r.text();
      const mRoot = /root:\s*'(https:[^']+)'/.exec(html);
      if (mRoot) RP_ROOTS[gameId] = mRoot[1].replace(/\/+$/, '');
      const root = RP_ROOTS[gameId] || '';
      if (root) html = html.split(root + '/').join('./').split(root).join('.');
      // Watchdog: si el literal no arranca (sin canvas a los 12 s), volver al wrapper
      // probado (launcher demo con HUD) — nadie queda en pantalla gris nunca.
      const basePref = String(req.originalUrl).startsWith('/pp/') ? '/pp' : '';
      const wd = `
<script>(function(){
 var base='${basePref}';
 setTimeout(function(){
  try{
   var f=document.querySelector('iframe');
   var vivo=false;
   try{vivo=!!(f&&f.contentDocument&&(f.contentDocument.querySelector('canvas')||f.contentDocument.querySelector('[class*=game],[id*=game]')))}catch(e){vivo=false}
   if(!vivo){var q=new URLSearchParams(location.search.split('?')[1]||'');q.set('plain','1');location.replace(base+'/mm/ruby-play/${gameId}/page?'+q.toString());}
  }catch(e){}
 },12000);
})();</script>`;
      html = html.replace(/<body([^>]*)>/i, (m) => m + wd + hudHtml(token, lang, moneda, raizDatos));
      res.set('cache-control', 'no-store');
      res.type('html').send(html);
    } catch (e) {
      res.status(502).type('html').send('<meta http-equiv="refresh" content="5"><body style="background:#000;color:#f6a91d;font-family:sans-serif">Abriendo ' + gameId + '&hellip;</body>');
    }
  });

  app.all('/rpmm/:gameId/*', async (req, res) => {
    const gameId = segLimpio(req.params.gameId);
    const sub = req.path.replace(/^\/rpmm\/[a-z0-9_-]+\/?/, '');
    let root = RP_ROOTS[gameId];
    if (!root) {
      try {
        const launcher = launcherDe(gameId);
        if (launcher) {
          const r0 = await fetch(launcher, { headers: { 'user-agent': UA }, signal: AbortSignal.timeout(12000) });
          const m0 = /root:\s*'(https:[^']+)'/.exec(await r0.text());
          if (m0) root = RP_ROOTS[gameId] = m0[1].replace(/\/+$/, '');
        }
      } catch (e) { /* 404 abajo */ }
    }
    if (!root || !sub) return res.status(404).end();
    const destino = `${root}/${sub}${req.originalUrl.includes('?') ? '?' + req.originalUrl.split('?')[1] : ''}`;
    try {
      const fwd = { method: req.method, headers: { 'user-agent': UA, referer: root + '/' }, signal: AbortSignal.timeout(30000), redirect: 'manual' };
      if (req.method !== 'GET' && req.method !== 'HEAD' && Buffer.isBuffer(req.body)) {
        fwd.body = req.body;
        fwd.headers['content-type'] = req.headers['content-type'] || 'application/x-www-form-urlencoded';
      }
      const r = await fetch(destino, fwd);
      const tipo = r.headers.get('content-type') || 'application/octet-stream';
      res.status(r.status).set('content-type', tipo);
      const sc = r.headers.get('set-cookie');
      if (sc) res.set('set-cookie', sc);
      const buf = Buffer.from(await r.arrayBuffer());
      if (/javascript/.test(tipo) && RP_ROOTS[gameId]) {
        const txt = buf.toString('utf8').split(RP_ROOTS[gameId] + '/').join('./').split(RP_ROOTS[gameId]).join('.');
        return res.send(Buffer.from(txt));
      }
      res.send(buf);
    } catch (e) { res.status(502).end(); }
  });
}

module.exports = { instalarRpmm };
