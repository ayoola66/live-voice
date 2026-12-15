import type { StreamPayloads, Platform, ConnectionState, EventDetails, EventKind } from '../contracts';

export type Log = (level: string, source: string, message: string) => void;
export type Push = <K extends keyof StreamPayloads>(type: K, data: StreamPayloads[K]) => void;
export type SetStatus = (state: ConnectionState, platform: Platform | null, message: string, owner?: string | null) => void;
export type Send = (kind: EventKind, user: string | undefined, details?: EventDetails) => void;
export type Emit = (platform: Platform, kind: EventKind, user: string | undefined, details?: EventDetails) => void;

export function errorMessage(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}
