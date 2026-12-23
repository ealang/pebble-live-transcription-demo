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
  third of the preview from the beginning and adds `...`. The window has a
  1 KiB preview buffer. The demo
  separately saves the words for review.
- **Select** stops the microphone immediately. You don't have to wait for
  the last word to appear. The live preview stays visible while the phone
  drains the microphone and forwards the last incremental words.
  Review opens automatically with the accumulated text. **Back** cancels while
  recording or waiting; the demo never sends a message.
- In review, **Up / Down** page through the transcript wherever an arrow is
  shown. **Select** (checkmark) exits; **Back** starts a fresh recording.

A ten-minute safety timeout reports an error rather than an intentional finish.
The demo stores up to 16,383 UTF-8 bytes for review, then reports overflow
rather than displaying a partial review. This is not a limit on the recorder.

The screen uses the firmware’s unobstructed rectangle while recording; it
does not try to draw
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

To exercise the watch protocol and retries on a development machine with a C
compiler (no SDK required for this test):

    cc -Itest/watch test/watch/events.c -o /tmp/voice-test && /tmp/voice-test

## Reusing live dictation

The recording window displays one rolling preview. It never allocates a
transcript. Either host can listen to the same logical events. Collect text
on the watch, on the phone, or nowhere. See [main.c](src/c/main.c) and the
demo-only [review.c](src/c/review.c) for a watch-side example.

| Watch event | JS event | Meaning |
| --- | --- | --- |
| VoiceStarted | started | Clear any previous draft. |
| VoiceText | text | Append this UTF-8 fragment exactly, including whitespace. |
| VoiceFinished | finished | Intentional finish after the last fragment. Zero fragments is valid. |
| VoiceCancelled | cancelled | Discard the draft. |
| VoiceError | error | Discard the draft. Text explains the failure. |

The handler signature has changed since the original result-only API.

```c
#include "voice.h"

static void on_voice(VoiceEvent event, const char *text, void *context) {
  if (event == VoiceText) {
    // Consume or copy this fragment before returning.
  }
}

int main(void) {
  if (!voice_init()) return 1;
  voice_record(on_voice, NULL);
  app_event_loop();
  voice_deinit();
}
```

Call `voice_record(handler, context)` on the UI thread. It returns false without
events if busy, not initialized, or missing a handler. Otherwise Started is
synchronous, and the recording window closes before the terminal callback.
Text is borrowed for the callback only. `voice_stop()` and `voice_cancel()`
act like Select and Back. App shutdown with `voice_deinit()` suppresses further
watch callbacks.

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
  key: function() { return localStorage.getItem('my_openai_key'); },
  // Optional: supply a model() getter or observe the stream here.
  onEvent: function(kind, text, sessionId) {
    if (kind === 'text') {
      // Consume a fragment on the phone. No second transcript transfer.
    }
  }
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

### Ordering and delivery

- Normal starts open the microphone and send START in parallel. Use the
  recorder as the only microphone user in your app: the system doesn't give
  audio events a recording ID. The phone may buffer the beginning of a live
  stream before START, but discards a completed unclaimed stream.
- After a cancellation or error, the next invocation waits for a short phone
  handoff before starting its mic. This retires the old recording even if
  its CANCEL was stuck in a shared outbox. The handoff times out after 10 s.
- A notification stops the physical mic, not the logical recording. The
  recorder retries after focus returns, using the same ordered OpenAI stream.
  No additional Started event or intermediate Finished is exposed.
- Select freezes the preview but not the callbacks. STOP and the microphone
  end event may arrive in either order. The phone drains the audio and
  flushes text through the matching OpenAI completion, ignoring any rewritten
  transcript. Only incremental text is delivered; this cannot recover words
  present solely in a provider's replacement transcript.
- Each text packet has an index. The phone retries failed sends up to six
  attempts, without repeating JS callbacks. The watch ignores duplicates
  and checks for gaps and a matching end count. There is no full-text replay.
  The phone reports finished after the end marker is acknowledged.

This is not a distributed transaction. A lost connection, local error, late
cancellation or lost acknowledgment can produce different terminal outcomes
on the two sides. A transport ACK does not prove the watch accepted a result.
Before wiring the JS callback to an irreversible action, decide how to handle
those cases. This demo only reviews text locally.
