import { join } from "node:path";
import { OMEMOAddress } from "libomemo.js";
import { isAllowed, type Config } from "../config";
import { normalizeJid, sameJid } from "../jid";
import { stateDir, JsonFile, acquireLock, LockError } from "../state";
import { FileOmemoStore, emptyStoreData } from "../omemo/store";
import { ensureIdentity, parseBundle } from "../omemo/bundle";
import { fetchBundle } from "../omemo/pep";
import { connect as realConnect, type Session } from "../xmpp";
import { fingerprint } from "./whoami";

/**
 * Códigos: 0 ok · 1 error · 2 JID no permitido · 4 otra ejecución activa ·
 * 5 la huella no coincide (no se modifica nada).
 */
export type TrustResult = {
  code: 0 | 1 | 2 | 4 | 5;
  jid: string;
  id: number;
  fingerprint?: string;
  trust?: string;
  changed?: boolean;
  error?: string;
};

export type TrustDeps = {
  cfg: Config;
  base?: string;
  getPassword: () => string;
  connect?: (cfg: Config, password: string) => Promise<Session>;
};

/** Normaliza una huella para comparar: sin espacios ni dos puntos, en minúsculas. */
function normalizeFingerprint(value: string): string {
  return value.replace(/[\s:]/g, "").toLowerCase();
}

/**
 * Muestra o acepta la identidad de un dispositivo OMEMO.
 * - Sin `expectedFingerprint`: solo informa (no modifica el estado).
 * - Con la huella correcta: reemplaza la identidad guardada.
 * - Con una huella distinta: error y no modifica nada.
 */
export async function runTrust(
  deps: TrustDeps,
  jidInput: string,
  deviceId: number,
  expectedFingerprint?: string,
): Promise<TrustResult> {
  const jid = normalizeJid(jidInput);
  if (!sameJid(jid, deps.cfg.jid) && !isAllowed(deps.cfg, jid)) {
    return { code: 2, jid, id: deviceId, error: `${jid} no está en la lista permitida (allow).` };
  }
  if (!Number.isInteger(deviceId) || deviceId <= 0) {
    return { code: 1, jid, id: deviceId, error: "El id de dispositivo debe ser un entero positivo." };
  }

  let dir: string;
  let release: () => void;
  try {
    dir = stateDir(deps.cfg.jid, deps.base);
    release = acquireLock(dir);
  } catch (e) {
    return { code: e instanceof LockError ? 4 : 1, jid, id: deviceId, error: (e as Error).message };
  }

  try {
    const store = new FileOmemoStore(new JsonFile(join(dir, "omemo.json"), emptyStoreData()));
    await ensureIdentity(store);
    const session = await (deps.connect ?? realConnect)(deps.cfg, deps.getPassword());
    try {
      const el = await fetchBundle(session, jid, deviceId);
      if (!el) {
        return { code: 1, jid, id: deviceId, error: `No hay bundle publicado para ${jid}#${deviceId}.` };
      }

      const identityKey = parseBundle(el, deviceId).identityKey;
      const actual = fingerprint(identityKey);
      const address = new OMEMOAddress(jid, deviceId).toString();
      const known = store.loadIdentityKey(address);
      const trust =
        known === undefined
          ? "nueva"
          : fingerprint(known) === actual
            ? "conocida"
            : "cambiada";

      if (expectedFingerprint === undefined) {
        return { code: 0, jid, id: deviceId, fingerprint: actual, trust };
      }
      if (normalizeFingerprint(expectedFingerprint) !== normalizeFingerprint(actual)) {
        return {
          code: 5,
          jid,
          id: deviceId,
          fingerprint: actual,
          trust,
          error: "La huella no coincide con la publicada; no se modificó el estado.",
        };
      }

      store.replaceIdentity(address, identityKey);
      return { code: 0, jid, id: deviceId, fingerprint: actual, trust: "conocida", changed: true };
    } finally {
      await session.close();
    }
  } catch (e) {
    return { code: 1, jid, id: deviceId, error: (e as Error).message };
  } finally {
    release();
  }
}
