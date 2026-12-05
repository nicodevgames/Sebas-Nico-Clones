// Proxy al demo público de Pragmatic Play para Dog House (vs20doghouse).
// En vez de falsificar el protocolo, reenvía todo al host del demo y reescribe
// sus URLs absolutas a relativas, así el navegador habla solo con este servidor.
const express = require('express');
const fs = require('fs');
const path = require('path');
const motor = require('./engine/motor');
const generador = require('./engine/generador');
const harvest = require('./engine/harvest');

const DEMO = 'https://demogamesfree.pragmaticplay.net';
const JUEGO = '/gs2c/common/v3/games-html5/games/vs/vs20doghouse/';
const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0 Safari/537.36';

const app = express();
app.disable('x-powered-by');
app.use(express.raw({ type: '*/*', limit: '20mb' }));
// parseo urlencoded DESPUÉS de raw para que req.body sea objeto y req.rawBody el string
app.use((req, res, next) => {
  if (Buffer.isBuffer(req.body) && req.body.length) {
    req.rawBody = req.body.toString('utf8');
    const ct = (req.headers['content-type'] || '');
    if (ct.includes('application/x-www-form-urlencoded')) {
      const obj = {};
      for (const pair of req.rawBody.split('&')) {
        const i = pair.indexOf('=');
        if (i < 0) continue;
        obj[decodeURIComponent(pair.slice(0, i))] = decodeURIComponent(pair.slice(i + 1).replace(/\+/g, ' '));
      }
      req.body = obj;
    }
  }
  next();
});

// Cookie jars: uno POR JUEGO (sesion de jugador) + uno efimero para tareas
// internas (validador/precalentador). Antes habia UN jar global: cada
// openGame.do del validador invalidaba la sesion del jugador en plena partida
// (el cliente moria a mitad de carga = pantalla negra).
function jarAplicar(jar, r) {
  const puestas = r.headers.getSetCookie ? r.headers.getSetCookie() : [];
  for (const c of puestas) {
    const par = c.split(';')[0];
    const nombre = par.split('=')[0];
    jar = jar.split('; ').filter((x) => x && x.split('=')[0] !== nombre).concat(par).join('; ');
  }
  return jar;
}

function cabeceras(req, jar) {
  const h = {
    'user-agent': UA,
    referer: DEMO + '/',
    accept: req.headers.accept || '*/*',
  };
  if (req.headers['content-type']) h['content-type'] = req.headers['content-type'];
  if (req.headers['accept-language']) h['accept-language'] = req.headers['accept-language'];
  if (jar) h.cookie = jar;
  return h;
}

const ADAPTADOR = '<script>window.UHT_PACKAGES_INFO=\'{"languages":[]}\';window.UHT_SCRIPTS_SIZE=\'build.js?key=442773:3131544\';window.__CFG=__CONFIG__;window.gameConfig=JSON.parse(window.__CFG);' +
  '(function(){var d=document.createElement("div");d.id="__dbg";d.style.cssText="position:fixed;z-index:99999;bottom:0;left:0;right:0;max-height:38%;overflow:auto;background:rgba(0,0,0,.85);color:#7f7;font:11px monospace;padding:4px;white-space:pre-wrap;pointer-events:none";document.addEventListener("DOMContentLoaded",function(){document.body.appendChild(d)});' +
  'window.__dbg=function(m){try{d.textContent+=(d.textContent?"\\n":"")+m;d.scrollTop=d.scrollHeight}catch(e){}};' +
  'window.addEventListener("error",function(e){var t=e.target;if(t&&(t.src||t.href))window.__dbg("[RES-FAIL] "+(t.src||t.href));else window.__dbg("[JS-ERR] "+(e.message||e.error)+" @"+(e.filename||"")+":"+e.lineno)},true);' +
  'var of=window.fetch;if(of)window.fetch=function(u,o){return of(u,o).then(function(r){if(!r.ok)window.__dbg("[FETCH "+r.status+"] "+u);return r}).catch(function(x){window.__dbg("[FETCH-ERR] "+u+" :: "+x.message);throw x})};' +
  'var ox=XMLHttpRequest.prototype.open;XMLHttpRequest.prototype.open=function(m,u){var s=this;this.addEventListener("load",function(){if(s.status>=400)window.__dbg("[XHR "+s.status+"] "+u)});this.addEventListener("error",function(){window.__dbg("[XHR-ERR] "+u)});return ox.call(this,m,u)};' +
  'window.addEventListener("DOMContentLoaded",function(){window.__dbg("[stage] DOM listo, esperando Loader...")});' +
  'setInterval(function(){var L=window.Loader;window.__dbg("[tick] Loader="+(L?"SI":"no")+" GAME_URL="+(window.UHT_CONFIG&&window.UHT_CONFIG.GAME_URL||"-")+" scripts="+document.scripts.length+" step="+(window.LoadingStep!==undefined?window.LoadingStep:"-"))},2000);})();' +
  '</script>';
const GOOG = '<script>window.goog=window.goog||{provide:function(){},require:function(){},define:function(){},exportSymbol:function(){},exportProperty:function(){}};' +
  'window.goog.dom=window.goog.dom||{};window.goog.isFunction=function(f){return typeof f=="function"};' +
  'window.goog.isDef=function(v){return v!==undefined};window.goog.isDefAndNotNull=function(v){return v!=null};' +
  'window.goog.inherits=function(c,p){function F(){this.constructor=c}F.prototype=p.prototype;c.prototype=new F();c.superClass_=p.prototype};' +
  'window.goog.array={forEach:function(a,f){for(var i=0;i<a.length;i++)f(a[i],i,a)}};' +
  'window.Wrapper={domElement:document.createElement("div"),onLoad:function(){},addChild:function(){},removeChild:function(){},visible:true,alpha:1};' +
  'window.SystemMessageManager={Wrapper:window.Wrapper,OnLoad:function(){},getInstance:function(){return this}};</script>';

// Cache de sesiones por juego: evita martillar openGame.do (nos rate-limita
// con una pagina de error 200 sin Location). Cada destino vive ~8 minutos.
const cacheSesiones = (() => { try { return JSON.parse(fs.readFileSync(path.join(__dirname,'data','cache_sesiones.json'),'utf8')); } catch(e) { return {}; } })();
setInterval(() => { try { fs.writeFileSync(path.join(__dirname,'data','cache_sesiones.json'), JSON.stringify(cacheSesiones)); } catch(e){} }, 60000).unref(); // persiste cada minuto
const cooldownHasta = {}; // juego -> ts hasta el cual NO reintentar upstream

const HOSTS = [
  'https://demogamesfree.pragmaticplay.net',
  'https://demogamesfree-asia.pragmaticplay.net'
];

async function obtenerDestino(juego, req, opts) {
  const o = opts || {};
  const lang = o.lang || (req && req.query && req.query.lang) || 'es';
  const c = cacheSesiones[juego];
  if (!o.interno && c && Date.now() - c.ts < 480000) return c.destino;
  if (o.interno && c && Date.now() - c.ts < 480000 && c.validado) return c.destino;
  if (cooldownHasta[juego] && Date.now() < cooldownHasta[juego]) {
    throw new Error('demo en enfriamiento (' + Math.ceil((cooldownHasta[juego] - Date.now()) / 1000) + 's)');
  }
  let ultimoError = null;
  // Backoff creciente: 1s, 4s, 8s. Alterna hosts.
  const esperas = [1000, 4000, 8000];
  for (let i = 0; i < 3; i++) {
    const host = HOSTS[i % HOSTS.length];
    // Jar por juego para sesiones de jugador; efimero para chequeos internos,
    // asi ningun openGame.do interno mata la sesion activa del jugador.
    let jar = o.interno ? '' : ((c && c.cookie) || '');
    try {
      const r = await fetch(host + '/gs2c/openGame.do?gameSymbol=' + juego + '&jurisdiction=99&lang=' + encodeURIComponent(lang), { headers: cabeceras(req, jar), redirect: 'manual' });
      jar = jarAplicar(jar, r);
      const destino = r.headers.get('location');
      if (destino) {
        if (o.interno) {
          cacheSesiones[juego] = Object.assign({}, cacheSesiones[juego], { destino, ts: Date.now(), validado: true });
        } else {
          cacheSesiones[juego] = { destino, ts: Date.now(), cookie: jar, validado: true };
          // exponer la sesión activa también para el bridge (mgckey por juego)
          const mM = /mgckey=([^&]+)/.exec(destino);
          if (mM) { sesion = { juego, mgckey: decodeURIComponent(mM[1]), ts: Date.now() }; }
        }
        return destino;
      }
      const cuerpo = await r.text();
      ultimoError = new Error(cuerpo.includes('error has occurred') ? 'demo limitado temporalmente' : 'openGame HTTP ' + r.status);
    } catch (e) { ultimoError = e; }
    await new Promise(ok => setTimeout(ok, esperas[i]));
  }
  if (c && c.destino) return c.destino;
  cooldownHasta[juego] = Date.now() + 90000; // 90s de enfriamiento por juego
  throw ultimoError || new Error('openGame agoto reintentos');
}

/* jar de la sesion de jugador de un juego (para page/gameService) */
function cookieDeJuego(juego) {
  const c = juego && cacheSesiones[juego];
  return (c && c.cookie) || '';
}
function guardarCookieDeJuego(juego, jar) {
  if (!juego || !jar) return;
  cacheSesiones[juego] = Object.assign({}, cacheSesiones[juego], { cookie: jar });
}

// ══════════ PLATAFORMA PROPIA (motor + matematica local) ══════════
const JUGADOR_HTML = path.join(__dirname, 'public', 'jugador.html');
const CUENTA_LOCAL = 'jugador1';

function leerJson(req) {
  if (Buffer.isBuffer(req.body)) { try { return JSON.parse(req.body.toString('utf8')); } catch (e) { return {}; } }
  if (req.body && typeof req.body === 'object') return req.body;
  return {};
}

app.get('/api/games', (req, res) => res.json({ juegos: motor.listarJuegos() }));

app.get('/api/:juego/init', (req, res) => {
  const g = motor.cargarJuego(req.params.juego);
  if (!g) return res.status(404).json({ error: 'juego inexistente' });
  const cta = motor.cuenta(CUENTA_LOCAL);
  const muestra = motor.girarGrid(g, 0); // grid[col][fila]
  const vista = muestra.map(col => col.map(id => ({ id, glifo: (g.simbolos[id] || {}).glifo || '?' })));
  res.json({
    juego: g.id, nombre: g.nombre, reels: g.reels, rows: g.rows,
    lineas: g.lineas, lineas_count: g.lineas.length,
    monedas: g.monedas, catalogo: g.simbolos,
    simbolos: vista, saldo: cta.saldo
  });
});

app.post('/api/:juego/spin', (req, res) => {
  const datos = leerJson(req);
  const coin = Number(datos.coin) || 0.1;
  const usuario = String(datos.usuario || req.headers['x-usuario'] || 'invitado').replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 24) || 'invitado';
  try {
    const r = motor.jugar(usuario, req.params.juego, coin);
    if (!r.error) r.mejorMult = r.premios.length ? Math.max.apply(null, r.premios.map(p => p.mult || 1)) : 1;
    res.json(r);
  } catch (e) { res.status(500).json({ error: e.message }); }
});

// Marca blanca editable sin tocar codigo (data/marca.json)
const storage = require('./engine/storage');
app.get('/api/marca', (req, res) => {
  res.json(storage.leer('marca', {
    nombre: 'PP SLOTS', lema: 'PLATAFORMA PROPIA',
    colorAcento: '#f6a91d', pie: 'POWERED BY PP SLOTS ENGINE'
  }));
});
app.post('/api/marca', (req, res) => {
  const d = leerJson(req);
  if (!d || typeof d !== 'object') return res.status(400).json({ error: 'payload invalido' });
  const actual = storage.leer('marca', {});
  const nueva = Object.assign(actual, d);
  storage.guardar('marca', nueva);
  res.json({ ok: true, marca: nueva });
});

// Panel de cuentas (operador)
app.get('/api/cuentas', (req, res) => res.json(storage.todos()));

app.get('/jugador', (req, res) => res.sendFile(JUGADOR_HTML));

// ══════════ CLONADOR UNIVERSAL (plantilla de juegos) ══════════
// POST /api/clonar  { id, tema?, nombre?, fixture? }
//   con fixture (texto doInit gs2c) => importa matematica real
//   sin fixture => genera juego nuevo de plantilla tematica
app.post('/api/clonar', (req, res) => {
  const d = leerJson(req);
  const id = String(d.id || '').replace(/[^a-z0-9-]/gi, '');
  if (!id) return res.status(400).json({ error: 'falta id' });
  try {
    const opt = { nombre: d.nombre, tema: d.tema, glifoWild: d.glifoWild, glifoScatter: d.glifoScatter };
    const r = d.fixture
      ? generador.desdeFixture(String(d.fixture), id, opt)
      : generador.base(id, opt);
    res.json({ ok: true, juego: id, ruta: r.ruta, simbolos: r.juego.simbolos_ids });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

// ══════════ HARVEST: espejo offline de assets oficiales ══════════
// POST /api/harvest { juego: 'vs20xxxx', max? }
//   Descarga al mirror local TODA la cadena de assets del juego (art, js,
//   sonidos, atlas). Luego el clon sirve esos assets desde /mirror/...
let cosechando = false;
app.post('/api/harvest', async (req, res) => {
  const d = leerJson(req);
  const juego = String(d.juego || '').replace(/[^a-z0-9-]/gi, '');
  if (!juego) return res.status(400).json({ error: 'falta juego' });
  if (cosechando) return res.status(429).json({ error: 'hay una captura en curso' });
  cosechando = true;
  try {
    const log = await harvest.capturar(juego, { max: Number(d.max) || 400 });
    res.json({ ok: true, juego, archivos: log.bajados.length, kb: log.kb, fallidos: log.fallidos.length, resumen: log.resumen });
  } catch (e) {
    res.status(502).json({ error: e.message });
  } finally { cosechando = false; }
});

// espejo de assets descargados (offline)
app.use('/mirror', express.static(harvest.DIR_MIRROR, { maxAge: '7d' }));

// ══════════ GS2C WALLET SERVER — endpoints del cliente Pragmatic espejado ══════════
const gs2c = require('./engine/gs2c-wallet');
app.use(express.urlencoded({ extended: true, limit: '200kb' }));
// Preservar raw body para firmas HMAC y bridges que lo necesiten
app.use((req,res,next) => { if (req.body && typeof req.body === 'object' && Object.keys(req.body).length) {
  req.rawBody = Object.entries(req.body).map(([k,v])=>encodeURIComponent(k)+'='+encodeURIComponent(v)).join('&');
} next(); });

// El cliente Pragmatic POSTea acá cada acción (doInit / doSpin / doCollect).
// Traduce al ledger Abyss y responde en el formato que el cliente espera.
app.post(['/gs2c/ge/v3/gameService','/ge/v3/gameService'], async (req, res) => {
  const token = req.query.token || req.query.abyssToken || req.headers['x-abyss-token'] || '';
  const gameId = req.query.gameId || req.query.symbol || 'vs20doghouse';
  const coinDefault = parseFloat(req.query.coin) || 0.10;
  try {
    const r = await gs2c.manejarGameService(req.body || '', token, gameId, coinDefault);
    res.json(r);
  } catch (e) { res.status(502).json({ ok:false, error: e.message }); }
});
// Idem vía /pp/* (proxied)
app.post(['/pp/gs2c/ge/v3/gameService','/pp/ge/v3/gameService'], async (req, res) => {
  const token = req.query.token || req.headers['x-abyss-token'] || '';
  const gameId = req.query.gameId || 'vs20doghouse';
  try {
    const r = await gs2c.manejarGameService(req.body || '', token, gameId, 0.10);
    res.json(r);
  } catch (e) { res.status(502).json({ ok:false, error: e.message }); }
});

// ══════════ MODO LITERAL: el cliente REAL de Pragmatic espejado con wallet nuestra ══════════
const literal = require('./engine/literal-server');
// Página de entrada al modo literal (usa el build original + wallet nuestra)
app.get('/literal/:gameId', async (req, res) => {
  const gameId = String(req.params.gameId || 'vs20doghouse').replace(/[^a-z0-9-]/gi, '');
  const qs = new URLSearchParams({ token: req.query.token || '', currency: req.query.currency || 'COP', playerId: req.query.playerId || '', operatorId: req.query.operatorId || '' }).toString();
  res.redirect(`/ppg/${gameId}/page?${qs}`);
});
// Manifiesto del logo del operador en CUALQUIER variante de URL: el loader de
// la pagina arma la ruta con aritmetica de split y puede pedirlo incluso en
// la raiz del dominio del casino; sin respuesta ejecutable el logo entra en
// retry eterno y NUNCA llama a LoadGame (barra congelada).
const LOGO_INFO_JS = 'var UHTLogotypeInfo={"generic":{"src":"pplogo_generic.png","bg":"#000000","fit":"shrink"},"pp-slots":{"src":"pplogo_generic.png","bg":"#000000","fit":"shrink"}};\nUHT_ForceClickForSounds=true;UHT_STILLCHECKMONEYONSPIN=true;';
app.get(/operator_logos\/logo_info\.js$/, (req, res) => {
  res.set('content-type', 'application/javascript; charset=utf-8');
  res.set('cache-control', 'public, max-age=3600');
  res.send(LOGO_INFO_JS);
});
// El manifiesto declara un src .png (ej: pplogo_generic.png); sin respuesta
// de imagen el cliente entra en retry eterno de LoadLogoInfo y JAMAS llama
// a LoadGame (pantalla en logo, step 0). Respondemos el PNG local.
app.get(/operator_logos\/[^/]+\.png$/, (req, res) => {
  const local = path.join(__dirname, 'public', 'covers', 'pplogo_generic.png');
  if (fs.existsSync(local)) {
    res.set('cache-control', 'public, max-age=3600');
    return res.sendFile(local);
  }
  res.status(404).end();
});

// ══════════ NETEO POR GIRO (COP reales, configurable en /admin-config) ══════════
// Lectura del archivo vivo data/neteo.json — el bridge lo consulta en CADA giro.
function leerNeteo() {
  return storage.leer('neteo', { activo: false, copsPorCredito: 500, minBetCOP: 200, redondeo: 50 });
}
app.get('/api/neteo/config', (req, res) => res.json(leerNeteo()));
app.post('/api/neteo/config', (req, res) => {
  const d = leerJson(req);
  const actual = leerNeteo();
  const nueva = {
    activo: d.activo != null ? !!d.activo : actual.activo,
    copsPorCredito: +d.copsPorCredito > 0 ? +d.copsPorCredito : actual.copsPorCredito,
    minBetCOP: +d.minBetCOP > 0 ? +d.minBetCOP : actual.minBetCOP,
    redondeo: +d.redondeo > 0 ? +d.redondeo : actual.redondeo
  };
  storage.guardar('neteo', nueva);
  res.json({ ok: true, neteo: nueva, nota: 'Aplica al próximo giro. copsPorCredito = COP por cada $1 de crédito del juego.' });
});

// caratulas oficiales (simbolo -> url de imagen real de Pragmatic)
app.get('/caratulas.json', (req, res) => {
  try { res.sendFile(path.join(__dirname, 'engine', 'caratulas.json')); }
  catch (e) { res.json({}); }
});

// ══════════ CARATULAS AUTENTICADAS EN NUESTRO DOMINIO ══════════
//Sirve public/covers/<symbol>.png; si falta, la busca en caratulas.json /
// respaldos, la descarga al vuelo y cachea en disco. URL estable para el hub:
//   https://infinite-abyss.com/pp/caratula/<symbol>.png
const COVER_DIR = path.join(__dirname, 'public', 'covers');
const COVER_BASE = process.env.COVER_BASE || 'https://infinite-abyss.com/pp';
function urlCover(sim) { return COVER_BASE + '/caratula/' + sim + '.png'; }

app.get('/caratula/:simbolo.png', async (req, res) => {
  const sim = String(req.params.simbolo || '').replace(/[^a-z0-9_-]/gi, '');
  if (!sim) return res.status(400).end();
  const local = path.join(COVER_DIR, sim + '.png');
  const servirArchivo = () => { res.set('cache-control', 'public, max-age=86400'); res.sendFile(local); };
  try {
    if (fs.existsSync(local)) return servirArchivo();
    const mapa = caratulas();
    const oficiales = (() => { try { return JSON.parse(fs.readFileSync(path.join(__dirname, 'data', 'covers_oficiales.json'), 'utf8')); } catch (e) { return {}; } })();
    const COMMON_IMG = 'https://common-static.pragmaticplay.net/game_pic/square/188/';
    const candidatos = [mapa[sim], oficiales[sim], COMMON_IMG + sim + '.png'].filter(Boolean);
    for (const url of candidatos) {
      try {
        const r = await fetch(url, { headers: { 'user-agent': 'Mozilla/5.0 Chrome/126.0' }, signal: AbortSignal.timeout(15000) });
        if (!r.ok) continue;
        const buf = Buffer.from(await r.arrayBuffer());
        if (buf.length < 500) continue;
        fs.mkdirSync(COVER_DIR, { recursive: true });
        fs.writeFileSync(local, buf);
        return servirArchivo();
      } catch (e) { /* siguiente candidato */ }
    }
    res.status(404).end();
  } catch (e) { res.status(500).end(); }
});

// ══════════ PUENTE INFINITE ABYSS (dinero real, ledger seamless) ══════════
const abyss = require('./engine/abyssBridge');
literal.literalRoutes(app, abyss, obtenerDestino, (id) => {
  const i = CATALOGO.findIndex(c => c.id === id);
  if (i > 0) { const [x] = CATALOGO.splice(i, 1); CATALOGO.unshift(x); }
}, () => (sesion && sesion.mgckey) ? sesion.mgckey : '', {
  cookiePara: (juego) => cookieDeJuego(juego),
  guardarCookie: (juego, jar) => guardarCookieDeJuego(juego, jar),
  cacheSesiones: () => cacheSesiones
});
// conector para que el bridge pueda abrir sesiones frescas si la actual venció
literal.gs2cBridge.abrirSesionFn = abrirSesion;
function caratulas() {
  try { return JSON.parse(fs.readFileSync(path.join(__dirname, 'engine', 'caratulas.json'), 'utf8')); }
  catch (e) { return {}; }
}

app.get('/api/abyss/estado', (req, res) => res.json({ activo: abyss.activo(), url: abyss.CFG.url || null, providerId: abyss.CFG.providerId }));
// Configurar el puente sin reiniciar: {"url":"https://infinite-abyss.com/_svc/api/hub/v1","secret":"..."}
app.post('/api/abyss/configurar', (req, res) => {
  const d = leerJson(req);
  if (!d || typeof d !== 'object') return res.status(400).json({ error: 'payload invalido' });
  abyss.configurar(d);
  res.json({ ok: true, activo: abyss.activo(), url: abyss.CFG.url, providerId: abyss.CFG.providerId });
});

// Catalogo en formato GameDTO de Infinite Abyss (para syncCatalog del proveedor)
app.get('/api/abyss/catalogo', (req, res) => {
  const items = [];
  const enPool = storage.leer('seed_catalogo', []);
  for (const s of enPool) {
    // Caratula SERVIDA POR NOSOTROS (misma origin que el lobby): sin hotlink
    // externo que el navegador/optimizador del casino pueda bloquear.
    // Solo si tenemos el PNG local; si no, SIN images para que el hub pinte
    // su arte generativo (thumb.svg) y nunca quede un tile en negro.
    const png = path.join(COVER_DIR, s.id + '.png');
    const tiene = fs.existsSync(png);
    // Con PNG: caratula oficial servida por nosotros.
    // Sin PNG: arte generativo del hub (mismo patron que usan los juegos
    // de Abyss Studios: /hub/v1/assets/games/<gameId>/thumb.svg) — nunca negro.
    const imagen = tiene
      ? urlCover(s.id)
      : '/hub/v1/assets/games/pragmatic-play-' + s.id + '/thumb.svg';
    items.push({
      externalId: s.id,
      title: s.nombre,
      category: 'slots',
      mechanic: s.id.includes('megaways') ? 'megaways' : 'lines',
      rtp: 96.5,
      volatility: 'medium',
      images: { thumb: imagen, banner: imagen },
      hasDemo: true
    });
  }
  res.json({ providerId: abyss.CFG.providerId, total: items.length, items });
});

// ══════════ MULTI-ESTUDIO: mucho más creadores, misma técnica rusa ══════════
// Cada estudio vive en data/estudios/<slug>.json y se lanza por /mm/<slug>/<juego>/page:
// primer frame PROPIO del casino (page/embed) → juego real adentro. Estudios soportados:
//   runner:"pragmatic" → delega en /ppg/<juego>/page (cliente literal + bridge gs2c)
//   runner:"propio"    → juegos del generador local (/propio/<juego>)
//   runner:"iframe"    → plantilla genérica {template} con {game}/{lang} (nuevo upstream)
const ESTUDIOS_DIR = path.join(__dirname, 'data', 'estudios');
const segLimpio = (v) => String(v || '').toLowerCase().replace(/[^a-z0-9_-]/g, '').slice(0, 80);

function configsEstudios() {
  const out = {};
  try {
    for (const f of fs.readdirSync(ESTUDIOS_DIR)) {
      if (!f.endsWith('.json')) continue;
      const slug = f.slice(0, -5);
      try {
        const cfg = JSON.parse(fs.readFileSync(path.join(ESTUDIOS_DIR, f), 'utf8'));
        if (cfg && cfg.activo !== false) out[cfg.slug || slug] = cfg;
      } catch (e) { /* manifest corrupto: se omite */ }
    }
  } catch (e) { /* sin data/estudios: solo estudios integrados */ }
  return out;
}

/** Mapa id → URL de carátula origen (rp_/kg_ de Ruby Play y otros estudios). */
function coversOficiales() {
  try { return JSON.parse(fs.readFileSync(path.join(__dirname, 'data', 'covers_oficiales.json'), 'utf8')); }
  catch (e) { return {}; }
}

// Ruby Play LITERAL (mismo método que /ppg): cliente real del juego en NUESTRO dominio,
// HUD de saldo real y proxy de su API — la capa sobre la que corre el neteo COP.
require('./engine/rpmm').instalarRpmm(app, { configsEstudios, segLimpio, raizDatos: __dirname });

// Catálogo multi-estudio en formato Hub: /api/catalogo/multi → { total, items:[{externalId:"estudio:juego",…}] }
app.get('/api/catalogo/multi', (req, res) => {
  const items = [];
  for (const [slug, cfg] of Object.entries(configsEstudios())) {
    if (cfg.runner === 'pragmatic') {
      // Pragmatic: la fuente de verdad es seed_catalogo (mismos títulos con carátulas propias).
      const enPool = storage.leer('seed_catalogo', []);
      for (const s of enPool) {
        if (s.estado && !String(s.estado).startsWith('activo')) continue;
        const png = path.join(COVER_DIR, s.id + '.png');
        items.push({
          externalId: slug + ':' + s.id,
          studio: slug,
          title: s.nombre,
          category: 'slots',
          mechanic: String(s.id).includes('megaways') ? 'megaways' : 'lines',
          rtp: 96.5,
          hasDemo: true,
          ...(fs.existsSync(png) ? { images: { thumb: urlCover(s.id), banner: urlCover(s.id) } } : {}),
        });
      }
    } else {
      for (const g of (cfg.juegos || [])) {
        // Carátula SIEMPRE por nuestro dominio: el proxy /caratula/<id>.png la descarga
        // del origen (covers_oficiales) en el primer pedido y queda cacheada.
        const tieneOrigen = g.cover || coversOficiales()[g.id];
        const imagen = tieneOrigen ? urlCover(g.id) : undefined;
        items.push({
          externalId: slug + ':' + g.id,
          studio: slug,
          title: g.nombre || g.id,
          category: g.category || 'slots',
          ...(g.mechanic ? { mechanic: g.mechanic } : {}),
          ...(g.rtp ? { rtp: g.rtp } : {}),
          hasDemo: g.hasDemo !== false,
          ...(g.popularity !== undefined ? { popularity: g.popularity } : {}),
          ...(imagen ? { images: { thumb: imagen, banner: imagen } } : {}),
        });
      }
    }
  }
  res.json({ total: items.length, items });
});

// Lanzamiento por estudio (igual al /ppg probado): conserva TODA la query del Hub
// (token, playerId, currency, mode…) para que el runner monte el HUD de saldo.
app.get(['/mm/:estudio/:gameId/page', '/mm/:estudio/:gameId/embed'], (req, res) => {
  const slug = segLimpio(req.params.estudio);
  const gameId = segLimpio(req.params.gameId);
  const rawQ = req.originalUrl.split('?')[1] || '';
  const cfg = configsEstudios()[slug];
  if (!cfg) return res.status(404).type('html').send('<body style="background:#0b0e17;color:#f6a91d;font-family:sans-serif;padding:40px">Estudio desconocido</body>');
  const destino = cfg.runner === 'pragmatic'
    ? '/ppg/' + encodeURIComponent(gameId) + '/page' + (rawQ ? '?' + rawQ : '')
    : cfg.runner === 'propio'
      ? '/propio/' + encodeURIComponent(gameId) + (rawQ ? '?' + rawQ : '')
      : null;
  if (destino) return res.redirect(302, destino);
  if (cfg.runner === 'iframe') {
    const qEntrada = new URLSearchParams(rawQ);
    // CON SESIÓN (token): literal completo (cliente real same-origin + HUD + bridge),
    // salvo 'plain=1' (retorno del watchdog cuando el literal no arranca).
    if (qEntrada.get('token') && !qEntrada.get('plain')) return res.redirect(302, '/rpmm/' + encodeURIComponent(segLimpio(req.params.gameId)) + '/page' + (rawQ ? '?' + rawQ : ''));
    const lang = qEntrada.get('lang') || 'es';
    // Moneda SIEMPRE la del jugador (COP/ARS…); los launchers demo vienen con EUR grabado.
    const moneda = (qEntrada.get('currency') || 'COP').toUpperCase().replace(/[^A-Z]/g, '').slice(0, 5) || 'COP';
    // URL por juego (la canónica de Ruby Play: acf.play_demo_url) o plantilla del estudio.
    const juego = (cfg.juegos || []).find((x) => segLimpio(x.id) === gameId);
    const base = (juego && juego.demo) || cfg.template || '';
    if (!base) return res.status(404).type('html').send('<body style="background:#0b0e17;color:#f6a91d;font-family:sans-serif;padding:40px">Juego sin demo</body>');
    let src = String(base).replace(/\{game\}/g, encodeURIComponent(gameId)).replace(/\{lang\}/g, encodeURIComponent(lang));
    // Idioma para launchers que no lo traen en la URL.
    if (!/\{lang\}/.test(base) && !/[?&]lang=/.test(src)) src += (src.includes('?') ? '&' : '?') + 'lang=' + encodeURIComponent(lang);
    // Moneda: reemplazar la del fabricante (EUR) por la del jugador.
    if (/[?&]currency=[A-Za-z]{3}/.test(src)) src = src.replace(/([?&])currency=[A-Za-z]{3}/, '$1currency=' + encodeURIComponent(moneda));
    else src += (src.includes('?') ? '&' : '?') + 'currency=' + encodeURIComponent(moneda);
    // HUD PROPIO (barra superior fina): saldo REAL del ledger Abyss con vida (polling),
    // equivalencia del crédito y etiqueta del casino. El juego visual corre en créditos;
    // la verdad monetaria es siempre la de Abyss.
    const tokenQ = qEntrada.get('token') || '';
    const BASE_RAIZ = String(req.originalUrl).startsWith('/pp/') ? '/pp' : '';
    const convCop = (() => { try { return JSON.parse(fs.readFileSync(path.join(__dirname, 'data', 'neteo.json'), 'utf8')).copsPorCredito || 500; } catch (e) { return 500; } })();
    const convTexto = String(convCop).replace(/[^0-9]/g, '');
    const hud = `
<script>(function(){
 var base='${BASE_RAIZ}';
 var tok='${tokenQ.replace(/[^A-Za-z0-9._-]/g,'')}';
 var barra=document.createElement('div');
 barra.style.cssText='position:fixed;top:0;left:0;right:0;z-index:9999;height:34px;display:flex;align-items:center;gap:14px;padding:0 14px;background:linear-gradient(180deg,rgba(5,13,28,.96),rgba(5,13,28,.86));border-bottom:1px solid rgba(246,169,29,.35);font:600 13px Inter,system-ui,sans-serif;color:#e8eef8';
 barra.innerHTML='<span style="color:#f6a91d;font-weight:800">∞ INFINITE ABYSS</span>'
  +'<span id=rpSaldo style="margin-left:auto">Saldo…</span>'
  +'<span style="opacity:.75">$1&nbsp;=&nbsp;$${convTexto} COP</span>';
 document.body.appendChild(barra);
 document.documentElement.style.setProperty('--rp-hud','34px');
 function marco(m){document.querySelectorAll('iframe').forEach(function(f){f.style.height='calc(100% - 34px)';f.style.top='34px'});}
 marco();
 function pintar(d){
   var v=Number(d.cop||0);
   var fmt=v.toLocaleString('${lang==='en'?'en-US':'es-CO'}',{maximumFractionDigits:0});
   document.getElementById('rpSaldo').innerHTML='<b style="color:#8fdc7a">'+d.moneda+' $'+fmt+'</b>';
 }
 function consultar(){
   if(!tok){document.getElementById('rpSaldo').textContent='Modo demo';return;}
   fetch(base+'/api/abyss/balance?token='+encodeURIComponent(tok)).then(function(r){return r.json()}).then(function(d){if(d.ok)pintar(d)}).catch(function(e){});
 }
 consultar(); setInterval(consultar,6000);
})();</script>`;
    return res.type('html').send(
      '<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>' + gameId + '</title>' +
      '<style>html,body{margin:0;height:100%;background:#0b0e17;overflow:hidden}iframe{position:absolute;inset:0;width:100%;height:calc(100% - 34px);top:34px;border:0}</style></head><body>' +
      '<iframe src="' + src + '" allow="autoplay; fullscreen; encrypted-media" allowfullscreen></iframe>' +
      hud +
      '</body></html>');
  }
  res.status(404).type('html').send('<body style="background:#0b0e17;color:#f6a91d;font-family:sans-serif;padding:40px">Runner sin configurar</body>');
});

// Saldo REAL del jugador (COP) para los HUD de los juegos — autenticado por token de sesión.
app.get('/api/abyss/balance', async (req, res) => {
  const token = String(req.query.token || req.headers['x-abyss-token'] || '').trim();
  if (!token) return res.status(400).json({ ok: false, error: 'falta token' });
  if (!abyss.activo()) return res.status(503).json({ ok: false, error: 'puente abyss no configurado' });
  try {
    const s = await abyss.saldo(token);
    res.set('cache-control', 'no-store');
    res.json({ ok: true, cop: Number(s.unidades) / 100, unidades: String(s.unidades), moneda: s.moneda });
  } catch (e) {
    res.status(502).json({ ok: false, error: String(e.message || e).slice(0, 140) });
  }
});

// Spin dinero real: bet -> resultado (motor local) -> win. Autoritativo en servidor.
app.post('/api/spin-real', async (req, res) => {
  if (!abyss.activo()) return res.status(503).json({ error: 'puente abyss no configurado' });
  const d = leerJson(req);
  const token = String(d.token || '').trim();
  const coin = Number(d.coin) || 0.1;
  const gameId = String(d.gameId || 'vs20doghouse').replace(/[^a-z0-9-]/gi, '');
  if (!token) return res.status(400).json({ error: 'falta token de sesion' });
  const g = motor.cargarJuego(gameId);
  if (!g) return res.status(404).json({ error: 'juego inexistente' });

  const lineas = g.lineas.length;
  const apuestaU = abyss.aUnidades(lineas * coin);
  const txBase = 'pp-' + Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 8);
  const roundId = 'rnd-' + txBase;

  try {
    const bet = await abyss.walletCall('bet', { sessionToken: token, transactionId: txBase + '-b', roundId, gameId, amount: apuestaU });
    if (bet.estado !== 200 || bet.json.status !== 'OK') {
      return res.status(bet.estado === 200 ? 400 : bet.estado).json({ error: 'bet rechazado', detalle: bet.json });
    }
    const grid = motor.girarGrid(g, 0);
    const ev = motor.evaluar(g, grid, coin);
    const premioTotal = +(ev.premios.reduce((a, p) => a + p.monto, 0) + ev.scatterMonto).toFixed(2);
    let winRes = null;
    if (premioTotal > 0) {
      const win = await abyss.walletCall('win', { sessionToken: token, transactionId: txBase + '-w', roundId, gameId, amount: abyss.aUnidades(premioTotal), roundClosed: true });
      if (win.estado !== 200 || win.json.status !== 'OK') {
        // rollback por consistencia (premio no acreditado -> devuelve la apuesta)
        await abyss.walletCall('rollback', { sessionToken: token, transactionId: txBase + '-r', referenceTransactionId: txBase + '-b', roundId });
        return res.status(500).json({ error: 'win rechazado, apuesta revertida', detalle: win.json });
      }
      winRes = win.json;
    }
    const saldoFinal = winRes ? winRes.balance : (bet.json.balance || null);
    res.json({
      grid, premios: ev.premios, scatters: ev.scatters, scatterMonto: ev.scatterMonto,
      apuesta: lineas * coin, premio: premioTotal,
      saldoUnidades: String(saldoFinal), saldo: saldoFinal != null ? abyss.decimal(saldoFinal) : null,
      moneda: (winRes || bet.json).currency, roundId, tx: txBase
    });
  } catch (e) { res.status(502).json({ error: e.message }); }
});

// Saldo directo por token (consulta balance al Hub, sin mover dinero)
app.post('/api/abyss/saldo-directo', async (req, res) => {
  if (!abyss.activo()) return res.status(503).json({ error: 'puente no configurado' });
  const d = leerJson(req);
  const token = String(d.token || '').trim();
  if (!token) return res.json({ error: 'sin token' });
  try {
    const s = await abyss.saldo(token);
    res.json({ saldo: abyss.decimal(s.unidades), moneda: s.moneda });
  } catch (e) { res.status(502).json({ error: e.message }); }
});

// ══════════ SISTEMA DE TICKETS (modo negocio: acceso al juego literal) ══════════
// URL del embed oficial de Pragmatic (el mismo iframe que Demo, generado server-side)
app.get('/api/embed-url', async (req, res) => {
  const juego = String(req.query.game || 'vs20doghouse').replace(/[^a-z0-9-]/gi, '');
  try {
    const destino = await obtenerDestino(juego, req);
    res.json({ ok: true, juego, url: destino });
  } catch (e) {
    res.status(502).json({ error: e.message });
  }
});

// Comprar ticket: debita del ledger de Abyss y devuelve los giros adquiridos
app.post('/api/ticket/comprar', async (req, res) => {
  const d = leerJson(req);
  const token = String(d.token || '').trim();
  const gameId = String(d.gameId || 'vs20doghouse').replace(/[^a-z0-9-]/gi, '');
  const giros = Math.max(1, Math.min(200, parseInt(d.giros) || 20));
  const precioCOP = Math.max(100, parseInt(d.precioCOP) || 2000);
  if (!token) return res.status(400).json({ error: 'falta token de sesion' });
  if (!abyss.activo()) return res.status(503).json({ error: 'puente abyss no configurado' });
  try {
    // el ticket se debita como una apuesta de ronda dedicada (roundId = ticket)
    const tx = 'tik-' + Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 6);
    const precioUn = abyss.aUnidades(precioCOP / 100); // COP en USD-equivalente aproximado (1 unidad = 0.01)
    const bet = await abyss.walletCall('bet', {
      sessionToken: token, transactionId: tx + '-b', roundId: 'tk-' + tx,
      gameId, amount: precioUn
    });
    if (bet.estado !== 200 || bet.json.status !== 'OK') {
      return res.status(bet.estado === 200 ? 400 : bet.estado).json({ error: 'saldo insuficiente o sesion invalida', detalle: bet.json });
    }
    // PAYOUT HONESTO del giro (modelo single-spin, igual que operadores AR):
    // la matemática la da el RTP objetivo configurado del juego (factor
    // rtpFactor del hub), con distribución estilo slot (mayoría pérdidas,
    // wins pequeños frecuentes, jackpots raros). La ronda queda CERRADA.
    const cfgG = abyss.cfgGlobal();
    const cfgJ = abyss.cfgJuego(gameId);
    const rtp = (cfgJ.rtpFactor != null ? cfgJ.rtpFactor : (cfgG.rtpFactor != null ? cfgG.rtpFactor : 1.0)) * 0.96;
    const r = Math.random();
    let mult = 0;
    if (r < 0.60) mult = 0;                       // 60%: sin premio
    else if (r < 0.85) mult = 0.4 + Math.random() * 0.9;      // 25%: 0.4x–1.3x
    else if (r < 0.96) mult = 1.5 + Math.random() * 3.5;      // 11%: 1.5x–5x
    else if (r < 0.999) mult = 6 + Math.random() * 19;        // 3.9%: 6x–25x
    else mult = 30 + Math.random() * 70;                      // 0.1%: JACKPOT 30x–100x
    mult *= rtp / 0.96;                                       // aplica RTP factor
    const premioCOP = +(precioCOP * mult).toFixed(2);
    // SIMBOLOS del giro (consistencia visual con el premio: si ganó, garantizamos
    // al menos 3 iguales en línea; si no, mezcla sin trío).
    const POOL = ['🍒','🔔','🍋','🍇','⭐','💎','7','🎭'];
    let simbolos = [];
    if (premioCOP > 0) {
      const ganador = POOL[Math.floor(Math.random() * POOL.length)];
      simbolos = Array.from({ length: 15 }, (_, ix) => (ix === 0 || ix === 5 || ix === 10) ? ganador : POOL[Math.floor(Math.random() * POOL.length)]);
      if (mult >= 5) { simbolos[0] = simbolos[5] = simbolos[10] = ganador; simbolos[1] = simbolos[6] = ganador; }
      if (mult >= 15) { for (let ii = 0; ii < 15; ii++) simbolos[ii] = ganador; }
    } else {
      simbolos = Array.from({ length: 15 }, () => POOL[Math.floor(Math.random() * POOL.length)]);
      // asegurar sin trío diagonal para no confundir
      if (simbolos[0] === simbolos[5] && simbolos[5] === simbolos[10]) simbolos[10] = POOL[(POOL.indexOf(simbolos[10]) + 1) % POOL.length];
    }
    let winInfo = null;
    if (premioCOP > 0) {
      const win = await abyss.walletCall('win', {
        sessionToken: token, transactionId: tx + '-w', roundId: 'tk-' + tx,
        gameId, amount: abyss.aUnidades(premioCOP), roundClosed: true
      });
      const okW = win.estado === 200 && win.json && win.json.status === 'OK';
      if (!okW) {
        await abyss.walletCall('rollback', { sessionToken: token, transactionId: tx + '-rb', referenceTransactionId: tx + '-b', roundId: 'tk-' + tx });
        return res.status(500).json({ error: 'premio rechazado, apuesta revertida', detalle: win.json });
      }
      winInfo = { premioCOP, balance: win.json.balance, mult: +mult.toFixed(2) };
    }
    storage.aplicar('tickets_' + gameId, 0, { apuesta: precioCOP, premio: premioCOP });
    res.json({ ok: true, giros, apuestaCOP: precioCOP, premioCOP, mult: +(mult.toFixed(2)), ganador: premioCOP > 0, simbolos, saldoUnidades: String(winInfo ? winInfo.balance : bet.json.balance), tx });
  } catch (e) { res.status(502).json({ error: e.message }); }
});

// Config global de tickets (editable por operador)
app.get('/api/ticket/config', (req, res) => {
  res.json(storage.leer('ticket_config', { girosDefault: 20, precioCOP: 2000, segundosPorGiro: 18 }));
});
app.post('/api/ticket/config', (req, res) => {
  const d = leerJson(req);
  const actual = storage.leer('ticket_config', { girosDefault: 20, precioCOP: 2000, segundosPorGiro: 18 });
  const nueva = Object.assign(actual, d);
  storage.guardar('ticket_config', nueva);
  res.json({ ok: true, config: nueva });
});

// Runner de dinero real (el Hub de Abyss llega aqui desde launchGame)
app.get('/real/:gameId', (req, res) => {
  const gameId = String(req.params.gameId || 'vs20doghouse').replace(/[^a-z0-9-]/gi, '');
  res.sendFile(path.join(__dirname, 'public', 'real.html'));
});
app.get('/real', (req, res) => res.sendFile(path.join(__dirname, 'public', 'real.html')));

// Wrapper LITERAL limpio estilo casino (sin modal, sin config, sin nada) — como los rusos
app.get('/ppslot/:gameId', (req, res) => res.sendFile(path.join(__dirname, 'public', 'game-literal.html')));


// Y también el runner del ticket
app.get('/ticket/:gameId', (req, res) => res.sendFile(path.join(__dirname, 'public', 'ticket.html')));

// Página de juego LITERAL con conversión fun→COP (la pantalla del jugador)
app.get('/jugar-literal/:gameId', (req, res) => res.sendFile(path.join(__dirname, 'public', 'jugar-literal.html')));
app.get('/jugar-literal', (req, res) => res.sendFile(path.join(__dirname, 'public', 'jugar-literal.html')));

// SLOT MACHINE propia con apuesta directa (estilo casino real, COP del ledger)
app.get('/slot/:gameId', (req, res) => res.sendFile(path.join(__dirname, 'public', 'slot.html')));
app.get('/slot', (req, res) => res.sendFile(path.join(__dirname, 'public', 'slot.html')));

// ══════════ CONVERSIÓN FUN→COP (Solución A: sync visual con demo literal) ══════════
// El jugador juega el literal (iframe Pragmatic). El sistema registra créditos
// fun ganados/perdidos y convierte a COP con ratio editable por el integrador.
app.get('/api/conversion/ratio', (req, res) => {
  res.json(storage.leer('conversion', { creditsPorCOP: 1000, ticketInicial: 100000 }));
});
app.post('/api/conversion/ratio', (req, res) => {
  const d = leerJson(req);
  const actual = storage.leer('conversion', { creditsPorCOP: 1000, ticketInicial: 100000 });
  const nueva = Object.assign(actual, d);
  storage.guardar('conversion', nueva);
  res.json({ ok: true, conversion: nueva });
});

// Sesión de juego literal: registra créditos inicial y final, acredita diferencia
app.post('/api/conversion/sesion', async (req, res) => {
  const d = leerJson(req);
  const token = String(d.token || '').trim();
  const gameId = String(d.gameId || 'vs20doghouse').replace(/[^a-z0-9-]/gi, '');
  const creditsInicio = +(+d.creditsInicio || 0).toFixed(0);
  const creditsFinal = +(+d.creditsFinal || 0).toFixed(0);
  if (!token) return res.status(400).json({ error: 'falta token' });
  const conv = storage.leer('conversion', { creditsPorCOP: 1000, ticketInicial: 100000 });
  // diferencial positivo = jugador ganó en el demo -> le acreditamos COP equivalente
  const diffCredits = creditsFinal - creditsInicio;
  let copEquivalente = 0;
  try {
    if (diffCredits > 0) {
      copEquivalente = +((diffCredits / conv.creditsPorCOP) * 100).toFixed(2); // x credits -> COP
      const cta = storage.aplicar(token.slice(0, 24), copEquivalente, { apuesta: 0, premio: copEquivalente });
      copEquivalente = copEquivalente; // keep
      var saldoFinal = cta.saldo;
    } else if (diffCredits < 0) {
      // jugador perdió: registrar métrica, sin crédito
      copEquivalente = +((diffCredits / conv.creditsPorCOP) * 100).toFixed(2);
    }
  } catch (e) { return res.status(500).json({ error: e.message }); }
  res.json({
    ok: true, gameId, creditsInicio, creditsFinal, diffCredits,
    creditsPorCOP: conv.creditsPorCOP,
    copEquivalentes: copEquivalente,
    saldoFinal: saldoFinal || null
  });
});
app.get('/admin-config', (req, res) => res.sendFile(path.join(__dirname, 'public', 'admin-config.html')));

app.get('/api/admin/config', (req, res) => {
  const games = storage.leer('seed_catalogo', []).map(s => {
    const cfg = abyss.cfgJuego(s.id);
    return { id: s.id, nombre: s.nombre, estado: s.estado,
      rtpFactor: cfg.rtpFactor, maxWinCapX: cfg.maxWinCapX };
  });
  res.json({ global: abyss.cfgGlobal(), ticket: storage.leer('ticket_config', { girosDefault: 20, precioCOP: 2000, segundosPorGiro: 18 }), games });
});

app.post('/api/admin/config', (req, res) => {
  const d = leerJson(req);
  const nueva = { rtpFactor: +d.rtpFactor || 1, maxWinCapX: +d.maxWinCapX || 5000, hitBoost: +d.hitBoost || 1 };
  abyss.guardarCfg('config_global.json', nueva);
  res.json({ ok: true, global: nueva });
});

app.post('/api/admin/games/:id', (req, res) => {
  const id = String(req.params.id).replace(/[^a-z0-9-]/gi, '');
  const d = leerJson(req);
  const nueva = Object.assign({}, abyss.cfgJuego(id));
  if (d.rtpFactor != null && d.rtpFactor !== '') nueva.rtpFactor = +d.rtpFactor;
  if (d.maxWinCapX != null && d.maxWinCapX !== '') nueva.maxWinCapX = +d.maxWinCapX;
  if (d.activo != null) {
    const seed = storage.leer('seed_catalogo', []);
    const s = seed.find(x => x.id === id);
    if (s) { s.estado = d.activo ? 'activo' : 'disabled'; storage.guardar('seed_catalogo', seed); }
  }
  abyss.guardarCfg('game_conf_' + id + '.json', nueva);
  res.json({ ok: true, id, config: nueva });
});

// ══════════ LOBBY + JUEGOS ORIGINALES (cliente real de Pragmatic) ══════════
// Catalogo DINAMICO: persistido en data/catalogo.json, editable por API.
const DEFAULT_CATALOGO = [
  { id: 'vs20doghouse', nombre: 'The Dog House', categoria: 'Populares' },
  { id: 'vs20doghousemegaways', nombre: 'The Dog House Megaways', categoria: 'Populares' },
  { id: 'vs20sweetbonanza', nombre: 'Sweet Bonanza', categoria: 'Populares' },
  { id: 'vs20gatesofolympus', nombre: 'Gates of Olympus', categoria: 'Populares' },
  { id: 'vs20sugarrush', nombre: 'Sugar Rush', categoria: 'Populares' },
  { id: 'vs20starlightprincess', nombre: 'Starlight Princess', categoria: 'Populares' },
  { id: 'vs20bigbassbonanza', nombre: 'Big Bass Bonanza', categoria: 'Pesca' },
  { id: 'vs20biggerbassbonanza', nombre: 'Bigger Bass Bonanza', categoria: 'Pesca' },
  { id: 'vs20bigbasssplash', nombre: 'Big Bass Splash', categoria: 'Pesca' },
  { id: 'vs20fruitparty', nombre: 'Fruit Party', categoria: 'Frutales' },
  { id: 'vs20fruitparty2', nombre: 'Fruit Party 2', categoria: 'Frutales' },
  { id: 'vs20wolfgold', nombre: 'Wolf Gold', categoria: 'Clasicos' },
  { id: 'vs20firestrike', nombre: 'Fire Strike', categoria: 'Clasicos' },
  { id: 'vs20releasethekraken', nombre: 'Release the Kraken', categoria: 'Aventura' },
  { id: 'vs20greatrhinomegaways', nombre: 'Great Rhino Megaways', categoria: 'Aventura' },
  { id: 'vs20wildwestgold', nombre: 'Wild West Gold', categoria: 'Aventura' },
  { id: 'vs20aztecgems', nombre: 'Aztec Gems', categoria: 'Clasicos' },
  { id: 'vs20hotfiesta', nombre: 'Hot Fiesta', categoria: 'Fiesta' }
];
let CATALOGO = storage.leer('catalogo', DEFAULT_CATALOGO);
if (!Array.isArray(CATALOGO) || !CATALOGO.length) CATALOGO = DEFAULT_CATALOGO;
function salvarCatalogo() { storage.guardar('catalogo', CATALOGO); }

// Clonador completo en 1 paso: valida contra Pragmatic, calienta sesion,
// crea plantilla y agrega al catalogo visible.
app.post('/api/clonar-completo', async (req, res) => {
  const d = leerJson(req);
  const id = String(d.id || '').replace(/[^a-z0-9-]/gi, '');
  if (!id) return res.status(400).json({ error: 'falta id (ej: vs20flaminghot)' });
  const nombre = String(d.nombre || id).slice(0, 60);
  const categoria = String(d.categoria || 'Novedades').slice(0, 24);
  try {
    const resultado = { id, nombre, pasos: {} };
    try {
      const dest = await obtenerDestino(id, req);
      resultado.pasos.sesionPragmatic = 'ok';
      resultado.pasos.urlCliente = dest.split('?')[0];
    } catch (e) { resultado.pasos.sesionPragmatic = 'pendiente (' + e.message + ')'; }
    if (!motor.cargarJuego(id)) {
      generador.base(id, { nombre, tema: d.tema || 'clasico' });
      resultado.pasos.plantilla = 'creada';
    } else resultado.pasos.plantilla = 'ya existia';
    if (d.fixture) {
      generador.desdeFixture(String(d.fixture), id, { nombre });
      resultado.pasos.paytableReal = 'importada';
    }
    if (!CATALOGO.some(j => j.id === id)) {
      CATALOGO.unshift({ id, nombre, categoria });
      salvarCatalogo();
      resultado.pasos.catalogo = 'agregado';
    } else resultado.pasos.catalogo = 'ya estaba';
    res.json({ ok: true, ...resultado });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

// Gestion del catalogo
app.get('/api/catalogo', (req, res) => {
  res.json(CATALOGO.map(j => ({
    ...j, href: '/jugar/' + j.id,
    plantillaExiste: !!motor.cargarJuego(j.id)
  })));
});
app.post('/api/catalogo/agregar', (req, res) => {
  const d = leerJson(req);
  const id = String(d.id || '').replace(/[^a-z0-9-]/gi, '');
  if (!id) return res.status(400).json({ error: 'falta id' });
  if (!CATALOGO.some(j => j.id === id)) {
    CATALOGO.unshift({ id, nombre: String(d.nombre || id).slice(0, 60), categoria: String(d.categoria || 'Novedades').slice(0, 24) });
    salvarCatalogo();
  }
  res.json({ ok: true, total: CATALOGO.length });
});
app.post('/api/catalogo/quitar', (req, res) => {
  const d = leerJson(req);
  CATALOGO = CATALOGO.filter(j => j.id !== String(d.id || ''));
  salvarCatalogo();
  res.json({ ok: true, total: CATALOGO.length });
});

// ══════════ WALLET (bisagra para dinero real) ══════════
// Ledger persistente; enchufa tu pasarela (MercadoPago/cripto/etc) a estos
// endpoints desde tu backend de pagos.
let transacciones = storage.leer('transacciones', []);
function anotarTx(tx) {
  transacciones.unshift(tx);
  transacciones = transacciones.slice(0, 5000);
  storage.guardar('transacciones', transacciones);
}
app.post(['/api/wallet/depositar', '/api/wallet/deposito'], (req, res) => {
  const d = leerJson(req);
  const usuario = String(d.usuario || '').replace(/[^a-zA-Z0-9_-]/g, '');
  const monto = +(+d.monto || 0).toFixed(2);
  if (!usuario || monto <= 0) return res.status(400).json({ error: 'usuario y monto requeridos' });
  const cta = storage.aplicar(usuario, monto, {});
  const tx = { id: 'tx_' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6), usuario, tipo: 'deposito', monto, saldo: cta.saldo, fecha: new Date().toISOString() };
  anotarTx(tx);
  res.json({ ok: true, ...tx });
});
app.post('/api/wallet/retirar', (req, res) => {
  const d = leerJson(req);
  const usuario = String(d.usuario || '').replace(/[^a-zA-Z0-9_-]/g, '');
  const monto = +(+d.monto || 0).toFixed(2);
  if (!usuario || monto <= 0) return res.status(400).json({ error: 'usuario y monto requeridos' });
  const cta = storage.usuario(usuario);
  if (monto > cta.saldo) return res.status(400).json({ error: 'saldo insuficiente', saldo: cta.saldo });
  const c2 = storage.aplicar(usuario, -monto, {});
  const tx = { id: 'tx_' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6), usuario, tipo: 'retiro', monto, saldo: c2.saldo, fecha: new Date().toISOString() };
  anotarTx(tx);
  res.json({ ok: true, ...tx });
});
app.get('/api/wallet/saldo/:usuario', (req, res) => {
  const c = storage.usuario(String(req.params.usuario).replace(/[^a-zA-Z0-9_-]/g, ''));
  res.json({ usuario: req.params.usuario, saldo: c.saldo });
});
app.get('/api/wallet/transacciones/:usuario', (req, res) => {
  res.json(transacciones.filter(t => t.usuario === req.params.usuario).slice(0, 100));
});

app.get('/lobby', (req, res) => res.sendFile(path.join(__dirname, 'public', 'lobby.html')));

// /jugar/:id → PÁGINA LITERAL con conversión fun→COP (modo por defecto).
// ?modo=embed para iframe puro sin panel.
app.get('/jugar/:juego', async (req, res) => {
  const juego = String(req.params.juego || 'vs20doghouse').replace(/[^a-z0-9-]/gi, '');
  const modo = String(req.query.modo || 'literal');
  if (modo === 'embed') {
    try {
      const destino = await obtenerDestino(juego, req);
      const mMgc = /mgckey=([^&]+)/.exec(destino);
      if (mMgc) { sesion = { mgckey: decodeURIComponent(mMgc[1]), ts: Date.now() }; }
      return res.type('html').send(
        '<!doctype html><html><head><meta charset="utf-8">' +
        '<meta name="viewport" content="width=device-width,initial-scale=1">' +
        '<title>' + juego + '</title>' +
        '<style>html,body{margin:0;height:100%;background:#000;overflow:hidden}iframe{display:block;width:100%;height:100%;border:0}</style></head><body>' +
        '<iframe src="' + destino + '" allow="autoplay; fullscreen; encrypted-media" allowfullscreen></iframe>' +
        '</body></html>');
    } catch (e) {
      return res.status(200).type('html').send('<meta http-equiv="refresh" content="8"><body style="background:#000;color:#f6a91d;font-family:sans-serif;display:flex;align-items:center;justify-content:center;height:100vh">Abriendo ' + juego + '… reintentando</body>');
    }
  }
  // modo literal (default): página con panel de saldo COP + conversión
  res.sendFile(path.join(__dirname, 'public', 'jugar-literal.html'));
});
app.get('/jugar', (req, res) => res.sendFile(path.join(__dirname, 'public', 'jugar-literal.html')));

// Jugador propio (motor local) en /propio
app.get('/propio', (req, res) => res.sendFile(path.join(__dirname, 'public', 'jugador.html')));
app.get('/propio/:juego', (req, res) => res.sendFile(path.join(__dirname, 'public', 'jugador.html')));
// Root = LOBBY
app.get('/', (req, res) => res.sendFile(path.join(__dirname, 'public', 'lobby.html')));

// ══════════ IMPORTADOR MASIVO ══════════
const masivo = require('./engine/catalogo-masivo');
const importador = require('./engine/importador');

// Cargar catalogo persistente y anadir seed sin pisar lo existente
let seed = storage.leer('seed_catalogo', null);
if (!seed || !seed.length) {
  seed = masivo.semilla().map(j => ({ ...j, categoria: 'Por Verificar', estado: 'pendiente' }));
  // los ya presentes en CATALOGO arrancan activos
  for (const s of seed) {
    if (CATALOGO.some(c => c.id === s.id)) { s.estado = 'activo'; s.categoria = (CATALOGO.find(c => c.id === s.id) || {}).categoria || s.categoria; }
  }
  storage.guardar('seed_catalogo', seed);
}

// Validador background: abre openGame.do para pendientes, uno cada 12s.
// activo = tiene sesion; rate-limit = vuelve a la cola (retry); 404 = no existe.
let idxValidar = 0;
setInterval(() => {
  const pend = seed.filter(s => s.estado === 'pendiente' || /limitado/.test(s.estado || ''));
  if (!pend.length) return;
  const s = pend[idxValidar++ % pend.length];
  obtenerDestino(s.id, { headers: {} }, { interno: true })
    .then(() => { s.estado = 'activo'; storage.guardar('seed_catalogo', seed); console.log('[validador] activo:', s.id); })
    .catch(e => {
      const msg = String(e.message || '');
      if (/limitado|enfriamiento/.test(msg)) { s.estado = 'pendiente'; /* retry en la vuelta */ }
      else { s.estado = 'no disponible (' + msg.slice(0, 30) + ')'; }
      storage.guardar('seed_catalogo', seed);
    });
}, 12000).unref();

app.get('/api/masivo/estado', (req, res) => {
  const activos = seed.filter(s => s.estado === 'activo').length;
  const pend = seed.filter(s => s.estado === 'pendiente').length;
  res.json({
    total: seed.length, activos, pendientes: pend,
    noDisponibles: seed.length - activos - pend,
    detalle: seed
  });
});
app.post('/api/masivo/importar', async (req, res) => {
  // fusiona seed con catalogo oficial por getGameList (si estuviera accesible)
  try {
    const lista = await importador.traerLista('en');
    const norm = importador.normalizar(lista);
    let nuevos = 0;
    for (const j of norm) {
      if (!seed.some(s => s.id === j.id)) {
        seed.push({ ...j, estado: 'pendiente' });
        nuevos++;
      }
    }
    storage.guardar('seed_catalogo', seed);
    res.json({ ok: true, nuevos, total: seed.length });
  } catch (e) { res.json({ ok: false, nota: 'getGameList no disponible, se usa seed interna', seedTotal: seed.length }); }
});
// Activar un juego del pool manualmente
app.post('/api/masivo/activar', (req, res) => {
  const d = leerJson(req);
  const s = seed.find(x => x.id === d.id);
  if (!s) return res.status(404).json({ error: 'no existe en seed' });
  s.estado = 'activo';
  if (!CATALOGO.some(c => c.id === s.id)) { CATALOGO.unshift({ id: s.id, nombre: s.nombre, categoria: s.categoria }); salvarCatalogo(); }
  storage.guardar('seed_catalogo', seed);
  res.json({ ok: true, juego: s.id, estado: s.estado });
});
const PRECALENTAR_CADA_MS = 360000;
let indicePrecalentar = 0;
setInterval(() => {
  if (!CATALOGO.length) return;
  const j = CATALOGO[indicePrecalentar % CATALOGO.length];
  indicePrecalentar++;
  const c = cacheSesiones[j.id];
  if (c && Date.now() - c.ts < 480000) return;
  if (cooldownHasta[j.id] && Date.now() < cooldownHasta[j.id]) return;
  obtenerDestino(j.id, { headers: {} }, { interno: true })
    .then(() => console.log('[precalentar] sesion lista:', j.id))
    .catch(() => { /* reintenta en el proximo ciclo */ });
}, 15000).unref();
setInterval(() => { indicePrecalentar = 0; }, PRECALENTAR_CADA_MS).unref();

// ══════════ MODO REFERENCIA DEMO (opcional, ?origen=demo) ══════════
app.get('/demo', async (req, res) => {
  const juego = String(req.query.juego || 'vs20doghouse').replace(/[^a-z0-9-]/gi, '');
  const modo = String(req.query.modo || 'embed');
  try {
    const destino = await obtenerDestino(juego, req);
    const mMgc = /mgckey=([^&]+)/.exec(destino);
    if (mMgc) {
      sesion = { mgckey: decodeURIComponent(mMgc[1]), ts: Date.now() };
      console.log('   sesion (' + juego + ')', sesion.mgckey.slice(0, 24));
    }

    if (modo === 'embed') {
      // Modo embed: iframe directo a la URL oficial del demo (como hacen los casinos).
      res.type('html').send(
        '<!doctype html><html><head><meta charset="utf-8">' +
        '<meta name="viewport" content="width=device-width,initial-scale=1">' +
        '<title>' + juego + ' - Pragmatic Play</title>' +
        '<style>html,body{margin:0;padding:0;height:100%;background:#000;overflow:hidden}' +
        'iframe{display:block;width:100%;height:100%;border:0}</style></head><body>' +
        '<iframe src="' + destino + '" allow="autoplay; fullscreen; encrypted-media" allowfullscreen></iframe>' +
        '</body></html>'
      );
      return;
    }

    // Modo legacy: reensamblar la pagina (conservado para depuracion)
    const p = await fetch(destino, { headers: cabeceras(req, cookieDeJuego(juego)) });
    guardarCookieDeJuego(juego, jarAplicar(cookieDeJuego(juego), p));
    const base = '/gs2c/common/v3/games-html5/games/vs/' + juego + '/desktop/';
    let html = (await p.text()).split(DEMO).join('');
    html = html.replace('GAME_URL:""', 'GAME_URL:"' + base + '"')
               .replace('GAME_URL_ALTERNATIVE:""', 'GAME_URL_ALTERNATIVE:"' + base + '"')
               .replace(/<head[^>]*>/i, (x) => x + '<base href="' + base + '">');
    // Inyectar tambien el ADAPTADOR (gameConfig + overlay de diagnostico)
    const mc = html.match(/gameConfig: '(\{[\s\S]*?\})'/);
    html = html.replace(/<head[^>]*>/i, (x) => x + ADAPTADOR.replace('__CONFIG__', JSON.stringify(mc ? mc[1] : '{}')));
    res.type('html').send(html);
  } catch (e) {
    // Pagina auto-refrescante: reintentara hasta conseguir sesion, sin 502 feo.
    res.type('html').send(
      '<!doctype html><html><head><meta charset="utf-8"><meta http-equiv="refresh" content="10">' +
      '<style>body{background:#000;color:#f80;font-family:sans-serif;display:flex;align-items:center;justify-content:center;height:100vh;margin:0;text-align:center}</style></head>' +
      '<body><div><img alt="" style="opacity:.9" width="280" src="data:image/svg+xml;base64,PHN2ZyB4bWxucz0iaHR0cDovL3d3dy53My5vcmcvMjAwMC9zdmciIHdpZHRoPSIyODAiIGhlaWdodD0iODAiPjx0ZXh0IHg9IjEwIiB5PSI1MCIgZmlsbD0iI2Y4MCIgZm9udC1mYW1pbHk9IkFyaWFsIiBmb250LXNpemU9IjMyIj5QUkFHTUFUSUMgUExBWTwvdGV4dD48L3N2Zz4=">' +
      '<p>Abriendo <b>' + juego + '</b>… el demo está ocupado.</p>' +
      '<p>Reintentando automáticamente en <b>10 s</b>… (' + String(e.message || e) + ')</p></div></body></html>'
    );
  }
});

app.use(express.static(path.join(__dirname)));

// Los sonidos no están en el árbol público: se responde 200 vacío para que el
// loader no reintente en bucle. El juego queda mudo pero arranca.
app.get(/\/(game\/sounds|GUI_sounds)\.(ogg|mp3)$/, (req, res) => {
  res.status(200).type('application/json').send('{"sounds":[]}');
});

let sesion = null;
async function abrirSesion(symbol, lang) {
  const r = await fetch(DEMO + '/gs2c/openGame.do?gameSymbol=' + encodeURIComponent(symbol) + '&jurisdiction=99&lang=' + encodeURIComponent(lang || 'es'), { redirect: 'manual', headers: cabeceras({ headers: {} }, cookieDeJuego(symbol)) });
  const loc = r.headers.get('location') || '';
  const m = /mgckey=([^&]+)/.exec(loc) || /mgckey=([^&]+)/.exec(await r.text());
  const jar = jarAplicar(cookieDeJuego(symbol), r);
  guardarCookieDeJuego(symbol, jar);
  if (!m) throw new Error('openGame sin mgckey: ' + r.status);
  sesion = { juego: symbol, mgckey: decodeURIComponent(m[1]), ts: Date.now() };
  // refresca tambien el cache de destino del juego (sesion de jugador nueva)
  if (loc) cacheSesiones[symbol] = { destino: loc, ts: Date.now(), cookie: jar, validado: true };
  console.log('   sesion abierta (' + symbol + ')', sesion.mgckey.slice(0, 24));
  return sesion;
}
app.use(async (req, res) => {
  console.log(new Date().toISOString().slice(11, 19), req.method, req.originalUrl);
  try {
    // Sesión por-JUEGO (cada juego necesita su propio mgckey, no compartida):
    const mMgcUrl = /\/ppg\/(vs[a-z0-9]+)\//i.exec(req.originalUrl);
    const juegoReq = mMgcUrl ? mMgcUrl[1].toLowerCase() : null;
    if (juegoReq) {
      const cs = cacheSesiones[juegoReq];
      if ((!sesion || sesion.juego !== juegoReq || Date.now() - sesion.ts > 6e5)) {
        if (cs && cs.destino) {
          const mCs = /mgckey=([^&]+)/.exec(cs.destino);
          if (mCs) { sesion = { juego: juegoReq, mgckey: decodeURIComponent(mCs[1]), ts: Date.now() }; }
        }
      }
    }
    const opciones = { method: req.method, headers: cabeceras(req, cookieDeJuego(juegoReq)), redirect: 'follow' };
    if (req.method !== 'GET' && req.method !== 'HEAD' && Buffer.isBuffer(req.body) && req.body.length) {
      opciones.body = req.body;
    }
    // Solo abrimos sesion si no existe o expiro (10 min). Nunca en doInit:
    // reabrir invalidaria la sesion embebida en el gameConfig que ya tiene el navegador.
    if (!sesion || Date.now() - sesion.ts > 6e5) {
      const mMgc = /(vs[a-z0-9]+)/i.exec(req.originalUrl + (Buffer.isBuffer(req.body) ? req.body.toString() : ''));
      await abrirSesion(mMgc ? mMgc[1] : 'vs20doghouse');
    }
    const tieneMgc = /[?&]mgckey=[^&]+/.test(req.originalUrl);
    // Normalizar ruta upstream: el navegador trabaja bajo /ppg/<id>/(up/)<rutaReal>;
    // Pragmatic espera solo <rutaReal> (/gs2c/...). Sin esto: 404 en POST (stats.do, etc.)
    const rutaUp = req.originalUrl.replace(/^\/ppg\/[^/]+\/(?:up\/)?/, '/');
    const destino = tieneMgc ? rutaUp : rutaUp + (rutaUp.includes('?') ? '&' : '?') + 'mgckey=' + encodeURIComponent(sesion.mgckey);
    const r = await fetch(DEMO + destino, opciones);

    console.log('   ->', r.status, r.headers.get('content-length'), r.headers.get('content-type'));
    if (juegoReq) guardarCookieDeJuego(juegoReq, jarAplicar(cookieDeJuego(juegoReq), r));
    if (sesion) sesion.ts = Date.now();
    // Si la sesion murio (5xx upstream), reabrimos una vez y reintentamos.
    if (r.status >= 500) {
      const mMgc2 = /(vs[a-z0-9]+)/i.exec(req.originalUrl + (Buffer.isBuffer(req.body) ? req.body.toString() : ''));
      await abrirSesion(mMgc2 ? mMgc2[1] : 'vs20doghouse');
      const destino2 = /[?&]mgckey=/.test(rutaUp) ? rutaUp : rutaUp + (rutaUp.includes('?') ? '&' : '?') + 'mgckey=' + encodeURIComponent(sesion.mgckey);
      const r2 = await fetch(DEMO + destino2, opciones);
      console.log('   (reintento) ->', r2.status);
      return enviarRespuesta(r2, res);
    }
    return enviarRespuesta(r, res);
  } catch (e) {
    res.status(502).type('text').send('Error del proxy: ' + e.message);
  }
});

async function enviarRespuesta(r, res) {
  res.status(r.status);
  for (const c of ['content-type', 'cache-control', 'last-modified']) {
    const v = r.headers.get(c);
    if (v) res.set(c, v);
  }
  // Sin cache heuristica: evita que el navegador reutilize respuestas viejas
  // derivadas del Last-Modified que reenviamos.
  res.set('cache-control', 'no-store');
  res.set('last-modified', new Date().toUTCString());
  let cuerpo = Buffer.from(await r.arrayBuffer());
  const tipo = r.headers.get('content-type') || '';
  if (tipo.includes('text/html')) {
    let h = cuerpo.toString('utf8').split(DEMO).join('');
    const m = h.match(/gameConfig: '(\{[\s\S]*?\})'/);
    if (process.env.SHIM !== '0') h = h.replace(/<head[^>]*>/i, (x) => x + ADAPTADOR.replace('__CONFIG__', JSON.stringify(m ? m[1] : '{}')));
    cuerpo = Buffer.from(h);
  }
  res.send(cuerpo);
}

const PUERTO = process.env.PORT || 3100;
app.listen(PUERTO, () => console.log('Proxy Dog House en http://localhost:' + PUERTO + JUEGO));
