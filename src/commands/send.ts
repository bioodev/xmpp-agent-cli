import { join } from "node:path";
import { isAllowed, type Config } from "../config";
import { normalizeJid } from "../jid";
import { stateDir, JsonFile, acquireLock, LockError } from "../state";
import { FileOmemoStore, emptyStoreData } from "../omemo/store";
import { ensureIdentity, parseBundle } from "../omemo/bundle";
import { buildEncrypted, type Recipient, type Skipped } from "../omemo/message";
import { NS } from "../omemo/ns";
import { fetchBundle, fetchDeviceList, publishOwnDevice } from "../omemo/pep";
import { connect as realConnect, newId, xml, type Session } from "../xmpp";
import { appendHistory } from "../history";

/** Texto de respaldo fijo: nunca se envía el mensaje en claro. */
export const FALLBACK_BODY = "Este mensaje está cifrado con OMEMO.";

/** Espera máxima por un recibo XEP-0184. No es fatal: sin recibo, `delivered: false`. */
export const RECEIPT_TIMEOUT_MS = 5_000;

/** Espera un `<received id="…"/>` del destinatario. */
function waitForReceipt(session: Session, id: string, timeoutMs: number): Promise<boolean> {
  return new Promise((resolve) => {
    let done = false;
    let timer: ReturnType<typeof setTimeout>;
    const finish = (value: boolean): void => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      resolve(value);
    };
    timer = setTimeout(() => finish(false), timeoutMs);
    session.onStanza((el) => {
      if (el.name === "message" && el.getChild("received")?.attrs.id === id) finish(true);
    });
  });
}

/**
 * Códigos de salida: 0 enviado · 1 error general · 2 JID no permitido ·
 * 3 sin dispositivos OMEMO utilizables (no se envió nada) · 4 otra ejecución activa.
 */
export type SendResult = {
  code: 0 | 1 | 2 | 3 | 4;
  to: string;
  id?: string;
  devices: number;
  skipped: Skipped[];
  /** Solo en envíos correctos: llegó (o no) un recibo XEP-0184 antes del timeout. */
  delivered?: boolean;
  error?: string;
};

export type SendDeps = {
  cfg: Config;
  /** Base del estado (por defecto ~/.local/share/xmpp-agent). */
  base?: string;
  getPassword: () => string;
  connect?: (cfg: Config, password: string) => Promise<Session>;
  /** Espera del recibo; 0 en tests para no bloquear. */
  receiptTimeoutMs?: number;
  /** Si es false, no se escribe history.jsonl (--no-history). */
  recordHistory?: boolean;
};

function fail(code: SendResult["code"], to: string, error: string): SendResult {
  return { code, to, devices: 0, skipped: [], error };
}

/**
 * Cifra `text` para `to` (y para nuestros otros dispositivos) y lo envía.
 * Nunca envía en claro: si no hay ningún dispositivo cifrable, no envía nada.
 */
export async function runSend(deps: SendDeps, to: string, text: string): Promise<SendResult> {
  const { cfg } = deps;
  if (!isAllowed(cfg, to)) {
    return fail(2, to, `El destinatario ${to} no está en la lista permitida (allow).`);
  }
  // Se envía al JID bare canónico: la devicelist y las sesiones OMEMO son por cuenta.
  to = normalizeJid(to);
  const ownJid = normalizeJid(cfg.jid);

  let dir: string;
  let release: () => void;
  try {
    dir = stateDir(cfg.jid, deps.base);
    release = acquireLock(dir);
  } catch (e) {
    const code = e instanceof LockError ? 4 : 1;
    return fail(code, to, (e as Error).message);
  }

  try {
    const store = new FileOmemoStore(new JsonFile(join(dir, "omemo.json"), emptyStoreData()));
    const ourId = await ensureIdentity(store);

    const connect = deps.connect ?? realConnect;
    const session = await connect(cfg, deps.getPassword());
    try {
      // Publicarse es para recibir copia en otros dispositivos propios; si PEP
      // falla, el envío al destinatario sigue siendo válido.
      await publishOwnDevice(session, store, ownJid).catch((e) => {
        console.error(`aviso: no se pudo publicar el dispositivo propio: ${(e as Error).message}`);
      });

      const peerIds = await fetchDeviceList(session, to);
      if (peerIds.length === 0) {
        return fail(3, to, `${to} no tiene dispositivos OMEMO publicados. No se envió nada.`);
      }

      const skipped: Skipped[] = [];
      const recipients: Recipient[] = [];
      const addRecipients = async (jid: string, ids: number[]): Promise<void> => {
        for (const id of ids) {
          const el = await fetchBundle(session, jid, id);
          if (!el) {
            recipients.push({ jid, id });
            continue;
          }
          try {
            recipients.push({ jid, id, bundle: parseBundle(el, id) });
          } catch (e) {
            skipped.push({ jid, id, reason: `bundle inválido: ${(e as Error).message}` });
          }
        }
      };
      await addRecipients(to, peerIds);

      // Nuestros otros dispositivos (no el actual) también reciben copia.
      const ownOthers = (await fetchDeviceList(session, ownJid)).filter((id) => id !== ourId);
      await addRecipients(ownJid, ownOthers);

      const { encrypted, skipped: encSkipped, keyCount } = await buildEncrypted(store, text, recipients, {
        // Si una prekey falla, vuelve a pedir el bundle y prueba otra distinta.
        refreshBundle: async (jid, id, excludePreKeyIds) => {
          const el = await fetchBundle(session, jid, id);
          return el ? parseBundle(el, id, excludePreKeyIds) : undefined;
        },
      });
      skipped.push(...encSkipped);
      if (keyCount === 0) {
        return { ...fail(3, to, "Ningún dispositivo utilizable. No se envió nada."), skipped };
      }

      const id = newId();
      // Se suscribe antes de enviar para no perder un recibo inmediato.
      const receipt = waitForReceipt(session, id, deps.receiptTimeoutMs ?? RECEIPT_TIMEOUT_MS);
      await session.send(
        xml(
          "message",
          { type: "chat", to, id },
          encrypted,
          xml("encryption", { xmlns: "urn:xmpp:eme:0", namespace: NS, name: "OMEMO" }),
          xml("store", { xmlns: "urn:xmpp:hints" }),
          xml("origin-id", { xmlns: "urn:xmpp:sid:0", id }),
          xml("request", { xmlns: "urn:xmpp:receipts" }),
          xml("body", {}, FALLBACK_BODY),
        ),
      );
      const delivered = await receipt;

      if (deps.recordHistory !== false) {
        appendHistory(dir, { dir: "out", to, text, time: new Date().toISOString(), id });
      }
      return { code: 0, to, id, devices: keyCount, skipped, delivered };
    } finally {
      await session.close();
    }
  } catch (e) {
    return fail(1, to, (e as Error).message);
  } finally {
    release();
  }
}
