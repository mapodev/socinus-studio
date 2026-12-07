// Bible study / handout: text, outline, discussion questions with answer lines, note lines.
#import "common.typ": *
#show: setup

#title-block()

#let st = B.at("study", default: none)
#if st != none {
  block(above: -0.4em, below: 1em, rubric(if st.leader { L.leaderVersion } else { L.participantVersion }))
}

#for p in B.passages {
  passage-heading(p.heading, B.passages.len())
  block(above: 0.6em, below: 0.35em, sticky: true, version-tag(B.version.code + " · " + B.version.title))
  if p.verses.len() == 0 { caption(L.noText) } else { text(lang: B.version.lang, verse-text(p.verses)) }
}

// Bible study builder: leader version with notes and answers, participant version with lines.
#if st != none {
  if st.leader and st.intro != "" {
    heading(level: 2, L.leaderNotes)
    note-block(st.intro)
  }
  let n = 0
  let refs-only = false
  for sec in st.sections {
    heading(level: 1, sec.title)
    for q in sec.questions {
      n += 1
      block(breakable: false, above: 1em, {
        set par(justify: false, hanging-indent: 1.4em)
        par({
          box(width: 1.4em, text(font: fonts-small, weight: 600, fill: carmine, str(n) + "."))
          if q.quote != none { q.quote.text } else if q.text != "" { q.text } else { ref-label(q.label) }
        })
        if q.quote != none {
          pad(left: 1.4em, caption([— #q.label]))
        }
        if st.leader {
          if q.answer != "" { pad(left: 1.4em, note-block(q.answer)) }
        } else {
          pad(left: 1.4em, note-lines(3))
        }
      })
      if q.quote == none and q.text == "" { refs-only = true }
    }
  }
  if st.quotes.len() > 0 {
    heading(level: 1, L.socinianQuotes)
    for q in st.quotes {
      if q.quote != none {
        quote-block(q.quote)
      } else {
        refs-only = true
        block(above: 0.7em, below: 0.7em, inset: (left: 11pt, y: 1pt), stroke: (left: 0.8pt + carmine-light), ref-label(q.label))
      }
      if st.leader and q.note != "" { note-block(q.note) }
    }
  }
  if refs-only { notice(L.referenceOnly) }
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
