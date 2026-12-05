'use strict';
/* GS2C MONEY BRIDGE
 * Intercepta las llamadas gameService del cliente Pragmatic espejado y mueve
 * COP reales en el ledger de Infinite Abyss según el resultado que el propio
 * Pragmatic entregó. La matemática ES la de Pragmatic; nosotros solo somos el
 * puente monetario con el ratio credits<->COP configurable.
 */
const fs = require('fs');
const path = require('path');

function conversionCfg() {
  try { return JSON.parse(fs.readFileSync(path.join(__dirname,'..','data','conversion.json'),'utf8')); }
  catch(e) { return { creditsPorCOP: 1000 }; } // 1000 créditos demo = 100 COP (ver abajo)
}

function fetchForm(url, form, extraHeaders) {
  const body = Object.entries(form).map(([k,v])=>encodeURIComponent(k)+'='+encodeURIComponent(v)).join('&');
  return fetch(url, {
    method:'POST',
    headers: Object.assign({'content-type':'application/x-www-form-urlencoded'}, extraHeaders||{})
  }).then(r=>r.text());
}

function parseForm(txt) {
  const out = {};
  for (const pair of String(txt).split('&')) {
    const i = pair.indexOf('=');
    if (i<0) continue;
    out[decodeURIComponent(pair.slice(0,i))] = decodeURIComponent(pair.slice(i+1).replace(/\+/g,' '));
  }
  return out;
}

/* saldos persistentes por sessionKey para calcular deltas entre rounds */
const DIR = path.join(__dirname,'..','data','gs2c');
function loadSaldo(k) {
  try { return JSON.parse(fs.readFileSync(path.join(DIR,k+'.json'),'utf8')).credits; }
  catch(e) { return null; }
}
function saveSaldo(k, credits) {
  try { fs.mkdirSync(DIR,{recursive:true}); } catch(e) {}
  try { fs.writeFileSync(path.join(DIR, encodeURIComponent(k)+'.json'), JSON.stringify({credits, ts:Date.now()})); } catch(e) {}
}

/**
 * Proxy de gameService: reenvía a Pragmatic (resultado auténtico), extrae el
 * balance, calcula delta vs sesión anterior y mueve COP en Abyss.
 */
async function proxyGameService({ upstreamUrl, formBody, abyssToken, gameId, providerId, currency, mgckey, cookie }) {
  const conv = conversionCfg();
  const creditsPorCOP = conv.creditsPorCOP || 1000;
  // escala: el reporte del demo es en centavos-units (100000 = $1000.00). Multiplicador
  // para convertir units -> créditos y créditos -> COP está en creditsPorCOP.
  const ssid = (formBody.mgckey || formBody.sessionKey || mgckey || abyssToken || 'anon').slice(0,60);
  const saldoPrevio = loadSaldo(ssid);

  // 1) Pedir resultado auténtico a Pragmatic. El mgckey de la SESIÓN FRESCA es
  //    obligatorio (en la URL, como hace el cliente) — si está vencido, upstream
  //    responde "unlogged". Si eso pasa, abrir sesión nueva y reintentar una vez.
  const formCompleto = Object.assign({}, formBody);
  if (mgckey) formCompleto.mgckey = mgckey;
  let raw = '';
  const abrirSesionRef = exports.abrirSesionFn;
  let jarSesion = cookie || ''; // cookie de la sesion del juego (protoccolo: obligatoria)
  for (let intento = 0; intento < 2; intento++) {
    const q = formCompleto.mgckey ? (upstreamUrl.split('?')[0] + '?nocache=' + Date.now() + '&mgckey=' + encodeURIComponent(formCompleto.mgckey)) : upstreamUrl;
    try {
      const rr = await fetch(q, {
        method: 'POST',
        headers: Object.assign({
          'content-type': 'application/x-www-form-urlencoded',
          'user-agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0 Safari/537.36'
        }, jarSesion ? { cookie: jarSesion } : {}),
        body: Object.entries(formCompleto).map(([k,v])=>encodeURIComponent(k)+'='+encodeURIComponent(v)).join('&')
      });
      raw = await rr.text();
      // roll-forward de cookies de la respuesta (mantener viva la sesión)
      const puestas = rr.headers.getSetCookie ? rr.headers.getSetCookie() : [];
      for (const c of puestas) {
        const par = c.split(';')[0];
        const nombre = par.split('=')[0];
        jarSesion = jarSesion.split('; ').filter((x) => x && x.split('=')[0] !== nombre).concat(par).join('; ');
      }
      console.log('[bridge-fetch]', intento, rr.status, 'len', raw.length);
    } catch (e) { raw = 'frc=' + encodeURIComponent(e.message); }
    if (!/^unlogged/.test(raw.trim()) && !/^500\s*$/.test(raw.trim())) break;
    // sesión vencida: pedir una nueva y repetir
    if (abrirSesionRef && intento === 0) {
      try {
        const nueva = await abrirSesionRef(gameId);
        if (nueva && nueva.mgckey) { formCompleto.mgckey = nueva.mgckey; formCompleto.sessionKey = undefined; delete formCompleto.sessionKey; }
      } catch (e) { /* seguir con lo que hay */ }
    }
  }
  const parsed = parseForm(raw);

  // 2) Extraer el balance del response (formato variable: balance=100,000.00)
  const balStr = (parsed.balance || parsed.balance_cash || '').replace(/[^0-9.]/g,'');
  const balNum = parseFloat(balStr) || 0;
  // credits en el response suelen venir * 100 (cents). creditsReales = balNum
  const creditsNow = balNum;

  // 3) Delta vs sesión previa: positivo = ganancia del jugador.
  //    IMPORTANTE: doInit SIEMPRE reporta 100,000.00 (reset demo). Si se contara
  //    como delta, un reload tras ganar figuraría como pérdida. El doInit solo
  //    actualiza la línea base; NO mueve dinero.
  const esInit = formCompleto.action === 'doInit' || parsed.def_s !== undefined;
  let deltaCredits = 0;
  if (!esInit && saldoPrevio != null) deltaCredits = creditsNow - saldoPrevio;
  saveSaldo(ssid, creditsNow);

  // 4) CONVERTIR + NETEAR COP REAL por giro (TODO configurable desde /admin-config):
  //    - copsPorCredito: cuántos COP vale 1 crédito del juego (1 crédito del
  //      demo = 1 "dólar" visual; ej: 500 => apuesta de $2.00 = $1.000 COP).
  //    - activo: enciende/apaga el neteo real sin reiniciar.
  //    delta>0 = win (acredita COP), delta<0 = bet (debita |delta| COP).
  //    doInit solo actualiza línea base (no mueve dinero).
  const cfgNeteo = (() => {
    try { return JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'data', 'neteo.json'), 'utf8')); }
    // Sin config: ENCENDIDO (equivale a activo:true). El neteo solo mueve dinero si
    // hubo apuesta/estrepo detectado y la sesión trae abyssToken — sin token no pasa nada.
    catch (e) { return { activo: true, copsPorCredito: 500, minBetCOP: 200, redondeo: 50 }; }
  })();
  const copsPorCredito = cfgNeteo.copsPorCredito || 500;
  let copDelta = 0;
  if (!esInit && saldoPrevio != null) {
    copDelta = +(deltaCredits * copsPorCredito).toFixed(2);
    // redondeo a múltiplos (ej: 50) para montos limpios
    const rnd = cfgNeteo.redondeo || 1;
    copDelta = Math.round(copDelta / rnd) * rnd;
  }

  let abyssMove = null;
  if (cfgNeteo.activo && abyssToken && copDelta !== 0) {
    try {
      const abyss = require('./abyssBridge');
      const tx = 'nge-' + Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 6);
      const action = copDelta > 0 ? 'win' : 'bet';
      const copAbs = Math.abs(copDelta);
      const body = action === 'win'
        ? { sessionToken: abyssToken, transactionId: tx + '-w', roundId: 'r-' + tx, gameId, amount: abyss.aUnidades(copAbs), roundClosed: true }
        : { sessionToken: abyssToken, transactionId: tx + '-b', roundId: 'r-' + tx, gameId, amount: abyss.aUnidades(copAbs) };
      const mv = await abyss.walletCall(action, body);
      const okMv = mv.estado === 200 && mv.json && mv.json.status === 'OK';
      abyssMove = { action, cop: copAbs, ok: okMv, status: mv.estado, balance: mv.json ? mv.json.balance : null };
      if (!okMv && action === 'win') {
        // consistencia: si el win falla, devolvemos la apuesta previa
        await abyss.walletCall('rollback', { sessionToken: abyssToken, transactionId: tx + '-rb', referenceTransactionId: tx + '-b', roundId: 'r-' + tx });
        abyssMove.rollback = true;
      }
      console.log('[neteo]', gameId, action, 'COP', copAbs, okMv ? 'OK bal=' + abyssMove.balance : 'FAIL ' + JSON.stringify(mv.json || {}).slice(0, 120));
    } catch (e) { abyssMove = { error: e.message }; }
  }

  return { raw, parsed, creditsNow, deltaCredits, copDelta, abyssMove, neteoInfo: abyssMove, copsPorCredito, ssid, cookie: jarSesion };
}

module.exports = { proxyGameService, conversionCfg, loadSaldo, saveSaldo, abrirSesionFn: null };
