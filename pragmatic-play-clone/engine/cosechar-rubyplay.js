'use strict';
/* Cosecha el catálogo de Ruby Play desde SU WordPress (wp-json), todo canónico:
 *   /wp-json/wp/v2/games      → title, acf.game_id (rp_/kg_), acf.play_demo_url, acf.game_icon
 *   /wp-json/wp/v2/media/:id  → source_url del icono cuadrado del juego (carátula)
 * Produce:
 *   - data/estudios/ruby-play.json   (manifiesto: runner "iframe", demo por juego)
 *   - data/covers_oficiales.json     (rp_X/kg_X → URL del icono; /caratula/<id>.png lo sirve y cachea)
 */
const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..');
const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0 Safari/537.36';
const API = 'https://rubyplay.com/wp-json/wp/v2';

async function json(url) {
  const r = await fetch(url, { headers: { 'user-agent': UA }, signal: AbortSignal.timeout(25000) });
  if (!r.ok) throw new Error(`HTTP ${r.status} ${url}`);
  return r.json();
}

async function pool(items, worker, conc = 8) {
  let i = 0;
  const out = [];
  await Promise.all(Array.from({ length: Math.min(conc, items.length) }, async () => {
    while (i < items.length) {
      const idx = i++;
      try { out.push(await worker(items[idx])); } catch (e) { console.error('fallo', items[idx], e.message); }
    }
  }));
  return out;
}

(async () => {
  // 1) Todas las páginas del post type "games".
  const juegosRaw = [];
  const primera = await json(`${API}/games?per_page=100&page=1`);
  const totalPaginas = Number(primera.headers?.get ? 0 : 0) || 0; // fetch headers via raw below
  void totalPaginas;
  juegosRaw.push(...primera);
  for (let p = 2; ; p++) {
    const pag = await json(`${API}/games?per_page=100&page=${p}`).catch(() => []);
    if (!Array.isArray(pag) || pag.length === 0) break;
    juegosRaw.push(...pag);
    if (pag.length < 100) break;
  }
  console.log('posts "games":', juegosRaw.length);

  // 2)game_id, demo URL e icono por juego.
  const juegos = [];
  const covers = {};
  const mediaIds = new Set();
  for (const g of juegosRaw) {
    const acf = g.acf || {};
    const demoUrl = (acf.play_demo_url || '').trim();
    const gid = (acf.game_id || /gamename=([a-z]+_\d+)/i.exec(demoUrl)?.[1] || '').toLowerCase();
    if (!gid || !demoUrl) continue;
    if (acf.game_icon) mediaIds.add(acf.game_icon);
    juegos.push({
      id: gid,
      nombre: (g.title?.rendered || gid).replace(/&amp;/g, '&').trim(),
      category: 'slots',
      hasDemo: true,
      demo: demoUrl,
      icono: acf.game_icon || 0,
    });
  }
  console.log('juegos con demo:', juegos.length, '| iconos por resolver:', mediaIds.size);

  // 3) Icono cuadrado (carátula) de cada media id.
  const mediaUrl = await pool([...mediaIds], async (id) => {
    const m = await json(`${API}/media/${id}?_fields=source_url`);
    return [id, m.source_url];
  });
  const urlPorMedia = Object.fromEntries(mediaUrl.filter(Boolean));
  for (const j of juegos) {
    const u = urlPorMedia[j.icono];
    if (u) { j.cover = u; covers[j.id] = u; }
    delete j.icono;
  }

  // Dedupe por id (la cosecha es concurrente: dos slugs gemelos pueden llegar dos veces).
  const vistos = new Set();
  for (const j of [...juegos]) if (vistos.has(j.id)) juegos.splice(juegos.indexOf(j), 1); else vistos.add(j.id);

  juegos.sort((a, b) => a.nombre.localeCompare(b.nombre));
  console.log('total ruby play:', juegos.length, '| con cover:', juegos.filter((j) => j.cover).length);
  for (const j of juegos.slice(0, 4)) console.log(' ', j.id, '|', j.nombre, '|', (j.cover || 'sin-icono').split('/').pop());

  // 4) Manifiesto del estudio: launcher por juego (override) + plantilla de reserva.
  const manifest = {
    slug: 'ruby-play',
    nombre: 'Ruby Play',
    runner: 'iframe',
    activo: true,
    template: 'https://demo.rubyplay.com/launcher?gamename={game}&mode=fun',
    juegos,
  };
  const dir = path.join(ROOT, 'data', 'estudios');
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'ruby-play.json'), JSON.stringify(manifest, null, 2) + '\n');

  // 5) covers_oficiales.json: rp_/kg_ → URL del icono (lo sirve /caratula/<id>.png cacheado).
  const coversPath = path.join(ROOT, 'data', 'covers_oficiales.json');
  let prev = {};
  try { prev = JSON.parse(fs.readFileSync(coversPath, 'utf8')); } catch (e) {}
  fs.writeFileSync(coversPath, JSON.stringify({ ...prev, ...covers }, null, 2) + '\n');
  console.log('manifiesto y covers escritos.');
})();
