# 💬 xmpp-agent-cli

![Bun](https://img.shields.io/badge/Bun-1.5.0%2B-blue?logo=bun) ![TypeScript](https://img.shields.io/badge/TypeScript-7.0.2-blue?logo=typescript) ![libomemo.js](https://img.shields.io/badge/libomemo.js-3.0.0-blue) ![Licencia](https://img.shields.io/badge/licencia-GPL--3.0-green)

> CLI para que un agente de IA (Claude Code, OpenCode u otro) te envíe y lea mensajes XMPP **cifrados con OMEMO**, a través de tu propio servidor.

El comando se llama `xmpp-agent`. Cada ejecución hace una tarea: conecta, envía o lee, y se desconecta. No tiene daemon ni consume recursos en reposo.

**Estado:** proyecto personal y experimental. No ha sido auditado por terceros. Ver [Seguridad](#-seguridad).

![Arquitectura: el agente ejecuta xmpp-agent, que cifra en tu equipo y envía por tu servidor XMPP al destinatario](docs/img/arquitectura.png)

## ✨ Qué incluye

- **Cifrado obligatorio:** si no puede cifrar, no envía nada.
- **Lista permitida:** solo habla con las cuentas que tú indicas.
- **Pensado para agentes:** salida `--json`, códigos de salida definidos y una [skill](skill/SKILL.md) con instrucciones de uso.
- **Verificación de identidades:** huellas por dispositivo y confianza al primer uso.

## 🔄 Cómo funciona

Envío de un mensaje:

![Flujo de send: comprueba la lista permitida, pide las claves, cifra y envía; si no puede cifrar, no envía nada](docs/img/envio.png)

Al leer, `read` recoge los mensajes offline y los del archivo del servidor, los descifra, muestra solo los de cuentas permitidas y guarda hasta dónde leyó.

---

## ⚙️ Requisitos

- **Bun 1.5.0 o superior.** Versiones probadas en Linux x64 (2026-12-28):

| Versión de Bun | Pruebas y tipos | `bun run build` |
|---|---|---|
| 1.5.0 | Pasan | Genera el binario AOT |
| 1.4.6-canary.1 | Pasan | Genera el binario AOT |
| 1.4.5 | Pasan | Genera un binario **sin AOT**: ignora la opción sin avisar |
| 1.3.5 | Fallan | Falla: no lee el formato de `bun.lock` |

- **`secret-tool`** (paquete `libsecret`, con un servicio Secret Service activo). La contraseña de la cuenta se lee desde el llavero del sistema, así que el CLI está pensado para Linux de escritorio.
- Una cuenta XMPP accesible por **WebSocket con TLS** (`wss://`). El CLI no usa el puerto 5222.

## 📥 Instalación

### Binario para Linux x64

No necesita Bun. Sí necesita `secret-tool` y glibc 2.17 o superior. Desde la [última versión](https://github.com/bioodev/xmpp-agent-cli/releases/latest):

```bash
curl -LO https://github.com/bioodev/xmpp-agent-cli/releases/download/v0.1.0/xmpp-agent-0.1.0-linux-x64.tar.gz
curl -LO https://github.com/bioodev/xmpp-agent-cli/releases/download/v0.1.0/SHA256SUMS
sha256sum -c SHA256SUMS
tar xzf xmpp-agent-0.1.0-linux-x64.tar.gz xmpp-agent
install -Dm755 xmpp-agent ~/.local/bin/xmpp-agent
```

### Desde un clon

```sh
git clone https://github.com/bioodev/xmpp-agent-cli.git
cd xmpp-agent-cli
bun install --frozen-lockfile
bun run typecheck   # tsc --noEmit
bun test            # suite completa, sin conexión a servidores
bun run build       # genera ./xmpp-agent.bin (AOT + --trim)
bun run build:jit   # alternativa sin AOT, si el build anterior falla
```

Para ejecutar sin compilar: `bun src/cli.ts <comando>`. Para usar el binario como `xmpp-agent`, copia `xmpp-agent.bin` a un directorio del `PATH` (por ejemplo, `~/.local/bin/xmpp-agent`).

### Skill para tu agente

La [skill](skill/SKILL.md) le explica a tu agente cuándo y cómo usar el CLI. Se instala con [skills.sh](https://skills.sh):

```bash
npx skills add bioodev/xmpp-agent-cli
```

La skill son solo instrucciones: el CLI se instala aparte, con los pasos de arriba.

## 🔧 Configuración

Crea `~/.config/xmpp-agent/config.json` con permisos `600`:

```json
{
  "jid": "agente@example.org",
  "ws_url": "wss://xmpp.example.org/xmpp-websocket",
  "allow": ["persona@example.org"]
}
```

- `jid`: la cuenta que usa el agente.
- `ws_url`: el punto de entrada al servidor (WebSocket con TLS).
- `allow`: los únicos JIDs con los que el agente puede hablar. Todo lo demás se rechaza (en `send`) o se ignora (en `read`).

Si el archivo tiene permisos para grupo u otros, el CLI se niega a usarlo y muestra el `chmod 600` exacto.

La contraseña de la cuenta se guarda en el llavero y se lee en tiempo de ejecución:

```sh
secret-tool store --label="xmpp-agent" service xmpp user agente@example.org
```

El CLI la obtiene con `secret-tool lookup service xmpp user <jid>`. No la imprime, no la registra y no la escribe en disco.

## 🚀 Uso

| Comando | Qué hace | Salida |
|---|---|---|
| `whoami [--json]` | Muestra el JID, el id de dispositivo local y la huella de la identidad. Crea la identidad si no existe. No se conecta al servidor. | texto o JSON |
| `send <jid> <texto…> [--no-history] [--json]` | Cifra el texto para los dispositivos OMEMO del destinatario y para los otros dispositivos de la propia cuenta. Pide recibo de entrega (XEP-0184) y espera 5 s. | código de salida; en JSON, incluye `delivered` |
| `read [--from <jid>] [--no-history] [--json]` | Recoge los mensajes offline y consulta el archivo MAM (XEP-0313) desde el último cursor. Descifra y rota la prekey usada. | una línea por mensaje y el número de ignorados |
| `devices <jid> [--json]` | Lista los dispositivos OMEMO del JID con su huella y su estado de confianza: `nueva`, `conocida`, `cambiada` o `sin bundle`. | tabla o JSON |
| `trust <jid> <device-id> [--fingerprint <hex>] [--json]` | Sin `--fingerprint`, muestra la huella publicada. Con la huella correcta, acepta una identidad rotada; con otra, falla sin cambiar nada. | tabla o JSON |
| `prune-devices [--yes] [--json]` | Deja en la lista de dispositivos de la propia cuenta solo el dispositivo actual. **Sin `--yes` no cambia nada**; solo informa de lo que quitaría. | texto o JSON |

- `--no-history` (o `XMPP_AGENT_NO_HISTORY=1`) evita escribir `history.jsonl`.
- `--json` está pensado para que lo lea otro programa.

Códigos de salida:

| Código | Significado |
|---|---|
| 0 | Correcto |
| 1 | Error general (red, configuración, clave, tiempo total agotado) |
| 2 | JID no permitido (no está en `allow`) |
| 3 | El destinatario no tiene dispositivos OMEMO utilizables; no se envió nada |
| 4 | Otra ejecución tiene el lock de la cuenta |
| 5 | La huella indicada en `trust` no coincide; no se modificó nada |

Ejemplos:

```sh
xmpp-agent send persona@example.org "hola desde el agente"
xmpp-agent read --from persona@example.org --json
```

## 🧪 Pruebas

```sh
bun test
```

Las pruebas usan un servidor y unas sesiones falsas en memoria (`test/support.ts`). No abren conexiones de red ni envían mensajes. El chequeo de tipos se ejecuta con `bun run typecheck`.

## ⚠️ Limitaciones

- Solo OMEMO **legacy** (`eu.siacs.conversations.axolotl`). No implementa OMEMO 2 (que requiere SCE, XEP-0420).
- No hay daemon ni reacción automática: los mensajes nuevos solo se leen cuando se ejecuta `read`.
- No hay salas (MUC), envío de archivos ni interfaz gráfica.
- `read` consulta una página de 50 mensajes por ejecución (`MAX_PAGE`).
- `history.jsonl` está en claro (ver arriba).
- `prune-devices --yes` quita también los dispositivos de otros clientes de la misma cuenta.
- El binario AOT pesa unos 64 MB (con Bun 1.5.0) porque incluye el runtime de Bun. Las opciones `--aot` y `--trim` son experimentales en Bun; si falla, usa `build:jit`.

## 📦 Dependencias

| Componente | Versión | Motivo |
|---|---|---|
| `@xmpp/client` | 0.14.0 (exacta) | Transporte XMPP por WebSocket y SCRAM |
| `libomemo.js` | 3.0.0 (exacta) | Sesiones Signal/OMEMO |

Las versiones están fijadas exactas porque es código criptográfico: una actualización se prueba antes de adoptarla.

## 🗂️ Estructura

```
src/cli.ts              entrada y subcomandos
src/config.ts           configuración, lista permitida y lectura de la clave (secret-tool)
src/jid.ts              JID sin recurso y normalización para comparar
src/state.ts            escritura JSON atómica 0600, directorios 0700, lock
src/xmpp.ts             conexión @xmpp/client por WebSocket, tiempos límite, errores de stream
src/watchdog.ts         plazo total renovable
src/history.ts          historial local (history.jsonl)
src/commands/           whoami, send, read, devices, trust y prune-devices
src/omemo/              almacén TOFU, cifrado, bundles, PEP y rotación de prekeys
src/types/              declaraciones de tipos para @xmpp/client
test/                   pruebas con bun test (sin red)
skill/SKILL.md          instrucciones para que un agente use el CLI
docs/decisiones.md      registro de decisiones técnicas
docs/*.trama            fuente de los diagramas
docs/img/               diagramas exportados
```

---

## 🔐 Seguridad

- **Sin texto en claro.** Si el destinatario no tiene dispositivo cifrable, `send` falla (código 3) y no envía nada. Cada mensaje lleva además un cuerpo de respaldo fijo (`Este mensaje está cifrado con OMEMO.`).
- **Lista permitida.** `send` solo escribe a JIDs de `allow`. En `read`, los mensajes de otros JIDs se ignoran y su texto nunca se imprime.
- **Confianza al primer uso (TOFU).** La identidad de cada dispositivo se guarda la primera vez que se ve, y solo después de verificar la firma del bundle. Si una identidad cambia, no se cifra para ese dispositivo hasta que se acepte con `trust`, comparando la huella por otro canal.
- **Estado local.** `~/.local/share/xmpp-agent/<jid>/` se crea con modo 0700 y sus archivos con 0600. Contiene claves privadas: no debe subirse a ningún repositorio.
- **Historial en claro.** `history.jsonl` guarda los mensajes sin cifrar en el equipo local. Usa `--no-history` para no escribirlo.
- **Lock por cuenta.** Dos comandos simultáneos sobre la misma cuenta: el segundo falla con código 4 en lugar de dañar el estado.
- **Límites de tiempo.** Cada operación de red tiene 30 s; el tiempo total se renueva con cada operación completada y, si se agota, el comando termina con código 1.

**Advertencias.** Este proyecto no ofrece garantías criptográficas formales. Usa `libomemo.js` (una implementación de terceros del protocolo Signal/OMEMO) y el código propio no ha sido auditado. No lo uses para comunicaciones que requieran un nivel de seguridad verificado.

## 📚 Referencias

| Documento | Contenido |
|---|---|
| [Decisiones](docs/decisiones.md) | Decisiones técnicas y su motivo |
| [Skill para agentes](skill/SKILL.md) | Cuándo y cómo un agente usa el CLI |
| [Trama](https://github.com/bioodev/trama) | Herramienta con la que están hechos los diagramas |

## ⚖️ Licencia

Copyright (C) Enrique Fernández Mora (@bioodev).

Distribuido bajo la licencia **GPL-3.0-only** (ver [`LICENSE`](LICENSE)). La licencia es compatible con `libomemo.js`, que está bajo GPL-3.0.

## 👤 Autoría

Proyecto de Enrique Fernández Mora (@bioodev). El código, las pruebas y la documentación se escribieron con agentes de IA, bajo su dirección y revisión. Las decisiones técnicas están en [`docs/decisiones.md`](docs/decisiones.md).
