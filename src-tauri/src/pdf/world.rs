//! Sealed Typst world (PLAN §9): no network, no packages, no file system access.
//!
//! Visible are only the embedded fonts, the embedded templates and the virtual file
//! `/data.json` holding the content. Content is **never** spliced in as markup: templates read it
//! as data via `json("data.json")`, so no text (note, verse) can ever execute Typst code.

use std::sync::LazyLock;

use typst::diag::{FileError, FileResult};
use typst::foundations::{Bytes, Datetime, Duration};
use typst::syntax::{FileId, RootedPath, Source, VirtualPath, VirtualRoot};
use typst::text::{Font, FontBook};
use typst::utils::LazyHash;
use typst::{Library, LibraryExt, World};

/// Embedded fonts (SIL OFL 1.1, `public/fonts/`).
const FONT_FILES: &[&[u8]] = &[
    include_bytes!("../../../public/fonts/InterText-Regular.ttf"),
    include_bytes!("../../../public/fonts/InterText-Italic.ttf"),
    include_bytes!("../../../public/fonts/InterText-Medium.ttf"),
    include_bytes!("../../../public/fonts/InterText-SemiBold.ttf"),
    include_bytes!("../../../public/fonts/InterText-SemiBoldItalic.ttf"),
    include_bytes!("../../../public/fonts/InterSmall-Regular.ttf"),
    include_bytes!("../../../public/fonts/InterSmall-Medium.ttf"),
    include_bytes!("../../../public/fonts/InterSmall-SemiBold.ttf"),
    include_bytes!("../../../public/fonts/InterDisplay-SemiBold.ttf"),
    include_bytes!("../../../public/fonts/InterDisplay-Bold.ttf"),
    include_bytes!("../../../public/fonts/NotoSansHebrew-Regular.ttf"),
    include_bytes!("../../../public/fonts/NotoSansHebrew-Medium.ttf"),
    // Book builder (F17): reading font and serif face, see `fonts/README.md`.
    include_bytes!("fonts/AtkinsonHyperlegibleNext-Regular.ttf"),
    include_bytes!("fonts/AtkinsonHyperlegibleNext-Italic.ttf"),
    include_bytes!("fonts/AtkinsonHyperlegibleNext-SemiBold.ttf"),
    include_bytes!("fonts/AtkinsonHyperlegibleNext-SemiBoldItalic.ttf"),
    include_bytes!("fonts/LibertinusSerif-Regular.otf"),
    include_bytes!("fonts/LibertinusSerif-Italic.otf"),
    include_bytes!("fonts/LibertinusSerif-Bold.otf"),
    include_bytes!("fonts/LibertinusSerif-BoldItalic.otf"),
];

/// Shared building blocks of all templates.
pub const COMMON: &str = include_str!("templates/common.typ");

struct Fonts {
    book: LazyHash<FontBook>,
    fonts: Vec<Font>,
}

static FONTS: LazyLock<Fonts> = LazyLock::new(|| {
    let fonts: Vec<Font> = FONT_FILES.iter().flat_map(|data| Font::iter(Bytes::new(*data))).collect();
    Fonts { book: LazyHash::new(FontBook::from_fonts(&fonts)), fonts }
});

static LIBRARY: LazyLock<LazyHash<Library>> = LazyLock::new(|| LazyHash::new(Library::builder().build()));

fn project_file(path: &str) -> FileId {
    RootedPath::new(VirtualRoot::Project, VirtualPath::new(path).expect("valid virtual path")).intern()
}

/// One compilation: template (embedded Typst source) plus data (JSON).
pub struct StudioWorld {
    main: Source,
    common: Source,
    common_id: FileId,
    data_id: FileId,
    data: Bytes,
}

impl StudioWorld {
    pub fn new(template: &'static str, data_json: Vec<u8>) -> Self {
        Self::from_sources(template.to_string(), COMMON.to_string(), data_json)
    }

    /// A world from template sources read at run time (template development in tests).
    pub(crate) fn from_sources(template: String, common: String, data_json: Vec<u8>) -> Self {
        let main_id = project_file("/main.typ");
        let common_id = project_file("/common.typ");
        StudioWorld {
            main: Source::new(main_id, template),
            common: Source::new(common_id, common),
            common_id,
            data_id: project_file("/data.json"),
            data: Bytes::new(data_json),
        }
    }

    /// Only our virtual project files exist; packages (`@preview/…`) are always denied.
    fn deny(id: FileId) -> FileError {
        let path = id.get();
        match path.root() {
            VirtualRoot::Package(_) => FileError::AccessDenied,
            VirtualRoot::Project => FileError::NotFound(path.vpath().get_with_slash().into()),
        }
    }
}

impl World for StudioWorld {
    fn library(&self) -> &LazyHash<Library> {
        &LIBRARY
    }

    fn book(&self) -> &LazyHash<FontBook> {
        &FONTS.book
    }

    fn main(&self) -> FileId {
        self.main.id()
    }

    fn source(&self, id: FileId) -> FileResult<Source> {
        if id == self.main.id() {
            Ok(self.main.clone())
        } else if id == self.common_id {
            Ok(self.common.clone())
        } else if id == self.data_id {
            Err(FileError::NotSource)
        } else {
            Err(Self::deny(id))
        }
    }

    fn file(&self, id: FileId) -> FileResult<Bytes> {
        if id == self.data_id {
            Ok(self.data.clone())
        } else if id == self.main.id() {
            Ok(Bytes::from_string(self.main.clone()))
        } else if id == self.common_id {
            Ok(Bytes::from_string(self.common.clone()))
        } else {
            Err(Self::deny(id))
        }
    }

    fn font(&self, index: usize) -> Option<Font> {
        FONTS.fonts.get(index).cloned()
    }

    /// No date from the environment: if a template needs a date, it comes with the data.
    fn today(&self, _offset: Option<Duration>) -> Option<Datetime> {
        None
    }
}
