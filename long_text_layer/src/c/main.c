#include "long_text_window.h"

static const char s_text[] =
    "Long Text Layer\n\n"
    "Scroll down with the buttons or swipe on a touch screen. Try a quick flick, "
    "then stop halfway through a paragraph.\n\n"
    "A long document can be slow to scroll if the watch has to lay out every "
    "word from the beginning each time you move.\n\n"
    "Instead, this reader asks Pebble how many words fit on two lines. "
    "It saves where those words start in the text and how far down the page "
    "they appear, then repeats for the next two lines.\n\n"
    "When you scroll, only the blocks that overlap the screen need to be drawn. "
    "You can stop in the middle of a line because each block is part of one "
    "continuous document, not a separate page.\n\n"
    "The reader can also append text as it arrives. If a new fragment finishes "
    "a word, the reader lays out the last block again without starting over.\n\n"
    "Try scrolling back up. The first paragraph should feel just as smooth as "
    "the last.\n\n"
    "End of the page.";

int main(void) {
#ifdef _PBL_API_EXISTS_app_touch_navigation_enable
  app_touch_navigation_enable(true);
#endif
  if (!long_text_window_open(s_text, NULL, NULL, NULL)) return 1;
  app_event_loop();
  long_text_window_close();
  return 0;
}
