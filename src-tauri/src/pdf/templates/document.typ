// Note document: the user's own text block by block; embedded passages as fetched and granted by
// the export guard (otherwise only the reference).
#import "common.typ": *
#show: setup

#title-block()

#let refs-only = false
#for b in B.blocks {
  if b.kind == "heading" {
    heading(level: calc.max(1, calc.min(b.level, 2)), b.text)
  } else if b.kind == "paragraph" {
    if b.text != "" { user-text(b.text) }
  } else if b.kind == "bullet" or b.kind == "ordered" {
    // Ordered items arrive with their number in the text ("2. …").
    block(above: 0.35em, below: 0.35em, inset: (left: 1.2em * calc.max(0, b.level - 1)), {
      set par(justify: false, hanging-indent: 1.1em)
      par({
        if b.kind == "bullet" { box(width: 1.1em, text(fill: carmine, [–])) }
        b.text
      })
    })
  } else if b.kind == "quote" {
    note-block(b.text)
  } else if b.kind == "verses" {
    block(above: 0.8em, below: 0.8em, inset: (left: 11pt, y: 1pt), stroke: (left: 0.8pt + carmine), {
      block(below: 0.35em, sticky: true, {
        ref-label(b.label)
        h(0.5em)
        version-tag(b.version)
      })
      if b.verses == none { refs-only = true } else { verse-text(b.verses) }
    })
  } else if b.kind == "work" {
    if b.quote != none {
      quote-block(b.quote)
    } else {
      refs-only = true
      block(above: 0.7em, below: 0.7em, inset: (left: 11pt, y: 1pt), stroke: (left: 0.8pt + carmine-light), ref-label(b.label))
    }
  }
}
#if refs-only { notice(L.referenceOnly) }

#sources-section()
