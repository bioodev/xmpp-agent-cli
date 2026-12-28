import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { xml } from "@xmpp/client";
import type { Session, XmlElement } from "../src/xmpp";
import { FileOmemoStore, emptyStoreData } from "../src/omemo/store";
import { ensureIdentity, bundleToXml } from "../src/omemo/bundle";
import { JsonFile } from "../src/state";
import { NS } from "../src/omemo/ns";
import { DEVICELIST_NODE, PUBSUB_NS } from "../src/omemo/pep";

export const OWN = "agente@example.org";
export const PEER = "persona@example.org";
export const TEST_CFG = {
  jid: OWN,
  ws_url: "wss://xmpp.example.org/xmpp-websocket",
  allow: [PEER],
};

/** Sesión falsa: registra lo enviado y responde IQ con una función. Puede emitir stanzas entrantes. */
export class FakeSession implements Session {
  iqs: XmlElement[] = [];
  stanzas: XmlElement[] = [];
  closed = false;
  private listeners: Array<(el: XmlElement) => void> = [];

  /** Mensajes offline: se entregan al enviar la presencia inicial, como hace el servidor. */
  presenceQueue: XmlElement[] = [];

  constructor(private readonly respond: (iq: XmlElement, s: FakeSession) => XmlElement) {}

  async iq(el: XmlElement): Promise<XmlElement> {
    this.iqs.push(el);
    return this.respond(el, this);
  }
  async send(el: XmlElement): Promise<void> {
    this.stanzas.push(el);
    if (el.name === "presence") {
      for (const m of this.presenceQueue) this.emit(m);
    }
  }
  onStanza(cb: (el: XmlElement) => void): void {
    this.listeners.push(cb);
  }
  /** Entrega una stanza como si llegara del servidor. */
  emit(el: XmlElement): void {
    for (const cb of this.listeners) cb(el);
  }
  async close(): Promise<void> {
    this.closed = true;
  }
  get messages(): XmlElement[] {
    return this.stanzas.filter((s) => s.name === "message");
  }
}

const notFound = (): Error => Object.assign(new Error("item-not-found"), { condition: "item-not-found" });

/** Resultado MAM (XEP-0313) de un mensaje archivado, como lo entrega el servidor. */
export function mamResult(queryId: string, archiveId: string, stamp: string, inner: XmlElement): XmlElement {
  return xml(
    "message",
    {},
    xml(
      "result",
      { xmlns: "urn:xmpp:mam:2", queryid: queryId, id: archiveId },
      xml(
        "forwarded",
        { xmlns: "urn:xmpp:forward:0" },
        xml("delay", { xmlns: "urn:xmpp:delay", stamp }),
        inner,
      ),
    ),
  );
}

/**
 * Servidor en memoria: devicelists y bundles por JID; `mam` son los mensajes
 * archivados que devuelve una consulta MAM (se emiten antes del resultado IQ).
 */
export function fakeServer(opts: {
  devicelists?: Record<string, number[]>;
  bundles?: Record<string, XmlElement>;
  mam?: Array<{ archiveId: string; stamp: string; message: XmlElement }>;
}) {
  const devicelists = opts.devicelists ?? {};
  const bundles = opts.bundles ?? {};
  return (iq: XmlElement, session: FakeSession): XmlElement => {
    const result = (...children: XmlElement[]) =>
      xml("iq", { type: "result", id: iq.attrs.id ?? "" }, ...children);
    const query = iq.getChild("query");
    if (query?.attrs.xmlns === "urn:xmpp:mam:2") {
      const queryId = String(query.attrs.queryid);
      for (const m of opts.mam ?? []) session.emit(mamResult(queryId, m.archiveId, m.stamp, m.message));
      return result(xml("fin", { xmlns: "urn:xmpp:mam:2", complete: "true" }));
    }
    const pubsub = iq.getChild("pubsub")!;
    const node = pubsub.getChild("items")?.attrs.node as string | undefined;
    const to = String(iq.attrs.to ?? "");
    if (pubsub.getChild("publish")) return result();
    if (node === DEVICELIST_NODE) {
      const ids = devicelists[to];
      if (!ids) throw notFound();
      return result(
        xml(
          "pubsub",
          { xmlns: PUBSUB_NS },
          xml(
            "items",
            { node },
            xml(
              "item",
              { id: "current" },
              xml("list", { xmlns: NS }, ...ids.map((i) => xml("device", { id: String(i) }))),
            ),
          ),
        ),
      );
    }
    if (!node) throw notFound();
    const bundle = bundles[`${to}|${node}`];
    if (!bundle) throw notFound();
    return result(
      xml("pubsub", { xmlns: PUBSUB_NS }, xml("items", { node }, xml("item", { id: "current" }, bundle))),
    );
  };
}

/** Abre (y crea si falta) el almacén OMEMO de un directorio de estado de prueba. */
export async function openStore(dir: string): Promise<{ store: FileOmemoStore; deviceId: number; bundle: XmlElement }> {
  mkdirSync(dir, { recursive: true });
  const store = new FileOmemoStore(new JsonFile(join(dir, "omemo.json"), emptyStoreData()));
  const deviceId = await ensureIdentity(store);
  return { store, deviceId, bundle: await bundleToXml(store) };
}
