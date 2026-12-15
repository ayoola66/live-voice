import { EventFlow, type TikTokActivity } from './flow';
import { classifyError } from './errors';
import type { Session, ProviderContext } from './sessions';

// The launcher loads the connector via require on Node 20. TikTok has several
// wire shapes for the same event, normalized by EventFlow.
const { TikTokLiveConnection, WebcastEvent, ControlEvent } = require('tiktok-live-connector') as typeof import('tiktok-live-connector', { with: { 'resolution-mode': 'import' } });
export type TikTokConnection = InstanceType<typeof TikTokLiveConnection> & {
  on(event: string, listener: (event: Activity & { info?: string; message?: string }) => void): void;
};
interface Activity extends TikTokActivity {
  common?: { createTime?: unknown };
  createTime?: unknown;
  count?: number;
  likeCount?: number;
  content?: string;
  comment?: string;
}

export function closeTikTok(connection: TikTokConnection) {
  void connection.disconnect().catch(() => {});
}

function tiktokTime(event: Activity) {
  const value = Number(event.common?.createTime || event.createTime);
  if (!Number.isFinite(value) || value <= 0) return null;
  return value < 1e12 ? value * 1000 : value;
}

// ---- TikTok (unofficial: reverse-engineered connection via tiktok-live-connector) ----
export async function connectTikTok(session: Session, context: ProviderContext) {
  const { storage, setStatus, log, send, endSession, markConnected } = context;
  const { config, burstSettings, saveGiftCatalog } = storage;
  const username = config.tiktokUsername.replace(/^@/, '').trim();
  if (!username) return endSession(session, 'error', 'Type your TikTok username under Accounts first.');
  setStatus('connecting', 'tiktok', `Connecting to @${username}...`, session.owner);
  try {
    const conn = session.connection = new TikTokLiveConnection(username, {
      signApiKey: config.eulerApiKey || undefined,
      // The signer supplies the initial batch before the websocket connects.
      processInitialData: true,
      // The full gift list uses Euler's paid route. Live gift messages already include names.
      enableExtendedGiftInfo: false,
    }) as TikTokConnection;
    const flow = session.flow = new EventFlow({
      emit: send,
      log,
      opts: () => ({ ...burstSettings(), host: username }),
    });
    const startup: Array<() => void> = [];
    const onActivity = (event: string, handle: (data: Activity, at: number) => void) => conn.on(event, (d) => {
      if (session.abort.signal.aborted) return;
      const timestamp = tiktokTime(d);
      if (timestamp === null ? !session.ready : timestamp < session.cutoff) return;
      const receivedAt = Date.now(); // before startup buffering or delayed grouping
      if (session.ready) handle(d, receivedAt);
      else startup.push(() => handle(d, receivedAt));
    });
    const name = (d: Activity) => d.user?.nickname || d.user?.uniqueId || '';
    onActivity(WebcastEvent.MEMBER, (d, receivedAt) => send('join', name(d), { receivedAt, userId: flow.senderKey(d, name(d)) }));
    onActivity(WebcastEvent.FOLLOW, (d, receivedAt) => send('follow', name(d), { receivedAt }));
    onActivity(WebcastEvent.SHARE, (d, at) => {
      // Reset the quiet timer immediately, before grouped shares wait for a thank-you.
      context.push('shareActivity', { owner: session.owner });
      flow.share(d, name, at);
    });
    onActivity(WebcastEvent.LIKE, (d, receivedAt) => send('like', name(d), { receivedAt, userId: flow.senderKey(d, name(d)), count: d.count ?? d.likeCount }));
    let emptyChatWarned = 0;
    onActivity(WebcastEvent.CHAT, (d, at) => {
      const text = d.content ?? d.comment ?? '';
      if (!text && emptyChatWarned++ < 3) log('warn', 'tiktok', `A chat message arrived with no text. Fields received: ${Object.keys(d).join(', ')}`);
      flow.chat(d, name, text, at);
    });
    onActivity(WebcastEvent.GIFT, (d, at) => flow.gift(d, name, at));
    conn.on(WebcastEvent.STREAM_END, () => {
      if (session.ready) endSession(session, 'idle', 'The live has ended', false);
    });
    conn.on(ControlEvent.DISCONNECTED, () => endSession(session, 'idle', 'Disconnected'));
    conn.on(ControlEvent.ERROR, (e) => {
      if (session.abort.signal.aborted) return;
      if (session.ready && !conn.isConnected) return endSession(session, 'error', 'TikTok connection lost. Click Connect to retry.');
      log('error', 'tiktok', 'TikTok connection error: ' + classifyError(e, 'tiktok'));
    });

    const state = await conn.connect();
    // The connector cannot abort a sign request. Close any socket it opens after Stop or a replacement.
    if (session.abort.signal.aborted) return closeTikTok(conn);
    // Tell the flow who the host is by number too, so a gift to the host is never counted as a second person (shape not guaranteed, so try each name)
    const owner = state.roomInfo?.owner || {};
    flow.learnHost([owner.id_str, owner.user_id, owner.id, owner.userId, state.roomInfo?.owner_user_id_str, state.roomInfo?.owner_user_id, state.roomInfo?.ownerUserId]);
    markConnected(session, `Connected to @${username} (room ${state.roomId})`);
    for (const handle of startup) handle();
    startup.length = 0;
    try { saveGiftCatalog(conn.availableGifts); }
    catch (err) { log('warn', 'tiktok', 'Could not cache the gift list: ' + classifyError(err, 'storage')); }
  } catch (err) {
    if (session.abort.signal.aborted) return;
    const kind = classifyError(err, 'tiktok');
    const msg = kind === 'offline' ? `@${username} is not live right now. Go live first, then connect.`
      : kind === 'plan' ? 'That step needs a paid Euler Stream plan. Check your account and retry.'
      : kind === 'rate' ? 'Rate limited by the signing service. Wait a few minutes, or add a free Euler Stream API key under Accounts.'
      : 'Could not connect to TikTok. Check the username and connection, then retry.';
    endSession(session, 'error', msg);
  }
}
