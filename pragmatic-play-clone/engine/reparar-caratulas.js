'use strict';
/* REPARADOR DE CARATULAS — valida todas las URLs de engine/caratulas.json:
 * - OK se mantiene
 * - muertas se reemplazan por: covers_oficiales.json -> covers_por_symbol.json ->
 *   common-static square/188/<symbol>.png -> og:image de pragmaticplay.com
 * Reporta y guarda backup del anterior. */
const fs = require('fs');
const path = require('path');

const RUTA = '/root/Sebas-Nico-Clones/pragmatic-play-clone/engine/caratulas.json';
const RUTA_OF = '/root/Sebas-Nico-Clones/pragmatic-play-clone/data/covers_oficiales.json';
const RUTA_POR = '/root/Sebas-Nico-Clones/pragmatic-play-clone/data/covers_por_symbol.json';
const COMMON = 'https://common-static.pragmaticplay.net/game_pic/square/188/';

async function viva(url) {
  try {
    const r = await fetch(url, { method: 'HEAD', headers: { 'user-agent': 'Mozilla/5.0 Chrome/126.0' }, signal: AbortSignal.timeout(10000) });
    return r.ok;
  } catch (e) { return false; }
}
async function ogImage(slug) {
  try {
    const r = await fetch('https://www.pragmaticplay.com/en/games/' + slug + '/', {
      headers: { 'user-agent': 'Mozilla/5.0 Chrome/126.0' }, signal: AbortSignal.timeout(12000)
    });
    if (!r.ok) return null;
    const m = /property="og:image" content="([^"]+)"/.exec(await r.text());
    return m ? m[1] : null;
  } catch (e) { return null; }
}
function slugDe(titulo) {
  return titulo.toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '')
    .replace(/®|™/g, '').replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
}

(async () => {
  const mapa = JSON.parse(fs.readFileSync(RUTA, 'utf8'));
  const oficiales = (() => { try { return JSON.parse(fs.readFileSync(RUTA_OF, 'utf8')); } catch (e) { return {}; } })();
  const porSymbol = (() => { try { return JSON.parse(fs.readFileSync(RUTA_POR, 'utf8')); } catch (e) { return {}; } })();
  fs.copyFileSync(RUTA, RUTA + '.bak');

  const symbols = Object.keys(mapa);
  console.log('validando', symbols.length, 'caratulas...');
  const CH = 12;
  let muertas = 0, reparadas = 0, faltan = [];
  for (let i = 0; i < symbols.length; i += CH) {
    await Promise.all(symbols.slice(i, i + CH).map(async (sym) => {
      const actual = mapa[sym];
      if (actual && await viva(actual)) return;
      muertas++;
      // candidatos en orden
      const candidatos = [oficiales[sym], porSymbol[sym]].filter(Boolean);
      for (const c of candidatos) if (await viva(c)) { mapa[sym] = c; reparadas++; console.log('FIX(respaldo)', sym); return; }
      const alt = COMMON + sym + '.png';
      if (await viva(alt)) { mapa[sym] = alt; reparadas++; console.log('FIX(common-static)', sym); return; }
      // og:image por variantes de slug
      const base = sym.replace(/^vs\d+/, '');
      for (const variante of [base, base.replace(/-the-/, '-'), base.replace(/-megaways$/, ''), base.replace(/-1000$/, '')]) {
        const img = await ogImage(variante);
        if (img && await viva(img)) { mapa[sym] = img; reparadas++; console.log('FIX(og:image)', sym); return; }
      }
      faltan.push(sym);
      console.log('SIN ARREGLO', sym, '(vieja:', (actual || '').slice(0, 60) + ')');
    }));
    process.stdout.write('  progreso ' + Math.min(i + CH, symbols.length) + '/' + symbols.length + '\n');
  }
  fs.writeFileSync(RUTA, JSON.stringify(mapa, null, 2));
  console.log('---');
  console.log('total:', symbols.length, '| muertas:', muertas, '| reparadas:', reparadas, '| sin arreglo:', faltan.length);
  if (faltan.length) console.log('faltan:', faltan.join(', '));
})();
