#include "voice.h"
#include "voice_window.h"

#define ROUND_INSET 8
#define PREFIX "... "

static GFont s_override;
static Window *s_window;
static TextLayer *s_live_layer;
static char s_preview[1024];
static bool s_clipped, s_finalizing;

GFont voice_get_font(void) {
  if (s_override) return s_override;
  switch (preferred_content_size()) {
    case PreferredContentSizeSmall: return fonts_get_system_font(FONT_KEY_GOTHIC_14_BOLD);
    case PreferredContentSizeLarge: return fonts_get_system_font(FONT_KEY_GOTHIC_24_BOLD);
    case PreferredContentSizeExtraLarge: return fonts_get_system_font(FONT_KEY_GOTHIC_28_BOLD);
    default: return fonts_get_system_font(FONT_KEY_GOTHIC_18_BOLD);
  }
}

void voice_set_font(GFont font) {
  s_override = font;
  if (s_live_layer) {
    text_layer_set_font(s_live_layer, voice_get_font());
    voice_layout();
  }
}

static GRect prv_live_frame(void) {
  Layer *root = window_get_root_layer(s_window);
  GRect frame = layer_get_unobstructed_bounds(root);
  // The firmware keeps the entire mic strip outside this rectangle, even
  // after its icon shrinks. Use the rectangle rather than lay out a notch.
  const int side = 5;
  frame.origin.x += side;
  frame.origin.y += 2;
  const int inset = side * 2;
  frame.size.w = frame.size.w > inset ? frame.size.w - inset : 1;
  frame.size.h = frame.size.h > 4 ? frame.size.h - 4 : 1;
  return frame;
}

// Make space in place. Prefer a nearby word break, but always advance at
// least one UTF-8 character, even for scripts without spaces.
static void prv_trim(void) {
  char *body = s_preview + (s_clipped ? sizeof(PREFIX) - 1 : 0);
  size_t n = strlen(body);
  size_t cut = n / 3;
  if (!cut) cut = 1;
  while ((body[cut] & 0xc0) == 0x80) cut++;
  for (size_t i = cut; i < n && i < cut + 24; i++) {
    if (body[i] == ' ' || body[i] == '\n') {
      cut = i + 1;
      break;
    }
  }
  memmove(s_preview + sizeof(PREFIX) - 1, body + cut, n - cut + 1);
  memcpy(s_preview, PREFIX, sizeof(PREFIX) - 1);
  s_clipped = true;
}

void voice_layout(void) {
  if (!s_live_layer) return;
  Layer *layer = text_layer_get_layer(s_live_layer);
  // Center status text in the same layer. After Select, use the full screen
  // so the label doesn't move when the system mic banner disappears.
  GRect frame = s_finalizing ? layer_get_bounds(window_get_root_layer(s_window)) : prv_live_frame();
  layer_set_frame(layer, frame);
  if (s_finalizing) {
    text_layer_set_text_alignment(s_live_layer, GTextAlignmentCenter);
    text_layer_set_text(s_live_layer, "Finalizing...");
    int height = text_layer_get_content_size(s_live_layer).h;
    if (height < frame.size.h) {
      frame.origin.y += (frame.size.h - height) / 2;
      layer_set_frame(layer, frame);
    }
    return;
  }
  if (!s_preview[0]) return;
  text_layer_set_text_alignment(s_live_layer, PBL_IF_ROUND_ELSE(GTextAlignmentCenter, GTextAlignmentLeft));

  // Measure with the same font and circular flow as the final drawing.
  text_layer_set_size(s_live_layer, GSize(frame.size.w, frame.size.h + 48));
  for (;;) {
    text_layer_set_text(s_live_layer, s_preview);
    if (strlen(s_preview) <= sizeof(PREFIX) + 4 ||
        text_layer_get_content_size(s_live_layer).h <= frame.size.h) break;
    prv_trim();
  }
  layer_set_frame(layer, frame);
}

void voice_window_append(const char *delta) {
  // One delta is bounded by the 512-byte inbox. Even a malformed oversized
  // preview must not abort dictation or overwrite the buffer.
  size_t add = strlen(delta);
  if (add > 512) return;
  while (strlen(s_preview) + add >= sizeof(s_preview)) prv_trim();
  memcpy(s_preview + strlen(s_preview), delta, add + 1);
  voice_layout();
}

void voice_window_finalizing(void) {
  s_finalizing = true;
  voice_layout();
}

static void prv_select(ClickRecognizerRef recognizer, void *context) {
  voice_stop();
}

static void prv_back(ClickRecognizerRef recognizer, void *context) {
  voice_cancel();
}

static void prv_click_config(void *context) {
  window_single_click_subscribe(BUTTON_ID_SELECT, prv_select);
  window_single_click_subscribe(BUTTON_ID_BACK, prv_back);
}

static void prv_load(Window *window) {
  s_live_layer = text_layer_create(prv_live_frame());
  if (!s_live_layer) return;
  text_layer_set_font(s_live_layer, voice_get_font());
  text_layer_set_background_color(s_live_layer, GColorClear);
  layer_add_child(window_get_root_layer(window), text_layer_get_layer(s_live_layer));
#if defined(PBL_ROUND)
  text_layer_enable_screen_text_flow_and_paging(s_live_layer, ROUND_INSET);
#endif
  voice_layout();
}

static void prv_unload(Window *window) {
  if (s_live_layer) text_layer_destroy(s_live_layer);
  s_live_layer = NULL;
}

bool voice_window_open(void) {
  s_window = window_create();
  if (!s_window) return false;
  s_clipped = s_finalizing = false;
  s_preview[0] = '\0';
  window_set_window_handlers(s_window, (WindowHandlers){.load = prv_load, .unload = prv_unload});
  window_set_click_config_provider(s_window, prv_click_config);
  window_stack_push(s_window, true);
  return s_live_layer != NULL;
}

void voice_window_close(void) {
  if (!s_window) return;
  window_stack_remove(s_window, false);
  window_destroy(s_window);
  s_window = NULL;
}
