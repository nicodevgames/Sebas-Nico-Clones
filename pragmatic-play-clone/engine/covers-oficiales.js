'use strict';
/* OFICIAL-COVERS — para cada juego pp con thumbnail roto, encuentra la ficha
 * oficial (probando variantes de slug) y extrae su og:image vigente.
 * Guarda el mapa symbol -> caratula en data/covers_oficiales.json
 */
const fs = require('fs');

const VARIANTES = (titulo) => {
  const t = titulo.toLowerCase()
    .normalize('NFD').replace(/[̀-ͯ]/g, '')
    .replace(/®/g, '').replace(/[™]/g, '')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-|-$/g, '');
  return [t, t.replace(/-the-/, '-'), t.replace(/-slot$/, ''), t.replace(/-megaways$/, '')];
};

async function ogImage(slug) {
  try {
    const r = await fetch('https://www.pragmaticplay.com/en/games/' + slug + '/', {
      headers: { 'user-agent': 'Mozilla/5.0 Chrome/126.0' }, signal: AbortSignal.timeout(12000)
    });
    if (!r.ok) return null;
    const h = await r.text();
    const m = /property="og:image" content="([^"]+)"/.exec(h);
    return m ? m[1] : null;
  } catch (e) { return null; }
}

/** Construye el mapa slug -> og:image a partir del sitemap oficial (195 fichas). */
async function mapeoCompleto(onProgress) {
  const slugs = JSON.parse(fs.readFileSync('/root/Sebas-Nico-Clones/slugs_sitemap.json', 'utf8'));
  const mapa = {};
  const CHUNK = 10;
  for (let i = 0; i < slugs.length; i += CHUNK) {
    await Promise.all(slugs.slice(i, i + CHUNK).map(async slug => {
      const img = await ogImage(slug);
      if (img) mapa[slug] = img;
    }));
    if (onProgress) onProgress(Math.min(i + CHUNK, slugs.length), slugs.length);
  }
  return mapa;
}

module.exports = { VARIANTES, ogImage, mapeoCompleto };

if (require.main === module && process.argv[2] === '--todo') {
  (async () => {
    const mapa = await mapeoCompleto((hechos, total) => {
      if (hechos % 50 === 0) console.log('progreso', hechos + '/' + total);
    });
    fs.writeFileSync(__dirname + '/../data/covers_slug_map.json', JSON.stringify(mapa, null, 2));
    console.log('fichas con og:image:', Object.keys(mapa).length);
  })();
}

if (require.main === module) {
  // requiere bad_thumbs con [{id, title?}] o acepta simbolos separados por comma
  (async () => {
    const input = process.argv[2];
    let targets = [];
    if (input && input.endsWith('.json')) {
      const raw = JSON.parse(fs.readFileSync(input, 'utf8'));
      targets = raw.map(x => ({ id: x.id || x, title: x.title || '' }));
    } else if (input) {
      targets = input.split(',').map(s => ({ id: s.trim() }));
    }
    const out = {};
    for (const t of targets) {
      const symbol = t.id.replace(/^pragmatic-play-/, '');
      const titulo = t.title || symbol.replace(/^vs\d+/, '');
      for (const variante of VARIANTES(titulo)) {
        const img = await ogImage(variante);
        if (img) { out[symbol] = img; console.log('OK', symbol, '->', img); break; }
      }
      if (!out[symbol]) console.log('X  ', symbol, '(sin og:image en ninguna variante)');
    }
    const ruta = __dirname + '/../data/covers_oficiales.json';
    const previo = fs.existsSync(ruta) ? JSON.parse(fs.readFileSync(ruta, 'utf8')) : {};
    fs.writeFileSync(ruta, JSON.stringify(Object.assign(previo, out), null, 2));
    console.log('guardado en', ruta);
  })();
}