"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.HOST_ID = exports.PARK_MAX_MS = exports.MAX_PARKED = exports.GIFT_MAX_MS = exports.SHARE_MAX_MS = exports.DEFAULTS = exports.EventFlow = void 0;
exports.normalizeOpts = normalizeOpts;
const DEFAULTS = {
    shareWaitSec: 5, // quiet time after someone's last share before we speak (0 = speak every share at once)
    powerShareAt: 10, // this many shares from one person in one go is a power share (0 = never)
    giftGatherSec: 3, // how long to wait for more gifts from the same person (0 = speak every gift at once)
    rushRecipients: 3, // gifts to this many different people is a rush (0 = never)
    streakFallbackSec: 6, // a tapped gift with no "streak over" signal is spoken after this much quiet
    host: '', // your TikTok username, so a gift to you and a gift with no recipient count as the same person
};
exports.DEFAULTS = DEFAULTS;
const SHARE_MAX_MS = 90_000; // a share burst is spoken after this long even if the sharing never stops
exports.SHARE_MAX_MS = SHARE_MAX_MS;
const GIFT_MAX_MS = 15_000; // same for a gift burst
exports.GIFT_MAX_MS = GIFT_MAX_MS;
const MAX_PARKED = 10; // comments held per person while their gift waits
exports.MAX_PARKED = MAX_PARKED;
const PARK_MAX_MS = 20_000; // and never for longer than this, even behind a very long gift streak
exports.PARK_MAX_MS = PARK_MAX_MS;
const HOST_ID = '__host__';
exports.HOST_ID = HOST_ID;
const num = (v, fallback, min, max) => {
    const blank = v === null || v === undefined || (typeof v === 'string' && v.trim() === '');
    const n = Number(v);
    return Math.min(max, Math.max(min, Number.isFinite(n) && !blank ? n : fallback));
};
function normalizeOpts(raw = {}) {
    const r = raw || {};
    const rush = Math.round(num(r.rushRecipients, DEFAULTS.rushRecipients, 0, 20));
    return {
        shareWaitMs: num(r.shareWaitSec, DEFAULTS.shareWaitSec, 0, 60) * 1000,
        powerShareAt: Math.round(num(r.powerShareAt, DEFAULTS.powerShareAt, 0, 1000)),
        giftGatherMs: num(r.giftGatherSec, DEFAULTS.giftGatherSec, 0, 30) * 1000,
        rushRecipients: rush === 1 ? 2 : rush, // 1 would turn every single gift into a "rush"
        streakFallbackMs: num(r.streakFallbackSec, DEFAULTS.streakFallbackSec, 1, 60) * 1000,
        host: String(r.host || '').replace(/^@/, '').trim().toLowerCase(),
    };
}
const text = (v) => (v === undefined || v === null ? '' : String(v).trim());
const alnum = (v) => text(v).replace(/^@/, '').toLowerCase().replace(/[^a-z0-9]/g, ''); // letters and digits only
const usable = (v) => { const t = text(v); return t && t !== '0' ? t : ''; };
class EventFlow {
    emitEvent;
    log;
    getOpts;
    streaks = new Map();
    gifts = new Map();
    shares = new Map();
    parked = new Map();
    parkTimers = new Map();
    hostIds = new Set();
    recipSeen = new Set();
    // emit(kind, user, extra)  speaks/shows one event; opts() returns the current settings (read again every time)
    constructor({ emit, log = () => { }, opts = () => ({}) }) {
        this.emitEvent = emit;
        this.log = log;
        this.getOpts = opts;
    }
    opts() { return normalizeOpts(this.getOpts()); }
    // Numeric TikTok ids known to be the host (from the room info when we connect), so a gift to the host is never counted as a second person.
    learnHost(ids) { for (const id of ids || []) {
        const t = usable(id);
        if (t)
            this.hostIds.add(t);
    } }
    // ---- who is who ----
    senderKey(d, who) { return String(usable(d.user?.userId) || usable(d.user?.uniqueId) || who || '?'); }
    // Who a gift was sent to. A gift with no recipient, or to the host, is "the host".
    recipientOf(d, hostName) {
        const t = d.toUser || null;
        const id = usable(t?.userId) || usable(t?.uniqueId) || usable(d.receiverUserId) || usable(d.toMemberId) || usable(t?.nickname) || usable(d.toMemberNickname);
        const name = text(t?.nickname) || text(t?.uniqueId) || text(d.toMemberNickname);
        if (!id)
            return { id: HOST_ID, name: '', host: true };
        // The host is recognised by username, or by a nickname that is the username once emoji and symbols are removed
        // ("coachAOG🧼💡🧠" is coachaog). Exact match only, so "coachAOG fan" is a different person.
        const wanted = alnum(hostName);
        const looksLikeHost = !!wanted && [t?.uniqueId, t?.nickname, d.toMemberNickname].some((n) => alnum(n) === wanted);
        if (looksLikeHost) { // learn the host's numeric id the first time it shows up, so a later gift with only the id is also the host
            for (const k of [usable(t?.userId), usable(d.receiverUserId), usable(d.toMemberId)])
                if (k)
                    this.hostIds.add(k);
            return { id: HOST_ID, name, host: true };
        }
        if (this.hostIds.has(id) || [usable(t?.userId), usable(d.receiverUserId), usable(d.toMemberId)].some((k) => k && this.hostIds.has(k)))
            return { id: HOST_ID, name, host: true };
        return { id, name, host: false };
    }
    // The first time each recipient shows up, say in the Log how it was read, so a wrong host or guest guess is easy to spot.
    _noteRecipient(d, rcpt) {
        if (!(d.toUser || d.receiverUserId || d.toMemberId) || this.recipSeen.size >= 25)
            return;
        const t = d.toUser || {};
        const key = `${usable(t.userId) || usable(d.receiverUserId) || usable(d.toMemberId)}|${text(t.nickname)}|${text(t.uniqueId)}`;
        if (this.recipSeen.has(key))
            return;
        this.recipSeen.add(key);
        this.log('info', 'tiktok', `Gift recipient: name "${text(t.nickname) || text(d.toMemberNickname)}", username "${text(t.uniqueId)}", id "${usable(t.userId) || usable(d.receiverUserId) || usable(d.toMemberId)}" is counted as ${rcpt.host ? 'you (the host)' : 'a guest'}`);
    }
    // ---- gifts ----
    gift(d, nameOf, receivedAt = Date.now()) {
        const o = this.opts();
        // The installed TikTok library sends the gift as d.gift (name, diamondCount, type). Older versions used d.giftDetails.
        const g = d.gift || d.giftDetails || {};
        const giftName = g.name || g.giftName || d.extendedGiftInfo?.name || 'a gift';
        if (giftName === 'a gift')
            this.log('warn', 'tiktok', `A gift arrived without a name. Fields received: ${Object.keys(d).join(', ')}`);
        const rawName = nameOf(d);
        const who = rawName || 'someone';
        const sender = this.senderKey(d, rawName);
        const rcpt = this.recipientOf(d, o.host);
        this._noteRecipient(d, rcpt);
        const streakable = (g.type ?? g.giftType) === 1 || g.combo === true;
        const key = `${sender}:${d.giftId ?? giftName}:${rcpt.id}`; // one streak per sender, gift and recipient
        const data = { receivedAt, giftName, count: d.repeatCount || d.comboCount || d.groupCount || 1, diamonds: g.diamondCount || 0 };
        const announce = (gd, why) => {
            const total = gd.diamonds * gd.count; // value in diamonds: price of one gift x how many were sent
            this.log('ok', 'tiktok', `Gift: ${who} sent ${gd.count} × ${gd.giftName}${rcpt.host ? '' : ` to ${rcpt.name || rcpt.id}`}, worth ${total} diamond${total === 1 ? '' : 's'} (${why})`);
            this._holdGift(sender, rawName, { ...gd, total, to: rcpt.host ? '' : rcpt.name, recipient: rcpt.id });
        };
        let s = this.streaks.get(key);
        if (!streakable)
            return announce(data, 'single gift');
        if (!d.repeatEnd) {
            if (s?.announced) {
                clearTimeout(s.timer);
                s = undefined;
            } // a new streak after an old one
            if (!s) {
                this.log('info', 'tiktok', `Gift streak started: ${who} sent ${giftName}. Waiting for the streak to end before speaking.`);
                s = { sender, receivedAt, firstAt: Date.now(), announced: false, last: data };
                this.streaks.set(key, s);
            }
            else
                clearTimeout(s.timer);
            data.receivedAt = s.receivedAt;
            s.last = data;
            const streak = s;
            streak.timer = setTimeout(() => {
                streak.announced = true;
                announce(streak.last, `TikTok sent no end-of-streak signal, spoke after ${o.streakFallbackMs / 1000}s of quiet`);
                streak.timer = setTimeout(() => this.streaks.delete(key), 60000); // remember it so a late end event is not spoken twice
            }, o.streakFallbackMs);
            return;
        }
        // repeatEnd: the streak is over
        if (s?.announced) {
            clearTimeout(s.timer);
            this.streaks.delete(key);
            return this.log('info', 'tiktok', `Late end-of-streak for ${giftName} from ${who} ignored (already spoken)`);
        }
        if (s) {
            data.receivedAt = s.receivedAt;
            clearTimeout(s.timer);
            this.streaks.delete(key);
            announce(data, `streak ended, ${Math.round((Date.now() - s.firstAt) / 100) / 10}s after the first tap`);
        }
        else
            announce(data, 'streak ended');
    }
    // A finished gift waits a moment in its sender's bucket, so a rush to several people can be told from single gifts.
    _holdGift(sender, rawName, item) {
        const o = this.opts();
        if (o.giftGatherMs <= 0 || o.rushRecipients === 0) {
            this.emitEvent('gift', rawName, { ...this._giftExtra(item), userId: sender });
            return this._release(sender);
        }
        let b = this.gifts.get(sender);
        if (!b) {
            b = { rawName, items: [], recipients: new Set(), firstAt: Date.now(), timer: undefined };
            this.gifts.set(sender, b);
        }
        b.items.push(item);
        b.recipients.add(item.recipient);
        clearTimeout(b.timer);
        const left = GIFT_MAX_MS - (Date.now() - b.firstAt);
        b.timer = setTimeout(() => this._flushGifts(sender), Math.max(0, Math.min(o.giftGatherMs, left)));
    }
    _giftExtra(i) { return { receivedAt: i.receivedAt, giftName: i.giftName, count: i.count, diamonds: i.diamonds, total: i.total, to: i.to }; }
    _flushGifts(sender) {
        const b = this.gifts.get(sender);
        if (!b)
            return;
        this.gifts.delete(sender);
        const o = this.opts();
        const people = b.recipients.size;
        if (o.rushRecipients > 0 && people >= o.rushRecipients) {
            const count = b.items.reduce((n, i) => n + i.count, 0), total = b.items.reduce((n, i) => n + i.total, 0);
            const names = [...new Set(b.items.map((i) => i.giftName))];
            this.log('ok', 'tiktok', `Gift rush: ${b.rawName || 'someone'} sent ${b.items.length} gifts worth ${total} diamond${total === 1 ? '' : 's'} to ${people} different people. One "gift rush" thank-you instead of ${b.items.length} separate ones.`);
            const receivedAt = b.items.reduce((first, i) => Math.min(first, i.receivedAt), b.firstAt);
            this.emitEvent('rush', b.rawName, { receivedAt, recipients: people, count, total, giftName: names.length === 1 ? names[0] : 'gifts' });
        }
        else {
            for (const i of b.items)
                this.emitEvent('gift', b.rawName, { ...this._giftExtra(i), userId: sender });
        }
        this._release(sender);
    }
    // ---- shares ----
    share(d, nameOf, receivedAt = Date.now()) {
        const o = this.opts();
        const who = nameOf(d);
        if (o.shareWaitMs <= 0)
            return this.emitEvent('share', who, { receivedAt, shares: 1 });
        const sender = this.senderKey(d, who);
        let b = this.shares.get(sender);
        if (!b) {
            b = { who, receivedAt, n: 0, firstAt: Date.now(), timer: undefined };
            this.shares.set(sender, b);
        }
        b.n++;
        clearTimeout(b.timer);
        const left = SHARE_MAX_MS - (Date.now() - b.firstAt);
        b.timer = setTimeout(() => this._flushShares(sender), Math.max(0, Math.min(o.shareWaitMs, left)));
    }
    _flushShares(sender) {
        const b = this.shares.get(sender);
        if (!b)
            return;
        this.shares.delete(sender);
        const o = this.opts();
        const power = o.powerShareAt > 0 && b.n >= o.powerShareAt;
        this.log('ok', 'tiktok', `${power ? 'Power share' : 'Share'}: ${b.who || 'someone'} shared ${b.n} time${b.n === 1 ? '' : 's'} (spoken once, after ${o.shareWaitMs / 1000}s of quiet${power ? `; ${o.powerShareAt} or more counts as power sharing` : ''})`);
        this.emitEvent(power ? 'powershare' : 'share', b.who, { receivedAt: b.receivedAt, shares: b.n });
    }
    // ---- comments: a gift is thanked before the same person's comment ----
    chat(d, nameOf, textOf, receivedAt = Date.now()) {
        const who = nameOf(d);
        const sender = this.senderKey(d, who);
        const send = () => this.emitEvent('chat', who, { receivedAt, text: textOf, userId: sender });
        if (!this._pending(sender))
            return send();
        const list = this.parked.get(sender) || [];
        list.push(send);
        this.parked.set(sender, list);
        if (!this.parkTimers.has(sender))
            this.parkTimers.set(sender, setTimeout(() => this._release(sender, true), PARK_MAX_MS));
        if (list.length > MAX_PARKED)
            list.shift()(); // far too many: let the oldest go rather than lose it
        this.log('info', 'tiktok', `Comment from ${who || 'someone'} held until their gift has been thanked, then read`);
    }
    _pending(sender) {
        if (this.gifts.has(sender))
            return true;
        for (const s of this.streaks.values())
            if (s.sender === sender && !s.announced)
                return true;
        return false;
    }
    // force: the wait is over even though a gift streak is still running
    _release(sender, force = false) {
        if (!force && this._pending(sender))
            return;
        clearTimeout(this.parkTimers.get(sender));
        this.parkTimers.delete(sender);
        const list = this.parked.get(sender);
        if (!list)
            return;
        this.parked.delete(sender);
        for (const send of list)
            send();
    }
    // Forget everything that is waiting (connection closed or changed).
    clear() {
        for (const s of this.streaks.values())
            clearTimeout(s.timer);
        for (const b of this.gifts.values())
            clearTimeout(b.timer);
        for (const b of this.shares.values())
            clearTimeout(b.timer);
        for (const t of this.parkTimers.values())
            clearTimeout(t);
        this.streaks.clear();
        this.gifts.clear();
        this.shares.clear();
        this.parked.clear();
        this.parkTimers.clear();
        this.hostIds.clear();
        this.recipSeen.clear(); // the next connection may be a different host
    }
}
exports.EventFlow = EventFlow;
