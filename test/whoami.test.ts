import { describe, test, expect } from "bun:test";
import { fingerprint } from "../src/commands/whoami";

describe("fingerprint", () => {
  test("hex de la identidad sin el byte 0x05, en grupos de 8 separados por espacio", () => {
    const pub = new Uint8Array([0x05, ...Array.from({ length: 32 }, (_, i) => i)]);
    expect(fingerprint(pub.buffer)).toBe(
      "00010203 04050607 08090a0b 0c0d0e0f 10111213 14151617 18191a1b 1c1d1e1f",
    );
  });
});
