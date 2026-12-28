import { join } from "node:path";
import { OMEMOAddress } from "libomemo.js";
import { isAllowed, type Config } from "../config";
import { normalizeJid, sameJid } from "../jid";
import { stateDir, JsonFile, acquireLock, LockError } from "../state";
import { FileOmemoStore, emptyStoreData } from "../omemo/store";
import { ensureIdentity, parseBundle } from "../omemo/bundle";
import { fetchBundle, fetchDeviceList, publishDeviceList, retractBundle } from "../omemo/pep";
import { connect as realConnect, type Session } from "../xmpp";
import { fingerprint } from "./whoami";

/**
 * Estado TOFU de un dispositivo frente a lo guardado localmente:
 * nueva (nunca vista) · conocida (misma identidad) · cambiada (no se cifra para él) · sin bundle.
 */
export type Trust = "nueva" | "conocida" | "cambiada" | "sin bundle";
export type DeviceInfo = { id: number; fingerprint?: string; trust: Trust };

export type DevDeps = {
  cfg: Config;
  base?: string;
  getPassword: () => string;
  connect?: (cfg: Config, password: string) => Promise<Session>;
};

export type DevicesResult = { code: 0 | 1 | 2 | 4; devices: DeviceInfo[]; error?: string };
export type PruneResult = {
  code: 0 | 1 | 2 | 4;
  /** Dispositivos que se quitan (o se quitarían) de la devicelist propia. */
  wouldRemove: number[];
  applied: boolean;
  error?: string;
};

/** Lock + almacén + sesión, con cierre garantizado. */
async function withAccount<T>(
  deps: DevDeps,
  fn: (ctx: { store: FileOmemoStore; session: Session; ourId: number }) => Promise<T>,
): Promise<T | { code: 1 | 4; error: string }> {
  let dir: string;
  let release: () => void;
  try {
    dir = stateDir(deps.cfg.jid, deps.base);
    release = acquireLock(dir);
  } catch (e) {
    return { code: e instanceof LockError ? 4 : 1, error: (e as Error).message };
  }
  try {
    const store = new FileOmemoStore(new JsonFile(join(dir, "omemo.json"), emptyStoreData()));
    const ourId = await ensureIdentity(store);
    const session = await (deps.connect ?? realConnect)(deps.cfg, deps.getPassword());
    try {
      return await fn({ store, session, ourId });
    } finally {
      await session.close();
    }
  } catch (e) {
    return { code: 1, error: (e as Error).message };
  } finally {
    release();
  }
}

/** Lista dispositivos OMEMO de un JID con su huella y el estado TOFU. No modifica el estado. */
export async function runDevices(deps: DevDeps, jid: string): Promise<DevicesResult> {
  const { cfg } = deps;
  if (!sameJid(jid, cfg.jid) && !isAllowed(cfg, jid)) {
    return { code: 2, devices: [], error: `${jid} no está en la lista permitida (allow).` };
  }
  const target = normalizeJid(jid);
  const r = await withAccount(deps, async ({ store, session }) => {
    const devices: DeviceInfo[] = [];
    for (const id of await fetchDeviceList(session, target)) {
      const el = await fetchBundle(session, target, id);
      if (!el) {
        devices.push({ id, trust: "sin bundle" });
        continue;
      }
      const identityKey = parseBundle(el, id).identityKey;
      const known = store.loadIdentityKey(new OMEMOAddress(target, id).toString());
      const trust: Trust =
        known === undefined
          ? "nueva"
          : Buffer.compare(Buffer.from(known), Buffer.from(identityKey)) === 0
            ? "conocida"
            : "cambiada";
      devices.push({ id, fingerprint: fingerprint(identityKey), trust });
    }
    return { code: 0 as const, devices };
  });
  if ("code" in r && "error" in r) return { code: r.code, devices: [], error: r.error };
  return r as DevicesResult;
}

/**
 * Deja en la devicelist propia solo el dispositivo actual. Sin `yes` no cambia nada:
 * solo informa de lo que quitaría. El borrado lo decide la persona usuaria.
 */
export async function runPruneDevices(deps: DevDeps, yes: boolean): Promise<PruneResult> {
  const r = await withAccount(deps, async ({ session, ourId }) => {
    const current = await fetchDeviceList(session, normalizeJid(deps.cfg.jid));
    const wouldRemove = current.filter((id) => id !== ourId);
    if (yes) {
      await publishDeviceList(session, [ourId]);
      // Limpia también los bundles de los dispositivos retirados; si el servidor
      // no soporta retract, no es fatal.
      for (const id of wouldRemove) await retractBundle(session, id).catch(() => {});
    }
    return { code: 0 as const, wouldRemove, applied: yes };
  });
  if ("code" in r && "error" in r) return { code: r.code, wouldRemove: [], applied: false, error: r.error };
  return r as PruneResult;
}
