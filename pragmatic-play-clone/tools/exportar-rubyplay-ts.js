'use strict';
/* Convierte el manifiesto cosechado (data/estudios/ruby-play.json) en un módulo TS
 * empaquetado dentro del API de Abyss: apps/api/.../aggregators/rubyplay.catalog.ts.
 * Uso: node tools/exportar-rubyplay-ts.js */
const fs = require('fs');
const path = require('path');

const MANIFIESTO = path.join(__dirname, '..', 'data', 'estudios', 'ruby-play.json');
const DESTINO = process.argv[2] || '/root/Sebas-Nico-Clones/abyss/apps/api/src/modules/hub/infrastructure/adapters/aggregators/rubyplay.catalog.ts';

const esc = (s) => String(s).replace(/\\/g, '\\\\').replace(/'/g, "\\'");

const m = JSON.parse(fs.readFileSync(MANIFIESTO, 'utf8'));
let out =
  '/** SNAPSHOT del catálogo de Ruby Play (generado desde rubyplay.com/wp-json: acf.game_id / play_demo_url / game_icon). */\n' +
  "// Regenerar: node engine/cosechar-rubyplay.js (repo del mirror) + node tools/exportar-rubyplay-ts.js\n" +
  'export interface FilaRubyPlay { id: string; nombre: string; demo: string; cover: string | null }\n\n' +
  'export const RUBYPLAY_CATALOG: FilaRubyPlay[] = [\n';
for (const j of m.juegos) {
  out += `  { id: '${esc(j.id)}', nombre: '${esc(j.nombre)}', demo: '${esc(j.demo)}', cover: ${j.cover ? `'${esc(j.cover)}'` : 'null'} },\n`;
}
out += '];\n';
fs.writeFileSync(DESTINO, out);
console.log('escrito', DESTINO, 'filas:', m.juegos.length, 'bytes:', fs.statSync(DESTINO).size);
