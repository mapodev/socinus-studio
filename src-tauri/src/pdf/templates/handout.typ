// Bible study / handout: text, outline, discussion questions with answer lines, note lines.
#import "common.typ": *
#show: setup

#title-block()

#for p in B.passages {
  heading(level: 1, p.heading)
  block(above: 0.6em, below: 0.35em, sticky: true, version-tag(B.version.code + " · " + B.version.title))
  if p.verses.len() == 0 { caption(L.noText) } else { text(lang: B.version.lang, verse-text(p.verses)) }
}

#if B.outline.len() > 0 {
  heading(level: 1, L.outline)
  set par(justify: false, spacing: 0.6em)
  for item in B.outline {
    block(above: if item.level == 0 { 0.8em } else { 0.4em }, inset: (left: 1.4em * item.level), {
      if item.level == 0 { text(weight: 600, item.text) } else { [– #item.text] }
      if item.refs.len() > 0 {
        h(0.5em)
        ref-label(item.refs.map(r => r.label).join("; "))
      }
    })
  }
}

#if B.questions.len() > 0 {
  heading(level: 1, L.questions)
  for (i, q) in B.questions.enumerate() {
    block(breakable: false, above: 1em, {
      set par(justify: false, hanging-indent: 1.4em)
      par({
        box(width: 1.4em, text(font: fonts-small, weight: 600, fill: carmine, str(i + 1) + "."))
        q
      })
      pad(left: 1.4em, note-lines(2))
    })
  }
}

#if B.noteLines > 0 {
  heading(level: 1, L.noteSpace)
  note-lines(B.noteLines)
}

#sources-section()
