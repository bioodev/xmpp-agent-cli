import { describe, test, expect, beforeEach, afterEach } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { JsonFile } from "../src/state";
import { FileOmemoStore, emptyStoreData, type StoreData } from "../src/omemo/store";

let dir: string;
let path: string;

const buf = (...bytes: number[]): ArrayBuffer => new Uint8Array(bytes).buffer;
const kp = (n: number) => ({ pubKey: buf(n, n + 1), privKey: buf(n + 2, n + 3) });
const open = () => new FileOmemoStore(new JsonFile<StoreData>(path, emptyStoreData()));

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "xmpp-agent-store-"));
  path = join(dir, "omemo.json");
});

afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

describe("FileOmemoStore: persistencia", () => {
  test("lo guardado en un store se relee desde un store nuevo sobre el mismo archivo", async () => {
    const a = open();
    a.setDeviceId(12345);
    await a.storePreKey(7, kp(1));
    await a.storeSignedPreKey(1, kp(3));
    await a.storeSession("b@x.y.99", "session-record-serialized");
    await a.saveIdentity("b@x.y.99", buf(9, 9, 9));
    a.put("custom", { n: 1 });

    const b = open();
    expect(b.getDeviceId()).toBe(12345);
    expect(await b.loadPreKey(7)).toEqual({ keyPair: kp(1) });
    expect(await b.loadSignedPreKey(1)).toEqual({ keyPair: kp(3) });
    expect(await b.loadSession("b@x.y.99")).toBe("session-record-serialized");
    expect(await b.loadIdentityKey("b@x.y.99")).toEqual(buf(9, 9, 9));
    expect(b.get("custom")).toEqual({ n: 1 });
    expect(b.listPreKeyIds()).toEqual([7]);
  });
});

describe("FileOmemoStore: TOFU", () => {
  test("identidad conocida: misma clave es confiable, clave distinta no", async () => {
    const s = open();
    await s.saveIdentity("x@y.z.1", buf(1, 2, 3));
    expect(await s.isTrustedIdentity("x@y.z.1", buf(1, 2, 3))).toBe(true);
    expect(await s.isTrustedIdentity("x@y.z.1", buf(4, 5, 6))).toBe(false);
  });

  test("JID nuevo (sin identidad guardada) es confiable al primer uso (TOFU)", async () => {
    const s = open();
    expect(await s.isTrustedIdentity("nuevo@y.z.2", buf(7, 7))).toBe(true);
  });

  test("saveIdentity no sobrescribe una identidad ya guardada y avisa del cambio", async () => {
    const s = open();
    expect(await s.saveIdentity("x@y.z.1", buf(1, 2, 3))).toBe(false);
    expect(await s.saveIdentity("x@y.z.1", buf(4, 5, 6))).toBe(true);
    expect(await s.loadIdentityKey("x@y.z.1")).toEqual(buf(1, 2, 3));
    expect(await s.isTrustedIdentity("x@y.z.1", buf(4, 5, 6))).toBe(false);
  });
});
