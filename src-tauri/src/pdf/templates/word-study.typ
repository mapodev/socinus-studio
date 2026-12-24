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

// Shares of the most frequent renderings per version as stacked bars (`chart-colors` of
// common.typ, slot 1 = most frequent; the table above names every rendering).
#let stacked = B.renderings.filter(r => r.total > 0 and r.items.len() > 0)
#if stacked.len() > 0 {
  v(0.6em)
  caption(L.renderingShares)
  v(0.2em)
  set par(justify: false)
  grid(
    columns: (auto, 1fr),
    column-gutter: 8pt,
    row-gutter: 5pt,
    align: (left + horizon, left + horizon),
    ..stacked
      .map(r => {
        let head = r.items.slice(0, calc.min(5, r.items.len()))
        let used = head.map(i => i.count).sum()
        let total = calc.max(r.total, used)
        let rest = total - used
        let segs = head.enumerate().map(((k, i)) => (i.count / total, chart-colors.at(k)))
        if rest > 0 { segs.push((rest / total, chart-other)) }
        (
          version-tag(r.code),
          box(width: 100%, height: 7pt, clip: true, radius: 1.5pt, stack(
            dir: ltr,
            ..segs.map(((share, color)) => rect(width: share * 100%, height: 7pt, fill: color, stroke: none)),
          )),
        )
      })
      .flatten(),
  )
  v(0.2em)
  {
    set text(font: fonts-small, size: 0.72em, fill: graphite)
    for (k, c) in chart-colors.enumerate() {
      box(baseline: 0.1em, rect(width: 6pt, height: 6pt, fill: c, stroke: none))
      h(2pt)
      str(k + 1)
      h(8pt)
    }
    box(baseline: 0.1em, rect(width: 6pt, height: 6pt, fill: chart-other, stroke: none))
    h(2pt)
    L.otherRenderings
  }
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

// Among the Socinians: work index of the verses with this word (references only; at most three
// short excerpts, as far as the export rule grants them).
#if B.works.items.len() > 0 {
  heading(level: 2, L.worksIndex)
  caption(str(B.works.totalRefs) + " " + L.worksSummary)
  v(0.3em)
  set par(justify: false, spacing: 0.5em, leading: 0.6em)
  for w in B.works.items {
    block(above: 0.7em, below: 0.3em, breakable: false, {
      text(weight: 600, w.title)
      let meta = (w.author, if w.year == none { none } else { str(w.year) }).filter(x => x != none)
      if meta.len() > 0 {
        h(0.5em)
        caption(meta.join(", "))
      }
      h(1fr)
      text(font: fonts-small, size: 0.8em, fill: graphite, str(w.refs) + "×")
    })
    for sec in w.sections {
      block(above: 0.4em, below: 0.4em, inset: (left: 10pt), {
        text(size: 0.92em, if sec.title == none { "–" } else { sec.title })
        h(0.5em)
        ref-label(text(size: 0.85em, sec.refs))
      })
    }
    if w.moreSections > 0 {
      block(above: 0.2em, inset: (left: 10pt), caption("+ " + str(w.moreSections) + " " + L.moreSections))
    }
    if w.excerpt != none { quote-block(w.excerpt) }
  }
  if B.works.more > 0 {
    v(0.3em)
    caption("+ " + str(B.works.more) + " " + L.moreWorks)
  }
}

#sources-section()
