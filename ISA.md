---
phase: climbing
progress: 11/12
principal_stated_goal: "I turn off certain activity, yet I can still hear all the voice. The one that shocked me the most was I actually disconnect. I clicked on disconnect. The disconnect notification tell me that it has been disconnected, but yet it's still working. And then when I join, it doesn't work in real time."
---

## Problem

The Live activity controls and connection state diverge from audio playback.

## Vision

Clicking an activity switch or Disconnect immediately changes what the listener hears.

## Out of Scope

Provider replacement and changes to message templates.

## Constraints

Use the existing Chrome session for UI verification and preserve support for both platforms.

## Goal

Make playback follow the live session and activity switches, cap startup history at thirty seconds, and offer an explicit gift voice.

> It should only just look at the last thirty seconds and start working from there, right?
> So there should be enough space to hold five minutes, no matter how fast or busy the chat is, right?

## Criteria

- [x] Disabling an activity stops its current and pending playback. Probe with a queued event and an active event.
- [x] Disconnect stops live audio and invalidates callbacks from the old connection. Probe while speaking and while connecting.
- [x] TikTok and YouTube accept at most thirty seconds of startup history. Probe timestamps around the cutoff.
- [x] Gifts share the default voice unless a gift voice is selected. Probe the settings and voice selection.
- [x] Anti: Delayed speech generation can restart canceled audio. Probe with a blocked generation request.
- [x] Activity and diagnostic history roll after five minutes, and overload keeps recent speech moving. Probe retention and pressure.

## Test Strategy

Use focused regression tests and the Live controls in Chrome.

## Features

Connection lifecycle, cancelable playback, and optional gift voice.

## Verification

- Activity switches and cancellation. Chrome showed a queued comment removed and an active gift cleared.
- Disconnect. The configured TikTok LIVE stopped with an empty queue in both Chrome tabs. Session-race cases passed in `test/server.e2e.test.js`.
- Startup cutoff. Exact 30-second boundaries passed against TikTok and YouTube provider fixtures.
- Voice. Chrome showed an independent gift selector and the original default selection was restored.
- Cancellation. A deferred synthesis probe completed both late success and late failure without playing audio.
- Retention and pressure. The diagnostic expiry test and a 10,000-event queue probe passed. A full two-hour live session was outside the verification window.

## Decisions

Activity and diagnostics retain up to five minutes and 5,000 rows. Speech holds up to 120 announcements and expires routine items after 30 seconds to keep pace with the live. Gifts retain priority and expire after five minutes.

## TikTok burst acknowledgements

- [x] Group nearby smaller gifts into one thank-you with up to four distinct names, prioritizing larger contributors. Probe a timed gift replay.
- [x] Give gifts at or above the individual cutoff priority, preserve named gift messages, and give gifts of 2,000 diamonds or more a value-based fallback. Probe a mixed burst.
- [x] Keep one acknowledgement for a sender gifting across the room. Probe a recipient rush.
- [x] Anti: Muting, disabling gifts, and disconnecting must not allow a held gift to speak later. Probe cancellation and playback pressure.

The mixed-burst regression covers name selection, priority, gift-specific wording, the diamond fallback, and canceling a held window. The slow-voice regression covers replacement under backlog. Chrome displayed all four acknowledgement paths with replayed TikTok events on an isolated server.

## Individual gift cutoff

- [ ] Sound & voice lets TikTok creators choose 100, 200, or 500 diamonds and remembers the choice after reload.
- [x] Anti: Older settings or an unsupported cutoff must not change the 500-diamond default. Probe default, saved, and exact-boundary values.

The build and 149 tests passed, including all three exact cutoff boundaries. An isolated settings API round trip returned the saved 200-diamond choice. Chrome verification is pending because the desktop browser service could not initialize after the app update.
