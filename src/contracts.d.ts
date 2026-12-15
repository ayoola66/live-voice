// Wire format shared by the local server, platform adapters and browser.
export type Platform = 'tiktok' | 'youtube';
export type EventKind = 'join' | 'gift' | 'rush' | 'follow' | 'share' | 'powershare' | 'like' | 'chat' | 'subscribe';
export type ConnectionState = 'idle' | 'connecting' | 'connected' | 'error';
export interface LiveEvent {
  platform: Platform;
  kind: EventKind;
  user: string;
  userId?: string;
  owner?: string | null;
  simulated?: boolean;
  receivedAt?: number;
  emittedAt?: number;
  text?: string;
  giftName?: string;
  count?: number;
  total?: number;
  diamonds?: number;
  recipients?: number;
  shares?: number;
  to?: string;
  member?: boolean;
}
export type EventDetails = Omit<LiveEvent, 'kind' | 'user' | 'platform'>;
export interface LiveStatus {
  state: ConnectionState;
  platform: Platform | null;
  message: string;
  owner: string | null;
}

export interface PublicConfig {
  platform: Platform;
  tiktokUsername: string;
  youtubeHandle: string;
  youtubePollSeconds: number;
  has_youtubeApiKey: boolean;
  has_eulerApiKey: boolean;
  testMode?: boolean;
}
export interface LogEntry {
  id: number;
  t: number;
  level: 'info' | 'ok' | 'skip' | 'warn' | 'error';
  src: string;
  category: string;
  msg: string;
}
export type CatalogItem = { name: string; diamonds: number };
export interface StreamPayloads {
  shareActivity: { owner: string | null };
  event: LiveEvent;
  status: LiveStatus & { logRun?: string };
  log: { entry: LogEntry };
  logcleared: { through: number };
  pulse: { platform: Platform; at: number; polls: number; waitMs: number; seen: number; history: number };
  gifts: { gifts: CatalogItem[] };
}
export type StreamMessage = { [K in keyof StreamPayloads]: { type: K } & StreamPayloads[K] }[keyof StreamPayloads];
