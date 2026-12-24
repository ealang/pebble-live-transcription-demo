# Pebble Live Transcription

This drop-in streaming transcription window for Pebble watchapps uses the OpenAI Realtime API.

![Live transcription on Pebble Time 2 as words appear during dictation](docs/live-transcription.gif)

The watch streams audio to PebbleKit JS on the phone, which sends it to OpenAI and returns text over AppMessage.
Dictation survives notifications.

## Demo

Build with `npm ci` and `pebble build` for Pebble Time 2, Pebble 2 Duo or Pebble Round 2 (firmware 4.44.3+).
Set your OpenAI API key in the Pebble phone app and allow access to the watch microphone and `api.openai.com`.

During recording, **Select** opens review and **Back** cancels; in review, **Select** exits and **Back** records again.

## Integration

Copy `voice.{c,h}` and `voice_window.{c,h}` from [src/c](src/c), plus `voice.js` and `realtime_transcription.js` from [src/pkjs](src/pkjs).
Merge the `LIVE_VOICE_*` message keys, `enableMultiJS` and `WatchMicrophone` permission from [package.json](package.json).

- **Watch:** Call `voice_init()` once, `voice_record(handler, context)` per dictation and `voice_deinit()` at shutdown. If the host owns AppMessage, initialize with `voice_init_shared()` instead and forward the three callbacks in [voice.h](src/c/voice.h).
- **Phone:** Call `require('./voice').init({key, model, onEvent})` once. Supply a key getter; the model getter and event handler are optional. The module treats all microphone streams from this app as dictation.

## Event protocol

The watch handler receives `(event, text, context)`; the phone handler receives `(kind, text)`.

| Watch | Phone | Action |
| --- | --- | --- |
| `VoiceStarted` | `started` | Start a draft. |
| `VoiceText` | `text` | Append each fragment exactly as received. |
| `VoiceCompleted` | `completed` | Use the accumulated text, which may be empty. |
| `VoiceCancelled` | `cancelled` | Discard the draft. |
| `VoiceError` | `error` | Discard the draft and handle the error in `text`. |

There is no separate final transcript. Copy borrowed C text during the callback.
If `voice_record` returns false, expect no callbacks. Otherwise, wait for completion, cancellation or error before recording again, even if the window has closed.
See [main.c](src/c/main.c) for immediate dismissal while the last words arrive.
