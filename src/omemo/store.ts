import { type KeyId, type KeyPair, type OMEMOStore } from "libomemo.js";
import type { JsonFile } from "../state";

type B64 = string;
type StoredKeyPair = { pubKey: B64; privKey: B64 };

export type StoreData = {
  /** Valores libres (SessionBuilder/SessionCipher pueden guardar aquí). */
  kv: Record<string, unknown>;
  deviceId?: number;
  registrationId?: number;
  identityKeyPair?: StoredKeyPair;
  preKeys: Record<string, StoredKeyPair>;
  signedPreKeys: Record<string, StoredKeyPair>;
  /** signedPreKeyId → firma de la signed prekey (base64), necesaria para el bundle */
  signedPreKeySignatures: Record<string, B64>;
  /** address "jid.deviceId" → identidad pública (Curve 0x05), base64 */
  identities: Record<string, B64>;
  /** address → registro de sesión serializado */
  sessions: Record<string, string>;
};

export function emptyStoreData(): StoreData {
  return {
    kv: {},
    preKeys: {},
    signedPreKeys: {},
    signedPreKeySignatures: {},
    identities: {},
    sessions: {},
  };
}

const toB64 = (buf: ArrayBuffer): B64 => Buffer.from(new Uint8Array(buf)).toString("base64");
const fromB64 = (s: B64): ArrayBuffer => {
  const b = Buffer.from(s, "base64");
  return b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength) as ArrayBuffer;
};
const packKp = (kp: KeyPair): StoredKeyPair => ({
  pubKey: toB64(kp.pubKey),
  privKey: toB64(kp.privKey),
});
const unpackKp = (s: StoredKeyPair): KeyPair => ({
  pubKey: fromB64(s.pubKey),
  privKey: fromB64(s.privKey),
});

/**
 * Almacén OMEMO persistente sobre JsonFile. Implementa OMEMOStore de libomemo.js.
 * Confianza TOFU: la primera identidad vista por dirección se guarda; si cambia,
 * isTrustedIdentity devuelve false y la identidad guardada NO se sobrescribe.
 */
export class FileOmemoStore implements OMEMOStore {
  private data: StoreData;

  constructor(private readonly file: JsonFile<StoreData>) {
    this.data = this.file.read();
  }

  // --- estado propio ---
  get store(): Record<string, unknown> {
    return this.data.kv;
  }

  private batchDepth = 0;
  private dirty = false;

  private save(): void {
    if (this.batchDepth > 0) {
      this.dirty = true;
      return;
    }
    this.file.write(this.data);
  }

  /** Agrupa las escrituras de `fn` en una sola al terminar (p. ej. generar 100 prekeys). */
  async batch<T>(fn: () => Promise<T>): Promise<T> {
    this.batchDepth++;
    try {
      return await fn();
    } finally {
      this.batchDepth--;
      if (this.batchDepth === 0 && this.dirty) {
        this.dirty = false;
        this.file.write(this.data);
      }
    }
  }

  getDeviceId(): number | undefined {
    return this.data.deviceId;
  }

  setDeviceId(id: number): void {
    this.data.deviceId = id;
    this.save();
  }

  setRegistrationId(id: number): void {
    this.data.registrationId = id;
    this.save();
  }

  getIdentityKeyPair(): KeyPair | undefined {
    return this.data.identityKeyPair ? unpackKp(this.data.identityKeyPair) : undefined;
  }

  setIdentityKeyPair(kp: KeyPair): void {
    this.data.identityKeyPair = packKp(kp);
    this.save();
  }

  getLocalRegistrationId(): number | undefined {
    return this.data.registrationId;
  }

  // --- kv ---
  put(key: string, value: unknown): void {
    this.data.kv[key] = value;
    this.save();
  }

  get<T = unknown>(key: string, defaultValue?: T): T | undefined {
    return key in this.data.kv ? (this.data.kv[key] as T) : defaultValue;
  }

  remove(key: string): void {
    delete this.data.kv[key];
    this.save();
  }

  // --- identidades (TOFU) ---
  isTrustedIdentity(address: string, identityKey: ArrayBuffer): boolean {
    const known = this.data.identities[address];
    if (known === undefined) return true; // TOFU: primer uso
    return Buffer.compare(Buffer.from(fromB64(known)), Buffer.from(identityKey)) === 0;
  }

  loadIdentityKey(address: string): ArrayBuffer | undefined {
    const known = this.data.identities[address];
    return known === undefined ? undefined : fromB64(known);
  }

  /**
   * Reemplaza la identidad guardada. Solo debe usarse tras verificar la huella
   * fuera de banda (comando `trust`); `saveIdentity` nunca reemplaza.
   */
  replaceIdentity(address: string, identityKey: ArrayBuffer): void {
    this.data.identities[address] = toB64(identityKey);
    this.save();
  }

  /**
   * Guarda la identidad si no existía. Si existía una distinta, NO la reemplaza
   * y devuelve true (cambio detectado); si era igual o no existía, devuelve false.
   */
  saveIdentity(address: string, identityKey: ArrayBuffer): boolean {
    const known = this.data.identities[address];
    if (known === undefined) {
      this.data.identities[address] = toB64(identityKey);
      this.save();
      return false;
    }
    return !this.isTrustedIdentity(address, identityKey);
  }

  // --- prekeys ---
  async loadPreKey(keyId: KeyId): Promise<{ keyPair: KeyPair } | undefined> {
    const kp = this.data.preKeys[String(keyId)];
    return kp ? { keyPair: unpackKp(kp) } : undefined;
  }

  storePreKey(keyId: KeyId, keyPair: KeyPair): void {
    this.data.preKeys[String(keyId)] = packKp(keyPair);
    this.save();
  }

  removePreKey(keyId: KeyId): void {
    delete this.data.preKeys[String(keyId)];
    this.save();
  }

  listPreKeyIds(): number[] {
    return Object.keys(this.data.preKeys)
      .map(Number)
      .sort((a, b) => a - b);
  }

  // --- signed prekeys ---
  loadSignedPreKey(keyId: number): { keyPair: KeyPair } | undefined {
    const kp = this.data.signedPreKeys[String(keyId)];
    return kp ? { keyPair: unpackKp(kp) } : undefined;
  }

  storeSignedPreKey(keyId: KeyId, keyPair: KeyPair): void {
    this.data.signedPreKeys[String(keyId)] = packKp(keyPair);
    this.save();
  }

  removeSignedPreKey(keyId: KeyId): void {
    delete this.data.signedPreKeys[String(keyId)];
    delete this.data.signedPreKeySignatures[String(keyId)];
    this.save();
  }

  setSignedPreKeySignature(keyId: number, signature: ArrayBuffer): void {
    this.data.signedPreKeySignatures[String(keyId)] = toB64(signature);
    this.save();
  }

  getSignedPreKeySignature(keyId: number): ArrayBuffer | undefined {
    const s = this.data.signedPreKeySignatures[String(keyId)];
    return s === undefined ? undefined : fromB64(s);
  }

  // --- sesiones ---
  loadSession(address: string): string | undefined {
    return this.data.sessions[address];
  }

  storeSession(address: string, record: string): void {
    this.data.sessions[address] = record;
    this.save();
  }

  removeSession(address: string): void {
    delete this.data.sessions[address];
    this.save();
  }

  removeAllSessions(jid: string): void {
    for (const address of Object.keys(this.data.sessions)) {
      if (address.startsWith(`${jid}.`)) delete this.data.sessions[address];
    }
    this.save();
  }
}

