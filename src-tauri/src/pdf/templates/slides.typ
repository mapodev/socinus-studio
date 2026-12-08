// Slide decks as vector PDF (one slide per page, or handouts with 2/4/6 slides and note lines).
// The slides are laid out in the app (src/panels/slides/layout.ts); data.json carries finished
// drawing operations in base pixels: rectangles and single text lines at a baseline. Text is set
// here with the embedded fonts, so the PDF is crisp at any size. All content is plain data.

#let doc = json("data.json")
#let px = doc.scale * 1pt

#let fonts = (
  display: ("Inter Display", "Inter Text", "Noto Sans Hebrew"),
  text: ("Inter Text", "Noto Sans Hebrew"),
  small: ("Inter Small", "Inter Text", "Noto Sans Hebrew"),
  hebrew: ("Noto Sans Hebrew", "Inter Text"),
)

#set document(title: doc.title, author: "Socinus Studio")
#set text(lang: doc.lang, hyphenate: false)
#set par(justify: false)

#let draw-text(op, k) = {
  let body = text(
    font: fonts.at(op.f),
    weight: op.w,
    size: op.z * px * k,
    style: if op.i { "italic" } else { "normal" },
    tracking: op.k * 1em,
    fill: rgb(op.c),
    top-edge: "baseline",
    bottom-edge: "baseline",
    dir: if op.rtl { rtl } else { ltr },
    op.s,
  )
  context {
    let w = measure(body).width
    let line = box(width: w + 0.5pt, body)
    let x = op.x * px * k
    let y = op.y * px * k
    if op.rot != 0 {
      place(top + left, dx: x, dy: y, rotate(op.rot * 1deg, origin: top + left, reflow: false, line))
    } else if op.a == "r" {
      place(top + left, dx: x - w - 0.5pt, dy: y, line)
    } else if op.a == "c" {
      place(top + left, dx: x - w / 2, dy: y, line)
    } else {
      place(top + left, dx: x, dy: y, line)
    }
  }
}

// One slide at factor k of its page size.
#let slide(s, k) = box(width: doc.width * px * k, height: doc.height * px * k, clip: true, {
  for op in s.ops {
    if op.t == "r" {
      place(top + left, dx: op.x * px * k, dy: op.y * px * k, rect(width: op.w * px * k, height: op.h * px * k, fill: rgb(op.c), stroke: none))
    } else {
      draw-text(op, k)
    }
  }
})

#let hair = rgb("#C5C9D1")
#let grey = rgb("#586173")

#let note-lines(n, w) = block(width: w, height: n * 8.5mm, {
  for i in range(n) {
    place(top + left, dy: (i + 1) * 8.5mm, line(length: w, stroke: 0.5pt + hair))
  }
})

#let framed(s, k) = box(stroke: 0.5pt + hair, slide(s, k))

#let number(i) = text(font: fonts.small, size: 7.5pt, fill: grey, str(i + 1))

#if doc.handout == 0 {
  set page(width: doc.width * px, height: doc.height * px, margin: 0pt)
  for (i, s) in doc.slides.enumerate() {
    if i > 0 { pagebreak() }
    slide(s, 1)
  }
} else {
  set page(
    paper: "a4",
    margin: (x: 18mm, top: 20mm, bottom: 18mm),
    header: context {
      set text(font: fonts.small, size: 8pt, fill: grey)
      grid(columns: (1fr, auto), doc.title, [#counter(page).display() / #counter(page).final().first()])
      v(-2mm)
      line(length: 100%, stroke: 0.5pt + hair)
    },
    footer: context { set text(font: fonts.small, size: 7.5pt, fill: grey); align(right, "Socinus Studio") },
  )
  let per = doc.handout
  let wide = doc.width / doc.height > 1.5
  // Sizes chosen so that every row (slide or note lines, whichever is taller) fits A4.
  let slide-w = if per == 2 { if wide { 150mm } else { 112mm } } else if per == 4 { if wide { 92mm } else { 64mm } } else { if wide { 84mm } else { 62mm } }
  let k = slide-w / (doc.width * px)
  let pages = range(calc.ceil(doc.slides.len() / per))
  for p in pages {
    if p > 0 { pagebreak() }
    let items = doc.slides.enumerate().slice(p * per, calc.min((p + 1) * per, doc.slides.len()))
    if per == 2 {
      grid(
        columns: 1,
        row-gutter: 9mm,
        ..items.map(((i, s)) => align(center, stack(dir: ttb, spacing: 3mm, grid(columns: (auto, auto), column-gutter: 3mm, number(i), framed(s, k)), note-lines(if wide { 4 } else { 3 }, slide-w)))),
      )
    } else if per == 4 {
      grid(
        columns: (auto, auto, 1fr),
        column-gutter: 4mm,
        row-gutter: 8mm,
        ..items.map(((i, s)) => (number(i), framed(s, k), note-lines(if wide { 6 } else { 5 }, 100%))).flatten(),
      )
    } else {
      grid(
        columns: (1fr, 1fr),
        column-gutter: 8mm,
        row-gutter: 7mm,
        ..items.map(((i, s)) => stack(dir: ttb, spacing: 2mm, grid(columns: (auto, auto), column-gutter: 2mm, number(i), framed(s, k)), note-lines(3, slide-w))),
      )
    }
  }
}
