#include "voice.h"
#include "review.h"

static bool s_restart;
static void prv_record(void);

static void prv_again(void) {
  // Back in review can beat the last words. Keep a window on the stack
  // until the previous dictation releases the recorder.
  s_restart = true;
  if (!voice_cancel()) prv_record();
}

static void prv_event(VoiceEvent event, const char *text, void *context) {
  switch (event) {
    case VoiceStarted: break;
    case VoiceText: review_append(text); break;
    case VoiceCompleted:
    case VoiceCancelled:
      if (s_restart) prv_record();
      else if (event == VoiceCompleted) review_finish(NULL);
      else window_stack_pop_all(false);
      break;
    case VoiceError: review_finish(text); break;
  }
}

static void prv_record(void) {
  s_restart = false;
  review_destroy();
  if (review_open(prv_again)) {
    voice_record_with_policy(VoiceDismissOnStop, prv_event, NULL);
  }
}

int main(void) {
  app_touch_navigation_enable(true);
  if (!voice_init()) return 1;
  prv_record();
  app_event_loop();
  review_destroy();
  voice_deinit();
}
