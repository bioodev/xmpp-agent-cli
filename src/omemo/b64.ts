/** Conversión base64 ↔ ArrayBuffer para las claves OMEMO. */
export const bufToB64 = (buf: ArrayBuffer | Uint8Array): string =>
  Buffer.from(buf instanceof Uint8Array ? buf : new Uint8Array(buf)).toString("base64");

export const b64ToBuf = (s: string): ArrayBuffer => {
  const b = Buffer.from(s.trim(), "base64");
  return b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength) as ArrayBuffer;
};
