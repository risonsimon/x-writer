const test = require('node:test')
const assert = require('node:assert/strict')
const {
  snapIndex,
  normalizeSpans,
  getSelectionFormats,
  toggleFormat,
  adjustSpansForTextDiff,
  toRichtextOptions,
  fromRichtextOptions,
} = require('../src/richtext.js')

test('snapIndex never splits UTF-16 surrogate pairs', () => {
  const text = 'Hi 🚀 there' // '🚀' occupies UTF-16 indices 3..5
  assert.equal(snapIndex(text, 4, 'start'), 3)
  assert.equal(snapIndex(text, 4, 'end'), 5)
  assert.equal(snapIndex(text, 3, 'start'), 3)
  assert.equal(snapIndex(text, 5, 'end'), 5)
})

test('toggleFormat applies, overlaps, merges, and removes bold and italic independently', () => {
  const text = 'Hello brave world'
  // Bold "Hello brave" (0..11)
  let spans = toggleFormat([], text, 0, 11, 'bold')
  assert.deepEqual(spans, [{ start: 0, end: 11, bold: true, italic: false }])

  // Italic "brave world" (6..17) -> splits into Bold, Bold+Italic, Italic
  spans = toggleFormat(spans, text, 6, 17, 'italic')
  assert.deepEqual(spans, [
    { start: 0, end: 6, bold: true, italic: false },
    { start: 6, end: 11, bold: true, italic: true },
    { start: 11, end: 17, bold: false, italic: true },
  ])

  // Selection formats on mixed range vs covered range
  assert.deepEqual(getSelectionFormats(spans, text, 6, 11), { bold: true, italic: true })
  assert.deepEqual(getSelectionFormats(spans, text, 0, 17), { bold: false, italic: false })

  // Removing bold from "brave" (6..11) leaves italic intact and merges with " world" (11..17)
  spans = toggleFormat(spans, text, 6, 11, 'bold')
  assert.deepEqual(spans, [
    { start: 0, end: 6, bold: true, italic: false },
    { start: 6, end: 17, bold: false, italic: true },
  ])

  // Toggling bold on entire range (0..17) makes all of it bold since it wasn't fully bold
  spans = toggleFormat(spans, text, 0, 17, 'bold')
  assert.deepEqual(spans, [
    { start: 0, end: 6, bold: true, italic: false },
    { start: 6, end: 17, bold: true, italic: true },
  ])

  // Toggling bold on entire range again removes bold everywhere, leaving italic on 6..17
  spans = toggleFormat(spans, text, 0, 17, 'bold')
  assert.deepEqual(spans, [{ start: 6, end: 17, bold: false, italic: true }])
})

test('adjustSpansForTextDiff tracks insertions, deletions, typing style, and repeated characters', () => {
  const initial = [{ start: 6, end: 11, bold: true, italic: false }] // "world" in "Hello world!"

  // Insert before span -> span shifts right
  let spans = adjustSpansForTextDiff('Hello world!', 'Say Hello world!', initial, { cursorAfter: 4 })
  assert.deepEqual(spans, [{ start: 10, end: 15, bold: true, italic: false }])

  // Type inside/at end of bold span inherits bold
  spans = adjustSpansForTextDiff('Hello world!', 'Hello worlds!', initial, { cursorAfter: 12 })
  assert.deepEqual(spans, [{ start: 6, end: 12, bold: true, italic: false }])

  // Explicit typingStyle overrides inherited style
  spans = adjustSpansForTextDiff('Hello world!', 'Hello worldX!', initial, {
    cursorAfter: 12,
    typingStyle: { bold: false, italic: true },
  })
  assert.deepEqual(spans, [
    { start: 6, end: 11, bold: true, italic: false },
    { start: 11, end: 12, bold: false, italic: true },
  ])

  // Delete across span boundary trims cleanly
  spans = adjustSpansForTextDiff('Hello world!', 'Hello ld!', initial, { cursorAfter: 6 })
  assert.deepEqual(spans, [{ start: 6, end: 8, bold: true, italic: false }])

  // Clear all text clears all spans
  assert.deepEqual(adjustSpansForTextDiff('Hello world!', '', initial), [])
})

test('toRichtextOptions and fromRichtextOptions round-trip X API richtext_tags with emojis', () => {
  const text = 'Ship 🚀 fast now'
  // Bold "🚀 fast" (UTF-16 5..12) and italic "fast now" (UTF-16 8..16)
  let spans = toggleFormat([], text, 5, 12, 'bold')
  spans = toggleFormat(spans, text, 8, 16, 'italic')

  const opts = toRichtextOptions(spans, text)
  assert.deepEqual(opts, {
    richtext_tags: [
      { from_index: 5, to_index: 8, richtext_types: ['Bold'] },
      { from_index: 8, to_index: 12, richtext_types: ['Bold', 'Italic'] },
      { from_index: 12, to_index: 16, richtext_types: ['Italic'] },
    ],
  })

  assert.deepEqual(fromRichtextOptions(opts, text), spans)
  assert.equal(toRichtextOptions([], text), null)
  assert.deepEqual(normalizeSpans([{ start: 6, end: 10, bold: true }], text), [
    { start: 5, end: 10, bold: true, italic: false },
  ])
})
