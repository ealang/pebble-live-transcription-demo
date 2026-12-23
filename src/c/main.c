#include "voice.h"
#include "review.h"

static void prv_record(void);

// Only this demo wants scrollback. A display-only host can ignore VoiceText.
static void prv_event(VoiceEvent event, const char *text, void *context) {
  switch (event) {
    case VoiceStarted: review_destroy(); break;
    case VoiceText: review_append(text); break;
    case VoiceFinished: review_show(NULL, prv_record); break;
    case VoiceCancelled: review_destroy(); break;
    case VoiceError: review_show(text, prv_record); break;
  }
}

static void prv_record(void) {
  voice_record(prv_event, NULL);
}

int main(void) {
  if (!voice_init()) return 1;
  prv_record();
  app_event_loop();
  review_destroy();
  voice_deinit();
}
