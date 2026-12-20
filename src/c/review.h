#pragma once

// Demo only. The review window copies the borrowed result.
void review_show(const char *text, void (*again)(void));
void review_destroy(void);
