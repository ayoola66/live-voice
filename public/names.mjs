// Turning names and comments into text a voice can say. Plain functions, no page needed, so they can be tested.
// Fancy-font letters that Unicode's own compatibility rules do not turn back into plain ones.
const SMALL_CAPS = { 'ᴀ': 'a', 'ʙ': 'b', 'ᴄ': 'c', 'ᴅ': 'd', 'ᴇ': 'e', 'ꜰ': 'f', 'ɢ': 'g', 'ʜ': 'h', 'ɪ': 'i', 'ᴊ': 'j', 'ᴋ': 'k', 'ʟ': 'l', 'ᴍ': 'm', 'ɴ': 'n', 'ᴏ': 'o', 'ᴘ': 'p', 'ꞯ': 'q', 'ʀ': 'r', 'ꜱ': 's', 'ᴛ': 't', 'ᴜ': 'u', 'ᴠ': 'v', 'ᴡ': 'w', 'ʏ': 'y', 'ᴢ': 'z' };
// Letters from other alphabets that look exactly like Latin ones. Only swapped inside a word that also has real Latin letters.
const LOOKALIKES = { 'а': 'a', 'е': 'e', 'о': 'o', 'р': 'p', 'с': 'c', 'х': 'x', 'у': 'y', 'і': 'i', 'ј': 'j', 'ѕ': 's', 'ԁ': 'd', 'һ': 'h', 'ԛ': 'q', 'ԝ': 'w',
    'А': 'A', 'В': 'B', 'Е': 'E', 'К': 'K', 'М': 'M', 'Н': 'H', 'О': 'O', 'Р': 'P', 'С': 'C', 'Т': 'T', 'Х': 'X', 'І': 'I', 'Ј': 'J', 'Ѕ': 'S',
    'Α': 'A', 'Β': 'B', 'Ε': 'E', 'Ζ': 'Z', 'Η': 'H', 'Ι': 'I', 'Κ': 'K', 'Μ': 'M', 'Ν': 'N', 'Ο': 'O', 'Ρ': 'P', 'Τ': 'T', 'Υ': 'Y', 'Χ': 'X', 'ο': 'o', 'ν': 'v' };
const inRange = (cp, from, to) => cp >= from && cp <= to;
const letterAt = (cp, base, upper) => String.fromCharCode((upper ? 65 : 97) + cp - base);
// "𝓔𝓵𝓵𝓪", "Ｅｌｌａ", "ⓔⓛⓛⓐ", "🅴🅻🅻🅰" and "ᴇʟʟᴀ" all become "Ella". Anything with no plain-letter form is left as it was.
export function foldFancy(input) {
    let s = String(input ?? '').normalize('NFKC'); // math bold/script/double-struck, fullwidth, circled, squared, superscript...
    s = s.replace(/[\u200b-\u200f\u202a-\u202e\u2060-\u2064\ufeff\u00ad]/g, ''); // invisible characters
    // biome-ignore lint/suspicious/noMisleadingCharacterClass: strip individual combining code points after normalization, not complete graphemes.
    s = s.replace(/[\u0300-\u036f\u0483-\u0489\u20d0-\u20ff\ufe20-\ufe2f]/g, ''); // stacked or struck-through marks that did not join a letter
    let out = '';
    for (const ch of s) {
        const cp = ch.codePointAt(0);
        if (SMALL_CAPS[ch])
            out += SMALL_CAPS[ch];
        else if (inRange(cp, 0x1F150, 0x1F169))
            out += letterAt(cp, 0x1F150, true); // negative circled A-Z
        else if (inRange(cp, 0x1F170, 0x1F189))
            out += letterAt(cp, 0x1F170, true); // negative squared A-Z
        else
            out += ch;
    }
    // Mixed-alphabet words: "Аnna" with a Cyrillic А is meant to be Latin. A word fully in one other alphabet is left alone.
    return out.replace(/[\p{L}\p{N}]+/gu, (word) => /\p{Script=Latin}/u.test(word) && /[\p{Script=Cyrillic}\p{Script=Greek}]/u.test(word) ? [...word].map((c) => LOOKALIKES[c] ?? c).join('') : word);
}
// Drops links, emoji and symbols, shortens stretched letters, and caps the length. Fancy fonts are folded first.
export function clean(s, max = 200) {
    return foldFancy(s)
        .replace(/[‘’ʼ]/g, "'") // O’Brien keeps its apostrophe
        .replace(/https?:\/\/\S+/g, '')
        .replace(/[^\p{L}\p{N}\p{Sc}\s'.,!?-]/gu, ' ') // drop emoji and symbols, keep currency signs
        .replace(/[_]+/g, ' ')
        .replace(/(.)\1{3,}/g, '$1$1') // "heyyyyyy" -> "heyy"
        .replace(/\s+/g, ' ').trim().slice(0, max);
}
// TikTok gives accounts with no chosen name a name like "user68465466", sometimes with a couple of letters on the end
// ("user6981713278446AJ"). Names that are only digits count too. A real name like "user2024fan" or "username1234567" does not.
const DEFAULT_NAME = /^(?:(?:user[\s_-]?)?\d{4,}|user[\s_-]?\d{6,}[a-z]{0,3})$/i;
// The name as the voice should say it.
//   ok:false means "do not say this name" (reason: empty, default, unreadable).
//   Letters from alphabets the voice cannot read (Arabic, Chinese, ...) are dropped; a name left with
//   fewer than 2 Latin letters is not readable at all.
export function speakableName(raw, max = 24) {
    const original = String(raw ?? '').trim();
    if (!original)
        return { ok: false, name: '', reason: 'empty', changed: false };
    if (DEFAULT_NAME.test(original))
        return { ok: false, name: '', reason: 'default', changed: false };
    const cleaned = clean(original, 200);
    // Only plain Latin letters, ASCII digits and currency signs can be said. Upside-down text (ǝllɐ) uses IPA letters
    // that no voice reads as a name, so a name containing them is refused rather than half-read.
    if (/[ɐ-ʯ]/.test(cleaned))
        return { ok: false, name: '', reason: 'unreadable', changed: false };
    const readable = cleaned.replace(/[^\p{Script=Latin}0-9\p{Sc}\s'.,!?-]/gu, ' ').replace(/\s+/g, ' ').trim().slice(0, max);
    const latinLetters = (readable.match(/\p{Script=Latin}/gu) || []).length;
    if (latinLetters === 1)
        return { ok: false, name: '', reason: 'short', changed: false }; // one letter is not a name
    if (latinLetters < 2)
        return { ok: false, name: '', reason: /\p{L}/u.test(cleaned) ? 'unreadable' : 'empty', changed: false };
    if (DEFAULT_NAME.test(readable))
        return { ok: false, name: '', reason: 'default', changed: false };
    // "changed" = the name was written in a fancy font and we converted it back, worth a line in the Log
    const changed = original.normalize('NFC') !== original.normalize('NFKC') || foldFancy(original) !== original.normalize('NFKC');
    return { ok: true, name: readable, reason: '', changed };
}
