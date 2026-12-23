#pragma once

// Demo only: build scrollback a fragment at a time, then show it or an error.
void review_append(const char *text);
void review_show(const char *error, void (*again)(void));
void review_destroy(void);
