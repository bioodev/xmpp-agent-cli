import { describe, test, expect, beforeEach, afterEach } from "bun:test";
import { mkdtempSync, rmSync, statSync, writeFileSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { JsonFile, stateDir, acquireLock, LockError } from "../src/state";

let base: string;

beforeEach(() => {
  base = mkdtempSync(join(tmpdir(), "xmpp-agent-test-"));
});

afterEach(() => {
  rmSync(base, { recursive: true, force: true });
});

const mode = (p: string) => statSync(p).mode & 0o777;

describe("JsonFile", () => {
  test("escribe y relee el mismo valor con modo 0600", () => {
    const file = new JsonFile<{ a: number; b: string[] }>(join(base, "x.json"), { a: 0, b: [] });
    expect(file.read()).toEqual({ a: 0, b: [] });
    file.write({ a: 7, b: ["hola"] });
    expect(file.read()).toEqual({ a: 7, b: ["hola"] });
    expect(mode(join(base, "x.json"))).toBe(0o600);
  });

  test("JSON corrupto → error con la ruta y sin borrar el archivo", () => {
    const path = join(base, "x.json");
    writeFileSync(path, "{ roto");
    const file = new JsonFile(path, {});
    expect(() => file.read()).toThrow(/JSON inválido/);
    expect(() => file.read()).toThrow(path);
    expect(existsSync(path)).toBe(true);
  });
});

describe("stateDir", () => {
  test("crea el directorio del JID con modo 0700", () => {
    const dir = stateDir("agente@example.org", base);
    expect(dir).toBe(join(base, "agente@example.org"));
    expect(existsSync(dir)).toBe(true);
    expect(mode(dir)).toBe(0o700);
  });
});

describe("acquireLock", () => {
  test("una segunda adquisición mientras la primera vive lanza LockError", () => {
    const dir = stateDir("a@b.c", base);
    const release = acquireLock(dir);
    expect(() => acquireLock(dir)).toThrow(LockError);
    release();
  });

  test("tras liberar se puede volver a tomar", () => {
    const dir = stateDir("a@b.c", base);
    const release = acquireLock(dir);
    release();
    const release2 = acquireLock(dir);
    expect(typeof release2).toBe("function");
    release2();
  });

  test("un lock de un PID muerto se considera obsoleto y se toma", () => {
    const dir = stateDir("a@b.c", base);
    // PID 2^22+ casi seguro no existe en Linux (pid_max por defecto 4194304)
    writeFileSync(join(dir, "lock"), "4999999\n");
    const release = acquireLock(dir);
    release();
  });
});
