#pragma once

#include <pebble.h>

typedef enum { VoiceStarted, VoiceText, VoiceFinished, VoiceCancelled, VoiceError } VoiceEvent;

// One Started, zero or more Text, then Finished, Cancelled or Error.
// Text is a borrowed UTF-8 fragment (Error: explanation; other events: NULL).
typedef void (*VoiceHandler)(VoiceEvent event, const char *text, void *context);

// Choose one at startup. Standalone owns AppMessage and unobstructed-area events.
// Shared leaves both services entirely under the host's control.
bool voice_init(void);
void voice_init_shared(void);
void voice_deinit(void);  // App shutdown: no callback.

// Returns false without events if not initialized, busy or missing a handler.
// Started is synchronous. The window closes before the terminal callback.
bool voice_record(VoiceHandler handler, void *context);
void voice_stop(void);    // Select: stop the mic and drain the last words.
void voice_cancel(void);  // Back: cancel even while draining.

// Shared mode: forward these events before your own handlers. True means
// a voice packet, including late packets from earlier recordings.
bool voice_inbox(DictionaryIterator *iter);
bool voice_outbox_sent(DictionaryIterator *iter);
bool voice_outbox_failed(DictionaryIterator *iter, AppMessageResult reason);
void voice_layout(void);  // Forward unobstructed-area did_change if subscribed.
