'use strict';
/* DESCARGA COVERS LOCALMENTE — baja cada caratula de engine/caratulas.json a
 * public/covers/<symbol>.png para servirlas desde NUESTRO dominio
 * (/caratula/<symbol>.png) sin depender de hotlink externo.
 * Fallbacks: covers_oficiales.json -> common-static -> og:image. */
const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..');
const RUTA_MAPA = path.join(ROOT, 'engine', 'caratulas.json');
const RUTA_OF = path.join(ROOT, 'data', 'covers_oficiales.json');
const RUTA_POR = path.join(ROOT, 'data', 'covers_por_symbol.json');
const DESTINO = path.join(ROOT, 'public', 'covers');
const COMMON = 'https://common-static.pragmaticplay.net/game_pic/square/188/';
const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/126.0 Safari/537.36';

async function bajar(url) {
  try {
    const r = await fetch(url, { headers: { 'user-agent': UA }, signal: AbortSignal.timeout(20000) });
    if (!r.ok) return null;
    const buf = Buffer.from(await r.arrayBuffer());
    // validar que sea imagen (PNG/JPEG/WebP/GIF)
    if (buf.length < 500) return null;
    const ok = (buf[0] === 0x89 && buf[1] === 0x50) || (buf[0] === 0xFF && buf[1] === 0xD8) ||
               (buf.slice(0, 4).toString() === 'RIFF') || (buf.slice(0, 3).toString() === 'GIF');
    return ok ? buf : null;
  } catch (e) { return null; }
}
async function ogImage(slug) {
  try {
    const r = await fetch('https://www.pragmaticplay.com/en/games/' + slug + '/', {
      headers: { 'user-agent': UA }, signal: AbortSignal.timeout(12000)
    });
    if (!r.ok) return null;
    const m = /property="og:image" content="([^"]+)"/.exec(await r.text());
    return m ? m[1] : null;
  } catch (e) { return null; }
}

(async () => {
  const mapa = JSON.parse(fs.readFileSync(RUTA_MAPA, 'utf8'));
  const oficiales = (() => { try { return JSON.parse(fs.readFileSync(RUTA_OF, 'utf8')); } catch (e) { return {}; } })();
  const porSymbol = (() => { try { return JSON.parse(fs.readFileSync(RUTA_POR, 'utf8')); } catch (e) { return {}; } })();
  fs.mkdirSync(DESTINO, { recursive: true });

  const symbols = Object.keys(mapa);
  const pendientes = symbols.filter(s => !fs.existsSync(path.join(DESTINO, s + '.png')));
  console.log('symbols:', symbols.length, '| ya descargadas:', symbols.length - pendientes.length, '| a bajar:', pendientes.length);

  const CH = 8;
  let ok = 0, fallo = [];
  for (let i = 0; i < pendientes.length; i += CH) {
    await Promise.all(pendientes.slice(i, i + CH).map(async (sym) => {
      const candidatos = [mapa[sym], oficiales[sym], porSymbol[sym], COMMON + sym + '.png'].filter(Boolean);
      let buf = null;
      for (const c of candidatos) { buf = await bajar(c); if (buf) break; }
      if (!buf) {
        const base = sym.replace(/^vs\d+/, '');
        for (const v of [base, base.replace(/-the-/, '-'), base.replace(/-megaways$/, ''), base.replace(/-1000$/, '')]) {
          const img = await ogImage(v);
          if (img) { buf = await bajar(img); if (buf) break; }
        }
      }
      if (buf) { fs.writeFileSync(path.join(DESTINO, sym + '.png'), buf); ok++; }
      else fallo.push(sym);
    }));
    process.stdout.write('  ' + Math.min(i + CH, pendientes.length) + '/' + pendientes.length + ' (ok:' + ok + ')\n');
  }
  fs.writeFileSync(path.join(__dirname, '..', 'data', 'covers_descarga_estado.json'), JSON.stringify({ ok, fallo, ts: Date.now() }, null, 2));
  console.log('FIN | descargadas:', ok, '| fallas:', fallo.length);
  if (fallo.length) console.log('sin imagen:', fallo.join(', '));
})();
