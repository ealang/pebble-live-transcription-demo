# Text Scroller

`LongTextLayer` indexes wrapped text in two-line blocks and draws only those on screen. Pebble's native `ScrollLayer` handles movement and clipping.

Run `pebble build` here. Scroll with Up/Down or swipe on a touch screen.

Copy [long_text_layer.c](src/c/long_text_layer.c) and [long_text_layer.h](src/c/long_text_layer.h). [main.c](src/c/main.c) shows setup and teardown.

- `long_text_layer_create` attaches the reader to a window and copies the UTF-8 text. Pass `0` for the default block size.
- `long_text_layer_append` adds a complete UTF-8 fragment without moving the reader.
- `long_text_layer_set_font` reflows the text around the current reading position.
- `long_text_layer_get_scroll_layer` exposes the native scroll offset and callbacks.
- `long_text_layer_destroy` releases the reader. Recreate it to replace or edit existing text.

The reader stores one text copy and a four-byte entry per block. Limits: 65,535 UTF-8 bytes, 30,000 pixels of height and available heap.

## Setup and redraw cost

Time 2 emulator (SDK 4.44), Gothic 18, 190 px column. Both use a native `ScrollLayer`. Times in ms, median of three runs. Setup loads the entire document once; redraw averages 24 evenly spaced positions per run.

| Lines | UTF-8 bytes | Setup: single `TextLayer` | Setup: blocks | Redraw: single `TextLayer` | Redraw: blocks |
| ---: | ---: | ---: | ---: | ---: | ---: |
| 112 | 2,664 | 32 | 54 | 15.75 | 8.25 |
| 338 | 7,996 | 86 | 141 | 41.00 | 8.25 |
| 677 | 15,994 | 170 | 266 | 95.79 | 8.29 |

Scroll ranges and frame checksums matched. At 677 lines the two-line reader used 17.3 KiB of heap including its text copy. These are emulator timings, not hardware frame rates.
