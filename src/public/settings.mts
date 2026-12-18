import type { Platform, EventKind } from '../contracts';
import { syncEnabled } from './enabled.mjs';

// ---------- what each platform can do ----------
// TikTok and YouTube have different events, so each has its own rows, messages and sounds.
export const PLATFORM_NAME = { tiktok: 'TikTok', youtube: 'YouTube' };
interface EventRule { on: boolean; tpl: string; sound: string }
interface SoundRule { sound: string; speak: boolean; tpl: string }
export interface GiftRule extends SoundRule { name: string }
export interface GiftTier extends SoundRule { min: number }
interface PlatformSettings {
  hidden: string[];
  rules: Record<string, EventRule>;
  tiers: GiftTier[];
}
type KindMeta = Omit<EventRule, 'sound'> & { label: string; sim: string };
export const KINDS: Record<Platform, Partial<Record<EventKind, KindMeta>>> = {
  tiktok: {
    join:   { label: 'Joins',   sim: 'Join',   on: true,  tpl: 'Welcome {user}' },
    gift:   { label: 'Gifts',   sim: 'Gift',   on: true,  tpl: 'Thank you {user} for {count} {gift}' },
    // One person sending gifts to the host and several guests at once: one thank-you, not one per gift.
    rush:   { label: 'Gift rush', sim: 'Gift rush', on: true, tpl: '{user} is elevating the house. Thank you so much!' },
    follow: { label: 'Follows', sim: 'Follow', on: true,  tpl: 'Thanks for the follow, {user}' },
    share:  { label: 'Shares',  sim: 'Share',  on: true,  tpl: '{user} shared the live. Thank you' },
    powershare: { label: 'Power shares', sim: 'Power share', on: true, tpl: 'Thank you {user} for power sharing the live!' },
    like:  { label: 'Likes',   sim: 'Like',   on: false, tpl: 'Thanks for the likes, {user}' },
    chat:   { label: 'Chat',    sim: 'Chat',   on: false, tpl: '{user} says {text}' },
  },
  youtube: {
    chat:   { label: 'Chat',        sim: 'Chat',       on: true, tpl: '{user} says {text}' },
    gift:   { label: 'Super Chats', sim: 'Super Chat', on: true, tpl: 'Thank you {user} for {count} {gift}' },
    follow: { label: 'New members', sim: 'New member', on: true, tpl: 'Welcome new member {user}, thank you' },
    subscribe: { label: 'Subscribers', sim: 'Subscribe', on: true, tpl: 'Someone just subscribed. Thank you!' },
  },
};

// ---------- settings: saved on the server (settings.json), not only in this browser ----------
const BURST_DEFAULTS = { shareWaitSec: 5, powerShareAt: 10, giftGatherSec: 3, rushRecipients: 3 };
export function individualGiftCutoff(value: unknown) {
  return value === 100 || value === 200 ? value : 500;
}
interface CommonSettings {
  sfxVol: number;
  blockedWords: string[];
  engine: string;
  voice: string;
  kokoroVoice: string;
  giftVoice: string;
  giftKokoroVoice: string;
  rate: number;
  vol: number;
  skipDefaultNames: boolean;
  skipRepeatedChat: boolean;
  theme: string;
}

type SavedSettings = {
  common?: Partial<CommonSettings> & { blocked?: string };
  tiktok?: Partial<PlatformSettings> & {
    reminder?: { enabled: boolean; minutes: number; message: string };
    bursts?: Partial<typeof BURST_DEFAULTS>;
    giftRules?: GiftRule[];
    individualGiftDiamonds?: number;
    seenGifts?: string[];
  };
  youtube?: Partial<PlatformSettings>;
};
export function buildSettings(st: SavedSettings) {
  const c = st.common || {};
  const base = {
    schemaVersion: 1,
    common: {
      sfxVol: c.sfxVol ?? 0.8,
      // blockedWords is a list; older saves kept one comma-separated string called blocked
      blockedWords: Array.isArray(c.blockedWords) ? c.blockedWords : String(c.blocked || '').split(',').map((w) => w.trim()).filter(Boolean),
      engine: c.engine || 'kokoro', voice: c.voice || '',
      kokoroVoice: c.kokoroVoice || 'af_heart', giftVoice: c.giftVoice || '', giftKokoroVoice: c.giftKokoroVoice || '', rate: c.rate ?? 1, vol: c.vol ?? 1,
      skipDefaultNames: c.skipDefaultNames ?? true, skipRepeatedChat: c.skipRepeatedChat ?? true, theme: c.theme || '',
    },
  };
  function platformSettings(p: Platform): PlatformSettings {
    const sp = st[p] || {};
    const rules = Object.fromEntries(Object.entries(KINDS[p]).map(([kind, defaults]) => [
      kind, { on: defaults.on, tpl: defaults.tpl, sound: '', ...sp.rules?.[kind] },
    ]));
    const platform = {
      hidden: Array.isArray(sp.hidden) ? sp.hidden : p === 'tiktok' ? ['like'] : [],
      tiers: Array.isArray(sp.tiers) ? sp.tiers : [],
      rules,
    };
    syncEnabled(platform);
    return platform;
  }
  const tiktok = st.tiktok || {};
  const bursts = { ...BURST_DEFAULTS };
  for (const key of Object.keys(bursts) as (keyof typeof BURST_DEFAULTS)[]) {
    const value = Number(tiktok.bursts?.[key]);
    if (Number.isFinite(value)) bursts[key] = value;
  }
  return {
    ...base,
    tiktok: {
      ...platformSettings('tiktok'),
      bursts,
      individualGiftDiamonds: individualGiftCutoff(tiktok.individualGiftDiamonds),
      reminder: tiktok.reminder ?? {
        enabled: false, minutes: 5,
        message: 'If you’re enjoying the live, please tap the screen and share it with a friend!',
      },
      giftRules: Array.isArray(tiktok.giftRules) ? tiktok.giftRules : [],
      seenGifts: Array.isArray(tiktok.seenGifts) ? tiktok.seenGifts : [],
    },
    youtube: platformSettings('youtube'),
  };
}
// First run after the upgrade: bring over what was kept in this browser before, as the TikTok settings.
export function fromOldBrowserStorage() {
  const old = JSON.parse(localStorage.getItem('livevoice') || '{}');
  const { rules, giftRules, ...common } = old;
  return {
    common: { ...common, theme: localStorage.getItem('livevoice-theme') || '' },
    tiktok: { rules, giftRules, seenGifts: JSON.parse(localStorage.getItem('livevoice-gifts') || '[]') },
  };
}
