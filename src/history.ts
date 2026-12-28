import { appendFileSync, chmodSync, existsSync } from "node:fs";
import { join } from "node:path";

export type HistoryEntry =
  | { dir: "out"; to: string; text: string; time: string; id: string }
  | { dir: "in"; from: string; text: string; time: string; id: string };

/** Añade una entrada a history.jsonl (texto en claro, local, modo 0600). */
export function appendHistory(stateDir: string, entry: HistoryEntry): void {
  const path = join(stateDir, "history.jsonl");
  const existed = existsSync(path);
  appendFileSync(path, JSON.stringify(entry) + "\n", { mode: 0o600 });
  if (!existed) chmodSync(path, 0o600);
}
