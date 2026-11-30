'use strict';
/* WALLET SERVER GS2C
 * El cliente Pragmatic (build.js espejado) hace POST a /gs2c/ge/v3/gameService
 * con action=doInit|doSpin|doCollect. Este módulo traduce esas llamadas al
 * ledger de Infinite Abyss. La matemática del resultado ES LA DE PRAGMATIC
 * (viene en la respuesta del demo con sus reels), nosotros solo movemos COP. */
const abyss = require('./abyssBridge');

const sesiones = new Map(); // ssid -> { creditosFun, rondas:{} }

function sesion(ssid) {
  if (!sesiones.has(ssid)) sesiones.set(ssid, { creditosFun: 100000, rondas: new Map(), tx: 0 });
  return sesiones.get(ssid);
}

function parse(formBody) {
  const out = {};
  for (const p of String(formBody).split('&')) {
    const i = p.indexOf('=');
    if (i < 0) continue;
    out[p.slice(0, i)] = decodeURIComponent(p.slice(i + 1).replace(/\+/g, ' '));
  }
  return out;
}

/** Maneja POST /gs2c/ge/v3/gameService — el único endpoint que golpea el cliente */
async function manejarGameService(formBody, abyssToken, gameId, coinDefault) {
  const d = parse(formBody);
  const action = d.action || 'doInit';
  const ssid = d.sessionKey || d.mgckey || abyssToken.slice(0, 24) || 'anon';
  const S = sesion(ssid);
  const coin = parseFloat(d.coin || d.c || coinDefault || 0.10);

  if (action === 'doInit') {
    // Devuelve el estado inicial que el cliente espera (formato fixture real)
    S.creditosFun = 100000;
    return { ok: true, action, ssid, creditosFun: S.creditosFun, sseo: null };
  }

  if (action === 'doSpin' || action === 'doCollect') {
    const apuesta = parseFloat(d.bet || d.totalBet || coin) || coin;
    // 1. DEBITAR la apuesta en COP del ledger Abyss (HMAC firmado)
    const apuestaU = abyss.aUnidades(apuesta);
    const tx = 'gs-' + Date.now().toString(36) + '-' + (S.tx++);
    const roundId = 'r-' + tx;
    const bet = await abyss.walletCall('bet', { sessionToken: abyssToken, transactionId: tx + '-b', roundId, gameId, amount: apuestaU });
    if (bet.estado !== 200 || bet.json.status !== 'OK') {
      return { ok: false, action, error: 'BET_RECHAZADO', detalle: bet.json };
    }
    // 2. El PREMIO lo dicta el demo: el cliente calcula su ganancia local con el
    //    reel oficial. Nosotros登记 el acumulado cuando el cliente lo reporta (doCollect
    //    incluye el total de la ronda en d.win o d.totalWin).
    const premioFun = parseFloat(d.win || d.totalWin || d.totalCoins || 0) || 0;
    let premioCOP = 0;
    let winRes = null;
    if (premioFun > 0) {
      // conversión fun->COP: ratio configurable (default 1cr = 0.001 COP aprox)
      // — el integrador ajusta desde /pp/admin-config (conversion)
      const ratio = parseFloat(d.conversionRatio) || 0.001;
      premioCOP = +(premioFun * ratio).toFixed(2);
      const win = await abyss.walletCall('win', { sessionToken: abyssToken, transactionId: tx + '-w', roundId, gameId, amount: abyss.aUnidades(premioCOP), roundClosed: true });
      if (win.estado !== 200 || win.json.status !== 'OK') {
        await abyss.walletCall('rollback', { sessionToken: abyssToken, transactionId: tx + '-r', referenceTransactionId: tx + '-b', roundId });
        return { ok: false, action, error: 'WIN_FALLIDO_ROLLBACK_HECHO' };
      }
      winRes = win.json;
      premioCOP = +(premioFun * ratio).toFixed(2); // recompute real
    }
    const saldoFinalU = (winRes ? winRes.balance : bet.json.balance) || null;
    return { ok: true, action, ssid, tx, roundId, apuestaFun: apuesta, premioFun, premioCOP, saldoUnidades: String(saldoFinalU), moneda: (winRes || bet.json).currency };
  }

  return { ok: false, action, error: 'ACCION_DESCONOCIDA' };
}

module.exports = { manejarGameService, sesion, parse };
