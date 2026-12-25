# Text Scroller

`LongTextLayer` indexes wrapped text in two-line blocks and draws only those on screen. Pebble's native `ScrollLayer` handles movement and clipping.

Run `pebble build` here. Scroll with Up/Down or swipe on a touch screen.

Copy [long_text_layer.c](src/c/long_text_layer.c) and [long_text_layer.h](src/c/long_text_layer.h). [main.c](src/c/main.c) shows setup and teardown.

- `long_text_layer_create` attaches the reader to a window and copies the UTF-8 text. Pass `0` for the default block size.
- `long_text_layer_append` adds a complete UTF-8 fragment without moving the reader.
- `long_text_layer_set_font` reflows the text around the current reading position.

Use `long_text_layer_get_scroll_layer` to read or set the native scroll offset. The reader stores one text copy and a four-byte entry per block. Limits: 65,535 UTF-8 bytes, 30,000 pixels of height and available heap.

## Redraw cost

Time 2 emulator (SDK 4.44), Gothic 18, 190 px column. Both readers used a native `ScrollLayer`. Each value is the median of three runs, averaging 24 evenly spaced redraws per run.

| Wrapped lines | UTF-8 bytes | Single `TextLayer` | Two-line blocks |
| ---: | ---: | ---: | ---: |
| 112 | 2,664 | 15.75 ms | 8.25 ms |
| 338 | 7,996 | 41.00 ms | 8.25 ms |
| 677 | 15,994 | 95.79 ms | 8.29 ms |

Scroll ranges and frame checksums matched. At 677 lines, indexing raised setup time from 170 to 266 ms and used 17.3 KiB of heap including the text copy. These are emulator paint times, not hardware frame rates.
