import { describe, test, expect, beforeEach, afterEach } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { rotatePreKey } from "../src/omemo/rotate";
import { PREKEY_COUNT } from "../src/omemo/bundle";
import { openStore } from "./support";

let base: string;

beforeEach(() => {
  base = mkdtempSync(join(tmpdir(), "xmpp-agent-rotate-"));
});

afterEach(() => {
  rmSync(base, { recursive: true, force: true });
});

describe("rotatePreKey", () => {
  test("borra la prekey usada y genera una nueva con id nuevo; siguen siendo 100", async () => {
    const { store } = await openStore(base);
    expect(store.listPreKeyIds().length).toBe(PREKEY_COUNT);

    const newId = await rotatePreKey(store, 5);

    expect(newId).toBe(PREKEY_COUNT + 1);
    const ids = store.listPreKeyIds();
    expect(ids).not.toContain(5);
    expect(ids).toContain(newId);
    expect(ids.length).toBe(PREKEY_COUNT);
  });

  test("los ids no se reutilizan aunque se rote otra vez", async () => {
    const { store } = await openStore(base);
    const first = await rotatePreKey(store, 5);
    const second = await rotatePreKey(store, 7);
    expect(second).toBe(first + 1);
    expect(store.listPreKeyIds()).not.toContain(5);
    expect(store.listPreKeyIds()).not.toContain(7);
  });
});
