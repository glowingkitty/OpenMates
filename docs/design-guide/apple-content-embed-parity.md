# Apple content embeds: parity record

Apple content embeds (Sheets, Docs, Code, Design, websites, news, events,
travel, video, mail, PDF, images) use the same result shell as web
`ResultEmbedCard` and `UnifiedEmbedFullscreen`. App skill embeds keep the
large gradient header.

## Reference

- Web reference PNG source: the web `/dev/preview/embeds/<app>/<Component>?chrome=0`
  pages on the dev web app, at phone width (≤400px container, compact card
  layout) and desktop width. No Figma frame is involved; the rendered web app
  is the design source of truth (`.claude/rules/apple-ui.md`).

## Rendered screenshot evidence

Rendered screenshots come from the Apple XCUITest runs on GitHub `macos-26`
(iPhone simulator), attached to each run's `apple-ui-evidence` artifact:

- `EmbedCompactChromeParityUITests`: preview corner tile and compact fullscreen
  bar per content type, More menu (type actions, Share embed, Report issue, no
  chat-only actions), website article order (heading, image, source action,
  text), sticky follow-up composer, Design canvas filling the viewport, and
  the app skill large header.
- `EmbedRenderingParityUITests`: website, news and travel stay previews (media
  inset 48pt past the 44pt corner tile, facts row inside the card), travel
  connection More menu at narrow and wide sizes.
- `CodeEmbedEditUITests`: Code edit and save from the compact bar.
- `EmbedCompactChromeParityUITests.testDesignEditAddsTextUndoesAndSavesTheNextVersion`:
  Design edit from the compact bar (add text, type, add rectangle, undo,
  save the next version, back to view), recorded on screen.

## Layout rules carried over from web

- Compact card (≤400px): media inset 48pt (44pt corner tile + spacing2), no
  description next to media, description clamped to 3 lines without media,
  facts row wraps with a 3rem maximum height.
- Fullscreen bar: flush top-left icon tile at preview size with only its
  bottom-right corner rounded, title and optional subtitle, More / Edit /
  Close on the right, fixed at the top, titles truncate.
- Sheets and Design own their viewport (they scroll and zoom themselves); the
  follow-up composer sits below them instead of over them and owns the bottom
  inset. While a Design text layer is being typed into, the composer steps
  aside so the keyboard leaves room for the canvas.

## Accepted differences

- Mac and iPad sizes are not yet covered by these UI tests; the iPhone
  simulator runs are the proof for this change.
- Design: image layers render as placeholders, only text content is editable,
  PNG export covers the current page only, and editing is available in chats
  only.
- Design: a new text or shape layer is placed in the page centre and can
  overlap existing content; the web app has no Design editor to compare with.
- Website fullscreen in the dev fixture has no image, so the image slot of the
  article order is proven by frame order only when an image is present.
