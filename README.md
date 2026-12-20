# Transcription Streaming Demo

A small Pebble watchapp that shows live speech-to-text: talk, and the words
appear on the watch a few at a time while you are still talking.

The watch streams its microphone to the phone. PebbleKit JS on the phone passes
the audio to OpenAI's realtime transcription over a WebSocket and sends each
piece of text back to the watch for a rolling preview.
The app doesn’t save a recording or transcript to disk or send it to anyone else.

## Using it

- Open the app to start recording. The live screen stays blank until there
  are words to show, unless setup needs your attention.
- The live preview shows one screen of text. When it fills, it drops about a
  third of the preview from the beginning and adds `...`. Only a 1 KiB preview buffer is kept on the watch while talking.
- **Select** stops the microphone immediately. You don't have to wait for
  the last word to appear. The live preview stays visible while the phone
  finishes sending the audio and waits for OpenAI's final transcript.
  Review opens automatically with the final text. **Back** cancels while
  recording or waiting; the demo never sends a message.
- In review, **Up / Down** page through the transcript wherever an arrow is
  shown. **Select** (checkmark) exits; **Back** starts a fresh recording.

Recording stops automatically at ten minutes. The final result is limited to
16,383 UTF-8 bytes plus a terminator; longer results return an error. The screen uses the
firmware’s unobstructed rectangle while recording; it does not try to draw
around the mic icon. Round displays use Pebble’s built-in curved text layout.

## First-time setup

It needs a **Pebble Time 2, Pebble 2 Duo, or Pebble Round 2** on firmware
**4.44.3 or newer**, the current Pebble phone app, and your own OpenAI API key.

1. Install the `.pbw` and open the app's settings in the Pebble app. Paste your
   OpenAI API key and save. The key is kept on the phone only and is sent
   nowhere but OpenAI.
2. Open the app on the watch. The Pebble app has to allow it two things, and
   the watch says which one it is waiting for:
   - to use the watch microphone;
   - to reach `api.openai.com`.

   Allow each in the Pebble app; the watch carries on by itself once it can.

Other problems (no key, a rejected key, no connection) are shown on the watch
too; Back starts a new recording after you fix the issue.

## Settings

- **OpenAI API key** - required. The field never shows a saved key; leave it
  blank to keep the one saved, or use "Forget the key".
- **Transcription model** - optional, `gpt-live-transcribe` by default.

## Building

With the Pebble SDK:

    npm install
    pebble build

The phone side has tests that run against stand-ins for the Pebble app, the
network and OpenAI:

    node --test

## Reusing live dictation

The recorder is independent of the demo's review window. The app supplies
a callback, not a window, microphone session, transcript buffer or timer.
See [main.c](src/c/main.c) for the complete demo host.

```c
#include "voice.h"

static void done(VoiceStatus status, const char *text, void *context) {
  if (status == VoiceSuccess) {
    // Use text here, or copy it if you need it later.
  }
}

int main(void) {
  if (!voice_init()) return 1;
  voice_record(done, NULL);
  app_event_loop();
  voice_deinit();
}
```

Call `voice_record(done, context)` on the UI thread, e.g. in a button handler.
It pushes a recording window above the current window and returns immediately.
It returns false if not initialized, busy, or given no callback. Otherwise
the window closes before one callback (possibly immediate for setup errors).
Shutdown with `voice_deinit()` suppresses any pending callback.

| Status | Borrowed `text`, valid only during the callback |
| --- | --- |
| `VoiceSuccess` | Complete UTF-8 transcript, possibly an empty string |
| `VoiceCancelled` | NULL |
| `VoiceError` | Error explanation, never a partial transcript |

Select and Back are built in. `voice_stop()` and `voice_cancel()` do the same
things programmatically. Review, sending, or saving are up to the caller.
[review.c](src/c/review.c) copies the result to keep it while scrolling.

### One-time setup

1. Copy `src/c/voice.{c,h}` and `src/c/voice_window.{c,h}`. No artwork is
   needed for recording. Copy `src/pkjs/voice.js` and
   `src/pkjs/realtime_transcription.js` together.
2. In [package.json](package.json), merge the `LIVE_VOICE_*` entries into
   `pebble.messageKeys` and `WatchMicrophone` into `pebble.usesPermissions`.
   Use multi-JS and a supported platform. Reserve that prefix for voice.
   Let the SDK assign the numeric IDs; don't copy generated numbers.
3. Initialize the phone module once at startup. Use your existing settings
   or copy the demo's Clay setup in `index.js` and `config.json` (also needs
   `@rebble/clay`, `configurable`, and the two `OPENAI_*` settings keys).

```js
require('./voice').init({
  key: function() { return localStorage.getItem('my_openai_key'); }
  // Optional: also supply a model() getter.
});
```

Voice handles microphone retries, network permission guidance, streaming
and finalization. The user still needs to grant permissions in the phone app.
A refused microphone stream doesn't tell the watch why; the permission
hint is shown after repeated refusals, not a direct permission query.

### Sharing AppMessage with an existing app

Use `voice_init_shared()` **instead of** `voice_init()`. The host keeps its
handlers and opens AppMessage once (use at least 512 bytes in, 64 out).
Add one guard at the start of each existing callback:

```c
// Inbox received:
if (voice_inbox(iter)) return;

// Outbox sent:
if (voice_outbox_sent(iter)) return;

// Outbox failed:
if (voice_outbox_failed(iter, reason)) return;
```

Voice retries its own commands when the outbox is busy. The host must also
handle a busy outbox on its own sends. If you subscribe to unobstructed-area
changes, call `voice_layout()` in `did_change`; otherwise each preview update
also remeasures the available area. The phone module listens only for voice
commands. A host JS listener should ignore packets with `LIVE_VOICE_CMD`.

### What happens on Select

Audio uses the dedicated microphone stream, not AppMessage. The live text
is only a preview. Select freezes it, stops the mic, and waits for the phone
to finish draining the audio. The phone matches the final transcription to
the committed audio item. The first final chunk reports the full UTF-8 byte
length, so the watch allocates once. It checks chunk order, count and byte
length before reporting success. An empty result needs no allocation.
Missing chunks, timeout or allocation failure return an error. Session IDs
isolate late replies from a previous recording.
