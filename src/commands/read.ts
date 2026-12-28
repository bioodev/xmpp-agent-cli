import { join } from "node:path";
import { isAllowed, type Config } from "../config";
import { normalizeJid, sameJid } from "../jid";
import { stateDir, JsonFile, acquireLock, LockError } from "../state";
import { FileOmemoStore, emptyStoreData } from "../omemo/store";
import { ensureIdentity, bundleToXml } from "../omemo/bundle";
import { decryptEncrypted } from "../omemo/message";
import { rotatePreKey } from "../omemo/rotate";
import { ensureOwnDevicePublished, publishBundle } from "../omemo/pep";
import { NS } from "../omemo/ns";
import { appendHistory } from "../history";
import { connect as realConnect, newId, xml, type Session, type XmlElement } from "../xmpp";

/** Mensajes por consulta MAM (página). */
export const MAX_PAGE = 50;
/** Espera tras la presencia para que el servidor entregue los mensajes offline. */
export const SETTLE_MS = 1500;

export type ReadLine =
  | { from: string; time: string; text: string }
  | { from: string; time: string; undecryptable: string };

/** Códigos: 0 ok · 1 error · 2 JID no permitido · 4 otra ejecución activa. */
export type ReadResult = {
  code: 0 | 1 | 2 | 4;
  lines: ReadLine[];
  ignored: number;
  error?: string;
};

export type ReadOpts = { from?: string };

export type ReadDeps = {
  cfg: Config;
  base?: string;
  getPassword: () => string;
  connect?: (cfg: Config, password: string) => Promise<Session>;
  /** Espera tras la presencia inicial (0 en tests). */
  settleMs?: number;
  /** Si es false, no se escribe history.jsonl (--no-history). */
  recordHistory?: boolean;
};

const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

/**
 * Hash FNV-1a de 32 bits: barato y estable para deduplicar la copia offline y
 * la de MAM cuando el mensaje no trae id ni origin-id.
 */
function stableHash(input: string): string {
  let h = 0x811c9dc5;
  for (let i = 0; i < input.length; i++) {
    h ^= input.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return (h >>> 0).toString(16);
}

/**
 * Clave de deduplicación, de más fiable a menos:
 * origin-id (XEP-0359) → stanza-id → id de la stanza → id de archivo MAM →
 * hash del remitente y del payload cifrado (estable entre la copia offline y MAM).
 */
function dedupeKey(inner: XmlElement, result: XmlElement | undefined): string {
  const originId = inner.getChild("origin-id")?.attrs.id;
  if (originId) return `origin:${originId}`;
  const stanzaId = inner.getChild("stanza-id")?.attrs.id;
  if (stanzaId) return `stanza:${stanzaId}`;
  if (inner.attrs.id) return `id:${inner.attrs.id}`;
  const from = String(inner.attrs.from ?? "");
  const payload =
    inner.getChild("encrypted")?.getChildText("payload") ?? inner.getChildText("body") ?? "";
  if (payload !== "") return `hash:${stableHash(`${from}\n${payload}`)}`;
  // Sin contenido con el que comparar (chat states): el id de archivo es lo único estable.
  if (result?.attrs.id) return `archive:${result.attrs.id}`;
  return `stanza:${stableHash(`${from}\n${String(inner.attrs.to ?? "")}`)}`;
}

/** Consulta MAM (XEP-0313) de la última página, o desde el cursor si lo hay. */
function mamQuery(queryId: string, after?: string, withJid?: string): XmlElement {
  const rsm = after
    ? [xml("max", {}, String(MAX_PAGE)), xml("after", {}, after)]
    : [xml("max", {}, String(MAX_PAGE)), xml("before", {})];
  const fields = [
    xml("field", { var: "FORM_TYPE", type: "hidden" }, xml("value", {}, "urn:xmpp:mam:2")),
  ];
  if (withJid) {
    fields.push(xml("field", { var: "with" }, xml("value", {}, withJid)));
  }
  return xml(
    "iq",
    { type: "set", id: newId() },
    xml(
      "query",
      { xmlns: "urn:xmpp:mam:2", queryid: queryId },
      xml("x", { xmlns: "jabber:x:data", type: "submit" }, ...fields),
      xml("set", { xmlns: "http://jabber.org/protocol/rsm" }, ...rsm),
    ),
  );
}

/**
 * Lee mensajes offline y MAM, los descifra y devuelve las líneas a mostrar.
 * Solo muestra textos de JIDs permitidos; el resto cuenta como ignorado.
 */
export async function runRead(deps: ReadDeps, opts: ReadOpts = {}): Promise<ReadResult> {
  const { cfg } = deps;
  if (opts.from && !isAllowed(cfg, opts.from)) {
    return {
      code: 2,
      lines: [],
      ignored: 0,
      error: `${opts.from} no está en la lista permitida (allow).`,
    };
  }

  let dir: string;
  let release: () => void;
  try {
    dir = stateDir(cfg.jid, deps.base);
    release = acquireLock(dir);
  } catch (e) {
    return {
      code: e instanceof LockError ? 4 : 1,
      lines: [],
      ignored: 0,
      error: (e as Error).message,
    };
  }

  const lines: ReadLine[] = [];
  let ignored = 0;
  try {
    const store = new FileOmemoStore(new JsonFile(join(dir, "omemo.json"), emptyStoreData()));
    const ourId = await ensureIdentity(store);
    const cursorFile = new JsonFile<{ lastId?: string }>(join(dir, "cursor.json"), {});

    const session = await (deps.connect ?? realConnect)(cfg, deps.getPassword());
    try {
      // Suscribirse antes de la presencia: el servidor entrega lo offline al recibirla.
      const incoming: XmlElement[] = [];
      session.onStanza((el) => incoming.push(el));
      await session.send(xml("presence"));
      await sleep(deps.settleMs ?? SETTLE_MS);

      // Un agente que solo lee debe publicarse; si falla, la lectura sigue.
      await ensureOwnDevicePublished(session, store, normalizeJid(cfg.jid)).catch((e) => {
        console.error(`aviso: no se pudo publicar el dispositivo propio: ${(e as Error).message}`);
      });

      const queryId = newId();
      const cursor = cursorFile.read().lastId;
      await session.iq(mamQuery(queryId, cursor, opts.from ? normalizeJid(opts.from) : undefined));

      // Procesa en orden de llegada: primero offline, luego MAM. Deduplica por
      // origin-id/stanza-id/id y, como último recurso, por remitente + payload.
      const seen = new Set<string>();
      const rotated: number[] = [];
      let lastArchiveId: string | undefined;

      for (const el of incoming) {
        if (el.name !== "message") continue;
        let inner: XmlElement | undefined;
        let time: string;
        const result = el.getChild("result");
        if (result) {
          if (result.attrs.xmlns !== "urn:xmpp:mam:2" || result.attrs.queryid !== queryId) continue;
          const forwarded = result.getChild("forwarded");
          inner = forwarded?.getChild("message");
          if (!inner) continue;
          time = forwarded?.getChild("delay")?.attrs.stamp ?? new Date().toISOString();
          if (result.attrs.id) lastArchiveId = result.attrs.id;
        } else {
          inner = el;
          time = el.getChild("delay")?.attrs.stamp ?? new Date().toISOString();
        }

        const key = dedupeKey(inner, result);
        if (seen.has(key)) continue;
        seen.add(key);

        const from = normalizeJid(String(inner.attrs.from ?? ""));
        const to = normalizeJid(String(inner.attrs.to ?? ""));
        // Nuestras propias copias (MAM) cuentan como conversación con `to`.
        const peer = sameJid(from, cfg.jid) ? to : from;
        if (!isAllowed(cfg, peer)) {
          ignored++;
          continue;
        }
        if (opts.from && !sameJid(peer, opts.from)) continue;

        const enc = inner.getChild("encrypted");
        if (!enc || enc.attrs.xmlns !== NS) {
          // Sin OMEMO: no se muestra el cuerpo en claro; se reporta como no descifrable.
          // getChildText devuelve null (no undefined) si no hay <body>: chat states, etc.
          if (inner.getChildText("body") != null) {
            lines.push({ from, time, undecryptable: "mensaje sin cifrado OMEMO (no se muestra)" });
          }
          continue;
        }

        const res = await decryptEncrypted(store, from, enc);
        if ("text" in res) {
          lines.push({ from, time, text: res.text });
          if (deps.recordHistory !== false) {
            appendHistory(dir, { dir: "in", from, text: res.text, time, id: key });
          }
          if (res.usedPreKeyId !== undefined) rotated.push(res.usedPreKeyId);
        } else {
          lines.push({ from, time, undecryptable: res.undecryptable });
        }
      }

      // La republicación es best-effort: si falla, se avisa pero no se pierde la
      // lectura ni se deja el cursor atrás (lo que duplicaría en la próxima pasada).
      let warning: string | undefined;
      if (rotated.length > 0) {
        try {
          for (const usedId of rotated) await rotatePreKey(store, usedId);
          await publishBundle(session, ourId, await bundleToXml(store));
        } catch (e) {
          warning = `no se pudo republicar el bundle: ${(e as Error).message}`;
        }
      }
      if (lastArchiveId !== undefined) cursorFile.write({ lastId: lastArchiveId });
      if (warning) console.error(`aviso: ${warning}`);

      return { code: 0, lines, ignored };
    } finally {
      await session.close();
    }
  } catch (e) {
    return { code: 1, lines, ignored, error: (e as Error).message };
  } finally {
    release();
  }
}
