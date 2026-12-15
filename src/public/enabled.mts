interface Switches { rules: Record<string, { on: boolean }>; hidden: string[] }
// One on/off switch per kind of event (Joins, Gifts, Chat ...), shared by the "Show" chips on the Live tab and
// the switches under Messages. Off means off everywhere: not listed, not spoken, no sound.
//
// A platform's settings S look like { rules: { chat: { on, tpl, sound }, ... }, hidden: ['like', ...] }.
// rules[kind].on is the switch. `hidden` is kept as a mirror of "which kinds are off", so older saved files
// and anything that reads it still agree.

export const isEnabled = (S: Switches, kind: string) => !!S.rules?.[kind]?.on && !(S.hidden || []).includes(kind);

export function setEnabled(S: Switches, kind: string, on: boolean) {
  if (!S.rules?.[kind]) return;
  S.rules[kind].on = !!on;
  S.hidden ||= [];
  const i = S.hidden.indexOf(kind);
  if (on && i >= 0) S.hidden.splice(i, 1);
  if (!on && i < 0) S.hidden.push(kind);
}

// For settings saved before the two were joined: a kind is on only if it was both switched on and not hidden.
export function syncEnabled(S: Switches) {
  const hidden = new Set(Array.isArray(S.hidden) ? S.hidden : []);
  for (const k of Object.keys(S.rules || {})) S.rules[k].on = !!S.rules[k].on && !hidden.has(k);
  S.hidden = Object.keys(S.rules || {}).filter((k) => !S.rules[k].on);
  return S;
}
