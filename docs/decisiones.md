# Decisiones

Registro breve de decisiones técnicas, con fecha y motivo. Lo más nuevo arriba.

## 2026-12-28 — Bun 1.5.0 estable como versión mínima

**Qué:** se deja Bun canary; la versión mínima y la del CI pasan a 1.5.0.

**Motivo:** `--aot` llegó a la versión estable. Con 1.5.0 pasan las 52 pruebas y el chequeo de
tipos, `build` genera el binario AOT (64 MB) y `whoami` funciona con él. 1.4.5 también pasa las
pruebas, pero su `build` ignora `--aot` sin avisar. 1.3.5 no lee `bun.lock`.

## 2026-11-26 — Cierre de la revisión de issues

**Qué:** se corrigieron los 13 issues abiertos y se fijaron estas decisiones.

- **JID original vs normalizado:** `cfg.jid` se conserva tal cual para `stateDir` y `secret-tool`; la comparación y las direcciones OMEMO usan `bareJid` + minúsculas. Normalizar `cfg.jid` habría cambiado el directorio de estado y la clave del llavero.
- **Recibos opcionales:** `send` pide XEP-0184 y espera 5 s; `delivered: false` no es un fallo, solo que no llegó recibo. El mensaje puede haberse entregado igual.
- **Historial:** se elige `--no-history` / `XMPP_AGENT_NO_HISTORY=1` antes que cifrar en reposo. Cifrar `history.jsonl` queda como mejora futura.
- **Watchdog:** 120 s renovables con cada operación de red completada; un read largo avanza, un cuelgue real termina.
- **TOFU:** la identidad de un dispositivo se guarda solo después de verificar la firma del bundle; `trust --fingerprint` es la salida manual para una identidad rotada.
- **Reintentos:** un fallo de prekey afecta solo a ese dispositivo; se refresca el bundle y se prueba otra prekey (máx. 3) antes de omitirlo.

**Descartado:** normalizar `cfg.jid` (rompe estado y llavero), tratar `delivered: false` como error y guardar la identidad antes de verificar la firma.

## 2026-11-26 — Binario con Bun AOT + `--trim`; vuelta a Bun canary

**Qué:** el binario se compila con `bun build --compile --aot --trim` (script `build`; el JIT
queda como `build:jit`). Bun vuelve a **canary** (`1.4.6-canary.1`): `--aot` es experimental y
solo existe en canary (llega en la v1.5).

**Corrige** la entrada de abajo: pasar a Bun estable el 2026-11-25 fue un error, porque quitó
`--aot`, que ya estaba probado en otros proyectos.

**Cambio de código:** `--aot` comprueba los tipos y detuvo el build por un error que el JIT
ignoraba: `fromB64` (en `src/omemo/crypto.ts`) devolvía `Uint8Array<ArrayBufferLike>` y WebCrypto
exige un `ArrayBuffer`. Ahora copia a un `ArrayBuffer` propio.

**Medido** (Linux x64, Bun 1.4.6-canary.1, `whoami` mediana de 5):

| Build | Tamaño | Arranque `whoami` | RAM máx. |
|---|---|---|---|
| JIT (`--compile`) | 152 MB | 0,04 s | ~31 MB |
| AOT (`--aot`) | 78 MB | 0,01 s | ~31 MB |
| **AOT + `--trim`** | **61 MB** | **0,01 s** | ~31 MB |

**Verificado con cada binario:** `whoami` (mismo deviceId), `read` contra el servidor, identidad
nueva en un HOME temporal (WASM de libomemo), ida y vuelta OMEMO compilada con `--aot`
(prekey y mensaje normal) y, con AOT + trim, un `send` real a Converse Desktop.

**Aviso del build (esperado):** `--trim` conserva APIs no usadas porque `libomemo.js` llama a
`eval()`/`new Function()` (código de Emscripten). No es un error.

**Riesgo aceptado:** AOT es experimental y esto es código de cifrado. Si algo raro aparece,
`bun run build:jit` vuelve al binario JIT sin tocar el código.

## 2026-11-25 — libomemo.js 2.0.2 → 3.0.0 y Bun canary → estable

**Qué:** `libomemo.js` pasa a 3.0.0 (exacta). Bun pasa de `1.4.5-canary.1` a `1.4.5` estable
(`bun upgrade --stable`, cambio de sistema, no solo del proyecto).

**Por qué:** la 3.0.0 trae el WASM de Curve25519 **embebido en el JS**. Con la 2.0.2 había que
cargarlo con `fetch()` desde `__WASM_BASE__`, lo que obligó a parchear el `fetch` global
(`src/omemo/wasm.ts`), y a servir el `.wasm` importado con `type: "file"` dentro del binario. Ese
parche era la decisión más riesgosa de la implementación. La API pública de la 3.0.0 es la misma
(solo agrega opciones a `startWorker`), y el formato de sesiones guardadas no cambia.

**Cambios:** se borraron `src/omemo/wasm.ts` y `src/wasm.d.ts`, y las llamadas a `setupWasm()` en
`src/omemo/bundle.ts` y `src/omemo/message.ts`.

**Verificado:**

| | Antes (2.0.2) | Después (3.0.0) |
|---|---|---|
| `bun test` | 34 pass, 54 s | 34 pass, 1,2 s |
| Binario | ~156 MB | ~110 MB |
| RAM máx. `whoami` (binario) | ~31 MB | ~44 MB |

- `whoami` con el estado existente: mismo deviceId y misma huella: las claves
  guardadas siguen sirviendo.
- `read` contra el servidor: sin errores.
- Identidad nueva creada por el binario en un HOME temporal: funciona (WASM embebido real).
- Respaldo previo del estado: `omemo.json.bak-2026-11-25` en el directorio de estado. Borrarlo
  cuando se confirme que todo sigue bien.

**Costo:** la RAM sube unos 13 MB (el WASM se decodifica desde base64 al cargar). Se acepta a
cambio de eliminar el parche global.

## 2026-11-25 — Se mantiene `@xmpp/client`; Strophe.js evaluado y no adoptado

**Contexto:** Strophe.js 6.0.0 (2026-11-05, MIT) está más mantenida que `@xmpp/client` 0.14.0
(sin versiones desde 2025-10-29), y es la base de Converse.

**Decisión:** seguir con `@xmpp/client`. Funciona, está probado contra Converse Desktop y es
nativo en Bun. Strophe tuvo tres versiones mayores en cuatro meses, necesita parser XML aparte
en Bun (`@xmldom/xmldom`, `saxes`) y su API es de callbacks.

**Cuándo revisarlo:** si `@xmpp/client` deja de funcionar con una versión nueva de Bun o aparece
una falla de seguridad sin parche. El cambio es acotado: todo el transporte vive en `src/xmpp.ts`
detrás de la interfaz `Session` (`iq`, `send`, `onStanza`, `close`).

## 2026-11-25 — Base del proyecto: libomemo.js directo, no Converse headless

Un prototipo previo mostró que Converse headless corre en Bun con OMEMO de ida y
vuelta, pero con 8 parches sobre happy-dom y Converse y ~100 MB de RAM. Se eligió escribir la
capa OMEMO propia sobre `libomemo.js`. Ver la estructura del README.
