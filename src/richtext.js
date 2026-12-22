(() => {
  const XW = (globalThis.__XWriter ||= {})

  function isLowSurrogate(code) {
    return code >= 0xdc00 && code <= 0xdfff
  }

  function isHighSurrogate(code) {
    return code >= 0xd800 && code <= 0xdbff
  }

  /**
   * Ensures a UTF-16 offset never splits a surrogate pair (matching X's convertUnicodeIndices).
   */
  function snapIndex(text, index, bias = 'start') {
    const len = text.length
    let i = Math.max(0, Math.min(len, Math.trunc(index)))
    if (i > 0 && i < len && isLowSurrogate(text.charCodeAt(i)) && isHighSurrogate(text.charCodeAt(i - 1))) {
      i = bias === 'end' ? i + 1 : i - 1
    }
    return i
  }

  function normalizeSpans(spans, text) {
    const len = text.length
    if (!len || !Array.isArray(spans) || !spans.length) return []

    const cleaned = []
    const points = new Set()
    for (const raw of spans) {
      if (!raw) continue
      const bold = Boolean(raw.bold)
      const italic = Boolean(raw.italic)
      if (!bold && !italic) continue
      const start = snapIndex(text, raw.start, 'start')
      const end = snapIndex(text, raw.end, 'end')
      if (start >= end) continue
      cleaned.push({ start, end, bold, italic })
      points.add(start)
      points.add(end)
    }
    if (!cleaned.length) return []

    const sortedPoints = [...points].sort((a, b) => a - b)
    const atomic = []
    for (let i = 0; i < sortedPoints.length - 1; i++) {
      const start = sortedPoints[i]
      const end = sortedPoints[i + 1]
      if (start >= end) continue
      let bold = false
      let italic = false
      for (const span of cleaned) {
        if (span.start <= start && span.end >= end) {
          if (span.bold) bold = true
          if (span.italic) italic = true
        }
      }
      if (!bold && !italic) continue
      const prev = atomic.at(-1)
      if (prev && prev.end === start && prev.bold === bold && prev.italic === italic) {
        prev.end = end
      } else {
        atomic.push({ start, end, bold, italic })
      }
    }
    return atomic
  }

  function styleAtOffset(spans, offset) {
    for (const span of spans) {
      if (offset >= span.start && offset < span.end) {
        return { bold: span.bold, italic: span.italic }
      }
    }
    return { bold: false, italic: false }
  }

  function isRangeCovered(spans, start, end, style) {
    if (start >= end) return false
    let cursor = start
    for (const span of spans) {
      if (span.end <= cursor) continue
      if (span.start > cursor) return false
      if (!span[style]) return false
      cursor = Math.min(end, span.end)
      if (cursor >= end) return true
    }
    return cursor >= end
  }

  function getSelectionFormats(spans, text, start, end, typingStyle = null) {
    const s = snapIndex(text, start, 'start')
    const e = snapIndex(text, end, 'end')
    if (s < e) {
      return {
        bold: isRangeCovered(spans, s, e, 'bold'),
        italic: isRangeCovered(spans, s, e, 'italic'),
      }
    }
    if (typingStyle) {
      return { bold: Boolean(typingStyle.bold), italic: Boolean(typingStyle.italic) }
    }
    if (s > 0) return styleAtOffset(spans, s - 1)
    return { bold: false, italic: false }
  }

  function toggleFormat(spans, text, start, end, style) {
    const s = snapIndex(text, start, 'start')
    const e = snapIndex(text, end, 'end')
    const normalized = normalizeSpans(spans, text)
    if (s >= e) return normalized

    const remove = isRangeCovered(normalized, s, e, style)
    const next = []
    for (const span of normalized) {
      if (span.end <= s || span.start >= e) {
        next.push(span)
        continue
      }
      if (span.start < s) next.push({ ...span, end: s })
      const midStart = Math.max(span.start, s)
      const midEnd = Math.min(span.end, e)
      const updated = { ...span, start: midStart, end: midEnd, [style]: !remove }
      if (updated.bold || updated.italic) next.push(updated)
      if (span.end > e) next.push({ ...span, start: e })
    }

    if (!remove) {
      next.push({ start: s, end: e, bold: style === 'bold', italic: style === 'italic' })
    }
    return normalizeSpans(next, text)
  }

  /**
   * Keeps formatting spans aligned across arbitrary textarea edits (typing, backspace,
   * delete, paste, cut, undo/redo).
   */
  function adjustSpansForTextDiff(prevText, nextText, prevSpans, { cursorAfter = null, typingStyle = null } = {}) {
    if (prevText === nextText) return normalizeSpans(prevSpans, nextText)
    if (!nextText) return []

    const normalized = normalizeSpans(prevSpans, prevText)
    const prevLen = prevText.length
    const nextLen = nextText.length

    let maxPrefix = Math.min(prevLen, nextLen)
    if (Number.isInteger(cursorAfter) && cursorAfter >= 0) {
      maxPrefix = Math.min(maxPrefix, cursorAfter)
    }

    let prefix = 0
    while (prefix < maxPrefix && prevText.charCodeAt(prefix) === nextText.charCodeAt(prefix)) {
      prefix += 1
    }

    let suffix = 0
    const maxSuffix = Math.min(prevLen - prefix, nextLen - prefix)
    while (
      suffix < maxSuffix &&
      prevText.charCodeAt(prevLen - 1 - suffix) === nextText.charCodeAt(nextLen - 1 - suffix)
    ) {
      suffix += 1
    }

    const editStart = prefix
    const deletedEnd = prevLen - suffix
    const insertedEnd = nextLen - suffix
    const deletedLen = deletedEnd - editStart
    const insertedLen = insertedEnd - editStart
    const delta = insertedLen - deletedLen

    const next = []
    for (const span of normalized) {
      if (span.end <= editStart) {
        next.push(span)
      } else if (span.start >= deletedEnd) {
        next.push({ ...span, start: span.start + delta, end: span.end + delta })
      } else {
        if (span.start < editStart) {
          next.push({ ...span, end: editStart })
        }
        if (span.end > deletedEnd) {
          next.push({ ...span, start: insertedEnd, end: span.end + delta })
        }
      }
    }

    if (insertedLen > 0) {
      let style = null
      if (typingStyle) {
        style = { bold: Boolean(typingStyle.bold), italic: Boolean(typingStyle.italic) }
      } else if (editStart > 0) {
        // Inherit style from the character immediately before the insertion point (or inside a span).
        const before = styleAtOffset(normalized, editStart - 1)
        if (before.bold || before.italic) style = before
      }
      if (style && (style.bold || style.italic)) {
        next.push({ start: editStart, end: insertedEnd, bold: style.bold, italic: style.italic })
      }
    }

    return normalizeSpans(next, nextText)
  }

  function toRichtextOptions(spans, text) {
    const normalized = normalizeSpans(spans, text)
    if (!normalized.length) return null
    return {
      richtext_tags: normalized.map(span => {
        const richtext_types = []
        if (span.bold) richtext_types.push('Bold')
        if (span.italic) richtext_types.push('Italic')
        return {
          from_index: span.start,
          to_index: span.end,
          richtext_types,
        }
      }),
    }
  }

  function fromRichtextOptions(options, text) {
    const tags = options?.richtext_tags
    if (!Array.isArray(tags) || !tags.length) return []
    const spans = []
    for (const tag of tags) {
      if (!tag || !Array.isArray(tag.richtext_types)) continue
      const bold = tag.richtext_types.includes('Bold')
      const italic = tag.richtext_types.includes('Italic')
      if (!bold && !italic) continue
      spans.push({
        start: Number(tag.from_index),
        end: Number(tag.to_index),
        bold,
        italic,
      })
    }
    return normalizeSpans(spans, text)
  }

  function formatCode(span) {
    return (span.bold ? 'b' : '') + (span.italic ? 'i' : '')
  }

  function unwrapOverlayFormatting(overlayEl) {
    const wrapped = overlayEl.querySelectorAll('span[data-xw-fmt]')
    for (const span of wrapped) {
      span.replaceWith(...span.childNodes)
    }
    if (wrapped.length) overlayEl.normalize()
  }

  /**
   * Renders live Bold/Italic styling inside X's composer overlay (<div aria-hidden="true">)
   * while preserving X's existing @mention, #hashtag, and URL highlight spans.
   */
  function applySpansToOverlay(overlayEl, text, spans) {
    if (!overlayEl) return
    unwrapOverlayFormatting(overlayEl)
    const normalized = normalizeSpans(spans, text)
    if (!normalized.length || !text) return

    const lines = [...overlayEl.children]
    if (!lines.length) return

    const doc = overlayEl.ownerDocument
    let offset = 0

    for (let lineIndex = 0; lineIndex < lines.length; lineIndex++) {
      if (lineIndex > 0) offset += 1 // newline separating sibling <div> lines
      const line = lines[lineIndex]
      const textNodes = []
      const walker = doc.createTreeWalker(line, NodeFilter.SHOW_TEXT)
      let current = walker.nextNode()
      while (current) {
        textNodes.push(current)
        current = walker.nextNode()
      }

      for (const node of textNodes) {
        const value = node.nodeValue || ''
        const nodeStart = offset
        const nodeEnd = offset + value.length
        offset = nodeEnd
        if (!value.length) continue

        const intersecting = []
        for (const span of normalized) {
          if (span.end <= nodeStart) continue
          if (span.start >= nodeEnd) break
          intersecting.push(span)
        }
        if (!intersecting.length) continue

        const frag = doc.createDocumentFragment()
        let cursor = nodeStart
        for (const span of intersecting) {
          const sliceStart = Math.max(cursor, span.start)
          const sliceEnd = Math.min(nodeEnd, span.end)
          if (sliceStart > cursor) {
            frag.append(doc.createTextNode(value.slice(cursor - nodeStart, sliceStart - nodeStart)))
          }
          if (sliceEnd > sliceStart) {
            const el = doc.createElement('span')
            el.setAttribute('data-xw-fmt', formatCode(span))
            el.textContent = value.slice(sliceStart - nodeStart, sliceEnd - nodeStart)
            frag.append(el)
          }
          cursor = sliceEnd
        }
        if (cursor < nodeEnd) {
          frag.append(doc.createTextNode(value.slice(cursor - nodeStart)))
        }
        node.replaceWith(frag)
      }
    }
  }

  const api = {
    snapIndex,
    normalizeSpans,
    getSelectionFormats,
    toggleFormat,
    adjustSpansForTextDiff,
    toRichtextOptions,
    fromRichtextOptions,
    applySpansToOverlay,
  }
  XW.richtext = api
  if (typeof module !== 'undefined' && module.exports) module.exports = api
})()
