// Sermon outline: sermon text, then the numbered outline with the quoted passages of each point.
#import "common.typ": *
#show: setup

#title-block()

#if B.passages.len() > 0 {
  heading(level: 1, L.mainText)
  for p in B.passages {
    block(above: 0.8em, below: 0.35em, sticky: true, {
      ref-label(p.heading)
      h(0.5em)
      version-tag(B.version.code)
    })
    if p.verses.len() == 0 { caption(L.noText) } else { text(lang: B.version.lang, verse-text(p.verses)) }
  }
}

#if B.outline.len() > 0 {
  heading(level: 1, L.outline)
  let counts = (0, 0, 0, 0)
  let patterns = ("I.", "1.", "a)", "i.")
  for item in B.outline {
    let l = item.level
    counts.at(l) = counts.at(l) + 1
    for d in range(l + 1, 4) { counts.at(d) = 0 }
    let number = item.at("number", default: none)
    if number == none { number = numbering(patterns.at(l), counts.at(l)) }
    block(above: if l == 0 { 1.1em } else { 0.55em }, inset: (left: 1.8em * l), {
      set par(justify: false, hanging-indent: 1.8em)
      par({
        box(width: 1.8em, text(font: fonts-small, weight: 600, fill: carmine, number))
        let kind = item.at("kind", default: "point")
        if kind == "illustration" {
          text(style: "italic", [#text(font: fonts-small, weight: 600, fill: graphite, L.illustration): #item.text])
        } else if kind == "note" {
          text(font: fonts-small, size: 0.9em, fill: graphite, [#text(weight: 600, L.speakerNote): #item.text])
        } else if l == 0 { text(weight: 600, size: 1.08em, item.text) } else { item.text }
      })
      for r in item.refs {
        block(above: 0.35em, inset: (left: 1.8em), {
          set par(justify: true)
          ref-label(r.label)
          if r.text != none and r.text != "" {
            h(0.5em)
            text(lang: B.version.lang, fill: graphite, r.text)
          }
        })
      }
    })
  }
}

#if B.noteLines > 0 {
  heading(level: 1, L.noteSpace)
  note-lines(B.noteLines)
}

#sources-section()
