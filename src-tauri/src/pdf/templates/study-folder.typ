// Study folder: passages in the chosen versions, own notes, cross references, quotes from works.
#import "common.typ": *
#show: setup

#title-block()
#show: body-columns

#for sec in B.sections {
  passage-heading(sec.heading, B.sections.len())
  for t in sec.texts {
    block(above: 0.9em, below: 0.35em, sticky: true, version-tag(t.code + " · " + t.title))
    if t.verses.len() == 0 { caption(L.noText) } else { text(lang: t.lang, verse-text(t.verses)) }
  }
  if sec.notes.len() > 0 {
    heading(level: 2, L.notes)
    for n in sec.notes { note-block(n) }
  }
  if sec.xrefs.len() > 0 {
    heading(level: 2, L.crossRefs)
    xref-list(sec.xrefs)
  }
  if sec.quotes.len() > 0 {
    heading(level: 2, L.quotes)
    for q in sec.quotes { quote-block(q) }
  }
}

#if B.quotes.len() > 0 {
  heading(level: 1, L.quotes)
  for q in B.quotes { quote-block(q) }
}

#sources-section()
