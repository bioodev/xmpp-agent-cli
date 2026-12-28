import { xml, newId, type Session, type XmlElement } from "../xmpp";
import { NS } from "./ns";
import { bundleToXml } from "./bundle";
import type { FileOmemoStore } from "./store";

export const PUBSUB_NS = "http://jabber.org/protocol/pubsub";
export const DEVICELIST_NODE = `${NS}.devicelist`;
export const bundleNode = (deviceId: number): string => `${NS}.bundles:${deviceId}`;
const CURRENT = "current";

/** true si el servidor respondió item-not-found (nodo o ítem inexistente). */
export function isItemNotFound(e: unknown): boolean {
  return (e as { condition?: string } | undefined)?.condition === "item-not-found";
}

function itemsGet(to: string, node: string): XmlElement {
  return xml(
    "iq",
    { type: "get", to, id: newId() },
    xml("pubsub", { xmlns: PUBSUB_NS }, xml("items", { node })),
  );
}

/** Publica `payload` como ítem "current" del nodo PEP propio, con acceso abierto. */
async function publish(s: Session, node: string, payload: XmlElement): Promise<void> {
  const accessOpen = xml(
    "x",
    { xmlns: "jabber:x:data", type: "submit" },
    xml(
      "field",
      { var: "FORM_TYPE", type: "hidden" },
      xml("value", {}, "http://jabber.org/protocol/pubsub#publish-options"),
    ),
    xml("field", { var: "pubsub#access_model" }, xml("value", {}, "open")),
  );
  await s.iq(
    xml(
      "iq",
      { type: "set", id: newId() },
      xml(
        "pubsub",
        { xmlns: PUBSUB_NS },
        xml("publish", { node }, xml("item", { id: CURRENT }, payload)),
        xml("publish-options", {}, accessOpen),
      ),
    ),
  );
}

/** Lista de dispositivos OMEMO de un JID. Sin devicelist publicada → []. */
export async function fetchDeviceList(s: Session, jid: string): Promise<number[]> {
  let res: XmlElement;
  try {
    res = await s.iq(itemsGet(jid, DEVICELIST_NODE));
  } catch (e) {
    if (isItemNotFound(e)) return [];
    throw e;
  }
  const list = res.getChild("pubsub")?.getChild("items")?.getChild("item")?.getChild("list");
  if (!list) return [];
  return list
    .getChildren("device")
    .map((d) => Number(d.attrs.id))
    .filter((n) => Number.isInteger(n) && n > 0);
}

/** Bundle público de un dispositivo, o undefined si no está publicado. */
export async function fetchBundle(
  s: Session,
  jid: string,
  deviceId: number,
): Promise<XmlElement | undefined> {
  let res: XmlElement;
  try {
    res = await s.iq(itemsGet(jid, bundleNode(deviceId)));
  } catch (e) {
    if (isItemNotFound(e)) return undefined;
    throw e;
  }
  return res.getChild("pubsub")?.getChild("items")?.getChild("item")?.getChild("bundle");
}

export async function publishDeviceList(s: Session, deviceIds: number[]): Promise<void> {
  await publish(
    s,
    DEVICELIST_NODE,
    xml("list", { xmlns: NS }, ...deviceIds.map((id) => xml("device", { id: String(id) }))),
  );
}

export async function publishBundle(s: Session, deviceId: number, bundle: XmlElement): Promise<void> {
  await publish(s, bundleNode(deviceId), bundle);
}

/**
 * Borra el bundle publicado de un dispositivo que ya no está en la devicelist.
 * Best-effort: algunos servidores no permiten retract y no es crítico.
 */
export async function retractBundle(s: Session, deviceId: number): Promise<void> {
  await s.iq(
    xml(
      "iq",
      { type: "set", id: newId() },
      xml(
        "pubsub",
        { xmlns: PUBSUB_NS },
        xml("retract", { node: bundleNode(deviceId), notify: "true" }, xml("item", { id: CURRENT })),
      ),
    ),
  );
}

/**
 * Publica el dispositivo propio solo si falta en la devicelist o si su bundle
 * no está publicado. Una segunda ejecución no republica nada.
 */
export async function ensureOwnDevicePublished(
  s: Session,
  store: FileOmemoStore,
  ownJid: string,
): Promise<void> {
  const ours = store.getDeviceId();
  if (ours === undefined) throw new Error("Identidad OMEMO no inicializada");

  const ids = await fetchDeviceList(s, ownJid);
  if (!ids.includes(ours)) {
    await publishOwnDevice(s, store, ownJid);
    return;
  }
  if (!(await fetchBundle(s, ownJid, ours))) {
    await publishBundle(s, ours, await bundleToXml(store));
  }
}

/**
 * Deja publicado el dispositivo propio: lo añade a la devicelist existente sin
 * quitar los demás y publica el bundle actual. Devuelve el deviceId propio.
 */
export async function publishOwnDevice(
  s: Session,
  store: FileOmemoStore,
  ownJid: string,
): Promise<number> {
  const ours = store.getDeviceId();
  if (ours === undefined) throw new Error("Identidad OMEMO no inicializada");
  const ids = await fetchDeviceList(s, ownJid);
  if (!ids.includes(ours)) {
    await publishDeviceList(s, [...ids, ours].sort((a, b) => a - b));
  }
  await publishBundle(s, ours, await bundleToXml(store));
  return ours;
}
