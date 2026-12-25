#include "voice.h"
#include "voice_window.h"

#define MAX_SESSION_MS (10 * 60 * 1000)
#define FINISH_MS 24000
#define CANCEL_MS 8000

static enum { Off, Standalone, Shared } s_mode;
static enum { Idle, Recording, Finishing, Cancelling } s_state;
static VoiceHandler s_handler;
static VoiceDismissal s_dismissal;
static void *s_context;
// Private wire state. A notification changes neither the session nor the
// sequence of text packets. Count accepted starts to guard against an end
// command overtaking the last resumed stream.
static int32_t s_session, s_serial, s_starts, s_last_session;
static bool s_has_parent, s_cleanup_pending;
static AppTimer *s_deadline, *s_retry, *s_mic_retry;
static bool s_mic_requested;
static bool s_cold_start = true;

static void prv_cancel_timer(AppTimer **timer) {
  if (*timer) app_timer_cancel(*timer);
  *timer = NULL;
}

// Only an explicit end needs a command. A transport ACK is not completion.
static int32_t s_pending_id, s_pending_starts;
static const char *s_pending;
static unsigned s_attempts;
static bool s_sending;

static void prv_send(void *context) {
  s_retry = NULL;
  if (!s_pending || !s_pending_id || s_sending) return;
  if (s_attempts++ >= 6) {
    s_pending = NULL;
    return;
  }
  DictionaryIterator *iter;
  if (app_message_outbox_begin(&iter) == APP_MSG_OK) {
    dict_write_int32(iter, MESSAGE_KEY_LIVE_VOICE_STREAM, s_pending_id);
    dict_write_int32(iter, MESSAGE_KEY_LIVE_VOICE_INDEX, s_pending_starts);
    dict_write_cstring(iter, MESSAGE_KEY_LIVE_VOICE_END, s_pending);
    s_sending = app_message_outbox_send() == APP_MSG_OK;
  }
  if (!s_sending) s_retry = app_timer_register(500, prv_send, NULL);
}

static void prv_reason(const char *reason) {
  prv_cancel_timer(&s_retry);
  s_pending = reason;
  s_pending_id = s_session;
  s_pending_starts = s_starts;
  s_attempts = 0;
  prv_send(NULL);
}

static bool prv_delivery(DictionaryIterator *iter, bool ok) {
  Tuple *reason = dict_find(iter, MESSAGE_KEY_LIVE_VOICE_END);
  Tuple *id = dict_find(iter, MESSAGE_KEY_LIVE_VOICE_STREAM);
  if (!reason || !id) return false;
  s_sending = false;
  if (s_pending && id->value->int32 == s_pending_id &&
      !strcmp(reason->value->cstring, s_pending)) {
    if (ok) s_pending = NULL;
    else {
      s_retry = app_timer_register(500, prv_send, NULL);
      return true;
    }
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
  s_cold_start = false;
  prv_cancel_timer(&s_deadline);
  prv_stop_mic();
  voice_window_close();

  VoiceHandler handler = s_handler;
  s_handler = NULL;
  s_last_session = s_session;
  if (handler) handler(event, error, s_context);
}

static void prv_error(const char *why) {
  // Don't feed a fresh recording into an orphaned phone session after a
  // radio failure. A late terminal packet releases this safety guard.
  s_cleanup_pending = s_session || s_starts;
  if (s_session) prv_reason("error");
  prv_finish(VoiceError, why);
}

static void prv_timeout(void *context) {
  s_deadline = NULL;
  if (s_state == Recording) prv_error("Recording time limit reached.");
  else if (s_state == Cancelling) prv_error("Cancellation timed out.");
  else prv_error("Transcription timed out.");
}

static void prv_end(bool cancel) {
  if (s_state == Recording && !s_session && !s_starts && !s_mic_requested) {
    // Busy mic or cold-start retry: there was no accepted stream to drain.
    prv_finish(cancel ? VoiceCancelled : VoiceCompleted, NULL);
    return;
  }
  s_state = cancel ? Cancelling : Finishing;
  prv_stop_mic();
  // Only Select reveals the result. On Back, keep the current view until
  // cleanup is acknowledged so the host can exit without flashing review.
  if (!cancel) {
    if (s_has_parent && s_dismissal == VoiceDismissOnStop) voice_window_close();
    else voice_window_finalizing();
  }
  prv_cancel_timer(&s_deadline);
  s_deadline = app_timer_register(cancel ? CANCEL_MS : FINISH_MS, prv_timeout, NULL);
  if (!s_deadline) {
    prv_error("Could not wait for the phone.");
    return;
  }
  // Select or Back can beat the first phone packet. prv_send waits for its ID.
  prv_reason(cancel ? "cancel" : "finish");
}

void voice_stop(void) {
  if (s_state == Recording) prv_end(false);
}

bool voice_cancel(void) {
  if (s_state == Idle) return false;
  if (s_state != Cancelling) prv_end(true);
  return true;
}

static void prv_mic_try(void *context);

static void prv_mic_later(uint32_t delay_ms) {
  s_mic_retry = app_timer_register(delay_ms, prv_mic_try, NULL);
  if (!s_mic_retry) prv_error("Could not retry microphone.");
}

static void prv_mic_started(void *context) {
  s_cold_start = false;
  s_starts++;
}

static void prv_mic_stopped(MicStreamStopReason reason, void *context) {
  s_mic_requested = false;
  if (s_state != Recording) return;
  if (reason == MicStreamStopReasonFocusLost || reason == MicStreamStopReasonInterrupted) {
    prv_mic_later(300);
  } else if (reason == MicStreamStopReasonPhone) {
    // At launch the phone can refuse setup before it registers the JS
    // companion. Try once more, never after a stream has started.
    if (s_cold_start && !s_session) {
      s_cold_start = false;
      prv_mic_later(750);
      return;
    }
    prv_error("Microphone stream unavailable. Check phone connection and mic permission.");
  } else {
    prv_error("Microphone failed.");
  }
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
    prv_mic_later(300);
  } else {
    prv_error("Could not start microphone.");
  }
}

bool voice_record(VoiceHandler handler, void *context) {
  return voice_record_with_policy(VoiceDismissOnCompletion, handler, context);
}

bool voice_record_with_policy(VoiceDismissal policy, VoiceHandler handler, void *context) {
  if (s_mode == Off || s_state != Idle || !handler) return false;
  if (s_cleanup_pending) {
    handler(VoiceError, "Phone cleanup not confirmed. Reopen the app.", context);
    return true;
  }
  s_state = Recording;
  s_handler = handler;
  s_dismissal = policy;
  s_session = s_serial = s_starts = 0;
  s_has_parent = window_stack_get_top_window() != NULL;
  if (!s_pending_id) s_pending = NULL;
  s_context = context;

  WatchInfoVersion v = watch_info_get_firmware_version();
  if (v.major < 4 || (v.major == 4 && (v.minor < 44 || (v.minor == 44 && v.patch < 3)))) {
    prv_error("This needs watch firmware 4.44.3 or newer.");
  } else if (!voice_window_open()) {
    prv_error("Could not open recorder.");
  } else if (!(s_deadline = app_timer_register(MAX_SESSION_MS, prv_timeout, NULL))) {
    prv_error("Could not start recording timer.");
  } else {
    prv_mic_try(NULL);
  }
  return true;
}

bool voice_inbox(DictionaryIterator *iter) {
  Tuple *tag = dict_find(iter, MESSAGE_KEY_LIVE_VOICE_STREAM);
  Tuple *event = dict_find(iter, MESSAGE_KEY_LIVE_VOICE_EVENT);
  Tuple *index = dict_find(iter, MESSAGE_KEY_LIVE_VOICE_INDEX);
  Tuple *body = dict_find(iter, MESSAGE_KEY_LIVE_VOICE_TEXT);
  if (!tag || !event || !index) return false;
  int32_t id = tag->value->int32;
  const char *kind = event->value->cstring;
  const char *text = body ? body->value->cstring : NULL;
  if (id <= 0) return true;
  bool terminal = !strcmp(kind, "completed") || !strcmp(kind, "cancelled") || !strcmp(kind, "error");
  if (s_state == Idle) {
    if (s_cleanup_pending && (!s_last_session || id == s_last_session)) {
      s_last_session = s_session = id;
      if (terminal) s_cleanup_pending = false;
      else if (!strcmp(kind, "started")) prv_reason("error");
    }
    return true;
  }
  if (id == s_last_session) return true;
  if (!s_session) {
    if (strcmp(kind, "started") || index->value->int32 != 1) {
      s_session = id;
      if (terminal) prv_finish(VoiceError, "Missing start of transcript.");
      else prv_error("Missing start of transcript.");
      return true;
    }
    s_session = id;
    if (s_pending && !s_pending_id) {
      s_pending_id = id;
      prv_send(NULL);
    }
  }
  if (id != s_session || index->value->int32 <= s_serial) return true;
  if (index->value->int32 != s_serial + 1) {
    if (terminal) prv_finish(VoiceError, "Missing transcript text.");
    else prv_error("Missing transcript text.");
    return true;
  }
  s_serial = index->value->int32;
  if (!strcmp(kind, "started")) {
    if (s_serial == 1) s_handler(VoiceStarted, NULL, s_context);
  } else if (!strcmp(kind, "text") && text) {
    if (s_state == Recording) voice_window_append(text);
    s_handler(VoiceText, text, s_context);
  } else if (!strcmp(kind, "completed") && (s_state == Finishing || s_state == Cancelling)) {
    prv_finish(VoiceCompleted, NULL);
  } else if (!strcmp(kind, "cancelled") && s_state == Cancelling) {
    prv_finish(VoiceCancelled, NULL);
  } else if (!strcmp(kind, "error")) {
    prv_finish(VoiceError, text ? text : "Transcription failed.");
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
  if (s_state != Idle) {
    if (s_session) prv_reason("cancel");
    prv_finish(VoiceCancelled, NULL);
  }
  prv_cancel_timer(&s_retry);
  s_pending = NULL;
  s_sending = false;
  if (s_mode == Standalone) {
    unobstructed_area_service_unsubscribe();
    app_message_deregister_callbacks();
  }
  s_mode = Off;
}
