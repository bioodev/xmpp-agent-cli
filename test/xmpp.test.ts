import { describe, test, expect } from "bun:test";
import { EventEmitter } from "node:events";
import { xml } from "@xmpp/client";
import { wrapSession, type XmppStream, type XmlElement } from "../src/xmpp";

function fakeStream(): { stream: XmppStream; emit: (event: string, ...args: unknown[]) => void } {
  const emitter = new EventEmitter();
  return {
    stream: {
      iqCaller: { request: () => new Promise<XmlElement>(() => {}) },
      send: () => new Promise<void>(() => {}),
      on: (event, cb) => {
        emitter.on(event, cb);
      },
      stop: async () => {
        emitter.emit("offline");
      },
    },
    emit: (event, ...args) => {
      emitter.emit(event, ...args);
    },
  };
}

describe("wrapSession", () => {
  test("un error de stream rechaza el IQ en curso sin esperar el timeout", async () => {
    const { stream, emit } = fakeStream();
    const session = wrapSession(stream);

    const pending = session.iq(xml("iq", { id: "1" }));
    emit("error", new Error("boom\ncon detalle"));

    await expect(pending).rejects.toThrow(/conexión XMPP cerrada: boom con detalle/);
    await session.close();
  });

  test("un cierre del servidor también rechaza el envío en curso", async () => {
    const { stream, emit } = fakeStream();
    const session = wrapSession(stream);

    const pending = session.send(xml("message", { to: "a@b" }));
    emit("offline");

    await expect(pending).rejects.toThrow(/el servidor cerró la conexión/);
    await session.close();
  });
});
