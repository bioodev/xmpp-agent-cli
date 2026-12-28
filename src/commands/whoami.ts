import { join } from "node:path";
import type { Config } from "../config";
import { stateDir, JsonFile, acquireLock } from "../state";
import { FileOmemoStore, emptyStoreData } from "../omemo/store";
import { ensureIdentity } from "../omemo/bundle";

export type WhoamiResult = { jid: string; deviceId: number; fingerprint: string };

/** Huella legible de una clave pública Curve (0x05 + 32 bytes): hex en grupos de 8. */
export function fingerprint(pub: ArrayBuffer): string {
  const hex = Array.from(new Uint8Array(pub).slice(1), (b) => b.toString(16).padStart(2, "0")).join("");
  return hex.match(/.{1,8}/g)!.join(" ");
}

/** Muestra identidad local (crea la identidad si no existe). No se conecta al servidor. */
export async function runWhoami(cfg: Config, base?: string): Promise<WhoamiResult> {
  const dir = stateDir(cfg.jid, base);
  const release = acquireLock(dir);
  try {
    const store = new FileOmemoStore(new JsonFile(join(dir, "omemo.json"), emptyStoreData()));
    const deviceId = await ensureIdentity(store);
    const identity = store.getIdentityKeyPair()!;
    return { jid: cfg.jid, deviceId, fingerprint: fingerprint(identity.pubKey) };
  } finally {
    release();
  }
}
