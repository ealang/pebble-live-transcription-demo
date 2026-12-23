# Live dictation: integration status

The demo now uses the streaming API in [README.md](README.md). This supersedes
the original proposal for a second final-result transfer and a choice of
watch or phone destination. The host chooses where to accumulate incremental
text by subscribing to events. The voice component has no review or send policy.

## Checks for the demo

- Run the JS tests and the host C test described in the README. Build emery,
  flint and gabbro. Test the actual microphone separately on hardware.
- Press Select before the last word appears. Check the words in review, then
  go Back and verify that a fresh recording starts without the old draft.
- Trigger a notification mid-sentence. Confirm one review containing both
  sides of the interruption in order. Check a quick stop just after resume.
- Check an empty recording, a long rolling preview, missing permissions and
  a broken connection. Measure startup and stop delay on a real watch.

## Follow-up decisions

- Keep sequence numbers, bounded retries and an end count as the baseline.
  Decide whether a gap should ever trigger replay rather than an error.
  Measure how often a provider supplies text only in the ignored final rewrite.
- The initial microphone stream has no exposed ID. Simultaneous independent
  host microphone use is not supported. Test cold starts and rapid restarts
  before adding more synchronization to the ordinary startup path.
- Before automatically sending from a phone callback, define the cancellation
  cutoff, behavior on a lost end ACK and duplicate prevention. Bind the chat
  and original reply target at the start, not from a later selection.

## Later: validate in Pebblegram

Copy the six component files unchanged: voice.c/.h, voice_window.c/.h,
voice.js and realtime_transcription.js. Keep direct compose, long-press
quote reply, signatures, length policy, account settings, shared messaging
and native dictation fallback in the host. No review or finishing screen.
Check one send per accepted draft and none on empty/cancel/error. This
integration and any firmware work are outside the current demo change.
