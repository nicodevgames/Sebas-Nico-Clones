'use strict';
/* VALIDADOR DE CARATULAS — revisa cada URL de images.thumb del catálogo
 * contra pragmaticplay.com y reemplaza las que dan 404 por el placeholder
 * del CDN común de Pragmatic (common-static.pragmaticplay.net/game_pic/rec/...).
 */
const fs = require('fs');

const PLACEHOLDER_BASE = 'https://common-static.pragmaticplay.net/game_pic/square/188/';

async function existe(url) {
  try {
    const r = await fetch(url, { method: 'HEAD', headers: { 'user-agent': 'Mozilla/5.0 Chrome/126.0' } });
    return r.ok;
  } catch (e) { return false; }
}

async function validar(rutaSeed, rutaSalida) {
  const seed = JSON.parse(fs.readFileSync(rutaSeed, 'utf8'));
  let corregidas = 0, saltadas = 0, faltan = [];
  for (const g of seed) {
    const thumbs = g.images || {};
    const url = thumbs.thumb || '';
    if (!url.startsWith('http')) { saltadas++; continue; }
    if (url.includes('common-static')) { saltadas++; continue; }
    if (!(await existe(url))) {
      // intentar URL alternativa de common-static con el symbol
      const symbol = g.id.replace(/^pragmatic-play-/, '');
      const alt = PLACEHOLDER_BASE + symbol + '.png';
      if (await existe(alt)) {
        thumbs.thumb = alt;
        if (thumbs.banner) thumbs.banner = alt;
        corregidas++;
      } else {
        faltan.push({ id: g.id, urlOriginal: url, altTambienFallo: alt });
      }
    }
  }
  fs.writeFileSync(rutaSalida, JSON.stringify(seed, null, 2));
  return { total: seed.length, corregidas, sinCambios: saltadas, fallasTotales: faltan };
}

module.exports = { validar, existe, PLACEHOLDER_BASE };

if (require.main === module) {
  (async () => {
    const base = __dirname + '/../';
    const r = await validar(base + 'data/seed_catalogo.json', base + 'data/seed_catalogo_fix.json');
    console.log('total:', r.total, '| corregidas:', r.corregidas, '| sin cambios:', r.sinCambios);
    console.log('faltan (registrar a mano):', r.fallasTotales.length);
    r.fallasTotales.slice(0, 8).forEach(f => console.log('  -', f.id));
  })();
}