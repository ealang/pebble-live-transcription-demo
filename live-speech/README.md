# Live Speech

The watch streams audio to PebbleKit JS, which sends it to OpenAI and returns text over AppMessage. Dictation survives notifications.

## Demo

Run `npm ci` and `pebble build` here for Pebble Time 2, Pebble 2 Duo or Pebble Round 2 (firmware 4.44.3+). Set your OpenAI key in the Pebble phone app and allow access to the watch microphone and `api.openai.com`.

**Select** opens review and **Back** cancels; in review, **Select** exits and **Back** records again.

## Integration

Copy `voice.{c,h}` and `voice_window.{c,h}` from [src/c](src/c/), plus `voice.js` and `realtime_transcription.js` from [src/pkjs](src/pkjs/). Merge the `LIVE_VOICE_*` keys, `enableMultiJS` and `WatchMicrophone` permission from [package.json](package.json).

- **Watch:** Call `voice_init()` once, `voice_record(handler, context)` per dictation and `voice_deinit()` at shutdown. If you own AppMessage, use `voice_init_shared()` and forward the three callbacks in [voice.h](src/c/voice.h).
- **Phone:** Call `require('./voice').init({key, model, onEvent})` once. Supply a key getter; the model getter and event handler are optional. All microphone streams from this app count as dictation.

The window uses Gothic Bold at the watch's preferred text size. Override with `voice_set_font(font)` or pass NULL to restore the default.

The watch receives `(event, text, context)`; the phone receives `(kind, text)`.

| Watch | Phone | Action |
| --- | --- | --- |
| `VoiceStarted` | `started` | Start a draft. |
| `VoiceText` | `text` | Append each fragment as received. |
| `VoiceCompleted` | `completed` | Use the draft, which may be empty. |
| `VoiceCancelled` | `cancelled` | Discard the draft. |
| `VoiceError` | `error` | Discard the draft and handle the error in `text`. |

Copy borrowed C text during the callback. There is no separate final transcript. If `voice_record` returns false, expect no callbacks. Otherwise wait for a terminal event before recording again, even if [the window has closed](src/c/main.c).
