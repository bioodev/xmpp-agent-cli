import { xml } from "@xmpp/client";
import { KeyHelper, type PreKeyBundle } from "libomemo.js";
import type { FileOmemoStore } from "./store";
import { NS } from "./ns";
import { bufToB64, b64ToBuf } from "./b64";
import { addPreKey } from "./rotate";


export type XmlElement = ReturnType<typeof xml>;

export const PREKEY_COUNT = 100;
const SIGNED_PREKEY_ID = 1;

/**
 * Crea la identidad local si no existe: par de identidad, registrationId,
 * deviceId, signed prekey 1 (con firma) y PREKEY_COUNT prekeys.
 * Idempotente. Devuelve el deviceId.
 */
export function ensureIdentity(store: FileOmemoStore): Promise<number> {
  return store.batch(() => ensureIdentityUnbatched(store));
}

async function ensureIdentityUnbatched(store: FileOmemoStore): Promise<number> {
  let identity = store.getIdentityKeyPair();
  if (!identity) {
    identity = await KeyHelper.generateIdentityKeyPair();
    store.setIdentityKeyPair(identity);
  }
  if (store.getLocalRegistrationId() === undefined) {
    store.setRegistrationId(KeyHelper.generateRegistrationId());
  }
  let deviceId = store.getDeviceId();
  if (deviceId === undefined) {
    // uint31 positivo, como los ids de dispositivo de OMEMO
    deviceId = 1 + Math.floor(Math.random() * (2 ** 31 - 2));
    store.setDeviceId(deviceId);
  }
  if (!store.loadSignedPreKey(SIGNED_PREKEY_ID)) {
    const spk = await KeyHelper.generateSignedPreKey(identity, SIGNED_PREKEY_ID, NS);
    store.storeSignedPreKey(SIGNED_PREKEY_ID, spk.keyPair);
    store.setSignedPreKeySignature(SIGNED_PREKEY_ID, spk.signature);
  }
  // Repone hasta PREKEY_COUNT con ids nuevos (nunca reutiliza ids de prekeys ya usadas).
  while (store.listPreKeyIds().length < PREKEY_COUNT) {
    await addPreKey(store);
  }
  return deviceId;
}

/** Bundle legacy (XEP-0384 v0.3) como elemento XML, listo para publicar en PEP. */
export async function bundleToXml(store: FileOmemoStore): Promise<XmlElement> {
  const identity = store.getIdentityKeyPair();
  const spk = store.loadSignedPreKey(SIGNED_PREKEY_ID);
  const sig = store.getSignedPreKeySignature(SIGNED_PREKEY_ID);
  if (!identity || !spk || !sig) throw new Error("Identidad OMEMO no inicializada");

  const prekeys: XmlElement[] = [];
  for (const id of store.listPreKeyIds()) {
    const pk = await store.loadPreKey(id);
    if (pk) prekeys.push(xml("preKeyPublic", { preKeyId: String(id) }, bufToB64(pk.keyPair.pubKey)));
  }

  return xml(
    "bundle",
    { xmlns: NS },
    xml(
      "signedPreKeyPublic",
      { signedPreKeyId: String(SIGNED_PREKEY_ID) },
      bufToB64(spk.keyPair.pubKey),
    ),
    xml("signedPreKeySignature", {}, bufToB64(sig)),
    xml("identityKey", {}, bufToB64(identity.pubKey)),
    xml("prekeys", {}, ...prekeys),
  );
}

/**
 * Parsea un bundle remoto y elige una prekey al azar.
 * Si el bundle no trae prekeys, preKey queda undefined (no se puede iniciar sesión).
 * `excludePreKeyIds` permite reintentar con otra prekey tras un fallo.
 */
export function parseBundle(
  el: XmlElement,
  deviceId: number,
  excludePreKeyIds: number[] = [],
): PreKeyBundle {
  const identityText = el.getChildText("identityKey");
  const spkEl = el.getChild("signedPreKeyPublic");
  const sigText = el.getChildText("signedPreKeySignature");
  if (!identityText || !spkEl || !sigText) {
    throw new Error("Bundle OMEMO incompleto");
  }
  const prekeyEls = el
    .getChild("prekeys")
    ?.getChildren("preKeyPublic")
    .map((p) => ({
      keyId: Number(p.attrs.preKeyId),
      publicKey: b64ToBuf(p.getText()),
    })) ?? [];
  const candidates = excludePreKeyIds.length
    ? prekeyEls.filter((p: { keyId: number }) => !excludePreKeyIds.includes(p.keyId))
    : prekeyEls;
  const chosen = candidates.length
    ? candidates[Math.floor(Math.random() * candidates.length)]
    : undefined;

  return {
    identityKey: b64ToBuf(identityText),
    signedPreKey: {
      keyId: Number(spkEl.attrs.signedPreKeyId),
      publicKey: b64ToBuf(spkEl.getText()),
      signature: b64ToBuf(sigText),
    },
    preKey: chosen,
    registrationId: deviceId,
  };
}
