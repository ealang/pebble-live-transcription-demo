#include "voice.h"
#include "voice_window.h"

#define MAX_SESSION_MS (10 * 60 * 1000)
#define FINISH_MS 24000
#define HANDOFF_MS 10000
#define CMD_START 1
#define CMD_STOP 2
#define CMD_CANCEL 3
#define CMD_RESTART 4

static enum { Off, Standalone, Shared } s_mode;
static enum { Idle, Recording, Finishing } s_state;
static VoiceHandler s_handler;
static void *s_context;
static int32_t s_session;
static AppTimer *s_deadline, *s_retry, *s_mic_retry;
static bool s_mic_requested;
static unsigned s_refusals;
static time_t s_mic_started;
static char s_phone_hint[120];

static int32_t s_chunks, s_streams;
static bool s_restart, s_waiting;

static void prv_cancel_timer(AppTimer **timer) {
  if (*timer) app_timer_cancel(*timer);
  *timer = NULL;
}

// Only one command may be outstanding. Keep START ahead of STOP even if
// Select is pressed while the host owns the outbox or START needs a retry.
static int32_t s_pending;
static bool s_sending;
static unsigned s_cancel_retries;

static void prv_send(void *context);

static void prv_retry(void) {
  if (s_pending == CMD_CANCEL && ++s_cancel_retries > 5) s_pending = 0;
  if (s_pending && !s_retry) s_retry = app_timer_register(500, prv_send, NULL);
}

static void prv_send(void *context) {
  s_retry = NULL;
  if (!s_pending || s_sending) return;
  DictionaryIterator *iter;
  if (app_message_outbox_begin(&iter) != APP_MSG_OK) {
    prv_retry();
    return;
  }
  dict_write_int32(iter, MESSAGE_KEY_LIVE_VOICE_CMD, s_pending);
  dict_write_int32(iter, MESSAGE_KEY_LIVE_VOICE_SESSION, s_session);
  if (s_pending == CMD_STOP) dict_write_int32(iter, MESSAGE_KEY_LIVE_VOICE_STREAMS, s_streams);
  s_sending = app_message_outbox_send() == APP_MSG_OK;
  if (!s_sending) prv_retry();
}

static void prv_command(int32_t command) {
  prv_cancel_timer(&s_retry);
  s_pending = command;
  s_cancel_retries = 0;
  prv_send(NULL);
}

static bool prv_delivery(DictionaryIterator *iter, bool ok) {
  Tuple *cmd = dict_find(iter, MESSAGE_KEY_LIVE_VOICE_CMD);
  if (!cmd) return false;
  Tuple *session = dict_find(iter, MESSAGE_KEY_LIVE_VOICE_SESSION);
  if (!s_sending || !session) return true;
  s_sending = false;
  // A previous recording's ACK must never clear a new command.
  if (s_session == session->value->int32 && s_pending == cmd->value->int32) {
    if (!ok) {
      prv_retry();
      return true;
    }
    bool starting = s_pending == CMD_START || s_pending == CMD_RESTART;
    s_pending = starting && s_state == Finishing ? CMD_STOP : 0;
  }
  prv_send(NULL);
  return true;
}

bool voice_outbox_sent(DictionaryIterator *iter) {
  return prv_delivery(iter, true);
}

bool voice_outbox_failed(DictionaryIterator *iter, AppMessageResult reason) {
  return prv_delivery(iter, false);
}

static void prv_stop_mic(void) {
  prv_cancel_timer(&s_mic_retry);
  if (s_mic_requested) mic_stream_to_phone_stop();
  s_mic_requested = false;
}

static void prv_finish(VoiceEvent event, const char *error) {
  if (s_state == Idle) return;
  s_state = Idle;
  prv_cancel_timer(&s_deadline);
  prv_stop_mic();
  // A new START can supersede a queued CANCEL. Only this path needs a
  // handoff before opening the mic; the ordinary path stays parallel.
  s_restart = event != VoiceFinished;
  prv_command(s_restart ? CMD_CANCEL : 0);
  voice_window_close();

  VoiceHandler handler = s_handler;
  s_handler = NULL;
  if (handler) handler(event, error, s_context);
}

static void prv_error(const char *why) {
  prv_finish(VoiceError, why);
}

void voice_cancel(void) {
  prv_finish(VoiceCancelled, NULL);
}

static void prv_timeout(void *context) {
  s_deadline = NULL;
  if (s_state == Finishing) prv_error("Transcription timed out.");
  else prv_error(s_waiting ? "Recorder restart timed out." : "Recording time limit reached.");
}

void voice_stop(void) {
  if (s_state != Recording) return;
  s_state = Finishing;
  voice_window_freeze();
  prv_stop_mic();
  prv_cancel_timer(&s_deadline);
  s_deadline = app_timer_register(FINISH_MS, prv_timeout, NULL);
  if (!s_deadline) {
    prv_error("Could not wait for the transcript.");
    return;
  }
  if (s_pending != CMD_START && s_pending != CMD_RESTART) prv_command(CMD_STOP);
}

// A refusal can mean either that JS is starting or permission is missing.
// After about four seconds show guidance and continue trying more slowly.
static void prv_hint(void) {
  voice_window_hint(s_refusals >= 12 ? "Allow the watch microphone in the Pebble app" : s_phone_hint);
}

static void prv_mic_try(void *context);

static void prv_mic_later(void) {
  s_mic_retry = app_timer_register(s_refusals >= 12 ? 1000 : 300, prv_mic_try, NULL);
  if (!s_mic_retry) prv_error("Could not retry microphone.");
}

static void prv_mic_started(void *context) {
  s_streams++;
  s_mic_started = time(NULL);
  voice_window_hint(s_phone_hint);
}

static void prv_mic_stopped(MicStreamStopReason reason, void *context) {
  s_mic_requested = false;
  if (s_state != Recording) return;
  // A phone may accept the stream, then immediately close it for permission.
  if (s_mic_started && time(NULL) - s_mic_started >= 2) s_refusals = 0;
  s_mic_started = 0;
  if (reason != MicStreamStopReasonFocusLost && ++s_refusals >= 12) prv_hint();
  prv_mic_later();
}

static void prv_mic_try(void *context) {
  s_mic_retry = NULL;
  if (s_state != Recording) return;
  MicStreamStartResult result = mic_stream_to_phone_start(
      (MicStreamHandlers){.started = prv_mic_started, .stopped = prv_mic_stopped}, NULL);
  if (result == MicStreamStartOk) {
    s_mic_requested = true;
  } else if (result == MicStreamStartErrBusy || result == MicStreamStartErrNotForeground) {
    // Resume after a popup without replacing the host's focus handler.
    prv_mic_later();
  } else {
    prv_error("Could not start microphone.");
  }
}

bool voice_record(VoiceHandler handler, void *context) {
  if (s_mode == Off || s_state != Idle || !handler) return false;
  s_state = Recording;
  s_session++;
  s_handler = handler;
  s_chunks = s_streams = 0;
  s_waiting = s_restart;
  s_context = context;
  s_refusals = 0;
  s_mic_started = 0;
  s_phone_hint[0] = '\0';

  int32_t session = s_session;
  handler(VoiceStarted, NULL, context);
  if (s_session != session || s_state != Recording) return true;
  WatchInfoVersion v = watch_info_get_firmware_version();
  if (v.major < 4 || (v.major == 4 && (v.minor < 44 || (v.minor == 44 && v.patch < 3)))) {
    prv_error("This needs watch firmware 4.44.3 or newer.");
  } else if (!voice_window_open()) {
    prv_error("Could not open recorder.");
  } else if (!(s_deadline = app_timer_register(s_waiting ? HANDOFF_MS : MAX_SESSION_MS, prv_timeout, NULL))) {
    prv_error("Could not start recording timer.");
  } else {
    prv_command(s_waiting ? CMD_RESTART : CMD_START);
    if (!s_waiting) prv_mic_try(NULL);
  }
  return true;
}

bool voice_inbox(DictionaryIterator *iter) {
  if (dict_find(iter, MESSAGE_KEY_LIVE_VOICE_READY)) {
    if (s_state == Recording) prv_command(s_waiting ? CMD_RESTART : CMD_START);
    else if (s_state == Finishing && !s_pending) prv_command(CMD_STOP);
    return true;
  }
  Tuple *session = dict_find(iter, MESSAGE_KEY_LIVE_VOICE_SESSION);
  if (!session) return false;
  if (s_state == Idle || session->value->int32 != s_session) return true;

  Tuple *error = dict_find(iter, MESSAGE_KEY_LIVE_VOICE_ERROR);
  Tuple *hint = dict_find(iter, MESSAGE_KEY_LIVE_VOICE_HINT);
  Tuple *text = dict_find(iter, MESSAGE_KEY_LIVE_VOICE_TEXT);
  Tuple *index = dict_find(iter, MESSAGE_KEY_LIVE_VOICE_INDEX);
  Tuple *count = dict_find(iter, MESSAGE_KEY_LIVE_VOICE_COUNT);
  if (error) {
    prv_error(error->value->cstring);
  } else if (dict_find(iter, MESSAGE_KEY_LIVE_VOICE_ARMED)) {
    if (s_waiting && s_state == Recording) {
      s_waiting = false;
      prv_cancel_timer(&s_deadline);
      s_deadline = app_timer_register(MAX_SESSION_MS, prv_timeout, NULL);
      if (s_deadline) prv_mic_try(NULL);
      else prv_error("Could not start recording timer.");
    }
  } else if (s_state == Finishing && count) {
    if (count->value->int32 != s_chunks) prv_error("Missing transcript text.");
    else prv_finish(VoiceFinished, NULL);
  } else if (text) {
    // A retry after a lost ACK must not duplicate words. A gap is an error.
    if (!index || index->value->int32 > s_chunks) prv_error("Missing transcript text.");
    else if (index->value->int32 == s_chunks) {
      s_chunks++;
      if (s_state == Recording) voice_window_append(text->value->cstring);
      s_handler(VoiceText, text->value->cstring, s_context);
    }
  } else if (s_state == Recording && hint) {
    snprintf(s_phone_hint, sizeof(s_phone_hint), "%s", hint->value->cstring);
    prv_hint();
  }
  return true;
}

static void prv_received(DictionaryIterator *iter, void *ctx) { voice_inbox(iter); }
static void prv_sent(DictionaryIterator *iter, void *ctx) { voice_outbox_sent(iter); }
static void prv_failed(DictionaryIterator *iter, AppMessageResult reason, void *ctx) {
  voice_outbox_failed(iter, reason);
}
static void prv_layout(void *ctx) { voice_layout(); }

void voice_init_shared(void) {
  if (s_mode != Off) return;
  s_session = (int32_t)(time(NULL) & 0x3fffffff);
  s_mode = Shared;
}

bool voice_init(void) {
  if (s_mode != Off) return false;
  if (app_message_open(512, 64) != APP_MSG_OK) return false;
  voice_init_shared();
  s_mode = Standalone;
  app_message_register_inbox_received(prv_received);
  app_message_register_outbox_sent(prv_sent);
  app_message_register_outbox_failed(prv_failed);
  unobstructed_area_service_subscribe((UnobstructedAreaHandlers){.did_change = prv_layout}, NULL);
  return true;
}

void voice_deinit(void) {
  s_handler = NULL;
  voice_cancel();
  prv_cancel_timer(&s_retry);
  s_pending = 0;
  s_sending = false;
  if (s_mode == Standalone) {
    unobstructed_area_service_unsubscribe();
    app_message_deregister_callbacks();
  }
  s_mode = Off;
}
