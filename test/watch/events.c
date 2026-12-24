// Build on the host with: cc -Itest/watch test/watch/events.c -o /tmp/voice-test
#include <assert.h>
#include "../../src/c/voice.c"

static char events[256];
static bool visible, finalizing;

bool voice_window_open(void) { return visible = true; }
void voice_window_close(void) { visible = finalizing = false; }
void voice_window_append(const char *delta) { assert(visible); }
void voice_window_finalizing(void) { assert(visible); finalizing = true; }
void voice_layout(void) {}

static void event(VoiceEvent e, const char *text, void *ctx) {
  static const char *names[] = {"[", NULL, "]", "X", "!"};
  if (e != VoiceText && e != VoiceStarted) assert(!visible);
  if (e == VoiceError) assert(text && *text && s_state == Idle && !s_mic_retry);
  strcat(events, e == VoiceText ? text : names[e]);
}

static void receive(int id, int n, const char *kind, const char *text) {
  DictionaryIterator d = {0};
  dict_write_int32(&d, MESSAGE_KEY_LIVE_VOICE_STREAM, id);
  dict_write_int32(&d, MESSAGE_KEY_LIVE_VOICE_INDEX, n);
  dict_write_cstring(&d, MESSAGE_KEY_LIVE_VOICE_EVENT, kind);
  if (text) dict_write_cstring(&d, MESSAGE_KEY_LIVE_VOICE_TEXT, text);
  assert(voice_inbox(&d));
}

static void ack(int id, const char *why) {
  assert(outgoing.values[MESSAGE_KEY_LIVE_VOICE_STREAM].int32 == id);
  assert(!strcmp(outgoing.values[MESSAGE_KEY_LIVE_VOICE_END].cstring, why));
  assert(voice_outbox_sent(&outgoing));
}

int main(int argc, char **argv) {
  voice_init_shared();
  DictionaryIterator host = {0};
  assert(!voice_inbox(&host) && !voice_outbox_sent(&host));
  busy = true;
  assert(voice_record(event, NULL));
  assert(starts == 1 && !voice_record(event, NULL));
  assert(!s_pending); // no start command
  // On cold launch, the first request may beat the phone companion.
  mic.stopped(MicStreamStopReasonPhone, NULL);
  assert(s_mic_retry && visible && !events[0]);
  s_mic_retry(NULL);
  assert(starts == 2 && !s_mic_retry);
  if (argc > 1) {
    // A persistent refusal is still terminal, never a permission loop.
    mic.stopped(MicStreamStopReasonPhone, NULL);
    assert(!strcmp(events, "!"));
    voice_deinit();
    return 0;
  }
  mic.started(NULL);
  receive(1, 1, "started", NULL);
  receive(1, 2, "text", "one");
  receive(1, 2, "text", "duplicate");
  mic.stopped(MicStreamStopReasonFocusLost, NULL);
  assert(!s_pending && s_mic_retry && visible);
  s_mic_retry(NULL);
  assert(starts == 3);
  mic.started(NULL);
  receive(1, 3, "text", " two");
  assert(!strcmp(events, "[one two"));
  voice_stop();
  assert(visible && finalizing && s_retry);
  busy = false;
  s_retry(NULL);
  assert(voice_outbox_failed(&outgoing, BUSY));
  s_retry(NULL);
  assert(outgoing.values[MESSAGE_KEY_LIVE_VOICE_INDEX].int32 == 2);
  ack(1, "finish");
  assert(!voice_record(event, NULL));
  receive(1, 4, "text", " tail");
  receive(1, 5, "completed", NULL);
  receive(1, 5, "completed", NULL);
  assert(!strcmp(events, "[one two tail]"));

  // Back stops capture immediately but keeps review covered until cleanup.
  events[0] = 0;
  assert(voice_record_with_policy(VoiceDismissOnStop, event, NULL));
  receive(2, 1, "started", NULL);
  busy = true;
  assert(voice_cancel());
  assert(visible && !finalizing && !s_mic_requested && !voice_record(event, NULL));
  busy = false;
  s_retry(NULL);
  ack(2, "cancel");
  assert(visible && !voice_record(event, NULL) && starts == 4);
  receive(2, 2, "text", "queued"); // emitted before the phone saw Back
  receive(2, 3, "cancelled", NULL);
  assert(!visible && !strcmp(events, "[queuedX") && !voice_cancel());

  // A short press can precede even the first phone packet.
  assert(voice_record_with_policy(VoiceDismissOnStop, event, NULL));
  voice_stop();
  assert(!visible && !finalizing);
  receive(2, 3, "cancelled", NULL);
  receive(3, 1, "started", NULL);
  ack(3, "finish");
  receive(3, 2, "text", "last");
  assert(!voice_record(event, NULL));
  receive(3, 3, "completed", NULL);
  assert(!strcmp(events, "[queuedX[last]"));

  events[0] = 0;
  assert(voice_record(event, NULL));
  voice_cancel();
  assert(!voice_record(event, NULL));
  receive(4, 1, "started", NULL);
  ack(4, "cancel");
  receive(4, 2, "cancelled", NULL);
  assert(!strcmp(events, "[X"));

  // Cancel can supersede an in-flight finish (including its late NACK).
  assert(voice_record(event, NULL));
  receive(5, 1, "started", NULL);
  voice_stop();
  assert(visible && finalizing);
  voice_cancel();
  assert(voice_outbox_failed(&outgoing, BUSY));
  ack(5, "cancel");
  assert(visible && !voice_record(event, NULL));
  receive(5, 2, "cancelled", NULL);
  assert(!strcmp(events, "[X[X"));

  // Without another window the app would exit before hearing back.
  has_parent = false;
  assert(voice_record(event, NULL));
  receive(6, 1, "started", NULL);
  voice_cancel();
  assert(visible);
  ack(6, "cancel");
  receive(6, 2, "cancelled", NULL);
  assert(!visible && !strcmp(events, "[X[X[X"));
  has_parent = true;

  // A gap, timeout or phone failure must not produce a successful result.
  events[0] = 0;
  assert(voice_record(event, NULL));
  receive(7, 1, "started", NULL);
  receive(7, 3, "text", "gap");
  ack(7, "error");
  receive(7, 4, "error", "after gap");
  assert(!strcmp(events, "[!"));
  assert(voice_record(event, NULL));
  receive(8, 1, "started", NULL);
  voice_cancel();
  ack(8, "cancel");
  s_deadline(NULL);
  ack(8, "error");
  int before = starts;
  assert(voice_record(event, NULL));
  assert(starts == before && s_cleanup_pending);
  assert(!strcmp(events, "[![!!"));
  events[0] = 0;
  receive(8, 2, "cancelled", NULL);
  assert(!s_cleanup_pending);
  assert(!events[0]);
  assert(voice_record(event, NULL));
  mic.stopped(MicStreamStopReasonPhone, NULL);
  assert(!strcmp(events, "!"));
  assert(voice_record(event, NULL));
  mic.started(NULL);
  receive(9, 1, "started", NULL);
  mic.stopped(MicStreamStopReasonPhone, NULL);
  ack(9, "error");
  receive(9, 2, "error", "late error");
  assert(!strcmp(events, "![!"));
  assert(voice_record(event, NULL));
  receive(10, 1, "started", NULL);
  receive(10, 2, "error", "Network permission denied");
  assert(!s_mic_requested && !strcmp(events, "![![!"));
  voice_deinit();
}
