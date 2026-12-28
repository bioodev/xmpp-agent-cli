import { describe, test, expect, beforeEach, afterEach } from "bun:test";
import { mkdtempSync, rmSync, readFileSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { xml } from "@xmpp/client";
import { runSend } from "../src/commands/send";
import { decryptEncrypted } from "../src/omemo/message";
import { NS } from "../src/omemo/ns";
import { bundleNode } from "../src/omemo/pep";
import { FakeSession, OWN, PEER, TEST_CFG, fakeServer, openStore } from "./support";

let base: string;

beforeEach(() => {
  base = mkdtempSync(join(tmpdir(), "xmpp-agent-send-"));
});

afterEach(() => {
  rmSync(base, { recursive: true, force: true });
});

describe("runSend", () => {
  test("JID no permitido → código 2, sin conectar ni enviar nada", async () => {
    let connected = false;
    const result = await runSend(
      {
        cfg: TEST_CFG,
        base,
        receiptTimeoutMs: 0,
        getPassword: () => "no-se-usa",
        connect: async () => {
          connected = true;
          return new FakeSession(() => xml("iq"));
        },
      },
      "intruso@example.org",
      "hola",
    );
    expect(result.code).toBe(2);
    expect(connected).toBe(false);
  });

  test("destinatario sin dispositivos OMEMO → código 3 y ningún <message>", async () => {
    const session = new FakeSession(fakeServer({ devicelists: { [PEER]: [] } }));
    const result = await runSend(
      { cfg: TEST_CFG, base, receiptTimeoutMs: 0, getPassword: () => "x", connect: async () => session },
      PEER,
      "hola",
    );
    expect(result.code).toBe(3);
    expect(session.messages.length).toBe(0);
    expect(session.closed).toBe(true);
  });

  test("caso feliz: un <message> cifrado que el destinatario puede descifrar y queda en el historial", async () => {
    const peer = await openStore(join(base, "peer-persona"));
    const session = new FakeSession(
      fakeServer({
        devicelists: { [PEER]: [peer.deviceId] },
        bundles: { [`${PEER}|${bundleNode(peer.deviceId)}`]: peer.bundle },
      }),
    );
    const result = await runSend(
      { cfg: TEST_CFG, base, receiptTimeoutMs: 0, getPassword: () => "x", connect: async () => session },
      PEER,
      "hola ñandú 🔒",
    );
    expect(result.code).toBe(0);
    expect(session.messages.length).toBe(1);

    const msg = session.messages[0]!;
    expect(msg.attrs.type).toBe("chat");
    expect(msg.attrs.to).toBe(PEER);
    expect(msg.getChild("encrypted")?.attrs.xmlns).toBe(NS);
    const enc = msg.getChild("encryption");
    expect(enc?.attrs.namespace).toBe(NS);
    expect(enc?.attrs.xmlns).toBe("urn:xmpp:eme:0");
    expect(msg.getChild("store")?.attrs.xmlns).toBe("urn:xmpp:hints");
    expect(msg.getChildText("body")).toBe("Este mensaje está cifrado con OMEMO.");

    const received = await decryptEncrypted(peer.store, OWN, msg.getChild("encrypted")!);
    expect(received).toEqual({ text: "hola ñandú 🔒", usedPreKeyId: expect.any(Number) });

    const history = readFileSync(join(base, OWN, "history.jsonl"), "utf8").trim().split("\n");
    const entry = JSON.parse(history[history.length - 1]!);
    expect(entry).toMatchObject({ dir: "out", to: PEER, text: "hola ñandú 🔒" });
    expect(typeof entry.id).toBe("string");
    expect(session.closed).toBe(true);
    expect(result.delivered).toBe(false);
  });

  test("pide y registra el recibo XEP-0184 cuando llega", async () => {
    const peer = await openStore(join(base, "peer-persona"));
    const session = new FakeSession(
      fakeServer({
        devicelists: { [PEER]: [peer.deviceId] },
        bundles: { [`${PEER}|${bundleNode(peer.deviceId)}`]: peer.bundle },
      }),
    );
    const send = session.send.bind(session);
    session.send = async (el) => {
      await send(el);
      if (el.name === "message") {
        session.emit(
          xml(
            "message",
            { from: PEER, to: OWN },
            xml("received", { xmlns: "urn:xmpp:receipts", id: String(el.attrs.id) }),
          ),
        );
      }
    };

    const result = await runSend(
      { cfg: TEST_CFG, base, receiptTimeoutMs: 200, getPassword: () => "x", connect: async () => session },
      PEER,
      "hola",
    );

    expect(result.delivered).toBe(true);
    const msg = session.messages[0]!;
    expect(msg.getChild("request")?.attrs.xmlns).toBe("urn:xmpp:receipts");
    expect(msg.getChild("origin-id")?.attrs.id).toBe(msg.attrs.id);
  });

  test("--no-history no crea history.jsonl", async () => {
    const peer = await openStore(join(base, "peer-persona"));
    const session = new FakeSession(
      fakeServer({
        devicelists: { [PEER]: [peer.deviceId] },
        bundles: { [`${PEER}|${bundleNode(peer.deviceId)}`]: peer.bundle },
      }),
    );

    const result = await runSend(
      {
        cfg: TEST_CFG,
        base,
        receiptTimeoutMs: 0,
        recordHistory: false,
        getPassword: () => "x",
        connect: async () => session,
      },
      PEER,
      "hola",
    );

    expect(result.code).toBe(0);
    expect(existsSync(join(base, OWN, "history.jsonl"))).toBe(false);
  });

  test("acepta mayúsculas y recurso en el destinatario y normaliza el JID", async () => {
    const peer = await openStore(join(base, "peer-persona"));
    const session = new FakeSession(
      fakeServer({
        devicelists: { [PEER]: [peer.deviceId] },
        bundles: { [`${PEER}|${bundleNode(peer.deviceId)}`]: peer.bundle },
      }),
    );

    const result = await runSend(
      { cfg: TEST_CFG, base, receiptTimeoutMs: 0, getPassword: () => "x", connect: async () => session },
      "Persona@example.org/phone",
      "hola",
    );

    expect(result.code).toBe(0);
    expect(result.to).toBe(PEER);
    expect(session.messages[0]!.attrs.to).toBe(PEER);
  });

  test("un dispositivo con bundle inválido se omite y no impide enviar al resto", async () => {
    const good = await openStore(join(base, "peer-good"));
    const bad = await openStore(join(base, "peer-bad"));
    const spk = bad.bundle.getChild("signedPreKeyPublic")!;
    // Firma de 3 bytes: processPreKey falla siempre, por cualquier prekey.
    const badBundle = xml(
      "bundle",
      { xmlns: NS },
      xml("signedPreKeyPublic", { signedPreKeyId: String(spk.attrs.signedPreKeyId) }, spk.getText()),
      xml("signedPreKeySignature", {}, "AAAA"),
      xml("identityKey", {}, bad.bundle.getChildText("identityKey")!),
      bad.bundle.getChild("prekeys")!,
    );
    const session = new FakeSession(
      fakeServer({
        devicelists: { [PEER]: [good.deviceId, bad.deviceId] },
        bundles: {
          [`${PEER}|${bundleNode(good.deviceId)}`]: good.bundle,
          [`${PEER}|${bundleNode(bad.deviceId)}`]: badBundle,
        },
      }),
    );

    const result = await runSend(
      { cfg: TEST_CFG, base, receiptTimeoutMs: 0, getPassword: () => "x", connect: async () => session },
      PEER,
      "hola",
    );

    expect(result.code).toBe(0);
    expect(result.devices).toBe(1);
    expect(result.skipped.map((s) => s.id)).toContain(bad.deviceId);
    const received = await decryptEncrypted(good.store, OWN, session.messages[0]!.getChild("encrypted")!);
    expect(received).toMatchObject({ text: "hola" });
  });

  test("devicelist del destinatario ausente equivale a vacía → código 3 y sin historial", async () => {
    const session = new FakeSession(fakeServer({}));
    const result = await runSend(
      { cfg: TEST_CFG, base, receiptTimeoutMs: 0, getPassword: () => "x", connect: async () => session },
      PEER,
      "hola",
    );
    expect(result.code).toBe(3);
    expect(session.messages.length).toBe(0);
    expect(existsSync(join(base, OWN, "history.jsonl"))).toBe(false);
  });
});
