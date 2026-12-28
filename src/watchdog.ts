/**
 * Watchdog total del CLI, renovable. Se arma una vez al principio y cada
 * operación que termina lo renueva: un trabajo largo pero que avanza no muere,
 * un cuelgue real sí se corta al agotarse el plazo.
 */
let timer: ReturnType<typeof setTimeout> | undefined;
let timeoutMs = 120_000;
let onTimeout: (() => void) | undefined;

function arm(): void {
  if (timer !== undefined) clearTimeout(timer);
  timer = setTimeout(() => {
    timer = undefined;
    onTimeout?.();
  }, timeoutMs);
}

export function startWatchdog(fn: () => void, ms = 120_000): void {
  onTimeout = fn;
  timeoutMs = ms;
  arm();
}

/** Renueva el plazo. No hace nada si el watchdog no está armado (tests, librería). */
export function touchWatchdog(): void {
  if (timer !== undefined) arm();
}

export function stopWatchdog(): void {
  if (timer !== undefined) clearTimeout(timer);
  timer = undefined;
  onTimeout = undefined;
}
