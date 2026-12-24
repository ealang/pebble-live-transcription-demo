#pragma once

#include <stdbool.h>

// Demo only: put review under the recorder so Select reveals it immediately.
bool review_open(void (*again)(void));
void review_append(const char *text);
void review_finish(const char *error);
void review_destroy(void);
