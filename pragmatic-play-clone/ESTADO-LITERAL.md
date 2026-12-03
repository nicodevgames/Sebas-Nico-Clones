# ESTADO LITERAL/EMBED — leer antes de tocar (RESTAURADO del commit 86108cb)

## SITUACIÓN ACTUAL (dic 2026 tarde) — CAMINO PRINCIPAL RESTAURADO
**`/ppg/:id/page` volvió a ser el LITERAL del BREAKTHROUGH nocturno 86108cb**
("canvas activo, PIXI, build.js 100% por proxy"): reescritura `up/gs2c/`,
gameConfig VERBATIM + `mgrInject` (push `EVT_GET_CONFIGURATION` vía
`sendToGame`) inyectado DESPUÉS de `html5-script-external`, `GAME_URL`/alternativa
precargadas con `up/.../desktop/`, watchdog offline a 8 s.
VERIFICADO HOY (4 corridas headless playwright + chrome-headless-shell):
`build.js`, `resources.json`, `game.json`, `GUI000-006.json` cargando 200,
**canvas=1, step 2→3 con tecla Space (juego vivo e interactivo)**.
Más el pulido de hoy: PNG `pplogo_generic.png` servido (mirror + catch-all —
sin él el boot moría en LoadLogoInfo), bridge respeta v3/v4, `SK_STORAGE`
captura token/mgckey/sessionKeyV2, disparo LIBRE del push CFG (sin guard SRC).

## REDES DE SEGURIDAD NUEVAS (nadie queda trabado)
- `/ppg/:id/alive` → `{hits}` (el bridge suma 1 por cada gameService).
- La page sondea `./alive` a los 12s y 25s: **si la sesión nunca latió, el
  navegador salta SOLO a `embed?<query>`** (embed directo upstream, comprobado
  jugable). Probado en vivo hoy: el salto ocurre y el jugador termina jugando.
- `/embed` (shell HUD COP, sin fake-spin) y `/embed-inner?lab=1` siguen vivos.

## LO QUE FALTA PARA EL MODO RUSO COMPLETO (saldo REAL dentro del cliente)
El juego bootea y hasta manda `stats.do` por nuestras rutas (el push CFG
impacta) pero aún **no emite el doInit por el bridge** → `hits` queda 0 y el
salvamento lleva al embed. Siguiente sesión, orden sugerido:
1. CDP Runtime tracer en la page: loggear `sendToAdapter`/`sendToGame`
   entrantes/salientes (sobreescritos) para ver el sobre EXACTO que el
   framework espera tras `EVT_GET_CONFIGURATION` (comparar con el nativo de
   html5-script-external; el error `reading 'keys'`/`isDOG` sale al avanzar
   sin sesión).
2. Probar responder el handshake como LISTENER (registrar en `sendToAdapter`
   un receptor que conteste EVT_GET_CONFIGURATION con CFG) en lugar de push
   proactivo; el push libero el stats.do pero el cliente ignora el envelope.
3. Alternativa ya conocida buena: flotar el HUD sobre `/embed` (jugable
   siempre) y dejar el literal como beta detrás de `?modo=literal`.

## ARRANQUE / CHECKLIST 60s
```bash
cd /root/Sebas-Nico-Clones/pragmatic-play-clone
node --check server.js && node --check engine/literal-server.js && node --check engine/gs2c-bridge.js
PID=$(pgrep -f 'node server.js' | tail -1); kill $PID 2>/dev/null; sleep 2
# 2748368 = motor viejo en :3000, no tocar
PUBLIC_PP_BASE=https://infinite-abyss.com/pp setsid nohup node server.js > /tmp/ppserver.log 2>&1 &
sleep 4; curl -s -o /dev/null -w '%{http_code}\n' http://localhost:3100/
curl -s -o /dev/null -w '%{http_code}\n' http://localhost:3100/ppg/vs20doghouse/page   # 200
curl -s http://localhost:3100/ppg/vs20doghouse/alive                                    # {"hits":0}
```
(prod: PUBLIC_PP_BASE con el dominio real; local: http://127.0.0.1:3100/pp)

## HALLAZGOS DUROS (vigentes, no borrar)
1. `srcdoc` = doble-unescape → SyntaxError en scripts del boot. Jamás srcdoc.
2. Una `}` huérfana en JS embebido mata el script entero: validar SIEMPRE con
   `vm.Script` los bloques generados (helpers: /tmp/find_syntax.js,
   /tmp/check_assets.js, /tmp/probe_literal.js, /tmp/probe_e2e.js).
3. La página upstream prístina funciona perfecta (WebGL, doInit 200). El
   literal propio avanza hasta loads completos + stats.do; el doInit por
   bridge es la última milla (punto 1-2 de arriba).
4. Forzar `LoadGame()` con el boot cargando paquetes CAUSA loop: hoy el
   watchdog solo fuerza si a los 8s no hay canvas (semántica 86108cb) y el
   salvamento de sesión usa el latido, no LoadGame.
