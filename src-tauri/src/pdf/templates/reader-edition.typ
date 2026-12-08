// Reader's edition (N12): the Greek NT or Hebrew OT as running text. Rare words carry a small
// carmine letter; their glosses stand per verse at the foot of the page (like the UBS Reader's
// GNT) or, with placement "margin", beside each verse in a side column.
#import "common.typ": *
#show: setup

#let is-rtl = B.rtl
#let footnotes = B.placement == "footnote"
#let src-font = if is-rtl { fonts-hebrew } else { fonts-text }
#let src-size = if is-rtl { 1.3em } else { 1.1em }
#let src-dir = if is-rtl { rtl } else { ltr }

#title-block()

#block(below: 1.4em, {
  set par(justify: false, spacing: 0.4em)
  let t = if B.testament == "OT" { L.readerOTShort } else { L.readerNTShort }
  caption(L.readerRule.replace("{n}", str(B.threshold)).replace("{t}", t))
  parbreak()
  caption(L.readerOnce)
  if B.fallbackUsed {
    parbreak()
    caption(L.glossFallback)
  }
})
#if B.previewCut { notice(L.readerPreview) }

#let gloss-mark(m) = text(font: fonts-small, size: 0.56em, weight: 600, fill: carmine, baseline: -0.62em, dir: ltr, m)
#let verse-num(n) = text(font: fonts-small, size: 0.6em, weight: 600, fill: graphite, baseline: -0.5em, dir: ltr, str(n))
#let lang-tag(code) = box(
  inset: (x: 2pt, y: 0.5pt),
  radius: 1.5pt,
  stroke: 0.4pt + graphite,
  text(font: fonts-small, size: 0.62em, weight: 600, tracking: 0.04em, fill: graphite, upper(code)),
)

// One gloss: mark, lemma, gloss, occurrences.
#let gloss-item(g) = box({
  text(font: fonts-small, size: 0.8em, weight: 600, fill: carmine, g.mark)
  h(0.22em)
  text(font: src-font, size: if is-rtl { 1.12em } else { 1em }, weight: 500, dir: src-dir, g.lemma)
  h(0.35em)
  g.gloss
  if g.fallback != none {
    h(0.25em)
    lang-tag(g.fallback)
  }
  h(0.22em)
  text(font: fonts-small, size: 0.8em, fill: graphite, str(g.count) + "×")
})

// The glosses of a verse, after its number.
// A psalm title is verse 0 in the canon numbering; it is labelled, not numbered.
#let verse-label(n) = if n == 0 { L.superscription } else { str(n) }

// Verse number in a narrow column, the glosses run in beside it; the zero-spacing block keeps
// the entries as tight as lines of an apparatus.
#let gloss-line(seg) = {
  set text(font: fonts-text, dir: ltr)
  block(above: 0pt, below: 0pt, grid(
    columns: (2.4em, 1fr),
    text(font: fonts-small, weight: 600, fill: ink, verse-label(seg.n)),
    seg.glosses.map(gloss-item).join(h(0.9em, weak: true) + [ ]),
  ))
}

// The running words of a verse segment; a maqaf joins Hebrew words without a space.
#let words(seg) = {
  let out = ()
  let prev = ""
  for w in seg.words {
    let (t, m) = (w.at(0), w.at(1))
    if out.len() > 0 and not prev.ends-with("־") { out.push(" ") }
    out.push(t)
    if m != none { out.push(gloss-mark(m)) }
    prev = t
  }
  out.join()
}

#let chapter-numeral(c) = text(font: fonts-display, size: 2.3em, weight: 700, fill: carmine, dir: ltr, str(c))

#show footnote.entry: it => it.note.body
#set footnote.entry(separator: line(length: 22%, stroke: 0.6pt + carmine-light), clearance: 1.1em, gap: 0.3em, indent: 0pt)

#let segment(seg, first) = {
  if seg.glosses.len() > 0 and footnotes {
    // The footnote carries the verse's glosses; its own marker stays invisible.
    {
      set par(justify: false, leading: 0.5em)
      set text(size: opt.fontSize * 0.8pt, dir: ltr)
      footnote(numbering: (..n) => [], gloss-line(seg))
    }
  }
  // Verse 1 right after the chapter numeral needs no number of its own.
  if not (first and seg.n == 1) and seg.n != 0 {
    verse-num(seg.n)
    h(0.12em)
  }
  words(seg)
}

#let running-text(ch) = {
  set text(font: src-font, size: src-size, dir: src-dir)
  set par(justify: true, leading: if is-rtl { 0.85em } else { 0.72em }, spacing: 0.75em, first-line-indent: 0pt)
  for (i, p) in ch.paragraphs.enumerate() {
    par({
      if i == 0 {
        chapter-numeral(ch.chapter)
        h(0.3em)
      }
      p.enumerate().map(((j, seg)) => segment(seg, i == 0 and j == 0)).join(" ")
    })
  }
}

#let side-column(ch) = {
  let cells = ()
  for (i, p) in ch.paragraphs.enumerate() {
    for (j, seg) in p.enumerate() {
      let text-cell = {
        set text(font: src-font, size: src-size, dir: src-dir)
        set par(justify: false, leading: if is-rtl { 0.8em } else { 0.66em })
        if i == 0 and j == 0 {
          chapter-numeral(ch.chapter)
          h(0.3em)
        }
        if not (i == 0 and j == 0 and seg.n == 1) and seg.n != 0 {
          verse-num(seg.n)
          h(0.12em)
        }
        words(seg)
      }
      let gloss-cell = {
        set text(size: 0.86em)
        set par(justify: false, leading: 0.45em, spacing: 0.3em)
        for g in seg.glosses { par(gloss-item(g)) }
      }
      cells.push(text-cell)
      cells.push(gloss-cell)
    }
  }
  grid(
    columns: (1fr, 31%),
    column-gutter: 0pt,
    row-gutter: 0pt,
    inset: (x, y) => if x == 0 { (right: 5mm, y: 0.32em) } else { (left: 4mm, y: 0.32em) },
    stroke: (x, y) => if x == 1 { (left: 0.5pt + carmine-light) },
    ..cells,
  )
}

// Book headings only where the edition spans several books (the title names a single one).
#let several-books = B.chapters.filter(c => c.book != none).len() > 1
#for ch in B.chapters {
  if ch.book != none and several-books { heading(level: 1, ch.book) }
  block(above: 1.1em, below: 0.9em, {
    if footnotes { running-text(ch) } else { side-column(ch) }
  })
}

#sources-section()
