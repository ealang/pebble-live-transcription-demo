// Minimal Pebble SDK stand-in for exercising the real watch state machine.
#pragma once
#include <stdbool.h>
#include <stdint.h>
#include <stdio.h>
#include <string.h>
#include <time.h>
typedef void *GFont;

enum {
  MESSAGE_KEY_LIVE_VOICE_STREAM, MESSAGE_KEY_LIVE_VOICE_EVENT,
  MESSAGE_KEY_LIVE_VOICE_INDEX, MESSAGE_KEY_LIVE_VOICE_TEXT,
  MESSAGE_KEY_LIVE_VOICE_END, KEYS
};
typedef union { int32_t int32; const char *cstring; } Value;
typedef struct { Value *value; } Tuple;
typedef struct { Tuple fields[KEYS]; Value values[KEYS]; } DictionaryIterator;
static Tuple *dict_find(DictionaryIterator *d, int key) {
  return d->fields[key].value ? &d->fields[key] : NULL;
}
static void dict_write_int32(DictionaryIterator *d, int key, int32_t n) {
  d->values[key].int32 = n;
  d->fields[key].value = &d->values[key];
}
static void dict_write_cstring(DictionaryIterator *d, int key, const char *text) {
  d->values[key].cstring = text;
  d->fields[key].value = &d->values[key];
}
typedef enum { APP_MSG_OK, BUSY } AppMessageResult;
static DictionaryIterator outgoing;
static bool busy;
static AppMessageResult app_message_outbox_begin(DictionaryIterator **out) {
  if (busy) return BUSY;
  outgoing = (DictionaryIterator){0};
  *out = &outgoing;
  return APP_MSG_OK;
}
static AppMessageResult app_message_outbox_send(void) { return APP_MSG_OK; }
#define app_message_open(in, out) APP_MSG_OK
#define app_message_register_inbox_received(fn) ((void)fn)
#define app_message_register_outbox_sent(fn) ((void)fn)
#define app_message_register_outbox_failed(fn) ((void)fn)
#define app_message_deregister_callbacks() ((void)0)
typedef struct { void (*did_change)(void *); } UnobstructedAreaHandlers;
#define unobstructed_area_service_subscribe(h,ctx) ((void)h)
#define unobstructed_area_service_unsubscribe() ((void)0)

typedef struct { int major, minor, patch; } WatchInfoVersion;
#define watch_info_get_firmware_version() ((WatchInfoVersion){4, 44, 3})
typedef void AppTimer(void *);
#define app_timer_register(ms, fn, data) (fn)
#define app_timer_cancel(t) ((void)0)
typedef enum { MicStreamStartOk, MicStreamStartErrBusy, MicStreamStartErrNotForeground } MicStreamStartResult;
typedef enum {
  MicStreamStopReasonFocusLost, MicStreamStopReasonInterrupted,
  MicStreamStopReasonPhone, MicStreamStopReasonError
} MicStreamStopReason;
typedef struct {
  void (*started)(void *);
  void (*stopped)(MicStreamStopReason, void *);
} MicStreamHandlers;
static MicStreamHandlers mic;
static int starts;
static MicStreamStartResult mic_stream_to_phone_start(MicStreamHandlers h, void *context) {
  mic = h;
  starts++;
  return MicStreamStartOk;
}
#define mic_stream_to_phone_stop() ((void)0)

static bool has_parent = true;
#define window_stack_get_top_window() (has_parent ? &has_parent : NULL)
