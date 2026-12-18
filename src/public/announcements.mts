import type { Platform, EventKind, LiveEvent } from '../contracts.js';
import { KINDS, type buildSettings } from './settings.mjs';
import { isEnabled } from './enabled.mjs';
import { GIFT_RANK, RANK, type createPlayback } from './playback.mjs';
import { HISTORY_MS } from './dom.mjs';
import { type PlaybackWindow, expiresAt } from './timing.mjs';
import { foldFancy, clean, speakableName } from './names.mjs';
import { pickGiftRule } from './gifts.mjs';

interface Dependencies {
  settings: ReturnType<typeof buildSettings>;
  playbackWindow: PlaybackWindow;
  enqueue: ReturnType<typeof createPlayback>['enqueue'];
  setGiftGathering?: ReturnType<typeof createPlayback>['setGiftGathering'];
  isMuted(): boolean;
  mentionsMe(platform: Platform, text?: string): boolean;
  rememberGift(name?: string): void;
  logEvent(event: LiveEvent, spoken: boolean, why: string): void;
  countHidden(platform: Platform, kind: EventKind): void;
  noteSkip(reason: string, example?: string): void;
  clog(level: string, source: string, message: string): void;
}

const GIFT_WINDOW_MS = 2500;
const MAJOR_GIFT = 2000;
const MAX_GIFT_NAMES = 4;
type GiftThanks = { user: string; total: number; text: string; sound: string; deadline: number };

export function createAnnouncements(deps: Dependencies) {
  const { settings, playbackWindow, enqueue, isMuted, mentionsMe, rememberGift, logEvent, countHidden, noteSkip, clog } = deps;
  const C = settings.common;

  // ---------- cleaning text before it is spoken ----------
  // clean() and speakableName() live in names.mjs: they also turn fancy-font letters back into plain ones.
  function isBlocked(s = '') {
    const raw = String(s || '').toLowerCase();
    const plain = foldFancy(raw).toLowerCase(); // a blocked word written in a fancy font is still blocked
    return C.blockedWords.some((w) => { const b = w.toLowerCase(); return raw.includes(b) || plain.includes(b); });
  }
  const fill = (tpl: string, v: Record<string, string | number>) => tpl.replace(/\{(\w+)\}/g, (_, k: string) => String(v[k] ?? ''));

  function clearJoins() {
    if (joinTimer !== null) clearTimeout(joinTimer);
    joinTimer = null;
    joinBatch = [];
  }

  // ---------- turning events into speech ----------
  let joinBatch: { user: string; deadline: number }[] = [], joinTimer: number | null = null;
  const giftBatch = new Map<string, GiftThanks>();
  let giftTimer: number | null = null;
  let giftCount = 0;
  function clearGifts() {
    if (giftTimer !== null) clearTimeout(giftTimer);
    giftTimer = null;
    giftBatch.clear();
    giftCount = 0;
    deps.setGiftGathering?.(false);
  }

  function gatherGift(identity: string, gift: GiftThanks) {
    giftCount++;
    const previous = giftBatch.get(identity);
    if (!previous || gift.total > previous.total) giftBatch.set(identity, gift);
    if (giftBatch.size > MAX_GIFT_NAMES) {
      // On a tie, keep the sender who arrived first.
      let lowest = identity;
      for (const [key, entry] of giftBatch) {
        if (entry.total <= giftBatch.get(lowest)!.total) lowest = key;
      }
      giftBatch.delete(lowest);
    }
    if (giftTimer === null) {
      deps.setGiftGathering?.(true);
      giftTimer = setTimeout(flushGifts, GIFT_WINDOW_MS);
    }
  }

  function flushGifts() {
    const now = Date.now();
    const pending = [...giftBatch.values()].filter(gift => gift.deadline > now);
    if (pending.length && !isMuted() && isEnabled(settings.tiktok, 'gift')) {
      const first = pending[0];
      const names = pending.filter(gift => gift.text).sort((a, b) => b.total - a.total).map(gift => gift.user);
      const grouped = giftCount > 1;
      const text = grouped && names.length ? `${names.join(', ')}, thank you so much for the gifts!` : first.text;
      const sound = grouped && names.length ? settings.tiktok.rules.gift.sound : first.sound;
      enqueue(text, RANK.gift, sound, {
        platform: 'tiktok', kind: 'gift', replaceableGift: true,
        deadline: Math.min(now + 15_000, ...pending.map(gift => gift.deadline)),
      });
      if (grouped) clog('info', 'rules', `Combined ${giftCount} gifts into one thank-you with ${names.length} names.`);
    }
    clearGifts();
  }
  const lastSpoke = new Map<string, number>(); // per-user cooldowns for likes and joins
  function cooled(key: string, ms: number) {
    const now = Date.now();
    if (now - (lastSpoke.get(key) || 0) < ms) return false;
    lastSpoke.delete(key);
    lastSpoke.set(key, now);
    if (lastSpoke.size > 50_000) lastSpoke.delete(lastSpoke.keys().next().value!);
    return true;
  }
  // "Hello!", "hello" and "HELLO!!" count as the same message
  const sameText = (s = '') => String(s || '').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').replace(/(.)\1{2,}/g, '$1$1').trim();

  function handleEvent(e: LiveEvent) {
    const S = settings[e.platform] || settings.tiktok;
    const rule = S.rules[e.kind];
    const label = KINDS[e.platform]?.[e.kind]?.label || e.kind;
    // Switched off (Show chip on Live, or the switch under Messages): nothing is spoken, no sound plays, nothing is listed.
    if (!isEnabled(S, e.kind) || !playbackWindow.accepts(e)) return countHidden(e.platform, e.kind);
    const deadline = expiresAt(e);
    if (deadline <= Date.now()) return noteSkip('announcement expired before playback');
    const sn = speakableName(e.user); // fancy fonts become plain letters; names the voice cannot say are not spoken
    const nameless = !sn.ok;
    const user = nameless ? 'friend' : sn.name;
    if (sn.ok && sn.changed) noteFancyName(e.user, sn.name);
    const giftLike = e.kind === 'gift' || e.kind === 'rush'; // thanked even when the name cannot be said ("friend")
    if (e.kind === 'gift' && e.platform === 'tiktok') {
      // Catalogue suggestions must never interrupt live activity or audio.
      try { rememberGift(e.giftName); }
      catch { clog('warn', 'app', 'Gift catalogue unavailable'); }
    }
    // A gift with its own row (Money Gun, Corgi ...) always uses that row, whatever it is worth. A gift without one
    // reaches the highest big-gift tier its value allows; otherwise the general Gifts rule. (See gifts.mjs.)
    const total = Number(e.total) || 0;
    const liveGift = e.platform === 'tiktok' && !e.simulated;
    const { row: gr, tier, reached, pick } = pickGiftRule(S, { kind: liveGift && e.kind === 'rush' ? '' : e.kind, giftName: e.giftName, total });
    const sound = pick ? pick.sound : rule?.sound;
    const speak = pick ? pick.speak : rule?.on;
    const custom = (pick?.tpl || '').trim();
    const major = liveGift && e.kind === 'gift' && total >= MAJOR_GIFT;
    const individual = liveGift && e.kind === 'gift' && total >= settings.tiktok.individualGiftDiamonds;
    const tpl = custom || (major ? 'Wow {user}, thank you for that massive gift worth {total} diamonds!' : rule?.tpl || '');

    let why = '';
    const identity = JSON.stringify([e.platform, !!e.simulated, e.userId || e.user]);
    if (isBlocked(e.user) || isBlocked(e.text)) why = 'name or message has a blocked word';
    else if (isMuted()) why = 'Mute is on';
    else if (!speak && !sound) why = `"${label}" is turned off`;
    else if (nameless && !giftLike && e.kind !== 'subscribe' && C.skipDefaultNames) why = sn.reason === 'unreadable' ? 'name is in letters the voice cannot say and could not be converted' : sn.reason === 'short' ? 'name is a single letter' : 'person has no real name (like user68465466)';
    else if (e.kind === 'chat' && !clean(e.text, 120)) why = 'message has no readable text (emoji only, or empty)';
    else if (e.kind === 'chat' && C.skipRepeatedChat && !cooled(`chat:${identity}|${sameText(e.text)}`, HISTORY_MS)) why = 'same message repeated by this person within 5 minutes';
    else if (e.kind === 'join' && !cooled('join:' + identity, HISTORY_MS)) why = 'already welcomed in the last 5 minutes';
    else if (e.kind === 'like' && !cooled('like:' + identity, 60 * 1000)) why = 'liked again within a minute';
    logEvent(e, !why, why);
    if (why) return noteSkip(why, e.user || '(no name)');

    if (e.kind === 'rush' && tier) clog('info', 'rules', `Gift rush is worth ${total} diamonds in all, which reached your "at least ${tier.min}" tier, so that tier's message and sound are used`);
    if (e.kind === 'join') {
      joinBatch.push({ user, deadline });
      joinTimer ??= setTimeout(flushJoins, 4000);
      return;
    }
    const message = individual && custom && !tpl.includes('{user}') ? `{user}. ${tpl}` : tpl;
    const text = speak ? fill(message, { user, gift: clean(e.giftName, 40), count: e.count && e.count > 1 ? e.count : '', total: major ? total.toLocaleString('en-GB') : total || '', text: clean(e.text, 120), recipients: e.recipients || '', shares: e.shares && e.shares > 1 ? e.shares : '' }).replace(/\s+/g, ' ').trim() : '';
    if (liveGift && e.kind === 'gift' && !individual && text) {
      gatherGift(identity, { user, total, text, sound, deadline });
      return;
    }
    if (e.kind === 'gift') clog('info', 'rules', gr ? `Gift "${e.giftName}" (worth ${total}) matched your "${gr.name}" row${reached ? `, so that row is used instead of the "at least ${reached.min}" tier` : ''}` : tier ? `Gift "${e.giftName}" is worth ${total}, which reached your "at least ${tier.min}" tier` : `Gift "${e.giftName}" (worth ${total}) has no tier or row of its own, so the general Gifts rule is used`);
    // A comment that @mentions you jumps ahead of other comments
    const rank = major ? GIFT_RANK.major : individual ? GIFT_RANK.individual
      : liveGift && e.kind === 'rush' ? GIFT_RANK.rush
      : e.kind === 'chat' && mentionsMe(e.platform, e.text) ? RANK.mention : (RANK[e.kind] ?? RANK.chat);
    if (rank === RANK.mention) clog('info', 'rules', `Comment from ${user} mentions you, so it is read before other comments`);
    enqueue(text, rank, sound, {
      platform: e.platform, kind: e.kind, deadline,
      replaceableGift: liveGift && e.kind === 'gift' && !individual,
    });
  }
  // Say once in the Log when a fancy-font name is being read as plain letters, so it is clear what happened.
  const fancySeen = new Set();
  function noteFancyName(raw: string, plain: string) {
    if (fancySeen.has(raw)) return;
    if (fancySeen.size > 500) fancySeen.clear();
    fancySeen.add(raw);
    clog('info', 'rules', `Fancy-font name "${raw}" is read as "${plain}"`);
  }
  function flushJoins() {
    joinTimer = null;
    const now = Date.now();
    const pending = joinBatch.filter((entry) => entry.deadline > now);
    joinBatch = [];
    if (!pending.length || !isEnabled(settings.tiktok, 'join')) return;
    const names = pending.map((entry) => entry.user);
    const deadline = pending.reduce((earliest, entry) => Math.min(earliest, entry.deadline), Infinity);
    const shown = names.slice(0, 3), rest = names.length - shown.length;
    const who = rest > 0 ? `${shown.join(', ')} and ${rest} other${rest > 1 ? 's' : ''}`
      : shown.length > 1 ? `${shown.slice(0, -1).join(', ')} and ${shown.at(-1)}` : shown[0];
    const r = settings.tiktok.rules.join;
    enqueue(r.on ? fill(r.tpl, { user: who }) : '', RANK.join, r.sound, { platform: 'tiktok', kind: 'join', deadline });
  }

  function trimCooldowns() {
    const cutoff = Date.now() - HISTORY_MS;
    for (const [key, at] of lastSpoke) {
      if (at >= cutoff) break;
      lastSpoke.delete(key);
    }
  }

  return { handleEvent, clearJoins, clearGifts, trimCooldowns, resetCooldowns: () => lastSpoke.clear() };
}
