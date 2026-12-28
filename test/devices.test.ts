import { describe, test, expect, beforeEach, afterEach } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { OMEMOAddress } from "libomemo.js";
import { runDevices, runPruneDevices } from "../src/commands/devices";
import { runTrust } from "../src/commands/trust";
import { bundleNode, DEVICELIST_NODE } from "../src/omemo/pep";
import { fingerprint } from "../src/commands/whoami";
import { FakeSession, OWN, PEER, TEST_CFG, fakeServer, openStore } from "./support";

let base: string;

beforeEach(() => {
  base = mkdtempSync(join(tmpdir(), "xmpp-agent-devices-"));
});

afterEach(() => {
  rmSync(base, { recursive: true, force: true });
});

describe("runDevices", () => {
  test("lista ids, huellas y estado TOFU (nueva, conocida, cambiada, sin bundle)", async () => {
    const own = await openStore(join(base, OWN));
    const d1 = await openStore(join(base, "peer-1"));
    const d2 = await openStore(join(base, "peer-2"));
    const sinBundle = 4242;
    const session = new FakeSession(
      fakeServer({
        devicelists: { [PEER]: [d1.deviceId, d2.deviceId, sinBundle] },
        bundles: {
          [`${PEER}|${bundleNode(d1.deviceId)}`]: d1.bundle,
          [`${PEER}|${bundleNode(d2.deviceId)}`]: d2.bundle,
        },
      }),
    );
    // Ya conocemos la identidad de d1 (misma clave) y de d2 (otra clave: cambió).
    const d1Address = new OMEMOAddress(PEER, d1.deviceId).toString();
    const d2Address = new OMEMOAddress(PEER, d2.deviceId).toString();
    const d1Identity = d1.store.getIdentityKeyPair()!.pubKey;
    own.store.saveIdentity(d1Address, d1Identity);
    own.store.saveIdentity(d2Address, d1Identity);

    const result = await runDevices(
      { cfg: TEST_CFG, base, getPassword: () => "x", connect: async () => session },
      PEER,
    );

    expect(result.code).toBe(0);
    const byId = Object.fromEntries(result.devices.map((d) => [d.id, d]));
    expect(byId[d1.deviceId]).toMatchObject({
      trust: "conocida",
      fingerprint: fingerprint(d1Identity),
    });
    expect(byId[d2.deviceId]).toMatchObject({ trust: "cambiada" });
    expect(byId[sinBundle]).toMatchObject({ trust: "sin bundle" });
    expect(byId[sinBundle]!.fingerprint).toBeUndefined();
    expect(session.closed).toBe(true);
  });

  test("un dispositivo sin identidad guardada aparece como nueva, y no se guarda nada", async () => {
    const d1 = await openStore(join(base, "peer-1"));
    const session = new FakeSession(
      fakeServer({
        devicelists: { [PEER]: [d1.deviceId] },
        bundles: { [`${PEER}|${bundleNode(d1.deviceId)}`]: d1.bundle },
      }),
    );
    const result = await runDevices(
      { cfg: TEST_CFG, base, getPassword: () => "x", connect: async () => session },
      PEER,
    );
    expect(result.devices).toMatchObject([{ id: d1.deviceId, trust: "nueva" }]);
    const own = await openStore(join(base, OWN));
    expect(own.store.loadIdentityKey(new OMEMOAddress(PEER, d1.deviceId).toString())).toBeUndefined();
  });

  test("JID no permitido → código 2 sin conectar", async () => {
    let connected = false;
    const result = await runDevices(
      {
        cfg: TEST_CFG,
        base,
        getPassword: () => "x",
        connect: async () => {
          connected = true;
          return new FakeSession(fakeServer({}));
        },
      },
      "intruso@example.org",
    );
    expect(result.code).toBe(2);
    expect(connected).toBe(false);
  });
});

describe("runTrust", () => {
  test("sin huella informa; con la correcta acepta; con otra no modifica nada", async () => {
    const peer = await openStore(join(base, "peer-1"));
    const other = await openStore(join(base, "peer-2"));
    const connect = async () =>
      new FakeSession(
        fakeServer({ bundles: { [`${PEER}|${bundleNode(peer.deviceId)}`]: peer.bundle } }),
      );
    const deps = { cfg: TEST_CFG, base, getPassword: () => "x", connect };
    const address = new OMEMOAddress(PEER, peer.deviceId).toString();

    const info = await runTrust(deps, PEER, peer.deviceId);
    expect(info).toMatchObject({ code: 0, trust: "nueva" });
    let own = await openStore(join(base, OWN));
    expect(own.store.loadIdentityKey(address)).toBeUndefined();

    const wrong = await runTrust(
      deps,
      PEER,
      peer.deviceId,
      fingerprint(other.store.getIdentityKeyPair()!.pubKey),
    );
    expect(wrong.code).toBe(5);
    own = await openStore(join(base, OWN));
    expect(own.store.loadIdentityKey(address)).toBeUndefined();

    const good = await runTrust(
      deps,
      PEER,
      peer.deviceId,
      fingerprint(peer.store.getIdentityKeyPair()!.pubKey),
    );
    expect(good).toMatchObject({ code: 0, changed: true, trust: "conocida" });
    own = await openStore(join(base, OWN));
    expect(own.store.loadIdentityKey(address)).not.toBeUndefined();
  });
});

describe("runPruneDevices", () => {
  test("sin --yes no publica nada y muestra qué quitaría", async () => {
    const own = await openStore(join(base, OWN));
    const session = new FakeSession(fakeServer({ devicelists: { [OWN]: [own.deviceId, 11143, 13559, 12904] } }));
    const result = await runPruneDevices(
      { cfg: TEST_CFG, base, getPassword: () => "x", connect: async () => session },
      false,
    );
    expect(result.code).toBe(0);
    expect(result.applied).toBe(false);
    expect(result.wouldRemove).toEqual([11143, 13559, 12904]);
    const publishes = session.iqs.filter((iq) => iq.getChild("pubsub")?.getChild("publish"));
    expect(publishes.length).toBe(0);
  });

  test("con --yes republica la devicelist solo con el dispositivo actual", async () => {
    const own = await openStore(join(base, OWN));
    const session = new FakeSession(fakeServer({ devicelists: { [OWN]: [own.deviceId, 11143, 13559, 12904] } }));
    const result = await runPruneDevices(
      { cfg: TEST_CFG, base, getPassword: () => "x", connect: async () => session },
      true,
    );
    expect(result.applied).toBe(true);
    const publish = session.iqs.find((iq) => iq.getChild("pubsub")?.getChild("publish"));
    expect(publish?.getChild("pubsub")?.getChild("publish")?.attrs.node).toBe(DEVICELIST_NODE);
    const ids = publish!
      .getChild("pubsub")!
      .getChild("publish")!
      .getChild("item")!
      .getChild("list")!
      .getChildren("device")
      .map((d) => Number(d.attrs.id));
    expect(ids).toEqual([own.deviceId]);
    // También intenta borrar los bundles de los dispositivos retirados.
    const retracts = session.iqs.filter((iq) => iq.getChild("pubsub")?.getChild("retract"));
    expect(retracts.length).toBe(3);
  });
});
