/**
 * Cifrado del payload OMEMO legacy: AES-128-GCM, IV de 12 bytes, tag de 16 bytes.
 * Lo que se cifra por dispositivo es key(16) || tag(16) = 32 bytes (keyAndTag).
 * Sigue buildLegacyEncryptedElement/encryptMessage/decryptMessage de @converse/headless.
 */

const TAG_BYTES = 16;
const KEY_BYTES = 16;
const IV_BYTES = 12;

const toB64 = (u: Uint8Array): string => Buffer.from(u).toString("base64");
// Copia a un ArrayBuffer propio: WebCrypto exige BufferSource sobre ArrayBuffer (no
// SharedArrayBuffer). El build --aot comprueba tipos y lo rechazaba.
const fromB64 = (s: string): Uint8Array<ArrayBuffer> => {
  const b = Buffer.from(s, "base64");
  const out = new Uint8Array(b.length);
  out.set(b);
  return out;
};

export async function encryptPayload(
  plaintext: string,
): Promise<{ keyAndTag: ArrayBuffer; iv: string; payload: string }> {
  const iv = crypto.getRandomValues(new Uint8Array(IV_BYTES));
  const key = await crypto.subtle.generateKey({ name: "AES-GCM", length: 128 }, true, [
    "encrypt",
    "decrypt",
  ]);
  const encrypted = new Uint8Array(
    await crypto.subtle.encrypt(
      { name: "AES-GCM", iv, tagLength: TAG_BYTES * 8 },
      key,
      new TextEncoder().encode(plaintext),
    ),
  );
  // Web Crypto devuelve ciphertext || tag
  const ciphertext = encrypted.slice(0, encrypted.length - TAG_BYTES);
  const tag = encrypted.slice(encrypted.length - TAG_BYTES);
  const rawKey = new Uint8Array(await crypto.subtle.exportKey("raw", key));

  const keyAndTag = new Uint8Array(KEY_BYTES + TAG_BYTES);
  keyAndTag.set(rawKey, 0);
  keyAndTag.set(tag, KEY_BYTES);
  return {
    keyAndTag: keyAndTag.buffer,
    iv: toB64(iv),
    payload: toB64(ciphertext),
  };
}

export async function decryptPayload(
  keyAndTag: ArrayBuffer,
  iv: string,
  payload: string,
): Promise<string> {
  const bytes = new Uint8Array(keyAndTag);
  if (bytes.length !== KEY_BYTES + TAG_BYTES) {
    throw new Error("key_and_tag con longitud inválida");
  }
  const rawKey = bytes.slice(0, KEY_BYTES);
  const tag = bytes.slice(KEY_BYTES);
  const ciphertext = fromB64(payload);
  const joined = new Uint8Array(ciphertext.length + TAG_BYTES);
  joined.set(ciphertext, 0);
  joined.set(tag, ciphertext.length);

  const key = await crypto.subtle.importKey("raw", rawKey, { name: "AES-GCM" }, false, [
    "decrypt",
  ]);
  const plain = await crypto.subtle.decrypt(
    { name: "AES-GCM", iv: fromB64(iv), tagLength: TAG_BYTES * 8 },
    key,
    joined,
  );
  return new TextDecoder().decode(plain);
}
