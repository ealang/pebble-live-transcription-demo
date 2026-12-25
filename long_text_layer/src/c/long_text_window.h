#pragma once
#include <pebble.h>

typedef void (*LongTextWindowClosed)(void *context);

// One reader at a time. NULL font follows the watch's text size.
// A successful open copies text; Back or close calls the optional handler once.
bool long_text_window_open(const char *text, GFont font, LongTextWindowClosed closed, void *context);
bool long_text_window_append(const char *fragment);  // Keep the reading position.
bool long_text_window_set_text(const char *text);    // Replace and return to the top.
bool long_text_window_set_font(GFont font);          // NULL restores system sizing.
void long_text_window_close(void);
