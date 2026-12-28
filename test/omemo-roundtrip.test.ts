import { describe, test, expect, beforeEach, afterEach, setDefaultTimeout } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";

// Cada test genera identidades OMEMO reales (~1 s cada una): 5 s por test se queda corto bajo carga.
setDefaultTimeout(30_000);
import { tmpdir } from "node:os";
import { join } from "node:path";
import { xml } from "@xmpp/client";
import { JsonFile } from "../src/state";
import { FileOmemoStore, emptyStoreData, type StoreData } from "../src/omemo/store";
import { encryptPayload, decryptPayload } from "../src/omemo/crypto";
import { ensureIdentity, bundleToXml, parseBundle } from "../src/omemo/bundle";
import { buildEncrypted, decryptEncrypted } from "../src/omemo/message";
import { NS } from "../src/omemo/ns";

let dir: string;
let n = 0;
const newStore = () =>
  new FileOmemoStore(new JsonFile<StoreData>(join(dir, `s${n++}.json`), emptyStoreData()));

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "xmpp-agent-omemo-"));
});

afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

describe("AES-GCM de payload", () => {
  test("decryptPayload(encryptPayload(x)) === x", async () => {
    const x = "hola ñandú 🔒";
    const { keyAndTag, iv, payload } = await encryptPayload(x);
    expect(keyAndTag.byteLength).toBe(32);
    expect(await decryptPayload(keyAndTag, iv, payload)).toBe(x);
  });
});

describe("ida y vuelta OMEMO legacy entre dos stores", () => {
  test("A → B con prekey, luego B → A sin prekey", async () => {
    const A = newStore();
    const B = newStore();
    const idA = await ensureIdentity(A);
    const idB = await ensureIdentity(B);

    const bundleB = parseBundle(await bundleToXml(B), idB);
    const { encrypted: m1, skipped: s1 } = await buildEncrypted(A, "hola ñandú 🔒", [
      { jid: "b@x.y", id: idB, bundle: bundleB },
    ]);
    expect(s1).toEqual([]);
    const key1 = m1.getChild("header")!.getChildren("key")[0]!;
    expect(key1.attrs.prekey).toBe("true");

    const r1 = await decryptEncrypted(B, "a@x.y", m1);
    expect(r1).toEqual({ text: "hola ñandú 🔒", usedPreKeyId: bundleB.preKey!.keyId });

    const { encrypted: m2 } = await buildEncrypted(B, "respuesta", [
      { jid: "a@x.y", id: idA },
    ]);
    expect(m2.getChild("header")!.getChildren("key")[0]!.attrs.prekey).toBeUndefined();
    expect(await decryptEncrypted(A, "b@x.y", m2)).toEqual({ text: "respuesta" });
  });
});

describe("casos de recepción", () => {
  test("sin <key> para nuestro dispositivo → undecryptable", async () => {
    const B = newStore();
    const idB = await ensureIdentity(B);
    const el = xml(
      "encrypted",
      { xmlns: NS },
      xml("header", { sid: "111" }, xml("key", { rid: String(idB + 1) }, "AAAA"), xml("iv", {}, "AAAA")),
      xml("payload", {}, "AAAA"),
    );
    const r = await decryptEncrypted(B, "a@x.y", el);
    expect("undecryptable" in r).toBe(true);
  });

  test("una prekey que falla se reintenta con otra del bundle refrescado", async () => {
    const A = newStore();
    const B = newStore();
    await ensureIdentity(A);
    const idB = await ensureIdentity(B);

    const good = parseBundle(await bundleToXml(B), idB);
    const bad = {
      ...good,
      signedPreKey: { ...good.signedPreKey, signature: new Uint8Array([1, 2, 3]).buffer },
    };
    const excluded: number[] = [];

    const { encrypted, skipped, keyCount } = await buildEncrypted(
      A,
      "hola",
      [{ jid: "b@x.y", id: idB, bundle: bad }],
      {
        maxPreKeyAttempts: 2,
        refreshBundle: async (_jid, _id, ids) => {
          excluded.push(...ids);
          return good;
        },
      },
    );

    expect(skipped).toEqual([]);
    expect(keyCount).toBe(1);
    expect(excluded).toEqual([good.preKey!.keyId]);
    expect(await decryptEncrypted(B, "a@x.y", encrypted)).toMatchObject({ text: "hola" });
  });

  test("un bundle con firma inválida no guarda la identidad (TOFU)", async () => {
    const A = newStore();
    const B = newStore();
    await ensureIdentity(A);
    const idB = await ensureIdentity(B);
    const good = parseBundle(await bundleToXml(B), idB);
    const bad = {
      ...good,
      signedPreKey: { ...good.signedPreKey, signature: new Uint8Array([1, 2, 3]).buffer },
    };

    const { skipped } = await buildEncrypted(
      A,
      "hola",
      [{ jid: "b@x.y", id: idB, bundle: bad }],
      { maxPreKeyAttempts: 1 },
    );

    expect(skipped.length).toBe(1);
    expect(A.loadIdentityKey(`b@x.y.${idB}`)).toBeUndefined();
  });

  test("identidad de B cambiada en el store de A → B queda en skipped", async () => {
    const A = newStore();
    const B = newStore();
    const C = newStore();
    const idA = await ensureIdentity(A);
    const idB = await ensureIdentity(B);
    await ensureIdentity(C);
    void idA;

    const bundleB = parseBundle(await bundleToXml(B), idB);
    await buildEncrypted(A, "primero", [{ jid: "b@x.y", id: idB, bundle: bundleB }]);

    // Mismo JID y dispositivo, pero con otra identidad (clave de C)
    const bundleImpostor = parseBundle(await bundleToXml(C), idB);
    const { skipped } = await buildEncrypted(A, "segundo", [
      { jid: "b@x.y", id: idB, bundle: bundleImpostor },
    ]);
    expect(skipped.map((s) => s.id)).toEqual([idB]);
    expect(skipped[0]!.reason).toMatch(/identidad/i);
  });
});
