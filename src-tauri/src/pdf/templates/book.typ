// Own book of the book builder (F17): optional cover page and table of contents, then the user's
// blocks in order. Bible texts and work quotes as fetched and granted by the export guard
// (otherwise only the reference). Everything comes from data.json and is set as plain text.
#import "common.typ": *

#let bk = B
#let m = opt.margin * 1mm
#let body-fonts = if bk.font == "serif" {
  ("Libertinus Serif", "Inter Text", "Noto Sans Hebrew")
} else if bk.font == "sans" {
  fonts-text
} else {
  ("Atkinson Hyperlegible Next", "Inter Text", "Noto Sans Hebrew")
}
#let head-fonts = if bk.font == "sans" { fonts-display } else { body-fonts }
// Physical page of the first body page (after the cover).
#let first-page = if bk.cover { 2 } else { 1 }

#show: setup
#set page(
  width: bk.page.width * 1mm,
  height: bk.page.height * 1mm,
  margin: (inside: m * 1.15, outside: m, top: m + 4mm, bottom: m + 5mm),
  header: context {
    if here().page() > first-page {
      set text(font: fonts-small, size: 7pt, fill: graphite)
      set par(justify: false)
      grid(columns: (1fr, auto), column-gutter: 1em, doc.title, bk.author)
      v(-4pt)
      line(length: 100%, stroke: 0.4pt + hairline)
    }
  },
  footer: context {
    set text(font: fonts-small, size: 7.5pt, fill: graphite)
    align(center, counter(page).display())
  },
)
#set text(font: body-fonts)
#show heading: set text(font: head-fonts)
#show outline.entry: set text(font: body-fonts)

// ---- building blocks

// Runs of own text: bold and italic only; the text itself is never evaluated.
#let runs-content(runs) = {
  for r in runs {
    let c = text(r.t)
    if r.b { c = strong(c) }
    if r.i { c = emph(c) }
    c
  }
}

#let paras(ps) = {
  for p in ps {
    if p.kind == "p" {
      par(p.lines.map(runs-content).join(linebreak()))
    } else {
      block(above: 0.35em, below: 0.35em, {
        set par(justify: false, hanging-indent: 1.4em)
        par({
          if p.kind == "bullet" { box(width: 1.4em, text(fill: carmine, [–])) } else { box(width: 1.4em, p.n) }
          p.lines.map(runs-content).join(linebreak())
        })
      })
    }
  }
}

// One paragraph per chapter; from the second chapter on it starts with the chapter number.
#let book-verses(verses, numbers) = {
  let chunks = ()
  let current = ()
  for (i, v) in verses.enumerate() {
    if i > 0 and v.chapter != none {
      chunks.push(current)
      current = ()
    }
    current.push(v)
  }
  if current.len() > 0 { chunks.push(current) }
  for (k, chunk) in chunks.enumerate() {
    par({
      for (i, v) in chunk.enumerate() {
        if numbers {
          if k > 0 and i == 0 {
            chapter-num(v.chapter)
            h(0.25em)
          }
          verse-num(str(v.n) + "\u{202F}")
        }
        v.text
        if i + 1 < chunk.len() { " " }
      }
    })
  }
}

#let passage-frame(body) = block(above: 0.9em, below: 0.9em, inset: (left: 11pt, y: 1pt), stroke: (left: 0.8pt + carmine), body)

#let not-set(t) = caption(if t.notSet == none { L.bookProtectedRef } else { L.at(t.notSet) })

#let sequential-group(g, numbers) = {
  for t in g.texts {
    passage-frame({
      block(below: 0.35em, sticky: true, {
        ref-label(g.label)
        h(0.5em)
        version-tag(t.code)
      })
      if t.verses == none {
        not-set(t)
      } else if t.verses.len() == 0 {
        caption(L.noText)
      } else {
        text(lang: t.lang, book-verses(t.verses, numbers))
      }
    })
  }
}

#let parallel-group(g, numbers) = {
  let n = g.versions.len()
  let lead = if numbers { 1 } else { 0 }
  block(above: 0.9em, below: 0.35em, sticky: true, ref-label(g.label))
  {
    set text(size: if n > 2 { 0.84em } else { 0.94em })
    set par(justify: false, leading: 0.55em)
    table(
      columns: (if numbers { (auto,) } else { () }) + (1fr,) * n,
      stroke: (x, y) => (
        bottom: if y == 0 { 0.8pt + ink } else { 0.4pt + hairline },
        left: if x > lead { 0.4pt + hairline } else { none },
      ),
      inset: (x: 5pt, y: 4pt),
      align: top + left,
      table.header(..(if numbers { ([],) } else { () }), ..g.versions.map(v => version-tag(v.code))),
      ..g
        .rows
        .map(r => (
          (if numbers { (text(font: fonts-small, size: 0.8em, weight: 600, fill: carmine, r.label),) } else { () })
            + r.cells.enumerate().map(((i, c)) => if c == none { text(fill: graphite, "—") } else { text(lang: g.versions.at(i).lang, c) })
        ))
        .flatten(),
    )
  }
  for v in g.versions {
    if not v.set {
      block(above: 0.3em, below: 0.3em, {
        version-tag(v.code)
        h(0.4em)
        not-set(v)
      })
    }
  }
}

// ---- cover, title, contents

#if bk.cover {
  page(header: none, footer: none, {
    set par(justify: false)
    v(1fr)
    align(center, {
      text(font: head-fonts, size: 2.3em, weight: 700, hyphenate: false, doc.title)
      if doc.subtitle != none {
        v(0.6em)
        text(size: 1.2em, fill: graphite, doc.subtitle)
      }
      v(1.4em)
      line(length: 30%, stroke: 0.8pt + carmine)
      if bk.author != "" {
        v(1.4em)
        text(size: 1.15em, bk.author)
      }
    })
    v(2fr)
  })
  counter(page).update(1)
} else {
  block(width: 100%, below: 1.4em, {
    set par(justify: false, spacing: 0.45em)
    text(font: head-fonts, size: 2em, weight: 700, hyphenate: false, doc.title)
    if doc.subtitle != none {
      parbreak()
      text(size: 1.1em, fill: graphite, doc.subtitle)
    }
    if bk.author != "" {
      parbreak()
      text(fill: graphite, bk.author)
    }
    v(0.3em)
    line(length: 100%, stroke: 0.5pt + hairline)
  })
}

#if doc.truncated { notice(L.truncated) }
#if doc.limited { notice(L.limited) }

#if opt.toc and bk.hasHeadings {
  block(below: 0.8em, rubric(L.contents))
  outline(title: none, depth: 2)
  pagebreak(weak: true)
}

// ---- the blocks

#for b in bk.blocks {
  if b.kind == "heading" {
    heading(level: b.level, b.text)
  } else if b.kind == "text" {
    paras(b.paras)
  } else if b.kind == "pageBreak" {
    pagebreak(weak: true)
  } else if b.kind == "bible" {
    for g in b.groups {
      if b.layout == "parallel" { parallel-group(g, b.numbers) } else { sequential-group(g, b.numbers) }
    }
  } else if b.kind == "quote" {
    if b.quote != none {
      quote-block(b.quote)
    } else {
      block(above: 0.7em, below: 0.7em, inset: (left: 11pt, y: 1pt), stroke: (left: 0.8pt + carmine-light), {
        if b.label != none {
          ref-label(b.label)
          linebreak()
        }
        caption(L.bookProtectedRef)
      })
    }
    if b.note.len() > 0 {
      block(above: 0.4em, below: 0.8em, inset: (left: 11pt, y: 1pt), stroke: (left: 0.8pt + graphite), paras(b.note))
    }
  }
}

#if bk.refsOnly and not bk.freeOnly { notice(L.referenceOnly) }
#if bk.previewCut { notice(L.bookPreviewCut) }
#if bk.missing.len() > 0 { notice(L.bookMissing + ": " + bk.missing.join(", ")) }

#sources-section()
