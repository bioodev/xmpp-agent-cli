import { describe, test, expect, beforeEach, afterEach } from "bun:test";
import { mkdtempSync, rmSync, readFileSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { xml } from "@xmpp/client";
import { runRead } from "../src/commands/read";
import { buildEncrypted, decryptEncrypted, type Received } from "../src/omemo/message";
import { parseBundle } from "../src/omemo/bundle";
import { NS } from "../src/omemo/ns";
import { DEVICELIST_NODE, bundleNode } from "../src/omemo/pep";
import { FakeSession, OWN, PEER, TEST_CFG, fakeServer, openStore } from "./support";

let base: string;

beforeEach(() => {
  base = mkdtempSync(join(tmpdir(), "xmpp-agent-read-"));
});

afterEach(() => {
  rmSync(base, { recursive: true, force: true });
});

/** Entorno: nuestra identidad (en el estado de OWN) y un par que nos escribe. */
async function setup() {
  const ours = await openStore(join(base, OWN));
  const peer = await openStore(join(base, "peer-persona"));
  return { ours, peer };
}

/** <message> de `from` a `to` con un <encrypted> ya construido. */
function msg(from: string, to: string, id: string, encrypted: ReturnType<typeof xml>, body?: string) {
  const children = [encrypted];
  if (body !== undefined) children.push(xml("body", {}, body));
  return xml("message", { from, to, type: "chat", id }, ...children);
}

/** Lo que el par envía a nuestro dispositivo (mensaje prekey: usa una de nuestras prekeys). */
async function encryptFromPeer(peer: Awaited<ReturnType<typeof setup>>["peer"], ours: Awaited<ReturnType<typeof setup>>["ours"], text: string) {
  return buildEncrypted(peer.store, text, [
    { jid: OWN, id: ours.deviceId, bundle: parseBundle(ours.bundle, ours.deviceId) },
  ]).then((r) => r.encrypted);
}

function run(session: FakeSession, opts: { from?: string } = {}) {
  return runRead(
    {
      cfg: TEST_CFG,
      base,
      getPassword: () => "x",
      connect: async () => session,
      settleMs: 0,
    },
    opts,
  );
}

describe("runRead", () => {
  test("chat states sin <body> (escribiendo…) no aparecen; un <body> en claro sí se reporta sin mostrarlo", async () => {
    await setup();
    const session = new FakeSession(fakeServer({}));
    session.presenceQueue = [
      xml("message", { from: `${PEER}/c`, to: OWN, type: "chat", id: "cs1" },
        xml("composing", { xmlns: "http://jabber.org/protocol/chatstates" })),
      xml("message", { from: `${PEER}/c`, to: OWN, type: "chat", id: "cs2" },
        xml("paused", { xmlns: "http://jabber.org/protocol/chatstates" })),
      xml("message", { from: `${PEER}/c`, to: OWN, type: "chat", id: "p1" }, xml("body", {}, "EN CLARO")),
    ];

    const result = await run(session);

    expect(result.lines.length).toBe(1);
    expect(result.lines[0]).toHaveProperty("undecryptable");
    expect(JSON.stringify(result)).not.toContain("EN CLARO");
  });

  test("mensaje offline de un JID permitido se descifra; se rota la prekey usada y se republica el bundle", async () => {
    const { ours, peer } = await setup();
    const enc = await encryptFromPeer(peer, ours, "hola desde persona");
    const session = new FakeSession(fakeServer({}));
    session.presenceQueue = [msg(PEER, OWN, "m1", enc)];

    const result = await run(session);

    expect(result.code).toBe(0);
    expect(result.ignored).toBe(0);
    expect(result.lines).toEqual([
      expect.objectContaining({ from: PEER, text: "hola desde persona" }),
    ]);
    // La prekey usada se sustituyó: siguen 100 y aparece un id nuevo (101 o superior).
    const ids = (await openStore(join(base, OWN))).store.listPreKeyIds();
    expect(ids.length).toBe(100);
    expect(ids.some((id) => id > 100)).toBe(true);
    // Se republicó el bundle de nuestro dispositivo.
    const published = session.iqs.some(
      (iq) => iq.getChild("pubsub")?.getChild("publish")?.attrs.node === bundleNode(ours.deviceId),
    );
    expect(published).toBe(true);
    // Queda en el historial local como entrada recibida.
    const history = readFileSync(join(base, OWN, "history.jsonl"), "utf8");
    expect(history).toContain('"dir":"in"');
    expect(session.closed).toBe(true);
  });

  test("recordHistory: false no crea history.jsonl", async () => {
    const { ours, peer } = await setup();
    const session = new FakeSession(fakeServer({}));
    session.presenceQueue = [msg(PEER, OWN, "h1", await encryptFromPeer(peer, ours, "hola"))];

    const result = await runRead(
      {
        cfg: TEST_CFG,
        base,
        getPassword: () => "x",
        connect: async () => session,
        settleMs: 0,
        recordHistory: false,
      },
      {},
    );

    expect(result.code).toBe(0);
    expect(existsSync(join(base, OWN, "history.jsonl"))).toBe(false);
  });

  test("JID no permitido: se ignora, su texto no aparece y cuenta como ignorado", async () => {
    const { ours, peer } = await setup();
    const enc = await encryptFromPeer(peer, ours, "SECRETO");
    const session = new FakeSession(fakeServer({}));
    session.presenceQueue = [msg("intruso@example.org", OWN, "x1", enc, "SECRETO")];

    const result = await run(session);

    expect(result.ignored).toBe(1);
    expect(result.lines).toEqual([]);
    expect(JSON.stringify(result)).not.toContain("SECRETO");
  });

  test("OMEMO sin clave para nosotros se reporta como no descifrable y la lectura continúa", async () => {
    const { ours, peer } = await setup();
    const sinClave = msg(
      PEER,
      OWN,
      "bad",
      xml(
        "encrypted",
        { xmlns: NS },
        xml("header", { sid: String(peer.deviceId) }, xml("key", { rid: "999" }, "AAAA"), xml("iv", {}, "AAAAAAAAAAAAAAAA")),
        xml("payload", {}, "AAAA"),
      ),
    );
    const buena = msg(PEER, OWN, "ok", await encryptFromPeer(peer, ours, "hola"));
    const session = new FakeSession(fakeServer({}));
    session.presenceQueue = [sinClave, buena];

    const result = await run(session);

    expect(result.lines).toEqual([
      expect.objectContaining({ from: PEER, undecryptable: "sin clave para este dispositivo" }),
      expect.objectContaining({ from: PEER, text: "hola" }),
    ]);
  });

  test("un <encrypted> con sid ausente o no numérico no tumba la lectura de los demás", async () => {
    const { ours, peer } = await setup();
    // Mismo rid que el nuestro: el fallo debe venir del sid, no de la clave.
    const encrypted = (sid?: string) =>
      xml(
        "encrypted",
        { xmlns: NS },
        xml(
          "header",
          sid === undefined ? {} : { sid },
          xml("key", { rid: String(ours.deviceId) }, "AAAA"),
          xml("iv", {}, "AAAAAAAAAAAAAAAA"),
        ),
        xml("payload", {}, "AAAA"),
      );
    const session = new FakeSession(fakeServer({}));
    session.presenceQueue = [
      msg(PEER, OWN, "sin-sid", encrypted()),
      msg(PEER, OWN, "sid-malo", encrypted("abc")),
      msg(PEER, OWN, "ok", await encryptFromPeer(peer, ours, "hola")),
    ];

    const result = await run(session);

    expect(result.code).toBe(0);
    expect(result.lines).toEqual([
      expect.objectContaining({ undecryptable: "header sin sid válido" }),
      expect.objectContaining({ undecryptable: "header sin sid válido" }),
      expect.objectContaining({ text: "hola" }),
    ]);
  });

  test("copia de nuestro propio mensaje (MAM) no es descifrable para nosotros y se reporta", async () => {
    const { ours, peer } = await setup();
    const eco = await buildEncrypted(ours.store, "eco", [
      { jid: PEER, id: peer.deviceId, bundle: parseBundle(peer.bundle, peer.deviceId) },
    ]);
    const copia = msg(OWN, PEER, "own1", eco.encrypted);
    const session = new FakeSession(
      fakeServer({ mam: [{ archiveId: "a-own", stamp: "2026-11-25T12:00:00Z", message: copia }] }),
    );

    const result = await run(session);

    expect(result.ignored).toBe(0);
    expect(result.lines).toEqual([
      expect.objectContaining({ from: OWN, undecryptable: "sin clave para este dispositivo" }),
    ]);
  });

  test("read publica el dispositivo propio si falta y no republica si ya está", async () => {
    const { ours } = await setup();
    const publishes = (session: FakeSession, node: string) =>
      session.iqs.filter((iq) => iq.getChild("pubsub")?.getChild("publish")?.attrs.node === node);

    const first = new FakeSession(fakeServer({}));
    await run(first);
    expect(publishes(first, DEVICELIST_NODE).length).toBe(1);
    expect(publishes(first, bundleNode(ours.deviceId)).length).toBe(1);

    const second = new FakeSession(
      fakeServer({
        devicelists: { [OWN]: [ours.deviceId] },
        bundles: { [`${OWN}|${bundleNode(ours.deviceId)}`]: ours.bundle },
      }),
    );
    await run(second);
    expect(publishes(second, DEVICELIST_NODE).length).toBe(0);
    expect(publishes(second, bundleNode(ours.deviceId)).length).toBe(0);
  });

  test("un mensaje sin id entregado offline y por MAM aparece una sola vez", async () => {
    const { ours, peer } = await setup();
    const enc = await encryptFromPeer(peer, ours, "sin id");
    const sinId = xml("message", { from: PEER, to: OWN, type: "chat" }, enc);
    const session = new FakeSession(
      fakeServer({ mam: [{ archiveId: "arch-sin-id", stamp: "2026-11-25T12:00:00Z", message: sinId }] }),
    );
    session.presenceQueue = [sinId];

    const result = await run(session);

    expect(result.code).toBe(0);
    expect(result.lines).toEqual([expect.objectContaining({ text: "sin id" })]);
  });

  test("dos mensajes sin id del mismo remitente y timestamp no se colapsan", async () => {
    const { ours, peer } = await setup();
    const uno = xml("message", { from: PEER, to: OWN, type: "chat" },
      await encryptFromPeer(peer, ours, "uno"));
    const dos = xml("message", { from: PEER, to: OWN, type: "chat" },
      await encryptFromPeer(peer, ours, "dos"));
    const session = new FakeSession(fakeServer({}));
    session.presenceQueue = [uno, dos];

    const result = await run(session);

    expect(result.lines.map((l) => ("text" in l ? l.text : l.undecryptable))).toEqual(["uno", "dos"]);
  });

  test("un mensaje que llega offline y también por MAM aparece una sola vez; se guarda el cursor", async () => {
    const { ours, peer } = await setup();
    const m1 = msg(PEER, OWN, "m1", await encryptFromPeer(peer, ours, "una sola vez"));
    const session = new FakeSession(
      fakeServer({ mam: [{ archiveId: "arch-1", stamp: "2026-11-25T12:00:00Z", message: m1 }] }),
    );
    session.presenceQueue = [m1];

    const result = await run(session);

    expect(result.lines.length).toBe(1);
    expect(result.lines[0]).toMatchObject({ text: "una sola vez" });
    const cursor = JSON.parse(readFileSync(join(base, OWN, "cursor.json"), "utf8"));
    expect(cursor.lastId).toBe("arch-1");
  });

  test("--from con un JID no permitido → código 2 sin conectar", async () => {
    let connected = false;
    const result = await runRead(
      {
        cfg: TEST_CFG,
        base,
        getPassword: () => "x",
        connect: async () => {
          connected = true;
          return new FakeSession(fakeServer({}));
        },
        settleMs: 0,
      },
      { from: "intruso@example.org" },
    );
    expect(result.code).toBe(2);
    expect(connected).toBe(false);
    expect(existsSync(join(base, OWN, "cursor.json"))).toBe(false);
  });
});
