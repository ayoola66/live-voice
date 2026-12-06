import test from 'node:test';
import assert from 'node:assert/strict';
import { foldFancy, clean, speakableName } from '../public/names.mjs';

// Built from code points so the test file does not depend on how an editor shows these letters.
const range = (start, text) => [...text].map((c) => String.fromCodePoint(start + c.charCodeAt(0) - 65)).join('');
const mathBold = (t) => range(0x1D400, t);          // 𝐄𝐥𝐥𝐚 style (upper only here)
const fullwidth = (t) => [...t].map((c) => String.fromCodePoint(c.charCodeAt(0) + 0xFEE0)).join('');

test('foldFancy turns fancy fonts back into plain letters', () => {
  assert.equal(foldFancy('𝓔𝓵𝓵𝓪'), 'Ella');                // math bold script
  assert.equal(foldFancy('𝔈𝔩𝔩𝔞'), 'Ella');                // fraktur
  assert.equal(foldFancy('𝔼𝕝𝕝𝕒'), 'Ella');                // double-struck
  assert.equal(foldFancy('𝗘𝗹𝗹𝗮'), 'Ella');                // sans bold
  assert.equal(foldFancy('𝙴𝚕𝚕𝚊'), 'Ella');                // monospace
  assert.equal(foldFancy('Ｅｌｌａ'), 'Ella');                // fullwidth
  assert.equal(foldFancy('Ⓔⓛⓛⓐ'), 'Ella');                // circled
  assert.equal(foldFancy('🄴🄻🄻🄰'), 'ELLA');               // squared
  assert.equal(foldFancy('🅴🅻🅻🅰'), 'ELLA');               // negative squared
  assert.equal(foldFancy('🅔🅛🅛🅐'), 'ELLA');               // negative circled
  assert.equal(foldFancy('ᴇʟʟᴀ'), 'ella');                // small caps
  assert.equal(foldFancy('𝟏𝟐𝟑'), '123');                  // bold digits
  assert.equal(foldFancy(fullwidth('Sam')), 'Sam');
  assert.equal(foldFancy(mathBold('SAM')), 'SAM');
});

test('foldFancy strips invisible characters and stacked marks', () => {
  assert.equal(foldFancy('E​l‍la'), 'Ella');
  assert.equal(foldFancy('﻿Ella'), 'Ella');
  assert.equal(foldFancy('E̷l̷l̷a̷'), 'Ella');             // struck through
  assert.equal(foldFancy('Z̸̢̛a̶̧l̷g̵o'), 'Zalgo');          // heaped marks
});

test('foldFancy keeps real accents and ordinary text as they are', () => {
  for (const s of ['José', 'Zoë', 'Chloé', 'Ñandú', 'Łukasz', 'Hello World', 'maria_92', 'Zoë'.normalize('NFD')]) {
    assert.equal(foldFancy(s), s.normalize('NFC'), s); // composed or decomposed, the accent stays
  }
  // A tone mark with no single-letter form is dropped: the voice cannot say it anyway.
  assert.equal(foldFancy('Ayọ̀'), 'Ayọ');
});

test('foldFancy swaps look-alike letters only inside a word that is otherwise Latin', () => {
  assert.equal(foldFancy('Аnna'), 'Anna');            // Cyrillic А + nna
  assert.equal(foldFancy('Sаm'), 'Sam');              // Cyrillic а in Sam
  assert.equal(foldFancy('Тум'), 'Тум'); // a fully Cyrillic word stays Cyrillic
});

test('clean folds fancy fonts, drops emoji and links, and shortens stretched letters', () => {
  assert.equal(clean('𝓗𝓮𝓵𝓵𝓸 🔥🔥 https://x.co/a heyyyyyy', 100), 'Hello heyy');
  assert.equal(clean('xX_Sam_Xx'), 'xX Sam Xx');
  assert.equal(clean('a'.repeat(50) + 'b', 10).length <= 10, true);
});

test('speakableName: ordinary and fancy names are spoken as plain letters', () => {
  assert.deepEqual(speakableName('Ada'), { ok: true, name: 'Ada', reason: '', changed: false });
  assert.deepEqual(speakableName('Tunde 🔥'), { ok: true, name: 'Tunde', reason: '', changed: false });
  const fancy = speakableName('𝓔𝓵𝓵𝓪');
  assert.equal(fancy.ok, true); assert.equal(fancy.name, 'Ella'); assert.equal(fancy.changed, true);
  assert.equal(speakableName('ⓈⓐⓂ').name, 'SaM');
  assert.equal(speakableName('José').name, 'José');
  assert.equal(speakableName('Аnna').name, 'Anna');
});

test('speakableName: a name made of fancy letters mixed with symbols keeps only what can be said', () => {
  assert.equal(speakableName('★彡 𝓔𝓵𝓵𝓪 彡★').name, 'Ella');
  assert.equal(speakableName('Maria ماريا').name, 'Maria');   // Latin part of a mixed-alphabet name
});

test('speakableName: names that cannot be said are refused with a reason', () => {
  assert.equal(speakableName('').ok, false);
  assert.equal(speakableName(undefined).reason, 'empty');
  assert.equal(speakableName('🔥🔥🔥').reason, 'empty');
  assert.equal(speakableName('user68465466').reason, 'default');
  assert.equal(speakableName('User_1234567').reason, 'default');
  assert.equal(speakableName('7457345').reason, 'default');   // digits only
  assert.equal(speakableName('ماريا').reason, 'unreadable');   // Arabic
  assert.equal(speakableName('王小明').reason, 'unreadable');   // Chinese
  assert.equal(speakableName('Дмитрий').reason, 'unreadable'); // Cyrillic
  assert.equal(speakableName('A').ok, false);                  // one letter is not a name
  assert.equal(speakableName('✿✿ ☆ ✿✿').ok, false);
});

test('speakableName never returns raw code points or hex, whatever it is given', () => {
  const nasty = ['𝕰𝖑𝖑𝖆', '🅰🅱🅲', 'ǝllɐ', '⒜⒝⒞', '\u{E0041}\u{E0042}', '𓂀𓂀', 'Ａｄａ​', '𝐀̶̶𝐝𝐚'];
  for (const s of nasty) {
    const r = speakableName(s);
    if (r.ok) assert.match(r.name, /^[\p{Script=Latin}\p{N}\p{Sc}\s'.,!?-]+$/u, `${s} -> ${r.name}`);
    else assert.equal(r.name, '');
  }
});

test('speakableName caps the length', () => {
  assert.ok(speakableName('Abcdefghij'.repeat(10), 24).name.length <= 24);
});

// ---- found in review
test('speakableName refuses upside-down text instead of passing IPA letters to the voice', () => {
  for (const s of ['ǝllɐ', 'ɯɐɹıɐ', 'ʍɐuuɐ']) assert.deepEqual([speakableName(s).ok, speakableName(s).reason], [false, 'unreadable'], s);
});

test('speakableName keeps a curly apostrophe as an apostrophe', () => {
  assert.equal(speakableName('O’Brien').name, "O'Brien");
  assert.equal(speakableName("D'Angelo").name, "D'Angelo");
});

test('speakableName says only ASCII digits (digits of other alphabets are dropped)', () => {
  assert.equal(speakableName('Anna ٣٤').name, 'Anna');
  assert.equal(speakableName('Mike_2024').name, 'Mike 2024');
  assert.equal(speakableName('50 Cent').name, '50 Cent');
});

test('speakableName gives a one-letter name its own reason', () => {
  for (const s of ['J', 'Ａ', 'Ñ']) assert.deepEqual([speakableName(s).ok, speakableName(s).reason], [false, 'short'], s);
});

// ---- from the live log: generated names with letters after the digits were welcomed by name
test('generated TikTok names are not spoken, including ones with letters on the end', () => {
  for (const s of ['user6981713278446AJ', 'user6475671716641', 'user1233593744282', 'user131276921569', 'User_1234567xyz', 'user 123456AB', 'USER98765432', '7457345']) {
    const r = speakableName(s);
    assert.deepEqual([r.ok, r.reason], [false, 'default'], s);
  }
});

test('real names that only look a bit like generated ones are still spoken', () => {
  for (const [s, said] of [['user2024fan', 'user2024fan'], ['username1234567', 'username1234567'], ['user12', 'user12'], ['user123456fans', 'user123456fans'], ['Userbob', 'Userbob'], ['Mike_2024', 'Mike 2024'], ['50 Cent', '50 Cent']]) {
    const r = speakableName(s);
    assert.deepEqual([r.ok, r.name], [true, said], s);
  }
});
