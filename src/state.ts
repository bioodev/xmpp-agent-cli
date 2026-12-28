import {
  chmodSync,
  existsSync,
  mkdirSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

/** Directorio base de estado por defecto: ~/.local/share/xmpp-agent */
export function defaultStateBase(): string {
  return join(homedir(), ".local", "share", "xmpp-agent");
}

/** Crea (si no existe) y devuelve el directorio de estado de un JID, con modo 0700. */
export function stateDir(jid: string, base: string = defaultStateBase()): string {
  const dir = join(base, jid);
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  chmodSync(dir, 0o700);
  return dir;
}

/** Archivo JSON con escritura atómica (tmp + rename) y modo 0600. */
export class JsonFile<T> {
  constructor(
    private readonly path: string,
    private readonly init: T,
  ) {}

  read(): T {
    if (!existsSync(this.path)) return structuredClone(this.init);
    let raw: string;
    try {
      raw = readFileSync(this.path, "utf8");
    } catch (e) {
      throw new Error(`No se pudo leer ${this.path}: ${(e as Error).message}`);
    }
    try {
      return JSON.parse(raw) as T;
    } catch (e) {
      // Nunca se borra solo: omemo.json contiene claves privadas.
      throw new Error(
        `No se pudo leer ${this.path}: JSON inválido. Restaura una copia o corrige el archivo (${(e as Error).message}).`,
      );
    }
  }

  write(value: T): void {
    const tmp = `${this.path}.tmp-${process.pid}`;
    writeFileSync(tmp, JSON.stringify(value, null, 2), { mode: 0o600 });
    chmodSync(tmp, 0o600);
    renameSync(tmp, this.path);
  }
}

export class LockError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "LockError";
  }
}

function pidAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    // EPERM: el proceso existe pero es de otro usuario
    return (e as NodeJS.ErrnoException).code === "EPERM";
  }
}

/**
 * Toma el lock de `dir` creando el archivo `lock` con O_EXCL.
 * Si existe y su PID sigue vivo, lanza LockError. Si el PID murió, el lock es obsoleto.
 * Devuelve la función que libera el lock.
 */
export function acquireLock(dir: string): () => void {
  const lockPath = join(dir, "lock");
  const tryCreate = (): boolean => {
    try {
      writeFileSync(lockPath, `${process.pid}\n`, { flag: "wx", mode: 0o600 });
      return true;
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code === "EEXIST") return false;
      throw e;
    }
  };

  if (!tryCreate()) {
    const pid = Number(readFileSync(lockPath, "utf8").trim());
    if (Number.isInteger(pid) && pid > 0 && pidAlive(pid)) {
      throw new LockError(`Otra ejecución de xmpp-agent está activa (PID ${pid}).`);
    }
    rmSync(lockPath, { force: true });
    if (!tryCreate()) {
      throw new LockError("No se pudo tomar el lock: otra ejecución lo tomó primero.");
    }
  }

  return () => {
    rmSync(lockPath, { force: true });
  };
}
