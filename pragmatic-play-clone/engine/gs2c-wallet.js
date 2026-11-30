'use strict';
/* WALLET SERVER gs2c — traduce el protocolo del cliente Pragmatic (bootstrapped
 * build.js espejado) al ledger de Infinite Abyss. Sin matemática nuestra: el
 * resultado viene del propio motor del juego original; nosotros solo somos el
 * passthrough de saldo firmado hacia el ledger Abyss. */

const sesiones = new Map(); // gameKey -> {credits, apuestaAcumulada, txCounter}

function gameKey(g){ return String(g||'default').replace(/[^a-z0-9-]/gi,''); }

function getSesion(k){
  if(!sesiones.has(k)) sesiones.set(k, { credits: 100000, tx: 0, rondas: new Map() });
  return sesiones.get(k);
}

module.exports = { getSesion, gameKey };
