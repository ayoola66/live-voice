import type { LiveEvent } from '../contracts.js';
type Stamp = Pick<LiveEvent, 'kind' | 'receivedAt' | 'emittedAt'>;
// A group belongs to the interval in which its first activity was received.
// The server can still be waiting for a streak to finish when controls change.
export class PlaybackWindow {
  resumedAt = -Infinity;
  enabledAt = new Map<string, number>();

  resume() { this.resumedAt = Date.now(); }
  enable(platform: string, kind: string) { this.enabledAt.set(platform + ':' + kind, Date.now()); }
  accepts({ platform, kind, receivedAt }: Pick<LiveEvent, "platform" | "kind" | "receivedAt">) {
    if (receivedAt === undefined || !Number.isFinite(receivedAt)) return true;
    const enabled = this.enabledAt.get(platform + ':' + kind) ?? -Infinity;
    return receivedAt > Math.max(this.resumedAt, enabled);
  }
}

export function expiresAt({ kind, receivedAt = Date.now(), emittedAt = receivedAt }: Partial<Stamp>) {
  if (kind === 'gift' || kind === 'rush' || !kind) return receivedAt + 300_000;
  const deadline = receivedAt + 30_000;
  // Long share bursts can legitimately wait up to 90s. Leave five seconds
  // after grouping, bounded even if delivery or the local clock stalls.
  if (kind === 'share' || kind === 'powershare') {
    return Math.min(receivedAt + 95_000, Math.max(deadline, emittedAt + 5000));
  }
  return deadline;
}
