#pragma once
#include <pebble.h>

typedef void (*TextWindowClosed)(void *context);

// One reader at a time. NULL font follows the watch's text size.
// A successful open copies text; Back or close calls the optional handler once.
bool text_window_open(const char *text, GFont font, TextWindowClosed closed, void *context);
bool text_window_append(const char *fragment);  // Keep the reading position.
bool text_window_set_text(const char *text);    // Replace and return to the top.
bool text_window_set_font(GFont font);          // NULL restores system sizing.
void text_window_close(void);
