#pragma once

#include <stdbool.h>

// Private to voice.c. The live window never holds the final transcript.
bool voice_window_open(void);
void voice_window_hint(const char *hint);
void voice_window_append(const char *delta);
void voice_window_freeze(void);
void voice_window_close(void);
