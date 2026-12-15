"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.validSettings = validSettings;
// Older settings omit fields. Validate supplied values before applying defaults.
const record = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const strings = (v) => Array.isArray(v) && v.every((s) => typeof s === 'string');
function fields(value, keys, type) {
    return keys.every((key) => !(key in value) || typeof value[key] === type);
}
function rule(r) {
    return record(r) && fields(r, ['name', 'tpl', 'sound'], 'string') &&
        fields(r, ['on', 'speak'], 'boolean') && (r.min === undefined || Number.isFinite(Number(r.min)));
}
function validSettings(s, reminderLimit = 140) {
    if (!record(s) || (s.schemaVersion !== undefined && s.schemaVersion !== 1))
        return false;
    const c = s.common === undefined ? {} : s.common;
    if (!record(c) || !fields(c, ['theme', 'voice', 'giftVoice', 'kokoroVoice', 'giftKokoroVoice'], 'string') ||
        !fields(c, ['skipDefaultNames', 'skipRepeatedChat'], 'boolean') ||
        (c.engine !== undefined && c.engine !== 'browser' && c.engine !== 'kokoro') ||
        (c.blockedWords !== undefined && !strings(c.blockedWords)))
        return false;
    for (const k of ['sfxVol', 'vol', 'rate']) {
        if (c[k] === undefined)
            continue;
        if (typeof c[k] !== "number" || !Number.isFinite(c[k]) || c[k] < 0 || c[k] > (k === 'rate' ? 10 : 1))
            return false;
    }
    for (const p of [s.tiktok, s.youtube]) {
        if (p === undefined)
            continue;
        if (!record(p) || (p.rules !== undefined && (!record(p.rules) || !Object.values(p.rules).every(rule))))
            return false;
        for (const list of [p.hidden, p.seenGifts])
            if (list !== undefined && !strings(list))
                return false;
        for (const rows of [p.giftRules, p.tiers])
            if (rows !== undefined && (!Array.isArray(rows) || !rows.every(rule)))
                return false;
        if (p.bursts !== undefined && (!record(p.bursts) || !Object.values(p.bursts).every(v => Number.isFinite(Number(v)))))
            return false;
        const r = p.reminder;
        if (r !== undefined && (p !== s.tiktok || !record(r) || typeof r.enabled !== 'boolean' ||
            typeof r.minutes !== 'number' || !Number.isInteger(r.minutes) || r.minutes < 2 || r.minutes > 60 ||
            typeof r.message !== 'string' || r.message.length > reminderLimit))
            return false;
    }
    return true;
}
