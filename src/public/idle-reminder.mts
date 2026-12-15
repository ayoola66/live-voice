import { $, input, select } from './dom.mjs';
import type { buildSettings } from './settings.mjs';

type Options = {
  rule: ReturnType<typeof buildSettings>['tiktok']['reminder'];
  persist(): void;
  listening(): boolean;
  muted(): boolean;
  idle(): boolean;
  speak(message: string): void;
};

export function bindIdleReminder({ rule, persist, listening, muted, idle, speak }: Options) {
  const enabled = input('reminderOn');
  const minutes = select('reminderMinutes');
  const message = input('reminderMessage');
  const status = $('reminderStatus');
  enabled.checked = rule.enabled;
  for (let i = 2; i <= 60; i++) minutes.add(new Option(String(i), String(i)));
  minutes.value = String(rule.minutes);
  message.value = rule.message;

  let timer: number | undefined;
  function active() {
    return rule.enabled && rule.message.trim() && listening() && !muted();
  }
  function due() {
    timer = undefined;
    if (!active()) return;
    // Never put a stale prompt behind gifts or other queued speech.
    if (!idle()) {
      timer = window.setTimeout(due, 1000);
      return;
    }
    speak(rule.message.trim());
    restart();
  }
  function restart() {
    window.clearTimeout(timer);
    timer = undefined;
    if (active()) timer = window.setTimeout(due, rule.minutes * 60_000);
  }
  function sync() {
    restart();
    status.textContent = !rule.enabled ? 'Reminders are off.'
      : !rule.message.trim() ? 'Enter a message to start the timer.'
      : !listening() ? 'Starts when this tab connects to a TikTok live.'
      : muted() ? 'Paused while muted.'
      : 'Listening for taps and shares. StreamSay waits for a gap in playback.';
  }
  function update() {
    rule.enabled = enabled.checked;
    rule.minutes = Number(minutes.value);
    rule.message = message.value;
    sync();
    persist();
  }
  enabled.onchange = minutes.onchange = message.oninput = update;
  sync();
  return { sync, restart };
}
