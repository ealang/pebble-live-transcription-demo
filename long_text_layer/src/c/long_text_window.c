#include "long_text_window.h"
#include "long_text_layer.h"

static Window *s_window;
static LongTextLayer *s_reader;
static LongTextWindowClosed s_closed;
static void *s_context;

static void unload(Window *window) {
  LongTextWindowClosed closed = s_closed;
  void *context = s_context;
  window_set_click_config_provider(window, NULL);
  long_text_layer_destroy(s_reader);
  window_destroy(window);
  s_reader = NULL;
  s_window = NULL;
  s_closed = NULL;
  s_context = NULL;
  if (closed) closed(context);
}

bool long_text_window_open(const char *text, GFont font, LongTextWindowClosed closed, void *context) {
  if (s_window || !text) return false;
  Window *window = window_create();
  if (!window) return false;
  GRect bounds = layer_get_bounds(window_get_root_layer(window));
  s_reader = long_text_layer_create(window, bounds, font, text, 0);
  if (!s_reader) {
    window_destroy(window);
    return false;
  }
  s_window = window;
  s_closed = closed;
  s_context = context;
  window_set_window_handlers(window, (WindowHandlers){ .unload = unload });
  window_stack_push(window, false);
  return true;
}

bool long_text_window_append(const char *fragment) {
  return long_text_layer_append(s_reader, fragment);
}

bool long_text_window_set_text(const char *text) {
  return long_text_layer_set_text(s_reader, text);
}

bool long_text_window_set_font(GFont font) {
  return long_text_layer_set_font(s_reader, font);
}

void long_text_window_close(void) {
  if (s_window) window_stack_remove(s_window, false);
}
