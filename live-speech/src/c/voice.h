#pragma once

#include <pebble.h>

typedef enum { VoiceDismissOnCompletion, VoiceDismissOnStop } VoiceDismissal;
typedef enum { VoiceStarted, VoiceText, VoiceCompleted, VoiceCancelled, VoiceError } VoiceEvent;

// One dictation, including any notification pauses. Text is borrowed for the
// callback only (Text: UTF-8 fragment; Error: explanation; otherwise NULL).
typedef void (*VoiceHandler)(VoiceEvent event, const char *text, void *context);

// Optional borrowed font override. NULL restores the watch's text size.
void voice_set_font(GFont font);
GFont voice_get_font(void);

// Choose one at startup. Standalone owns AppMessage and unobstructed-area events.
// Shared leaves both services entirely under the host's control.
bool voice_init(void);
void voice_init_shared(void);
void voice_deinit(void);  // App shutdown: no callback.

// False without events if not initialized, busy or missing a handler.
// A local failure can precede Started. The terminal callback releases the
// recorder; closing the window does not. DismissOnStop needs a window below it.
bool voice_record(VoiceHandler handler, void *context);
bool voice_record_with_policy(VoiceDismissal policy, VoiceHandler handler, void *context);
void voice_stop(void);    // Select: stop the mic and drain the last words.
bool voice_cancel(void);  // Back: discard and await cleanup. False if already idle.

// Shared mode: forward these events before your own handlers. True means
// a voice packet, including late packets from earlier recordings.
bool voice_inbox(DictionaryIterator *iter);
bool voice_outbox_sent(DictionaryIterator *iter);
bool voice_outbox_failed(DictionaryIterator *iter, AppMessageResult reason);
void voice_layout(void);  // Forward unobstructed-area did_change if subscribed.
