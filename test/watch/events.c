// Build on the host with: cc -Itest/watch test/watch/events.c -o /tmp/voice-test
#include <assert.h>
#include "../../src/c/voice.c"

static char events[256];
static bool visible;

bool voice_window_open(void) { return visible = true; }
void voice_window_close(void) { visible = false; }
void voice_window_hint(const char *hint) {}
void voice_window_append(const char *delta) { assert(visible); }
void voice_window_freeze(void) {}
void voice_layout(void) {}

static void event(VoiceEvent e, const char *text, void *ctx) {
  if (e == VoiceText) strcat(events, text);
  else {
    assert(!visible);
    const char *names[] = {"[", NULL, "]", "X", "!"};
    strcat(events, names[e]);
  }
}

static void receive(int session, int key, int number, const char *text) {
  DictionaryIterator d = {0};
  dict_write_int32(&d, MESSAGE_KEY_LIVE_VOICE_SESSION, session);
  dict_write_int32(&d, key, number);
  if (text) {
    dict_write_int32(&d, MESSAGE_KEY_LIVE_VOICE_TEXT, 0);
    d.values[MESSAGE_KEY_LIVE_VOICE_TEXT].cstring = text;
  }
  assert(voice_inbox(&d));
}

static void ack(int cmd) {
  assert(outgoing.values[MESSAGE_KEY_LIVE_VOICE_CMD].int32 == cmd);
  assert(voice_outbox_sent(&outgoing));
}

int main(void) {
  voice_init_shared();
  DictionaryIterator host = {0};
  assert(!voice_inbox(&host) && !voice_outbox_sent(&host));
  busy = true;
  assert(voice_record(event, NULL));
  assert(starts == 1 && !voice_record(event, NULL));
  busy = false;
  s_retry(NULL);
  assert(voice_outbox_failed(&outgoing, BUSY));
  s_retry(NULL);
  ack(CMD_START);
  mic.started(NULL);
  int first = s_session;
  receive(first, MESSAGE_KEY_LIVE_VOICE_INDEX, 0, "one");
  receive(first, MESSAGE_KEY_LIVE_VOICE_INDEX, 0, "duplicate");
  mic.stopped(MicStreamStopReasonFocusLost, NULL);
  s_mic_retry(NULL);
  mic.started(NULL);
  voice_stop();
  assert(outgoing.values[MESSAGE_KEY_LIVE_VOICE_STREAMS].int32 == 2);
  ack(CMD_STOP);
  receive(first, MESSAGE_KEY_LIVE_VOICE_INDEX, 1, " two");
  receive(first, MESSAGE_KEY_LIVE_VOICE_COUNT, 2, NULL);
  assert(!strcmp(events, "[one two]"));

  assert(voice_record(event, NULL));
  ack(CMD_START);
  busy = true;
  voice_cancel();
  assert(voice_record(event, NULL));
  assert(starts == 3); // no new mic until the cancelled stream has drained
  busy = false;
  s_retry(NULL);
  ack(CMD_RESTART);
  receive(s_session - 1, MESSAGE_KEY_LIVE_VOICE_ARMED, 1, NULL);
  assert(starts == 3);
  receive(s_session, MESSAGE_KEY_LIVE_VOICE_ARMED, 1, NULL);
  assert(starts == 4);
  receive(first, MESSAGE_KEY_LIVE_VOICE_INDEX, 0, "stale");
  receive(s_session, MESSAGE_KEY_LIVE_VOICE_INDEX, 1, "gap");
  assert(!strcmp(events, "[one two][X[!"));

  assert(voice_record(event, NULL));
  ack(CMD_CANCEL); // delayed ACK from the error above
  ack(CMD_RESTART);
  receive(s_session, MESSAGE_KEY_LIVE_VOICE_ARMED, 1, NULL);
  voice_stop();
  ack(CMD_STOP);
  receive(s_session, MESSAGE_KEY_LIVE_VOICE_COUNT, 1, NULL);
  assert(!strcmp(events, "[one two][X[![!"));
  voice_deinit();
}
