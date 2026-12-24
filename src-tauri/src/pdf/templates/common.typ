// Shared layout of all Socinus Studio documents (style of the Socinus Bible: Inter, carmine for
// references and the margin rule, ultramarine sparingly, generous white space).
// All content comes from data.json and is set as plain text, never evaluated as markup.

#let doc = json("data.json")
#let L = doc.labels
#let opt = doc.options
#let B = doc.body

#let ink = rgb("#161B28")
#let graphite = rgb("#586173")
#let carmine = rgb("#A3153B")
#let carmine-light = rgb("#E6AFBE")
#let carmine-wash = rgb("#FCE4EB")
#let ultramarine = rgb("#2A46C0")
#let hairline = rgb("#E3E6EC")
#let wash = rgb("#F2F3F7")
// The Studio's light chart palette (`--c-chart-1…5`, `--c-chart-other` in src/theme): series in order.
#let chart-colors = (rgb("#2A46C0"), rgb("#F47230"), rgb("#00B894"), rgb("#F2A600"), rgb("#EE7FAC"))
#let chart-other = rgb("#8C94A3")

#let fonts-text = ("Inter Text", "Noto Sans Hebrew")
#let fonts-small = ("Inter Small", "Noto Sans Hebrew")
#let fonts-display = ("Inter Display", "Inter Text", "Noto Sans Hebrew")
#let fonts-hebrew = ("Noto Sans Hebrew", "Inter Text")

#let rubric(body) = text(font: fonts-small, size: 0.72em, weight: 600, tracking: 0.08em, fill: carmine, upper(body))
#let caption(body) = text(font: fonts-small, size: 0.8em, fill: graphite, body)
#let version-tag(code) = text(font: fonts-small, size: 0.74em, weight: 600, tracking: 0.04em, fill: ultramarine, code)
#let ref-label(body) = text(font: fonts-small, weight: 600, fill: carmine, body)

#let notice(body) = block(
  width: 100%,
  above: 0.8em,
  below: 0.8em,
  fill: carmine-wash,
  inset: (x: 9pt, y: 7pt),
  stroke: (left: 2pt + carmine),
  text(font: fonts-small, size: 0.82em, body),
)

#let setup(body) = {
  set document(title: doc.title, author: "Socinus Studio")
  let m = opt.margin * 1mm
  set page(
    paper: opt.paper,
    margin: (left: m, right: m, top: m + 5mm, bottom: m + 3mm),
    header: context {
      if here().page() > 1 {
        set text(font: fonts-small, size: 7.5pt, fill: graphite)
        set par(justify: false)
        grid(columns: (1fr, auto), column-gutter: 1em, doc.title, doc.kind)
        v(-4pt)
        line(length: 100%, stroke: 0.4pt + hairline)
      }
    },
    footer: context {
      set text(font: fonts-small, size: 7.5pt, fill: graphite)
      grid(
        columns: (1fr, auto),
        [Socinus Studio #h(0.3em) · #h(0.3em) #doc.date],
        [#counter(page).display() / #counter(page).final().first()],
      )
    },
  )
  set text(font: fonts-text, size: opt.fontSize * 1pt, lang: doc.lang, hyphenate: true, fill: ink)
  // Book setting: justified with hyphenation, a little more leading than screen text, and the
  // optimised (Knuth–Plass) line breaker with costs that prefer fewer hyphens and no widows.
  set par(justify: true, leading: 0.72em, spacing: 1em, linebreaks: "optimized")
  set text(costs: (hyphenation: 140%, runt: 160%, widow: 200%, orphan: 200%))
  set list(marker: text(fill: carmine, [–]))
  show heading: set text(font: fonts-display, fill: ink, hyphenate: false)
  show heading: set par(justify: false)
  show heading.where(level: 1): it => block(
    above: 1.7em,
    below: 0.85em,
    sticky: true,
    stroke: (left: 2pt + carmine),
    inset: (left: 9pt, y: 2pt),
    text(size: 1.4em, weight: 600, it.body),
  )
  show heading.where(level: 2): it => block(above: 1.3em, below: 0.6em, sticky: true, rubric(it.body))
  show outline.entry.where(level: 1): set text(font: fonts-text)
  body
}

#let title-block() = {
  block(width: 100%, below: 1.2em, {
    set par(justify: false, spacing: 0.4em)
    rubric(doc.kind)
    v(0.2em)
    text(font: fonts-display, size: 2.1em, weight: 700, hyphenate: false, doc.title)
    if doc.subtitle != none {
      parbreak()
      text(size: 1.1em, fill: graphite, doc.subtitle)
    }
    parbreak()
    caption(doc.date)
    v(0.3em)
    line(length: 100%, stroke: 0.5pt + hairline)
  })
  if doc.truncated { notice(L.truncated) }
  if doc.limited { notice(L.limited) }
  if opt.toc {
    block(below: 0.6em, rubric(L.contents))
    outline(title: none, depth: 1)
    v(0.8em)
  }
}

// Heading of a passage group, left out where it would only repeat the document title.
#let passage-heading(h, count) = if count > 1 or h != doc.title { heading(level: 1, h) } else { v(0.4em) }

#let body-columns(body) = if opt.columns == 2 { columns(2, gutter: 7mm, body) } else { body }

// A paragraph of user text: blank lines separate paragraphs, single newlines break lines.
#let user-text(s) = {
  for (i, para) in s.split("\n\n").enumerate() {
    let lines = para.split("\n")
    par(justify: false, lines.map(l => [#l]).join(linebreak()))
  }
}

#let verse-num(n) = text(font: fonts-small, size: 0.62em, weight: 500, fill: graphite, baseline: -0.42em, n)
#let chapter-num(c) = text(font: fonts-display, size: 0.95em, weight: 700, fill: carmine, str(c))

#let verse-text(verses) = par({
  for (i, v) in verses.enumerate() {
    if i > 0 and v.chapter != none {
      chapter-num(v.chapter)
      h(0.25em)
    }
    // Narrow no-break space: the number never ends a line apart from its verse.
    verse-num(str(v.n) + "\u{202F}")
    v.text
    if i + 1 < verses.len() { " " }
  }
})

#let quote-block(q) = block(above: 0.8em, below: 0.8em, inset: (left: 11pt, y: 1pt), stroke: (left: 0.8pt + carmine-light), {
  set par(spacing: 0.4em)
  par(text(style: "italic", q.text))
  par(justify: false, caption({
    [— ]
    q.source
    if q.section != none [, #q.section]
  }))
})

#let note-block(n) = block(above: 0.6em, below: 0.6em, inset: (left: 11pt, y: 1pt), stroke: (left: 0.8pt + graphite), user-text(n))

#let xref-list(items) = {
  set text(font: fonts-small, size: 0.82em)
  set par(justify: false, hanging-indent: 2.6em, spacing: 0.45em)
  for x in items {
    par({
      box(width: 2.6em, text(weight: 600, fill: carmine, x.verse))
      x.targets.join(" · ")
    })
  }
}

// Ruled lines for handwriting; each line is a block so a heading stays with the first one.
#let note-lines(n) = {
  for i in range(n) {
    block(above: 0pt, below: 0pt, width: 100%, height: 7.5mm, breakable: false, place(bottom, line(length: 100%, stroke: 0.4pt + hairline)))
  }
}

#let sources-section() = {
  let s = doc.sources
  if s.versions.len() == 0 and s.extra.len() == 0 and not s.works { return }
  v(1.6em)
  // Kept on one page: the rubric never stands alone at the foot of a page.
  block(breakable: false, width: 100%, {
    line(length: 100%, stroke: 0.5pt + hairline)
    v(0.2em)
    rubric(L.sources)
    set text(font: fonts-small, size: 0.76em, fill: graphite)
    set par(justify: false, spacing: 0.55em)
    for ver in s.versions {
      par({
        text(weight: 600, fill: ink, ver.title)
        [: ]
        ver.text
      })
    }
    for key in s.extra { par(L.at(key)) }
    if s.works { par(L.contentRights) }
  })
}
