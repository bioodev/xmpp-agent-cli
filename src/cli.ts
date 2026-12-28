#!/usr/bin/env bun
import { writeSync } from "node:fs";
import { loadConfig, readPassword, type Config } from "./config";
import { connect } from "./xmpp";
import { runWhoami } from "./commands/whoami";
import { runSend } from "./commands/send";
import { runRead, type ReadLine } from "./commands/read";
import { runDevices, runPruneDevices } from "./commands/devices";
import { runTrust } from "./commands/trust";
import { startWatchdog, stopWatchdog } from "./watchdog";

// Escritura síncrona: con process.exit() una escritura asíncrona a pipe o fichero puede perderse.
const out = (line: string): void => {
  writeSync(1, line + "\n");
};
const err = (line: string): void => {
  writeSync(2, line + "\n");
};
// libomemo escribe sus trazas con console.log: van a stderr para no mezclarlas con la salida.
console.log = (...args: unknown[]) => err(args.map(String).join(" "));
console.error = (...args: unknown[]) => err(args.map(String).join(" "));

const USAGE = `uso:
  xmpp-agent whoami [--json]
  xmpp-agent send <jid> <texto…> [--no-history] [--json]
  xmpp-agent read [--from <jid>] [--no-history] [--json]
  xmpp-agent devices <jid> [--json]
  xmpp-agent trust <jid> <device-id> [--fingerprint <hex>] [--json]
  xmpp-agent prune-devices [--yes] [--json]`;

function parseArgs(argv: string[]): {
  cmd?: string;
  rest: string[];
  json: boolean;
  yes: boolean;
  noHistory: boolean;
  from?: string;
  fingerprint?: string;
} {
  const json = argv.includes("--json");
  const yes = argv.includes("--yes");
  const noHistory = argv.includes("--no-history") || process.env.XMPP_AGENT_NO_HISTORY === "1";
  const args = argv.filter((a) => a !== "--json" && a !== "--yes" && a !== "--no-history");
  const takeValue = (name: string): string | undefined => {
    const idx = args.indexOf(name);
    if (idx === -1) return undefined;
    const value = args[idx + 1];
    args.splice(idx, 2);
    return value;
  };
  const from = takeValue("--from");
  const fingerprint = takeValue("--fingerprint");
  return { cmd: args[0], rest: args.slice(1), json, yes, noHistory, from, fingerprint };
}

function formatLine(l: ReadLine): string {
  const body = "text" in l ? l.text : `(no descifrable: ${l.undecryptable})`;
  return `[${l.time}] ${l.from}: ${body}`;
}

async function main(): Promise<number> {
  const { cmd, rest, json, yes, noHistory, from, fingerprint } = parseArgs(process.argv.slice(2));
  if (!cmd || cmd === "help" || cmd === "--help") {
    out(USAGE);
    return cmd ? 0 : 1;
  }

  let cfg: Config;
  try {
    cfg = loadConfig();
  } catch (e) {
    err((e as Error).message);
    return 1;
  }

  switch (cmd) {
    case "whoami": {
      const r = await runWhoami(cfg);
      if (json) out(JSON.stringify(r));
      else out(`jid: ${r.jid}\ndeviceId: ${r.deviceId}\nhuella: ${r.fingerprint}`);
      return 0;
    }
    case "send": {
      const [to, ...words] = rest;
      const text = words.join(" ");
      if (!to || text === "") {
        err(USAGE);
        return 1;
      }
      const r = await runSend(
        { cfg, getPassword: () => readPassword(cfg.jid), connect, recordHistory: !noHistory },
        to,
        text,
      );
      if (json) {
        out(JSON.stringify(r));
      } else if (r.code === 0) {
        const receipt = r.delivered === false ? ", sin confirmación" : "";
        out(`enviado a ${to} (dispositivos: ${r.devices}, id: ${r.id}${receipt})`);
      }
      for (const s of r.skipped) err(`omitido ${s.jid}#${s.id}: ${s.reason}`);
      if (r.code !== 0) err(`error: ${r.error}`);
      return r.code;
    }
    case "read": {
      const r = await runRead(
        { cfg, getPassword: () => readPassword(cfg.jid), connect, recordHistory: !noHistory },
        { from },
      );
      if (json) {
        for (const l of r.lines) out(JSON.stringify(l));
        out(JSON.stringify({ ignored: r.ignored }));
      } else {
        for (const l of r.lines) out(formatLine(l));
        out(`ignorados: ${r.ignored}`);
      }
      if (r.code !== 0) err(`error: ${r.error}`);
      return r.code;
    }
    case "devices": {
      const [jid] = rest;
      if (!jid) {
        err(USAGE);
        return 1;
      }
      const r = await runDevices({ cfg, getPassword: () => readPassword(cfg.jid), connect }, jid);
      if (json) {
        out(JSON.stringify(r));
      } else {
        for (const d of r.devices) out(`${d.id}\t${d.trust}\t${d.fingerprint ?? "-"}`);
      }
      if (r.code !== 0) err(`error: ${r.error}`);
      return r.code;
    }
    case "trust": {
      const [jid, idRaw] = rest;
      if (!jid || !idRaw) {
        err(USAGE);
        return 1;
      }
      const r = await runTrust(
        { cfg, getPassword: () => readPassword(cfg.jid), connect },
        jid,
        Number(idRaw),
        fingerprint,
      );
      if (json) {
        out(JSON.stringify(r));
      } else if (r.code === 0) {
        const action = r.changed ? "identidad aceptada" : `estado: ${r.trust}`;
        out(`${r.jid}#${r.id}\t${r.fingerprint}\t${action}`);
      }
      if (r.code !== 0) err(`error: ${r.error}`);
      return r.code;
    }
    case "prune-devices": {
      const r = await runPruneDevices({ cfg, getPassword: () => readPassword(cfg.jid), connect }, yes);
      if (json) {
        out(JSON.stringify(r));
      } else if (r.applied) {
        out(`devicelist propia reducida a este dispositivo. Quitados: ${r.wouldRemove.join(", ") || "ninguno"}`);
      } else {
        out(
          r.wouldRemove.length
            ? `Quitaría: ${r.wouldRemove.join(", ")}. No se ha cambiado nada (falta --yes).`
            : "Nada que quitar. No se ha cambiado nada.",
        );
      }
      if (r.code !== 0) err(`error: ${r.error}`);
      return r.code;
    }
    default:
      err(`comando desconocido: ${cmd}\n${USAGE}`);
      return 1;
  }
}

// Watchdog referenciado: mantiene vivo el proceso mientras dura el comando. Sin él, Bun sale
// en silencio (código 0 y sin salida) si una operación WASM queda pendiente sin handle activo.
// Cada operación de red completada lo renueva: un read largo avanza, un cuelgue real no.
const WATCHDOG_MS = 120_000;
startWatchdog(() => {
  err(`error: tiempo total agotado (${WATCHDOG_MS / 1000} s)`);
  process.exit(1);
}, WATCHDOG_MS);

main()
  .then((code) => {
    stopWatchdog();
    process.exit(code);
  })
  .catch((e) => {
    stopWatchdog();
    err(`error: ${(e as Error).message}`);
    process.exit(1);
  });
