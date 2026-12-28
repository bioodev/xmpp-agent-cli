/** JID sin recurso: "a@b/res" → "a@b". */
export function bareJid(jid: string): string {
  const slash = jid.indexOf("/");
  return slash === -1 ? jid : jid.slice(0, slash);
}

/**
 * Clave canónica para comparar JIDs: sin recurso y en minúsculas.
 * RFC 7622 trata la parte local y el dominio sin distinguir mayúsculas; el
 * recurso sí las distingue, así que se descarta antes de comparar.
 */
export function normalizeJid(jid: string): string {
  return bareJid(jid).toLowerCase();
}

/** ¿Los dos JIDs se refieren a la misma cuenta? */
export function sameJid(a: string, b: string): boolean {
  return normalizeJid(a) === normalizeJid(b);
}
