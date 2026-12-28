import { client, xml } from "@xmpp/client";
import type { Config } from "./config";
import { touchWatchdog } from "./watchdog";

export type XmlElement = ReturnType<typeof xml>;

/** Tiempo máximo de cualquier operación de red. */
export const NET_TIMEOUT_MS = 30_000;

/** Operaciones XMPP que usa el CLI. Interfaz pequeña para poder fingirla en tests. */
export interface Session {
  /** IQ con respuesta. Rechaza con el error del servidor (campo `condition` si lo hay). */
  iq(el: XmlElement): Promise<XmlElement>;
  /** Envía una stanza sin esperar respuesta. */
  send(el: XmlElement): Promise<void>;
  /** Suscribe a las stanzas entrantes (mensajes offline, resultados MAM…). */
  onStanza(cb: (el: XmlElement) => void): void;
  /** Cierra la sesión. No termina el proceso: eso lo hace el CLI. */
  close(): Promise<void>;
}

export function withTimeout<T>(p: Promise<T>, what: string, ms = NET_TIMEOUT_MS): Promise<T> {
  touchWatchdog();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error(`Tiempo agotado (${ms / 1000} s): ${what}`)), ms);
  });
  return Promise.race([p, timeout]).finally(() => {
    clearTimeout(timer);
    touchWatchdog();
  });
}

/** Separa un JID "usuario@dominio" en sus partes. */
export function splitJid(jid: string): { user: string; domain: string } {
  const at = jid.indexOf("@");
  if (at <= 0 || at === jid.length - 1) throw new Error(`JID inválido: ${jid}`);
  return { user: jid.slice(0, at), domain: jid.slice(at + 1) };
}

/** Lo mínimo que necesita `wrapSession` del cliente de @xmpp/client (permite testearlo). */
export interface XmppStream {
  iqCaller: { request(el: XmlElement): Promise<XmlElement> };
  send(el: XmlElement): Promise<void>;
  on(event: string, cb: (...args: any[]) => void): void;
  stop(): Promise<void>;
}

/**
 * Envuelve el cliente ya conectado. Los errores de stream no tumban el proceso,
 * pero se registran y rechazan la operación en curso en vez de esperar 30 s.
 */
export function wrapSession(xmpp: XmppStream): Session {
  let closing = false;
  let notified = false;
  let rejectStream: ((e: Error) => void) | undefined;
  const streamClosed = new Promise<never>((_, reject) => {
    rejectStream = reject;
  });
  streamClosed.catch(() => {});

  const failStream = (err: unknown): void => {
    if (closing || notified) return;
    notified = true;
    const detail = (err instanceof Error ? err.message : String(err))
      .replace(/\s+/g, " ")
      .slice(0, 200);
    console.error(`error de stream XMPP: ${detail}`);
    rejectStream?.(new Error(`conexión XMPP cerrada: ${detail}`));
  };
  xmpp.on("error", failStream);
  xmpp.on("offline", () => failStream(new Error("el servidor cerró la conexión")));

  return {
    async iq(el) {
      return withTimeout(
        Promise.race([xmpp.iqCaller.request(el), streamClosed]),
        `IQ ${el.attrs.id ?? ""}`,
      );
    },
    async send(el) {
      await withTimeout(Promise.race([xmpp.send(el), streamClosed]), "envío de stanza");
    },
    onStanza(cb) {
      xmpp.on("stanza", cb);
    },
    async close() {
      closing = true;
      await withTimeout(xmpp.stop(), "cierre de sesión", 10_000).catch(() => {});
    },
  };
}

/** Conecta por WebSocket, autentica (SCRAM) y devuelve la sesión. */
export async function connect(cfg: Config, password: string): Promise<Session> {
  const { user, domain } = splitJid(cfg.jid);
  const xmpp = client({
    service: cfg.ws_url,
    domain,
    username: user,
    password,
    resource: "xmpp-agent",
  });

  const online = new Promise<void>((resolve, reject) => {
    xmpp.once("online", () => resolve());
    xmpp.once("error", (err: unknown) => reject(err));
  });
  // start() puede fallar antes de emitir 'online'; ambas vías rechazan la promesa.
  online.catch(() => {});
  xmpp.start().catch((err: unknown) => {
    xmpp.emit("error", err);
  });
  try {
    await withTimeout(online, "conexión y autenticación");
  } catch (e) {
    await xmpp.stop().catch(() => {});
    throw e;
  }

  return wrapSession(xmpp);
}

/** Identificador de stanza único para IQ. */
export function newId(): string {
  return crypto.randomUUID();
}

export { xml };
