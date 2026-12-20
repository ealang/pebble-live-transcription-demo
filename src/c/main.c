#include "voice.h"
#include "review.h"

static void prv_record(void);

static void prv_done(VoiceStatus status, const char *text, void *context) {
  if (status == VoiceCancelled) return;
  review_show(*text ? text : "(no speech heard)", prv_record);
}

static void prv_record(void) {
  review_destroy();
  voice_record(prv_done, NULL);
}

int main(void) {
  if (!voice_init()) return 1;
  prv_record();
  app_event_loop();
  review_destroy();
  voice_deinit();
}
