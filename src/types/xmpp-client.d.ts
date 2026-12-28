/**
 * Declaraciones mínimas de @xmpp/client (no publica tipos).
 * Cubren solo lo que usa xmpp-agent: `xml()` y el cliente.
 */
declare module "@xmpp/client" {
  export interface XmppElement {
    name: string;
    attrs: Record<string, string>;
    getChild(name: string): XmppElement | undefined;
    getChildren(name: string): XmppElement[];
    getChildText(name: string): string | null;
    getText(): string;
    toString(): string;
  }

  export function xml(
    name: string,
    attrs?: Record<string, string>,
    ...children: Array<XmppElement | string>
  ): XmppElement;

  export function client(options: {
    service: string;
    domain: string;
    username: string;
    password: string;
    resource?: string;
  }): any;
}
