/**
 * Live log for the control room: everything the server does, as short readable lines.
 * Keeps the most recent entries so a control room that opens late sees what happened.
 */
export type LogKind = "system" | "auth" | "driver" | "trip" | "signal" | "camera" | "network";
export type LogMeta = { tripId?: string; signalId?: string; driverId?: string };
export type LogEntry = { id: number; at: number; kind: LogKind; text: string } & LogMeta;
export type Log = (text: string, kind?: LogKind, meta?: LogMeta) => void;

const KEEP = 500;

export class LiveLog {
  private entries: LogEntry[] = [];
  private seq = 0;
  private listeners = new Set<(e: LogEntry) => void>();

  constructor(private now: () => number = Date.now) {}

  add: Log = (text, kind = "system", meta = {}) => {
    const entry: LogEntry = { id: ++this.seq, at: this.now(), kind, text, ...meta };
    this.entries.push(entry);
    if (this.entries.length > KEEP) this.entries.splice(0, this.entries.length - KEEP);
    this.listeners.forEach((l) => l(entry));
  };

  recent(limit = 200): LogEntry[] {
    return this.entries.slice(-limit);
  }

  subscribe(l: (e: LogEntry) => void): () => void {
    this.listeners.add(l);
    return () => this.listeners.delete(l);
  }
}
