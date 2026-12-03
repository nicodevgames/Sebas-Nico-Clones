# ESTADO LITERAL/EMBED — leer antes de tocar (post-maratón de debugging)

## SITUACIÓN ACTUAL (lo que VE el jugador)
`/ppg/:id/page` intenta el LITERAL (cliente Pragmatic embebido con nuestros
endpoints). Si a los 7 s no hay canvas, salta SOLO al EMBED directo de la
misma sesión (`html5Game.do` upstream) — **verificado headless: GAME PLAYING
en 25 s, step 4, build.js + gameService OK**. El jugador nunca queda en logo.

## Hallazgos duros del literal (por qué sigue en WIP)
Instrumentado con Chromium + stack traces:
1. `parseOnlineConfig` del BOOT exige URLs ABSOLUTAS (split('//').substring);
   rutas relativas revientan en silencio y el boot se traga el canal.
2. La página upstream trae NATIVO `Html5GameManager.init` con config
   relativa; inyectar un SEGUNDO init la pisa (pierde claves nativas) →
   crashes `MenuWindowController*.Awake reading 'transform'`.
3. Creador del bloqueo más persistente: `UHTLogotype.LoadLogoInfo` arma la
   URL del logo con aritmética `splice(indexOf(SYMBOL)-2)`; en nuestro
   hosting pide `https://infinite-abyss.com/operator_logos/logo_info.js`
   (SPA HTML → MIME inválido) en retry ETERNO y **jamás llega a
   OnLogoInfoLoaded→LoadGame**. Mitigado doble: ruta catch-all
   `operator_logos/logo_info.js` en server.js (200 JS) + watchdog/embed.
4. Mejor intento literal completo (push absoluto) llegó a step3/quizá 4
   intermitente; los técnicos siguen en el DOC de git-history.

## COMPONENTES VIVOS HOY
- EMBED fallback en literal-server (7 s, `window.__PP_EMBED`).
- `logo_info.js` catch-all (server.js).
- Wallet bridge (gs2c-bridge): Operativo para doInit/doSpin validado por
  handshakes sintéticos; el ACOPLE cookie-viva del literal queda PENDIENTE
  hasta resolver (1)-(3) del todo.
- covers: 233 PNGs propios + 125 arte hub — sincronizado con el hub.

## ARRANQUE
```bash
cd /root/Sebas-Nico-Clones/pragmatic-play-clone
node --check engine/literal-server.js && node --check server.js
kill $(ss -tlpn | grep ':3100' | grep -oP 'pid=\K[0-9]+' | head -1) 2>/dev/null
setsid nohup node server.js > /tmp/ppserver.log 2>&1 &
```
## PRÓXIMO PASO sugerido (para desbloquear wallet-literal)
Investigar por qué `LoadLogoInfo` pierde el host (usar datapath RELATIVO en
listener + mantener absolutizer SOLO para boot) — testeado upstream-direct
funciona; replicar sus condiciones exactas (snapshot verify_up en /root).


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
