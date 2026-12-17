// Reading edition of the Racovian New Testament 1630 (FEATURES B31b): title page with source and
// licence, table of contents, the edition's front matter, then the chosen books with running heads and page numbers. The
// edition's marginal notes as footnotes or as endnotes after each book. Everything comes from
// data.json and is set as plain text, never evaluated as markup (`rntedition::pdf`).
#import "common.typ": *

#let E = B
#let body-fonts = ("Libertinus Serif", "Inter Text", "Noto Sans Hebrew")
#let m = opt.margin * 1mm

#set document(title: E.edition + " – " + doc.title, author: "Socinus Studio")
#set text(font: body-fonts, size: opt.fontSize * 1pt, lang: E.textLang, hyphenate: true, fill: ink)
#set par(justify: true, leading: 0.68em, spacing: 0.7em, linebreaks: "optimized")
#set text(costs: (hyphenation: 140%, runt: 160%, widow: 200%, orphan: 200%))

// Running head: the book on the page (or the last one begun before it) and the chapter.
#let last-before(sel) = {
  let here-page = here().page()
  let on-page = query(sel).filter(h => h.location().page() == here-page)
  if on-page.len() > 0 { on-page.first() } else {
    let before = query(sel.before(here()))
    if before.len() > 0 { before.last() } else { none }
  }
}

#set page(
  paper: opt.paper,
  margin: (inside: m * 1.1, outside: m, top: m + 5mm, bottom: m + 4mm),
  header: context {
    let book = last-before(heading.where(level: 1, outlined: true))
    if book != none and counter(page).get().first() > 0 {
      let chapter = last-before(heading.where(level: 2))
      set text(font: fonts-small, size: 7.5pt, fill: graphite, hyphenate: false)
      set par(justify: false)
      grid(
        columns: (1fr, auto),
        column-gutter: 1em,
        book.body,
        if chapter != none and chapter.location().page() <= here().page() { chapter.body } else { [] },
      )
      v(-4pt)
      line(length: 100%, stroke: 0.4pt + hairline)
    }
  },
  footer: context {
    set text(font: fonts-small, size: 7.5pt, fill: graphite)
    align(center, counter(page).display())
  },
)

#show heading: set text(font: body-fonts, fill: ink, hyphenate: false)
#show heading: set par(justify: false)
#show heading.where(level: 1): it => block(above: 0pt, below: 1.4em, width: 100%, {
  set align(center)
  text(size: 1.9em, weight: 700, it.body)
  v(0.2em)
  line(length: 18%, stroke: 0.8pt + carmine)
})
// Chapter headings: a carmine numeral (the label "Chapter n" serves the running head).
#show heading.where(level: 2): it => block(above: 1.1em, below: 0.5em, sticky: true, text(font: fonts-display, size: 1.15em, weight: 700, fill: carmine, it.body))
#show outline.entry.where(level: 1): set text(font: body-fonts)

#show footnote.entry: set text(size: 0.82em)
#set footnote.entry(separator: line(length: 22%, stroke: 0.6pt + carmine-light), clearance: 1em, gap: 0.35em, indent: 0pt)

// ---- title page

#page(header: none, footer: none, numbering: none, {
  set par(justify: false)
  v(1fr)
  align(center, {
    rubric(doc.kind)
    v(1em)
    text(size: 2.3em, weight: 700, hyphenate: false, E.edition)
    v(0.5em)
    text(size: 1.2em, fill: graphite, doc.subtitle)
    v(1.4em)
    line(length: 30%, stroke: 0.8pt + carmine)
    v(1.4em)
    text(size: 1.15em, doc.title)
  })
  v(2fr)
  block(width: 100%, {
    set text(font: fonts-small, size: 0.78em, fill: graphite)
    set par(justify: false, spacing: 0.6em)
    line(length: 100%, stroke: 0.5pt + hairline)
    par({ text(weight: 600, fill: ink, L.source + ": "); E.attribution })
    par({ text(weight: 600, fill: ink, L.license + ": "); E.license })
    par(L.free)
    par(L.rights)
  })
})

// ---- contents

#counter(page).update(1)
#block(below: 1em, rubric(L.contents))
#outline(title: none, depth: 1)
#pagebreak(weak: true)

// ---- the edition's front matter (preface, title page of 1630, …), plain text

#for part in E.front {
  pagebreak(weak: true)
  heading(level: 1, outlined: true, part.title)
  for blk in part.blocks {
    if blk.k == "h" {
      block(above: 1em, below: 0.5em, sticky: true, text(weight: 700, blk.t))
    } else if blk.center {
      align(center, par(justify: false, blk.t))
    } else {
      par(blk.t)
    }
  }
}

// ---- the books

#let verse-num(n) = if E.numbers == "superscript" {
  text(font: fonts-small, size: 0.6em, weight: 500, fill: graphite, baseline: -0.45em, str(n) + "\u{202F}")
} else if E.numbers == "inline" {
  text(font: fonts-small, size: 0.8em, weight: 600, fill: graphite, str(n) + "\u{00A0}")
} else { [] }

#let endnote-mark(n) = text(font: fonts-small, size: 0.6em, weight: 600, fill: carmine, baseline: -0.5em, str(n + 1))

#let verse-body(v, notes) = {
  for p in v.pieces {
    if p.k == "text" {
      if p.i { emph(p.t) } else { p.t }
    } else if p.k == "note" {
      let note = notes.at(p.n)
      if E.notes == "footnotes" {
        footnote({ text(weight: 600, note.label); [: ]; note.text })
      } else if E.notes == "endnotes" {
        endnote-mark(p.n)
      }
    }
  }
}

#let para-block(verses, notes) = par(justify: E.paragraphs, {
  for (i, v) in verses.enumerate() {
    verse-num(v.n)
    verse-body(v, notes)
    if i + 1 < verses.len() { " " }
  }
})

#let chapter-label(n) = L.chapter + " " + str(n)

#let book-body(b) = {
  for ch in b.chapters {
    heading(level: 2, outlined: false, chapter-label(ch.n))
    for blk in ch.blocks {
      if blk.k == "heading" {
        block(above: 0.8em, below: 0.4em, sticky: true, text(style: "italic", fill: graphite, size: 0.92em, blk.text))
      } else {
        para-block(blk.verses, b.notes)
      }
    }
  }
}

#for (i, b) in E.books.enumerate() {
  if i > 0 { pagebreak(weak: true) }
  heading(level: 1, outlined: true, b.name)
  if opt.columns == 2 { columns(2, gutter: 7mm, book-body(b)) } else { book-body(b) }
  if E.notes == "endnotes" and b.notes.len() > 0 {
    block(above: 1.6em, below: 0.8em, sticky: true, {
      line(length: 100%, stroke: 0.5pt + hairline)
      rubric(L.notes)
    })
    set text(size: 0.84em)
    set par(justify: false, hanging-indent: 2em, spacing: 0.45em)
    for (n, note) in b.notes.enumerate() {
      par({ box(width: 2em, text(weight: 600, fill: carmine, str(n + 1))); text(weight: 600, note.label); [: ]; note.text })
    }
  }
}
