#include <pebble.h>
#include "review.h"

#define REVIEW_HEIGHT 30000
#define REVIEW_FONT_KEY PBL_IF_BW_ELSE(FONT_KEY_GOTHIC_18_BOLD, FONT_KEY_GOTHIC_24_BOLD)
#define REVIEW_ALIGNMENT PBL_IF_ROUND_ELSE(GTextAlignmentCenter, GTextAlignmentLeft)

static Window *s_review_window;
static ScrollLayer *s_review_scroll;
static TextLayer *s_review_layer;
static ActionBarLayer *s_review_bar;
static GBitmap *s_icon_up, *s_icon_down, *s_icon_check;
static char *s_text;
static size_t s_used, s_capacity;
static char s_error[128];
static bool s_finished;
static void (*s_again)(void);

static void prv_review_arrows(ScrollLayer *scroll, void *context) {
  int16_t y = scroll_layer_get_content_offset(scroll).y;
  int16_t height = layer_get_frame(scroll_layer_get_layer(scroll)).size.h;
  int16_t content = scroll_layer_get_content_size(scroll).h;
  action_bar_layer_set_icon(s_review_bar, BUTTON_ID_UP, y < 0 ? s_icon_up : NULL);
  action_bar_layer_set_icon(s_review_bar, BUTTON_ID_DOWN, y + content > height ? s_icon_down : NULL);
}

static void prv_update_review(Window *window) {
  if (!s_review_layer) return;
  const char *empty = s_finished ? "(no speech heard)" : "";
  const char *text = s_error[0] ? s_error : (s_text ? s_text : empty);
  text_layer_set_text(s_review_layer, text);
  Layer *layer = text_layer_get_layer(s_review_layer);
  GRect frame = layer_get_frame(layer);
  int16_t width = frame.size.w;
  // After a clipped draw, the TextLayer cache can report just the visible
  // height when completion refreshes unchanged text. Measure independently.
  GSize used = graphics_text_layout_get_content_size(text, fonts_get_system_font(REVIEW_FONT_KEY),
      GRect(0, 0, width, REVIEW_HEIGHT), GTextOverflowModeWordWrap, REVIEW_ALIGNMENT);
  // Scroll to the actual end, with space for descenders and the round bezel.
  int16_t height = used.h + 8;
  text_layer_set_size(s_review_layer, GSize(width, height));
  int16_t viewport_width = layer_get_frame(scroll_layer_get_layer(s_review_scroll)).size.w;
  scroll_layer_set_content_size(s_review_scroll, GSize(viewport_width, height + 2 * frame.origin.y));
  prv_review_arrows(s_review_scroll, NULL);
}

static TextLayer *prv_create_text(GRect frame) {
  TextLayer *text = text_layer_create(frame);
  text_layer_set_font(text, fonts_get_system_font(REVIEW_FONT_KEY));
  text_layer_set_background_color(text, GColorClear);
  text_layer_set_text_alignment(text, REVIEW_ALIGNMENT);
  return text;
}

static void prv_review_exit(ClickRecognizerRef recognizer, void *context) {
  window_stack_pop_all(false);
}

static void prv_review_record_again(ClickRecognizerRef recognizer, void *context) {
  s_again();
}

static void prv_review_click_config(void *context) {
  window_single_click_subscribe(BUTTON_ID_SELECT, prv_review_exit);
  window_single_click_subscribe(BUTTON_ID_BACK, prv_review_record_again);
}

static void prv_review_load(Window *window) {
  Layer *root = window_get_root_layer(window);
  GRect bounds = layer_get_bounds(root);
  s_review_scroll = scroll_layer_create(bounds);
  layer_add_child(root, scroll_layer_get_layer(s_review_scroll));
  s_icon_up = gbitmap_create_with_resource(RESOURCE_ID_ICON_UP);
  s_icon_down = gbitmap_create_with_resource(RESOURCE_ID_ICON_DOWN);
  s_icon_check = gbitmap_create_with_resource(RESOURCE_ID_ICON_CHECK);
  s_review_bar = action_bar_layer_create();
  action_bar_layer_set_background_color(s_review_bar, GColorClear);
  action_bar_layer_set_icon(s_review_bar, BUTTON_ID_SELECT, s_icon_check);
  action_bar_layer_add_to_window(s_review_bar, window);
  scroll_layer_set_callbacks(s_review_scroll, (ScrollLayerCallbacks){
    .click_config_provider = prv_review_click_config,
    .content_offset_changed_handler = prv_review_arrows,
  });
  scroll_layer_set_click_config_onto_window(s_review_scroll, window);

  // Keep line breaks fixed as the text moves. Inset the first and last
  // lines on round screens so both are readable at the scroll limits.
  int left = PBL_IF_ROUND_ELSE(bounds.size.w / 8, 5);
  int top = PBL_IF_ROUND_ELSE(bounds.size.h / 6, 2);
  int width = bounds.size.w - left - ACTION_BAR_WIDTH;
  s_review_layer = prv_create_text(GRect(left, top, width, bounds.size.h));
  scroll_layer_add_child(s_review_scroll, text_layer_get_layer(s_review_layer));
  text_layer_set_overflow_mode(s_review_layer, GTextOverflowModeWordWrap);
}

static void prv_review_unload(Window *window) {
  text_layer_destroy(s_review_layer);
  scroll_layer_destroy(s_review_scroll);
  action_bar_layer_destroy(s_review_bar);
  gbitmap_destroy(s_icon_up);
  gbitmap_destroy(s_icon_down);
  gbitmap_destroy(s_icon_check);
  s_review_layer = NULL;
}

static void prv_refresh(void) {
  // Don't lay out the entire transcript on each word behind the recorder.
  if (window_stack_get_top_window() == s_review_window) prv_update_review(s_review_window);
}

void review_finish(const char *error) {
  s_finished = true;
  if (error) snprintf(s_error, sizeof(s_error), "%s", error);
  prv_refresh();
}

void review_append(const char *text) {
  if (s_error[0]) return;
  size_t n = strlen(text);
  size_t needed = s_used + n + 1;
  if (needed > 16384) {
    review_finish("Too much text to review.");
    return;
  }
  if (needed > s_capacity) {
    size_t capacity = (needed + 1023) & ~(size_t)1023;
    char *next = realloc(s_text, capacity);
    if (!next) {
      review_finish("Not enough memory to review.");
      return;
    }
    s_text = next;
    s_capacity = capacity;
  }
  memcpy(s_text + s_used, text, n + 1);
  s_used += n;
  prv_refresh();
}

bool review_open(void (*again)(void)) {
  s_again = again;
  s_finished = false;
  s_review_window = window_create();
  if (!s_review_window) return false;
  window_set_window_handlers(s_review_window, (WindowHandlers){
    .load = prv_review_load, .appear = prv_update_review, .unload = prv_review_unload,
  });
  window_stack_push(s_review_window, false);
  return true;
}

void review_destroy(void) {
  if (s_review_window) {
    window_stack_remove(s_review_window, false);
    window_destroy(s_review_window);
  }
  s_review_window = NULL;
  free(s_text);
  s_text = NULL;
  s_used = s_capacity = 0;
  s_error[0] = 0;
}
