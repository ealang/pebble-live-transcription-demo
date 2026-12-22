# Live dictation: integration plan

Review baseline: `911362d`. These are proposed changes, not the current API.
Keep the demo host small: start dictation, handle the result, optionally review.
Keep the watch window and protocol private. Standalone and shared AppMessage
hosts should call the same recorder. Review and application actions stay outside.

Already working: one 1 KiB rolling preview, frozen on Select, audio drain and
committed-item matching, one exact-size allocation for the watch result,
chunk order/count/byte validation and a separate review window. Keep those
guarantees, including successful empty text, Back to cancel and no successful
partial result. Existing tests cover the phone transport; add repeatable
watch-side tests, not just manual emulator checks.

## 1. Fix session boundaries and final delivery first

Reported in integration review; reproduce as regression tests before fixes.

- **Cancel and immediately restart while the outbox is busy.** A new START
  can overwrite a pending CANCEL; audio may enter the old session. Serialize
  teardown/start or make the new start explicitly retire the old run. Cover
  stale ACKs, callbacks, audio and retries. A cancelled run must never send.
- **Audio before START.** The phone currently buffers unclaimed audio so
  the opening syllable survives a late START. That can also pull unrelated
  microphone data into the next recording. Independent mic use isn't a
  primary use case, but fixing session boundaries should address both.
  Evaluate a session-tagged phone ARMED reply before starting the mic, not
  just a transport ACK or the existing global READY. Handle stale stream
  tails and cancel-before-armed. Measure startup latency and first-word loss;
  don't just drop early audio without coordinating the watch.
- **Prioritize finals and errors.** On STOP discard queued live updates for
  that run and suppress their delayed retries. Let an in-flight send settle
  safely. Don't discard host traffic or final chunks. Exercise a backlog
  and a failed preview ACK; final delivery must not wait on obsolete text.

Test a shared host that owns the outbox, rejects a START and receives unrelated
traffic. Cover missing/duplicate chunks, stale sessions, mismatched UTF-8 byte
counts, over-limit text, empty text, errors, timeout and Back while finishing.
Run the JS suite, build emery/flint/gabbro, then check on hardware.

## 2. Choose the result destination and finish the JS API

- Keep watch delivery as the default. Preserve `voice_record(done, context)`
  where possible; consider a separate options entry point for phone delivery.
- Phone mode uses the same preview and controls, but no final text transfer
  or result allocation on the watch. Define explicit success/empty/cancel/error
  semantics; no transcript on the watch must not imply no speech.
- Build on `voice.js` key/model getters and the provider's optional retention.
  Offer a JS result callback with text and session-bound app metadata. Capture
  destination/reply IDs at start, never from current selection. Decide how to
  pass a small bounded payload; a watch callback's C pointer is local only.
- Candidate handshake: STOP → result ready → automatic watch accept → JS
  callback → completion. Define the cancellation cut-off, duplicate suppression,
  timeout and lost-ACK behavior before triggering side effects. No extra tap.
  Release drafts on cancellation, supersession, failure and completion.
  Distinguish transcription success from success of the host's network send.

## 3. Validate in a real messaging host

Integrate into the Pebblegram fork after the above. Use the same six component
files unchanged: voice.c/.h, voice_window.c/.h, voice.js, realtime_transcription.js.
Remove duplicate session management. Keep direct compose, long-press voice
quote reply to the original message, signatures, message-length policy,
account settings and native dictation fallback. No review or "Finishing"
screen. Check coexistence with the host's JS send queue, manifest permissions
and shared AppMessage callbacks. Verify one send per acceptance, none on
empty/cancel/error. Leave Telegram policy in the host.
