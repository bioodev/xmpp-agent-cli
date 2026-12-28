# AGENTS.md — xmpp-agent

CLI en Bun para que agentes envíen y lean mensajes XMPP cifrados con OMEMO legacy
(`eu.siacs.conversations.axolotl`) por WebSocket, una ejecución por comando.

## Stack y comandos

- Bun canary (1.4.6-canary.1, por `--aot`) · `@xmpp/client` 0.14.0 · `libomemo.js` 3.0.0 (versiones exactas: es código criptográfico).
- `bun test` (sin red; servidor y sesiones falsos en `test/support.ts`).
- `bun src/cli.ts <comando>` o `bun run build` → `xmpp-agent.bin` (AOT + `--trim`; `build:jit` sin AOT). Tras compilar, copiar a `~/.local/bin/xmpp-agent`.
- Comandos: `whoami`, `send <jid> <texto>`, `read [--from jid]`, `devices <jid>`, `trust <jid> <device-id> [--fingerprint hex]`, `prune-devices [--yes]`; `--json` para agentes y `--no-history` para no escribir el historial.

## Reglas que no se rompen

- **Nunca** enviar texto en claro como sustituto de OMEMO. Sin dispositivos utilizables → error, no se envía.
- Solo JIDs de `allow` en `~/.config/xmpp-agent/config.json`.
- La clave solo se lee con `secret-tool` en tiempo de ejecución; jamás se imprime ni se escribe.
- El estado (`~/.local/share/xmpp-agent/<jid>/`) tiene claves privadas: 0700/0600, nunca al repo.
- Pruebas contra el servidor real: solo a destinatarios permitidos y con pocos mensajes.
- `prune-devices --yes` lo decide la persona.
- Git: solo cuando la persona lo pide; mensajes en español, sin co-autor; identidad noreply del repo.

## Dónde está cada cosa

- Decisiones con fecha: `docs/decisiones.md`
- Referencia de la capa OMEMO: plugin OMEMO de Converse (`@converse/headless`, `buildLegacyEncryptedElement`, `decryptMessage`).
