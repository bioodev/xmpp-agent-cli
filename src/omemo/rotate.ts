import { KeyHelper } from "libomemo.js";
import type { FileOmemoStore } from "./store";

const NEXT_PREKEY_KEY = "nextPreKeyId";

/**
 * Genera una prekey con el siguiente id del contador persistente (nunca se reutiliza un id).
 * Devuelve el id generado.
 */
export async function addPreKey(store: FileOmemoStore): Promise<number> {
  const id = store.get<number>(NEXT_PREKEY_KEY, 1)!;
  store.put(NEXT_PREKEY_KEY, id + 1);
  const pk = await KeyHelper.generatePreKey(id);
  store.storePreKey(id, pk.keyPair);
  return id;
}

/**
 * Tras usar una prekey (mensaje prekey recibido): la borra y genera una nueva
 * con id nuevo. El llamador debe republicar el bundle. Devuelve el id nuevo.
 */
export async function rotatePreKey(store: FileOmemoStore, usedId: number): Promise<number> {
  store.removePreKey(usedId);
  return addPreKey(store);
}
