// Interlinear sheet: source text word by word with transliteration, Strong number, morphology
// and gloss; Hebrew runs right to left. Below each verse a grammar key and the translation.
#import "common.typ": *
#show: setup

#title-block()

#let word-box(w, rtl-verse) = box(inset: (x: 3.5pt, y: 3pt), {
  set par(justify: false, leading: 0.35em)
  set align(center)
  set text(dir: ltr)
  stack(
    dir: ttb,
    spacing: 3.2pt,
    if rtl-verse {
      text(font: fonts-hebrew, size: 1.45em, dir: rtl, w.surface)
    } else {
      text(size: 1.25em, weight: 500, w.surface)
    },
    text(style: "italic", size: 0.8em, fill: graphite, w.translit),
    text(font: fonts-small, size: 0.68em, weight: 600, fill: ultramarine, if w.strong == none { "–" } else { w.strong }),
    text(font: fonts-small, size: 0.62em, fill: graphite, if w.morph == none { "" } else { w.morph }),
    text(size: 0.84em, weight: 500, if w.gloss == none { "" } else { w.gloss }),
  )
})

#let grammar-key(words) = {
  let seen = ()
  let items = ()
  for w in words {
    if w.morph != none and w.morphLabel != "" and not seen.contains(w.morph) {
      seen.push(w.morph)
      items.push([#text(weight: 600, w.morph) #w.morphLabel])
    }
  }
  if items.len() > 0 {
    block(above: 0.5em, below: 0.2em, {
      set text(font: fonts-small, size: 0.66em, fill: graphite)
      set par(justify: false, spacing: 0.3em)
      items.join([ #h(0.2em)·#h(0.2em) ])
    })
  }
}

#for g in B.groups {
  passage-heading(g.heading, B.groups.len())
  for verse in g.verses {
    block(breakable: true, above: 1.1em, below: 0.6em, {
      block(below: 0.25em, sticky: true, ref-label(verse.label))
      {
        set text(dir: if verse.rtl { rtl } else { ltr })
        set par(justify: false, leading: 0.9em)
        verse.words.map(w => word-box(w, verse.rtl)).join(" ")
      }
      grammar-key(verse.words)
      if verse.translation != none {
        block(above: 0.4em, {
          set par(justify: true)
          version-tag(B.translation)
          h(0.5em)
          text(lang: B.translationLang, verse.translation)
        })
      }
      line(length: 100%, stroke: 0.4pt + hairline)
    })
  }
}

#sources-section()
