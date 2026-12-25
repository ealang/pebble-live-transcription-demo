# Text Scroller

`LongTextLayer` indexes wrapped text in two-line blocks and draws only those on screen. Pebble's native `ScrollLayer` handles movement and clipping.

Run `pebble build` here. Scroll with Up/Down or swipe on a touch screen.

Copy [long_text_layer.c](src/c/long_text_layer.c) and [long_text_layer.h](src/c/long_text_layer.h). [main.c](src/c/main.c) shows setup and teardown.

- `long_text_layer_create` attaches the reader to a window and copies the UTF-8 text. Pass `0` for the default block size.
- `long_text_layer_append` adds a complete UTF-8 fragment without moving the reader.
- `long_text_layer_set_font` reflows the text around the current reading position.

The full text and index must fit in memory. Layout is limited to 30,000 pixels in height.
