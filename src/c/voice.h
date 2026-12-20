#pragma once

#include <pebble.h>

typedef enum { VoiceSuccess, VoiceCancelled, VoiceError } VoiceStatus;

// Success: UTF-8 transcript (possibly ""). Error: explanation. Cancelled: NULL.
// The string is borrowed until the callback returns; copy it to keep it.
typedef void (*VoiceDone)(VoiceStatus status, const char *text, void *context);

// Choose one at startup. Standalone owns AppMessage and unobstructed-area events.
// Shared leaves both services entirely under the host's control.
bool voice_init(void);
void voice_init_shared(void);
void voice_deinit(void);  // App shutdown: no callback.

// False if not initialized, already recording, or done is NULL. Otherwise
// exactly one callback, possibly immediately on setup failure.
bool voice_record(VoiceDone done, void *context);
void voice_stop(void);    // Select: stop the mic and wait for the final text.
void voice_cancel(void);  // Back: discard even a pending final result.

// Shared mode: forward these events before your own handlers. True means
// a voice packet, including late packets from earlier recordings.
bool voice_inbox(DictionaryIterator *iter);
bool voice_outbox_sent(DictionaryIterator *iter);
bool voice_outbox_failed(DictionaryIterator *iter, AppMessageResult reason);
void voice_layout(void);  // Forward unobstructed-area did_change if subscribed.
