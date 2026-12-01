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
  fs.mkdirSync(DIR,{recursive:true});
  fs.writeFileSync(path.join(DIR,k+'.json'), JSON.stringify({credits, ts:Date.now()}));
}

/**
 * Proxy de gameService: reenvía a Pragmatic (resultado auténtico), extrae el
 * balance, calcula delta vs sesión anterior y mueve COP en Abyss.
 */
async function proxyGameService({ upstreamUrl, formBody, abyssToken, gameId, providerId, currency }) {
  const conv = conversionCfg();
  const creditsPorCOP = conv.creditsPorCOP || 1000;
  // escala: el reporte del demo es en centavos-units (100000 = $1000.00). Multiplicador
  // para convertir units -> créditos y créditos -> COP está en creditsPorCOP.
  const ssid = (formBody.mgckey || formBody.sessionKey || abyssToken).slice(0,60);
  const saldoPrevio = loadSaldo(ssid);

  // 1) Pedir resultado auténtico a Pragmatic
  const raw = await fetchForm(upstreamUrl, formBody);
  const parsed = parseForm(raw);

  // 2) Extraer el balance del response (formato variable: balance=100,000.00)
  const balStr = (parsed.balance || parsed.balance_cash || '').replace(/[^0-9.]/g,'');
  const balNum = parseFloat(balStr) || 0;
  // credits en el response suelen venir * 100 (cents). creditsReales = balNum
  const creditsNow = balNum;

  // 3) Delta vs sesión previa: положительный delta = ganancia del jugador
  let deltaCredits = 0;
  if (saldoPrevio != null) deltaCredits = creditsNow - saldoPrevio;
  saveSaldo(ssid, creditsNow);

  // 4) Convertir delta a COP: creditsNow está en unidades de centavos del demo
  //    (100000 credits demo = $1000.00). El ratio convierte dollars->COP. Usamos:
  //    COP_DELTA = (deltaCredits / 100) * (1000 / creditsPorCOP)
  //    (1000 cr demo = $1 = X COP según el integrador)
  const copDelta = +(((deltaCredits / 100) * (1000 / creditsPorCOP))).toFixed(2);

  // 5) Mover COP en el ledger Abyss (solo si hay token válido y delta != 0)
  let abyssMove = null;
  if (abyssToken && copDelta !== 0) {
    try {
      const abyss = require('./abyssBridge');
      const tx = 'gsv-' + Date.now().toString(36);
      const action = copDelta > 0 ? 'win' : 'bet';
      const amountU = abyss.aUnidades(Math.abs(copDelta));
      const body = action==='win'
        ? { sessionToken:abyssToken, transactionId:tx+'-w', roundId:'r-'+tx, gameId, amount:amountU, roundClosed:true }
        : { sessionToken:abyssToken, transactionId:tx+'-b', roundId:'r-'+tx, gameId, amount:amountU };
      const mv = await abyss.walletCall(action, body);
      abyssMove = { action, status: mv.estado, balance: mv.json.balance || null };
    } catch(e) { abyssMove = { error: e.message }; }
  }

  return { raw, parsed, creditsNow, deltaCredits, copDelta, abyssMove, ssid };
}

module.exports = { proxyGameService, conversionCfg, loadSaldo, saveSaldo };
