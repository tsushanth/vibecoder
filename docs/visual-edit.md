# Visual edit (Lovable Visual Edits)

Added 2026-12-21 (Replit/Lovable parity item 3).

In the creator's preview, **Select** and then a tap on the app picks that element instead of pressing it (one pick per Select). A
purple box marks it. Then:

- **Change text**: the element's text, edited in place.
- **Text colour / Background**: a colour (web: any colour; Android: 8 swatches).
- Or type a change in the normal box: it is sent for that element only.

Each of these is an **ordinary change** (`POST /api/projects/:id/tweak`, `via: "visual_edit"`), with words that name the element
(tag, a short CSS path, its text, up to 500 characters of its HTML) and say to leave the rest alone. So it counts as a change, runs the
usual checks, and is in the version history. Nothing is edited without the builder, and the UI says it counts as a change.

## How the pick works

- Web, inline preview and the app's own site (`?vbpreview=1`): the preview reporter (`web/src/lib/previewErrors.ts`, identical copy in
  `deploy-server/previewErrors.js`) answers `{vb:'pick-start'}` / `{vb:'pick-stop'}` only from the parent it was greeted by (origin on
  the builder list) and posts `{vb:'picked', tag, text, path, html, color, bg}` back to that origin only. The page reads it with
  `readPickMessage` (bounded, control characters removed) and shows it as text.
- Android: `ui/preview/VisualEdit.kt` runs a small script in the preview WebView when Select is on; the pick comes back as a console line
  with the `__vbpick__` prefix from the app's own page only. `ParityFlags.VISUAL_EDIT` (off until the phone test).
- Published sites served to visitors are unchanged: the reporter is only added with `?vbpreview=1` and does nothing outside a frame.

## Measured

`tweak_submitted` with `via: visual_edit`, and its outcome events as for any change.

## Tests

`web/src/lib/visualEdit.test.mts`, `deploy-server/test/previewErrors.test.mjs` (pick only after the greeted builder asks), Android
`VisualEditTest`.
