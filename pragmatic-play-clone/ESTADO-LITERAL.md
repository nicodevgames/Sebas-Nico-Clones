# ESTADO AUTOARRANQUE LITERAL (post 86108cb) — LEER ANTES DE SEGUIR

## Contexto del problema "juego congelado en el logo"
Causa raíz confirmada con navegador headless + instrumentación:
1. `parseOnlineConfig` del boot exige URLs ABSOLUTAS (`.split('//')...substring`).
   Con configs relativas crashea en silencio y el boot se traga el canal.
2. Cualquier inyección DUAL (manager-echo + push + watchdog simultáneos)
   genera DOS pipelines de carga → segundo `ServerInterface` sin `configFile`
   → crash `ParseConfigFile`(reading 'split') / `internalContinueImporting`
   (reading 'transform') y barra congelada ~50%.
3. El loader CONFIBLE es el de la PÁGINA (bloque gigante inline): offline +
   GAME_URL precargado funcionó siempre (histórico `/lgl`, snapshots mm2).

## Config final en disco (literal-server.js, función /ppg/:gameId/page)
- reescritura `up/gs2c/` (igual que siempre) + `no-store` + recovery unlogged.
- Prefill `GAME_URL/GAME_URL_ALTERNATIVE = up/gs2c/common/v3/games-html5/games/vs/<id>/desktop/`.
- UNA sola inyección: watchdog a los 8s antes de `</body>` que llama
  `window.Loader.LoadGame()` SOLO si no existe canvas. Pipeline único.

## Si algún juego sigue en logo — checklist 60 segundos
1. Consola del navegador (F12): si dice `[page:error] <id> ...` → mirar msg
   (logging ya incluido en literal-server).
2. Si console muestra `GET .../gameService` con `unlogged` → esperar 90s
   (rate-limit de Pragmatic por juego) y recargar: el recovery ya reabre.
3. Confirmar en Network que aparece `.../desktop/build.js` (si no hay NINGUNA
   request al boot tras el load → el watchdog no corrió: revisar que la
   page recibida contenga `querySelectorAll("canvas")` antes de `</body>`).
4. El crash de import NO debe aparecer con un solo pipeline; si reaparece,
   buscar un segundo iniciador (algún wrapper nuevo).

## Pendiente en esta sesión (terminal quedó trabetada, ejecutar a mano)
```bash
cd /root/Sebas-Nico-Clones/pragmatic-play-clone
node --check engine/literal-server.js && node --check server.js
kill $(ss -tlpn | grep ':3100' | grep -oP 'pid=\K[0-9]+' | head -1) 2>/dev/null
setsid nohup node server.js > /tmp/ppserver.log 2>&1 &
sleep 4 && curl -s -o /dev/null -w '%{http_code}\n' http://localhost:3100/
curl -s 'http://localhost:3100/ppg/vs20doghouse/page' | grep -c 'canvas'   # >=1
cd /root/Sebas-Nico-Clones && git add -A pragmatic-play-clone && \
  git commit -m 'Pipeline unico del literal: prefill GAME_URL + watchdog page-loader' && git push
```
