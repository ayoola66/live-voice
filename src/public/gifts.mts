interface ResponseRule { tpl: string; sound: string; speak: boolean }
interface GiftSettings {
  tiers?: (ResponseRule & { min: number })[];
  giftRules?: (ResponseRule & { name: string })[];
}

// Which message and sound a gift gets. In this order:
//   1. The gift's own row (Sound for a specific gift: Money Gun, Corgi, ...). It always wins, whatever the value.
//   2. The highest big-gift tier the total value reaches. Only for gifts with no row of their own.
//   3. The general Gifts rule (the caller falls back to it when this returns no row and no tier).
//
// S is a platform's settings: { tiers: [{ min, sound, speak, tpl }], giftRules: [{ name, sound, speak, tpl }] }.
// `total` is the value of the whole gift or tap streak (diamonds on TikTok, the amount on YouTube).

export const giftKey = (s: unknown) => String(s ?? '').trim().toLowerCase();

export function reachedTier(S: GiftSettings, total: number) {
  const t = Number(total) || 0;
  return [...(S.tiers || [])].filter((x) => Number(x.min) > 0 && t >= Number(x.min)).sort((a, b) => Number(b.min) - Number(a.min))[0] || null;
}

export function ownRow(S: GiftSettings, giftName?: string) {
  const k = giftKey(giftName);
  return k ? (S.giftRules || []).find((r) => giftKey(r.name) === k) || null : null;
}

// kind: 'gift' (a single gift or streak) or 'rush' (gifts to several people at once, which has no single gift name to match)
// Returns { row, tier, reached, pick }: `pick` is what to use (row, else tier, else null = use the general Gifts rule);
// `reached` is the tier the value reaches even when a row beat it, so the Log can say so.
export function pickGiftRule(S: GiftSettings, { kind, giftName, total }: { kind: string; giftName?: string; total: number }) {
  if (kind !== 'gift' && kind !== 'rush') return { row: null, tier: null, reached: null, pick: null }; // chat, joins ... never get a gift tier
  const row = kind === 'gift' ? ownRow(S, giftName) : null;
  const reached = reachedTier(S, total);
  const tier = row ? null : reached;
  return { row, tier, reached, pick: row || tier };
}
