import { xml } from "@xmpp/client";
import { OMEMOAddress, SessionBuilder, SessionCipher, type PreKeyBundle } from "libomemo.js";
import type { FileOmemoStore } from "./store";
import { NS } from "./ns";
import { encryptPayload, decryptPayload } from "./crypto";
import { b64ToBuf } from "./b64";
import type { XmlElement } from "./bundle";


export type Recipient = { jid: string; id: number; bundle?: PreKeyBundle };
export type Skipped = { jid: string; id: number; reason: string };
export type Received =
  | { text: string; usedPreKeyId?: number }
  | { undecryptable: string };

/** Intentos máximos para establecer sesión con un dispositivo (prekey inválida o bundle obsoleto). */
export const MAX_PREKEY_ATTEMPTS = 3;

export type BuildEncryptedOpts = {
  /**
   * Refresca el bundle de un dispositivo y elige otra prekey, excluyendo las que
   * ya fallaron. Sin este callback no se reintenta: el dispositivo se omite.
   */
  refreshBundle?: (
    jid: string,
    id: number,
    excludePreKeyIds: number[],
  ) => Promise<PreKeyBundle | undefined>;
  /** Intentos totales por dispositivo (por defecto MAX_PREKEY_ATTEMPTS). */
  maxPreKeyAttempts?: number;
};

/**
 * Establece la sesión de un dispositivo. Ante un fallo de `processPreKey`
 * (prekey inválida, bundle obsoleto…), refresca el bundle y prueba otra prekey.
 * Un dispositivo que agota los intentos se omite; no aborta el envío a los demás.
 */
async function establishSession(
  store: FileOmemoStore,
  address: string,
  device: Recipient,
  opts: BuildEncryptedOpts,
): Promise<{ ok: true } | { ok: false; reason: string }> {
  let bundle = device.bundle;
  const exclude: number[] = [];
  const max = Math.max(1, opts.maxPreKeyAttempts ?? MAX_PREKEY_ATTEMPTS);

  for (let attempt = 0; attempt < max; attempt++) {
    if (!bundle?.preKey) {
      return { ok: false, reason: "sin sesión y sin prekey de bundle" };
    }
    try {
      await new SessionBuilder(store, address, NS).processPreKey(bundle);
      return { ok: true };
    } catch (e) {
      exclude.push(bundle.preKey.keyId);
      const detail = (e as Error).message || "error al procesar la prekey";
      if (!opts.refreshBundle || attempt === max - 1) {
        return { ok: false, reason: `no se pudo establecer la sesión (${detail})` };
      }
      bundle = await opts.refreshBundle(device.jid, device.id, exclude).catch(() => undefined);
    }
  }
  return { ok: false, reason: "no se pudo establecer la sesión" };
}

/**
 * Construye el <encrypted> legacy para los dispositivos dados.
 * - Dispositivo con identidad cambiada (TOFU) → se omite y va a `skipped`.
 * - Sin sesión y sin bundle con prekey → se omite.
 * - Fallo al cifrar para un dispositivo → se omite y sigue con los demás.
 * - keyCount = nº de <key> producidos. El llamador DEBE comprobar keyCount > 0
 *   antes de enviar (nunca se envía en claro ni sin claves).
 */
export async function buildEncrypted(
  store: FileOmemoStore,
  plaintext: string,
  devices: Recipient[],
  opts: BuildEncryptedOpts = {},
): Promise<{ encrypted: XmlElement; skipped: Skipped[]; keyCount: number }> {
  const ourId = store.getDeviceId();
  if (ourId === undefined) throw new Error("Identidad OMEMO no inicializada");

  const { keyAndTag, iv, payload } = await encryptPayload(plaintext);
  const keyEls: XmlElement[] = [];
  const skipped: Skipped[] = [];

  for (const d of devices) {
    // Aísla cada dispositivo: uno con problemas no puede abortar el envío completo.
    try {
      const address = new OMEMOAddress(d.jid, d.id).toString();

      if (d.bundle) {
        if (!store.isTrustedIdentity(address, d.bundle.identityKey)) {
          skipped.push({
            jid: d.jid,
            id: d.id,
            reason: "la identidad del dispositivo cambió (TOFU): no se cifra para él",
          });
          continue;
        }
        // La identidad la guarda `processPreKey` tras verificar la firma. No se
        // guarda aquí: un bundle con firma inválida no debe envenenar el TOFU.
      }

      if (!(await store.loadSession(address))) {
        const established = await establishSession(store, address, d, opts);
        if (!established.ok) {
          skipped.push({ jid: d.jid, id: d.id, reason: established.reason });
          continue;
        }
      }

      const res = await new SessionCipher(store, address, NS).encrypt(keyAndTag);
      const attrs: Record<string, string> = { rid: String(d.id) };
      if (res.type === 3) attrs.prekey = "true";
      keyEls.push(xml("key", attrs, btoa(res.body)));
    } catch (e) {
      skipped.push({
        jid: d.jid,
        id: d.id,
        reason: `no se pudo cifrar para el dispositivo: ${(e as Error).message}`,
      });
    }
  }

  const encrypted = xml(
    "encrypted",
    { xmlns: NS },
    xml("header", { sid: String(ourId) }, ...keyEls, xml("iv", {}, iv)),
    xml("payload", {}, payload),
  );
  return { encrypted, skipped, keyCount: keyEls.length };
}

/**
 * Lee el pre_key_id del PreKeyWhisperMessage legacy (libsignal): byte de versión
 * (0x33) seguido del protobuf, cuyo campo 1 (varint, tag 0x08) es pre_key_id.
 */
export function preKeyIdFromKeyExchange(keyBytes: ArrayBuffer): number | undefined {
  const b = new Uint8Array(keyBytes);
  const start = b[0] === 0x33 ? 1 : 0;
  if (b[start] !== 0x08) return undefined;
  let value = 0;
  let shift = 0;
  for (let i = start + 1; i < b.length; i++) {
    value += (b[i]! & 0x7f) * 2 ** shift;
    if ((b[i]! & 0x80) === 0) return value;
    shift += 7;
  }
  return undefined;
}

/**
 * Descifra un <encrypted> dirigido a nosotros. Nunca lanza: un mensaje no
 * descifrable se devuelve como { undecryptable } con el motivo.
 */
export async function decryptEncrypted(
  store: FileOmemoStore,
  fromJid: string,
  el: XmlElement,
): Promise<Received> {
  const header = el.getChild("header");
  if (!header) return { undecryptable: "sin <header>" };
  const ourId = store.getDeviceId();
  const keyEl = header.getChildren("key").find((k) => k.attrs.rid === String(ourId));
  if (!keyEl) return { undecryptable: "sin clave para este dispositivo" };

  const iv = header.getChildText("iv");
  const payload = el.getChildText("payload");
  if (!iv || !payload) return { undecryptable: "mensaje sin payload" };

  const sid = Number(header.attrs.sid);
  if (!Number.isInteger(sid) || sid <= 0) {
    return { undecryptable: "header sin sid válido" };
  }

  const isPreKey = keyEl.attrs.prekey === "true" || keyEl.attrs.prekey === "1";

  try {
    // Todo lo que puede lanzar (base64 inválido, dirección mal formada) va dentro
    // del try: un mensaje roto no debe tumbar la lectura de los demás.
    const keyBytes = b64ToBuf(keyEl.getText());
    const address = new OMEMOAddress(fromJid, sid).toString();
    const cipher = new SessionCipher(store, address, NS);
    const res = isPreKey
      ? await cipher.decryptPreKeyWhisperMessage(keyBytes, "binary")
      : await cipher.decryptWhisperMessage(keyBytes, "binary");
    const text = await decryptPayload(res.plaintext, iv, payload);
    return {
      text,
      usedPreKeyId: isPreKey ? preKeyIdFromKeyExchange(keyBytes) : undefined,
    };
  } catch (e) {
    return { undecryptable: (e as Error).message || "error de descifrado" };
  }
}
