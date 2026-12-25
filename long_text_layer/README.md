# long_text_layer

`LongTextLayer` indexes wrapped text in two-line blocks and draws only those on screen. Pebble's native `ScrollLayer` handles movement and clipping.

Run `pebble build` here. Scroll with Up/Down or swipe on a touch screen.

## Integration

- **Window:** Copy [long_text_window](src/c/long_text_window.h) and [long_text_layer](src/c/long_text_layer.h) (both .c and .h). Call `long_text_window_open(text, font, on_close, context)`. Back or `long_text_window_close()` cleans up and calls the optional handler once. See [main.c](src/c/main.c).
- **Layer:** Copy just `long_text_layer.{c,h}`. Pass your window, frame, font, text and `0` (two-line blocks) to `long_text_layer_create`. Use `long_text_layer_get_scroll_layer` for native callbacks or position. Destroy the reader on unload.

Both APIs copy UTF-8 text. Use `_append` to add a fragment without scrolling, `_set_text` to replace and return to the top, or `_set_font` to reflow around the current position. A failed update leaves the old text intact.

A NULL font follows the watch's text size (Gothic Bold 14/18/24/28). The position indicator hides one second after scrolling. Enable touch navigation in the host as in [main.c](src/c/main.c).

The reader stores one text copy and a four-byte entry per block. Replacement temporarily needs both copies. Limits: 65,535 UTF-8 bytes, 30,000 pixels of height and available heap.

## Setup and redraw cost

Time 2 emulator (SDK 4.44), Gothic 18, 190 px column, before adding the position indicator. Both use a native `ScrollLayer`. Times in ms, median of three runs. Setup loads the entire document once; redraw averages 24 evenly spaced positions per run.

| Lines | UTF-8 bytes | Setup: single `TextLayer` | Setup: blocks | Redraw: single `TextLayer` | Redraw: blocks |
| ---: | ---: | ---: | ---: | ---: | ---: |
| 112 | 2,664 | 32 | 54 | 15.75 | 8.25 |
| 338 | 7,996 | 86 | 141 | 41.00 | 8.25 |
| 677 | 15,994 | 170 | 266 | 95.79 | 8.29 |

Scroll ranges and frame checksums matched. At 677 lines the two-line reader used 17.3 KiB of heap including its text copy. These are emulator timings, not hardware frame rates.
