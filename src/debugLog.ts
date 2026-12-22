// A small in-memory log of every step that talks to dot.li or changes a state machine, so a live
// test can be copied and pasted back for debugging. Also mirrored to the console.

export interface LogEntry {
  at: string;
  scope: string;
  message: string;
  data?: string;
}

const entries: LogEntry[] = [];
const listeners = new Set<() => void>();
const MAX_ENTRIES = 500;

/** Summarize values for the log: byte arrays by length and head, long strings truncated. */
export function summarize(value: unknown): string {
  return JSON.stringify(value, (_k, v) => {
    if (v instanceof Uint8Array) {
      const head = Array.from(v.slice(0, 16), (b) => b.toString(16).padStart(2, '0')).join('');
      return `<${v.length} bytes 0x${head}${v.length > 16 ? '…' : ''}>`;
    }
    if (typeof v === 'bigint') return v.toString();
    if (typeof v === 'string' && v.length > 300) return `${v.slice(0, 300)}…(${v.length} chars)`;
    return v;
  });
}

export function trace(scope: string, message: string, data?: unknown): void {
  const entry: LogEntry = { at: new Date().toISOString().slice(11, 23), scope, message };
  if (data !== undefined) entry.data = summarize(data);
  entries.push(entry);
  if (entries.length > MAX_ENTRIES) entries.shift();
  console.info(`[publish:${scope}] ${message}`, data ?? '');
  for (const l of listeners) l();
}

export function logEntries(): readonly LogEntry[] {
  return entries;
}

export function onLog(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function logAsText(): string {
  return entries.map((e) => `${e.at} [${e.scope}] ${e.message}${e.data ? ` ${e.data}` : ''}`).join('\n');
}
