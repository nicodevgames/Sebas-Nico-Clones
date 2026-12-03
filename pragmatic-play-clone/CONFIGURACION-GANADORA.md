# 🏆 CONFIGURACIÓN GANADORA — JUEGOS PP EN CASINO (post-maratón)

## ESTADO: ✅ FUNCIONANDO PERFECTO (verificado en prod por el dueño)
- Juegos de Pragmatic corriendo DENTRO del casino (infinite-abyss.com), igual
  que los operadores tipo Atlantis Play.
- ¿Cómo se logró? Encapsular el juego en NUESTRO dominio:
  Casino(frame-src 'self') → iframe a /pp/ppg/<id>/embed (nuestra origin)
  → dentro, iframe al juego de Pragmatic → todo carga, sin CSP violada.

## PIEZA CLAVE (la que resolvió días de bloqueo)
**CSP del lobby**: `frame-src 'self'` prohibía cualquier iframe externo.
La forma de los "rusos": primer frame propio + juego adentro.

## FLUJO FINAL IMPLEMENTADO (commit bb17934 + 2faaf0c..7c4ff4b)
1. Lobby Abyss → `https://infinite-yyss.com/pp/ppg/<id>/page`
2. `/page` responde **302 → 'embed'** (mismo directorio, hereda /pp/)
3. `/ppg/<id>/embed` (literal-server.js, ruta PRIMERO en el router):
   obtiene sesión upstream (obtenerDestino, cookie-jar por juego) y devuelve
   HTML mínimo SIN CSP con `<iframe src="<html5Game.do?...mgckey=...">`.
4. El cliente oficial de Pragmatic carga 100% (logo, intro, gameplay),
   bajo infinite-abyss.com — colores/UX del casino intactos.
5. Redes de seguridad activas:
   - catch-all `operator_logos/logo_info.js` (200 JS) — manifiesto de logo.
   - covers propias `/caratula/<id>.png` (233) + arte hub (125) — lobby.
   - sessions-per-game cookie-jar persistente, recovery unlogged, no-store.

## SI UN JUEGO NO CARGA (checklist express)
1. Consola F12: si hay 404 en `logo_info.js` bajo /pp/ppg → verificar que
   el catch-all siga registrado (server.js ~línea 280) y servidor up.
2. Sesión muerta upstream → el recovery de /page/embed reabre solo (o esperar
   90 s de rate-limit de Pragmatic por juego).
3. Test rápido manual:
   curl -sk 'https://infinite-abyss.com/pp/ppg/vs20mmmelon/embed' | grep -o 'iframe src="[^"]*"'
   → debe mostrar html5Game.do con mgckey fresco.
4. Si un juego concreto da `SESION INVALIDA`: recargar 2 veces (rate-limit).

## PRÓXIMA CAPA — WALLET COP (bridge construido, acople pendiente)
El bridge (gs2c-bridge.js) YA hace: bet/win/rollback contra ledger Abyss con
HMAC, delta de balance por sesión (doInit baseline, NO cuenta como perdida),
cookies viva por juego. Falta: acoplar el MONITOR de la sesión embebida al
ledger (plan detallado abajo) — el juego corre con créditos demo mientras.

## GIRO CLAVE FUTURO — ESTRATEGIA DEL SLIDE (los "rusos")
Su truco fino: los juegos corren en su dominio Y el saldo se maneja POST-PAGO:
- El jugador tiene SALDO REAL COP en su cuenta (ledger hub ya lo soporta:
  /api/wallet/* y /api/abyss/*).
- El juego corre en modo "créditos" visualmente pero la plataforma TRADUCE:
  cada giro del jugador se registra server-side (observando la sesión gs2c
  embebida vía bridge que ya intercepta gameService bajo /ppg/) — bet/win
  neteados en COP, sin tocar el cliente del juego.
- Ratio crédito↔COP configurable (ya existe /api/conversion/ratio).
Plan operativo cuando se active: monitor/worker que consuma los gameService
proxyados (ya pasan por nuestro server) y netee al ledger por jugador.
