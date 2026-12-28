import { describe, test, expect, beforeEach, afterEach } from "bun:test";
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { isAllowed, loadConfig } from "../src/config";

let dir: string;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "xmpp-agent-cfg-"));
});

afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

describe("loadConfig", () => {
  test("lanza error claro si el archivo no existe", () => {
    const path = join(dir, "no-existe.json");
    expect(() => loadConfig(path)).toThrow(/no-existe\.json/);
  });

  test("lee jid, ws_url y allow", () => {
    const path = join(dir, "config.json");
    writeFileSync(
      path,
      JSON.stringify({
        jid: "agente@example.org",
        ws_url: "wss://xmpp.example.org/xmpp-websocket",
        allow: ["persona@example.org"],
      }),
      { mode: 0o600 },
    );
    chmodSync(path, 0o600);
    expect(loadConfig(path)).toEqual({
      jid: "agente@example.org",
      ws_url: "wss://xmpp.example.org/xmpp-websocket",
      allow: ["persona@example.org"],
    });
  });

  test("isAllowed ignora recurso y mayúsculas en ambos lados", () => {
    const cfg = {
      jid: "agente@example.org",
      ws_url: "wss://xmpp.example.org/xmpp-websocket",
      allow: ["Persona@example.org/phone"],
    };
    expect(isAllowed(cfg, "persona@example.org")).toBe(true);
    expect(isAllowed(cfg, "PERSONA@example.org/res")).toBe(true);
    expect(isAllowed(cfg, "otro@example.org")).toBe(false);
  });

  test("config con permisos para grupo/otros → error que indica chmod 600", () => {
    const path = join(dir, "config.json");
    writeFileSync(path, "{}", { mode: 0o644 });
    chmodSync(path, 0o644);
    expect(() => loadConfig(path)).toThrow(/chmod 600/);
  });

  test("JSON corrupto → error con la ruta y sin traza cruda", () => {
    const path = join(dir, "config.json");
    writeFileSync(path, "{ roto", { mode: 0o600 });
    chmodSync(path, 0o600);
    expect(() => loadConfig(path)).toThrow(/JSON corrupto/);
    expect(() => loadConfig(path)).toThrow(path);
  });
});
