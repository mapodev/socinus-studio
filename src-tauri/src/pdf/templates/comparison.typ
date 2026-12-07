// Comparison table: a passage in 2–6 versions side by side, rows aligned by canon verse.
#import "common.typ": *
#show: setup
// Four or more columns read better across the page.
#set page(flipped: B.versions.len() > 3)

#title-block()

#let n = B.versions.len()
#let head(v) = {
  set par(justify: false)
  version-tag(v.code)
  linebreak()
  text(font: fonts-small, size: 0.72em, fill: graphite, v.title)
}

#for g in B.groups {
  passage-heading(g.heading, B.groups.len())
  {
    set text(size: if n > 3 { 0.86em } else { 0.95em })
    set par(justify: false, leading: 0.55em)
    table(
      columns: (auto,) + (1fr,) * n,
      stroke: (x, y) => (
        bottom: if y == 0 { 0.8pt + ink } else { 0.4pt + hairline },
        left: if x > 1 { 0.4pt + hairline } else { none },
      ),
      inset: (x: 6pt, y: 5pt),
      align: top + left,
      table.header(..([], ..B.versions.map(head))),
      ..g
        .rows
        .map(r => (
          text(font: fonts-small, size: 0.8em, weight: 600, fill: carmine, r.label),
          // Each column hyphenates in the language of its version.
          ..r.cells.enumerate().map(((i, c)) => if c == none { text(fill: graphite, "—") } else { text(lang: B.versions.at(i).lang, c) }),
        ))
        .flatten(),
    )
  }
}

#sources-section()
