import { existsSync, readFileSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { normalizeJid } from "./jid";

export type Config = { jid: string; ws_url: string; allow: string[] };

export function defaultConfigPath(): string {
  return join(homedir(), ".config", "xmpp-agent", "config.json");
}

/** ¿`jid` está en la allowlist? Compara sin recurso y sin distinguir mayúsculas. */
export function isAllowed(cfg: Config, jid: string): boolean {
  const target = normalizeJid(jid);
  return cfg.allow.some((entry) => normalizeJid(entry) === target);
}

/** Lee la configuración. Error claro si falta el archivo, un campo o el JSON está roto. */
export function loadConfig(path: string = defaultConfigPath()): Config {
  if (!existsSync(path)) {
    throw new Error(
      `No existe la configuración: ${path}. Crea el archivo con jid, ws_url y allow.`,
    );
  }

  // La config puede contener el JID y la allowlist: no debe ser legible por grupo/otros.
  const mode = statSync(path).mode & 0o777;
  if ((mode & 0o077) !== 0) {
    throw new Error(
      `Permisos inseguros en ${path} (${mode.toString(8)}). Ejecuta: chmod 600 ${path}`,
    );
  }

  let text: string;
  try {
    text = readFileSync(path, "utf8");
  } catch (e) {
    throw new Error(`No se pudo leer ${path}: ${(e as Error).message}`);
  }

  let raw: Partial<Config>;
  try {
    raw = JSON.parse(text) as Partial<Config>;
  } catch (e) {
    throw new Error(`Configuración inválida en ${path}: JSON corrupto (${(e as Error).message}).`);
  }

  for (const key of ["jid", "ws_url"] as const) {
    if (typeof raw[key] !== "string" || raw[key] === "") {
      throw new Error(`Configuración inválida en ${path}: falta "${key}".`);
    }
  }
  if (!Array.isArray(raw.allow) || !raw.allow.every((j) => typeof j === "string")) {
    throw new Error(`Configuración inválida en ${path}: "allow" debe ser una lista de JIDs.`);
  }
  return { jid: raw.jid!, ws_url: raw.ws_url!, allow: raw.allow };
}

/**
 * Lee la clave de la cuenta desde secret-tool. Nunca se imprime ni se escribe.
 * Lanza error si secret-tool falla o no devuelve nada (sin revelar el valor).
 */
export function readPassword(jid: string): string {
  const proc = Bun.spawnSync(["secret-tool", "lookup", "service", "xmpp", "user", jid]);
  const out = proc.stdout.toString().replace(/\r?\n$/, "");
  if (proc.exitCode !== 0 || out === "") {
    throw new Error(`No se pudo obtener la clave de ${jid} desde secret-tool.`);
  }
  return out;
}
