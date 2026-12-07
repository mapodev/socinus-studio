// Word study: lexicon entry, key figures, distribution chart, renderings per version,
// frequent forms and a concordance excerpt with the word highlighted.
#import "common.typ": *
#show: setup

#title-block()

#let lemma-font = if B.rtl { fonts-hebrew } else { fonts-display }

// Head: lemma, transliteration, Strong number, short meaning.
#block(below: 1.2em, {
  set par(justify: false)
  grid(
    columns: (auto, 1fr),
    column-gutter: 14pt,
    align: (left + bottom, left + bottom),
    text(font: lemma-font, size: 2.6em, weight: 600, dir: if B.rtl { rtl } else { ltr }, if B.lemma == none { "" } else { B.lemma }),
    {
      text(size: 1.15em, style: "italic", if B.translit == none { "" } else { B.translit })
      if B.pronunciation != none {
        h(0.6em)
        caption("[" + B.pronunciation + "]")
      }
      linebreak()
      text(font: fonts-small, weight: 600, fill: ultramarine, B.strong)
      if B.gloss != none {
        h(0.6em)
        text(weight: 600, B.gloss)
      }
    },
  )
})

// Key figures.
#let tile(value, label) = block(width: 100%, inset: (x: 10pt, y: 8pt), fill: wash, radius: 3pt, {
  set par(justify: false, spacing: 0.2em)
  text(font: fonts-display, size: 1.7em, weight: 700, str(value))
  parbreak()
  caption(label)
})
#grid(
  columns: (1fr,) * 4,
  column-gutter: 8pt,
  tile(B.stats.occurrences, L.occurrences),
  tile(B.stats.verses, L.verses),
  tile(B.stats.books, L.books),
  tile(B.stats.forms, L.forms),
)

// Distribution over the books of the testament.
#heading(level: 2, L.distribution)
#{
  let dist = B.distribution
  let mx = calc.max(1, ..dist.map(d => d.count))
  let h = 30mm
  grid(
    columns: (1fr,) * dist.len(),
    column-gutter: 1.2pt,
    row-gutter: 3pt,
    ..dist.map(d => box(height: h, width: 100%, align(bottom + center, stack(
      dir: ttb,
      spacing: 1.5pt,
      if d.count > 0 { text(font: fonts-small, size: 5pt, fill: graphite, str(d.count)) },
      rect(width: 100%, height: calc.max(0.6pt, h * 0.86 * d.count / mx), fill: if d.count > 0 { carmine } else { hairline }, stroke: none),
    )))),
    ..dist.map(d => align(center + top, rotate(-90deg, reflow: true, text(font: fonts-small, size: 5.2pt, fill: graphite, d.book)))),
  )
}

// Definition from the lexicon.
#heading(level: 2, L.definition)
#block({
  set par(justify: true, spacing: 0.55em)
  for line in B.definition {
    if line.len() == 0 { v(0.3em) } else {
      par(line.map(r => {
        let t = r.t
        if r.b and r.i { text(weight: 600, style: "italic", t) } else if r.b { text(weight: 600, t) } else if r.i {
          text(style: "italic", t)
        } else { t }
      }).join())
    }
  }
})

// Renderings in the versions.
#if B.renderings.len() > 0 {
  heading(level: 2, L.renderings)
  set par(justify: false)
  table(
    columns: (auto, auto, 1fr),
    stroke: (x, y) => (bottom: 0.4pt + hairline),
    inset: (x: 5pt, y: 4.5pt),
    align: (left + top, right + top, left + top),
    ..B
      .renderings
      .map(r => (
        version-tag(r.code),
        text(font: fonts-small, size: 0.8em, fill: graphite, str(r.total) + "×"),
        r.items.map(i => [#i.word#text(font: fonts-small, size: 0.7em, fill: graphite, baseline: -0.35em, str(i.count))]).join(" · "),
      ))
      .flatten(),
  )
}

// Frequent forms.
#if B.forms.len() > 0 {
  heading(level: 2, L.frequentForms)
  set par(justify: false)
  table(
    columns: (auto, auto, auto, 1fr, auto),
    stroke: (x, y) => (bottom: 0.4pt + hairline),
    inset: (x: 5pt, y: 4pt),
    align: (x, y) => if x == 4 { right + horizon } else { left + horizon },
    ..B
      .forms
      .map(f => (
        text(font: lemma-font, size: 1.1em, dir: if B.rtl { rtl } else { ltr }, f.surface),
        text(style: "italic", size: 0.85em, f.translit),
        text(font: fonts-small, size: 0.75em, fill: ultramarine, if f.morph == none { "" } else { f.morph }),
        text(font: fonts-small, size: 0.72em, fill: graphite, f.morphLabel),
        text(font: fonts-small, size: 0.8em, str(f.count) + "×"),
      ))
      .flatten(),
  )
}

// Concordance excerpt.
#if B.concordance.items.len() > 0 {
  heading(level: 2, L.concordance + " · " + B.concordance.code)
  caption(str(B.concordance.items.len()) + " " + L.of + " " + str(B.concordance.total) + " " + L.verses)
  v(0.3em)
  show: body-columns
  set text(lang: B.concordance.lang)
  set par(justify: false, hanging-indent: 1.2em, spacing: 0.55em)
  for item in B.concordance.items {
    par({
      ref-label(item.ref)
      h(0.5em)
      for r in item.runs {
        if r.at(1) { highlight(fill: carmine-wash, text(weight: 600, r.at(0))) } else { r.at(0) }
      }
    })
  }
}

#sources-section()
