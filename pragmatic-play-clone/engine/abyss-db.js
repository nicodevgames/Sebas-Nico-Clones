'use strict';
/* DIRECTO A SUPABASE — inserta provider + games del pool en hub_providers/hub_games
 * Uso: ABYSS_DB='postgres://...' node engine/abyss-db.js
 * (pg no esta instalado en el clone; usa psql si esta, sino instruye SQL) */
const fs = require('fs');
const path = require('path');
const { execSync } = require('child_process');

const cs = process.env.ABYSS_DB || '';
if (!cs) { console.error('Falta ABYSS_DB'); process.exit(1); }

function sql(q) {
  return execSync(`psql "${cs}" -v ON_ERROR_STOP=1 -c "${q.replace(/"/g,'\\"')}"`, { encoding: 'utf8' });
}

// 1. provider
console.log(sql("INSERT INTO hub_providers (id,name,type,status,config) VALUES ('pragmatic-play','PP Slots (Pragmatic)','external','active','{}') ON CONFLICT (id) DO UPDATE SET name=EXCLUDED.name, status='active', updated_at=now() RETURNING id,name"));

// 2. games batch desde simbolos_reales.json + caratulas
const syms = JSON.parse(fs.readFileSync(path.join(__dirname,'simbolos_reales.json'),'utf8'));
const cars = JSON.parse(fs.readFileSync(path.join(__dirname,'caratulas.json'),'utf8'));
const ETH = new Date().toISOString();
let values = [];
const seen = new Set();
for (const s of syms) {
  if (!s.symbol.startsWith('vs')) continue;
  if (seen.has(s.symbol)) continue;
  seen.add(s.symbol);
  const img = cars[s.symbol] ? JSON.stringify({thumb:cars[s.symbol],banner:cars[s.symbol]}) : '{}';
  const title = (s.nombre||s.symbol).replace(/'/g,"''").replace(/&#x2122;/g,'').replace(/&#039;/g,'').replace(/^Play /,'').replace(/\s*(Slot Demo|Slot Gratis).*$/i,'').replace(/\s*[-–]\s*Slot.*$/i,'').replace(/\s*[-–]$/,'').trim() || s.symbol;
  values.push(`('${'pragmatic-play-'+s.symbol}','pragmatic-play','${s.symbol}','${title.replace(/'/g,"''")}','slots','lines',96.5,'medium','${img}'::jsonb,'{}','{}','active',true,'${ETH}')`);
}
console.log('filas a insertar:', values.length);
const batch = `INSERT INTO hub_games (id,provider_id,external_id,title,category,mechanic,rtp,volatility,images,tags,allowed_markets,status,has_demo,released_at) VALUES ${values.join(',')} ON CONFLICT (provider_id,external_id) DO UPDATE SET title=EXCLUDED.title, images=EXCLUDED.images, status='active', updated_at=now()`;
// psql no banca 233 VALUES de golpe en -c largo? si: un insert unico grande
const tmpSql = path.join(__dirname,'abyss_seed.sql');
fs.writeFileSync(tmpSql, batch + ';\n');
console.log(execSync(`psql "${cs}" -v ON_ERROR_STOP=1 -f "${tmpSql}"`, { encoding: 'utf8', maxBuffer: 20*1024*1024 }));
console.log('OK — catálogo de Pragmatic en hub_games');
