# ESTADO LITERAL/EMBED — leer antes de tocar (actualizado)

## SITUACIÓN ACTUAL (dic 2026) — clamp solución "GIRO EN CURSO" eliminado
- **Producción (`/ppg/:id/embed`)**: shell con HUD (saldo COP real por polling)
  + iframe que pasa por `/ppg/:id/embed-inner`, que **redirige 302 al embed
  upstream** (configuración probada: el juego EXACTO de Pragmatic carga 100%,
  verificado headless: gameService doInit → RESP 200). La barra **YA NO gira
  con motor propio ni emoji-fake** ni llama a `/api/ticket/comprar`: el jugador
  usa los botones del juego; el saldo COP se refleja cada 3 s
  (`/api/abyss/saldo-directo`). Sin token el HUD se oculta.
- **LAB (`/ppg/:id/embed-inner?lab=1`)**: documento same-origin del cliente real
  reescrito (`up/gs2c/...` + GAME_URL prefill + parche logo). El POST bridge
  (`/ppg/:id/up/gs2c/ge/v[34]/gameService`) netea COP con la matemática exacta
  vía `engine/gs2c-bridge.js` (deltas por ssid, redondeo, rollback si win
  falla). Con `?lab=1` el HUD habilita GIRAR/AUTO que disparan **Space** al
  juego (mismo origen) y el saldo se mueve de verdad por giro.
- Puente/robustez nuevos: el bridge respeta la versión (v3/v4) entrante y el
  `ssid` cae a `mgckey` de la sesión si faltan otros; `/embed` guarda
  `mgckey/sessionKeyV2` en SK_STORAGE desde el gameConfig servido.
- Nuevo asset: `public/covers/pplogo_generic.png` (+ copia en mirror
  `.../operator_logos/`) — sin respuesta de imagen el boot quedaba en retry
  eterno de LoadLogoInfo y nunca llegaba a LoadGame.

## HALLAZGOS DUROS DEL LAB (instrumentado con playwright-core + CDP)
1. **srcdoc = doble-unescape**: servir el HTML dentro de `srcdoc="..."` decodifica
   entidades dos veces (,&amp; → &) y reventa un script del boot
   (`SyntaxError: Missing catch or finally after try`). SOLUCIONADO sirviendo el
   doc como documento propio (`/embed-inner`), NUNCA volver a srcdoc.
2. Bug propio detectado y corregido: una `}` huérfana en el JS del HUD (poll)
   mataba TODO el script del shell (el mismo síntoma confusionó el debugging).
   Regla: validar SIEMPRE los `<script>` generados con `vm.Script` (helpers en
   /tmp: find_syntax.js, check_assets.js, probe_e2e.js — recreables).
3. La página upstream prístina (iframe directo) **funciona perfecta**: WebGL,
   doInit 200, flow completo. Nuestro re-write avanza (bootstrap.js, paquetes
   `es_desktop.json`, `customizations.info`, `es_GUI_desktop.json` 200) pero el
   boot se detiene ANTES de pedir `build.js` (gate `customizationLoaded →
   SetUHTResources()` en bootstrap.js) y ante forzar `LoadGame()` reintenta la
   cadena (loop). PENDIENTE: descubrir qué condición falla en ese gate bajo
   proxy (comparar byte a byte los cuerpos servidos vs upstream y traced las
   XHR del boot alrededor de `LoadCustomizationsInfo`).
4. El watchdog del shell forzando `LoadGame()` CAUSA loop si el boot sigue en
   fase de paquetes (LoadingStep se mantiene 0 durante la carga de lenguaje):
   hoy quedó como diagnóstico pasivo (`[wd]` logs cada 4 s), NO fuerza nada.

## COMPONENTES VIVOS HOY
- `/ppg/:id/embed` shell + HUD observador (default producción).
- `/ppg/:id/embed-inner` (default 302 upstream; `?lab=1` doc same-origin).
- Bridge gameService (`literal-server.js`) + `engine/gs2c-bridge.js` (neteo).
- catch-all `operator_logos/logo_info.js` + `*.png` en server.js (y mirror).
- covers propias `/caratula/:id.png` (233) + arte hub para el resto.

## ARRANQUE / CHECKLIST 60s
```bash
cd /root/Sebas-Nico-Clones/pragmatic-play-clone
node --check server.js && node --check engine/literal-server.js && node --check engine/gs2c-bridge.js
kill $(pgrep -f 'node server.js' | grep -v "$(pgrep -f 'pragmatic-play-motor' >/dev/null && echo 2748368)" | head -1) 2>/dev/null
# (ojo: 2748368 es el MOTOR viejo en :3000, no tocar)
setsid nohup node server.js > /tmp/ppserver.log 2>&1 &
sleep 4 && curl -s -o /dev/null -w '%{http_code}\n' http://localhost:3100/
curl -s -o /dev/null -w '%{http_code}\n' http://localhost:3100/ppg/vs20doghouse/embed   # 200
curl -s -o /dev/null -w '%{http_code}\n' http://localhost:3100/ppg/vs20doghouse/embed-inner   # 302
```
5. Si un juego no carga en PRODUCCIÓN: es el rate-limit/cookies de Pragmatic
   (esperar 90 s, reentrar). En LAB: revisar consola `[wd]` del shell y los
   requests del boot (¿faltó algún 200?, ¿build.js ya se pidió?).

## PRÓXIMO PASO (para terminar el modo LAB/wallet-real)
Instrumentar el gate `SetUHTResources` del bootstrap.js servido: loggear
`customizationLoaded`, `loadedCustomizationFiles` y el responseText de
`customizations.info` desde dentro del iframe (mismo origen permite todo).
Sospecha: el boot espera el logo con un VAR GLOBAL distinto al de nuestro
manifiesto (`UHTLogotypeInfo`) — comparar con el `logo_info.js` REAL upstream.
