//! Picks the fonts the web view would pick, so exported text matches the screen.
//!
//! The page asks for CSS names such as `-apple-system`, which only a browser understands, and relies on
//! the browser to find another font for characters the first one lacks.

use resvg::usvg::fontdb::{Database, Family, Query, Source, Stretch, Style, Weight, ID};
use std::collections::HashMap;
use std::rc::Rc;
use std::path::PathBuf;
use std::sync::{Arc, Mutex, OnceLock, RwLock};
use ttf_parser::{Face, Tag};

/// What the CSS names mean here, and which fonts to try for characters the chosen font lacks.
struct Platform {
    ui: &'static [&'static str],
    ui_mono: &'static [&'static str],
    ui_serif: &'static [&'static str],
    ui_rounded: &'static [&'static str],
    sans: &'static [&'static str],
    serif: &'static [&'static str],
    mono: &'static [&'static str],
    cursive: &'static [&'static str],
    fantasy: &'static [&'static str],
    emoji: &'static [&'static str],
    fallback: &'static [&'static str],
}

// The order follows what CoreText answers for text in the system font. PingFang is listed for older
// systems: current ones store it in a private outline format, so Hiragino Sans GB stands in.
#[cfg(target_os = "macos")]
const PLATFORM: Platform = Platform {
    ui: &[".SF NS", "Helvetica Neue"],
    ui_mono: &[".SF NS Mono", "Menlo"],
    ui_serif: &[".New York", "Times"],
    ui_rounded: &[".SF NS Rounded", ".SF NS"],
    sans: &["Helvetica", "Arial"],
    serif: &["Times", "Times New Roman"],
    mono: &["Menlo", "Courier"],
    cursive: &["Apple Chancery"],
    fantasy: &["Papyrus"],
    emoji: &["Apple Color Emoji"],
    fallback: &[
        ".SF Arabic", ".SF Hebrew", ".ThonburiUI", "Thonburi", ".SF Devanagari", ".SF Bangla", ".SF Tamil", ".SF Telugu", ".SF Kannada",
        ".SF Malayalam", ".SF Gujarati", ".SF Gurmukhi", ".SF Odia", ".SF Georgian", ".SF Armenian", "Geeza Pro", "Arial Hebrew",
        "Kohinoor Devanagari", "Helvetica", "Helvetica Neue", "PingFang SC", "Hiragino Sans GB", "Hiragino Sans", "Zapf Dingbats",
        "Apple SD Gothic Neo", ".Apple SD Gothic NeoI", "Apple Braille", "STIX Two Math", "Apple Symbols", "Arial Unicode MS",
    ],
};

#[cfg(target_os = "windows")]
const PLATFORM: Platform = Platform {
    ui: &["Segoe UI", "Tahoma"],
    ui_mono: &["Cascadia Mono", "Consolas"],
    ui_serif: &["Cambria", "Times New Roman"],
    ui_rounded: &["Segoe UI"],
    sans: &["Arial"],
    serif: &["Times New Roman"],
    mono: &["Consolas", "Courier New"],
    cursive: &["Comic Sans MS"],
    fantasy: &["Impact"],
    emoji: &["Segoe UI Emoji"],
    fallback: &[
        "Segoe UI", "Microsoft YaHei UI", "Microsoft YaHei", "Yu Gothic UI", "Meiryo", "Malgun Gothic", "Microsoft JhengHei", "SimSun", "Nirmala UI",
        "Leelawadee UI", "Ebrima", "Gadugi", "Sylfaen", "Myanmar Text", "Microsoft Himalaya", "Segoe UI Symbol", "Segoe UI Historic", "Cambria Math",
    ],
};

#[cfg(not(any(target_os = "macos", target_os = "windows")))]
const PLATFORM: Platform = Platform {
    ui: &["Adwaita Sans", "Cantarell", "Ubuntu Sans", "Ubuntu", "Noto Sans", "DejaVu Sans", "Liberation Sans"],
    ui_mono: &["Adwaita Mono", "Ubuntu Mono", "Noto Sans Mono", "DejaVu Sans Mono", "Liberation Mono"],
    ui_serif: &["Noto Serif", "DejaVu Serif", "Liberation Serif"],
    ui_rounded: &["Cantarell", "Noto Sans", "DejaVu Sans"],
    sans: &["DejaVu Sans", "Noto Sans", "Liberation Sans"],
    serif: &["DejaVu Serif", "Noto Serif", "Liberation Serif"],
    mono: &["DejaVu Sans Mono", "Noto Sans Mono", "Liberation Mono"],
    cursive: &["Z003", "DejaVu Serif"],
    fantasy: &["Impact", "DejaVu Sans"],
    emoji: &["Noto Color Emoji", "Twitter Color Emoji", "Twemoji"],
    fallback: &[
        "Noto Sans", "Noto Sans CJK SC", "Noto Sans CJK JP", "Source Han Sans SC", "WenQuanYi Micro Hei", "Droid Sans Fallback", "Noto Sans Arabic",
        "Noto Sans Hebrew", "Noto Sans Devanagari", "Noto Sans Thai", "Noto Sans Symbols", "Noto Sans Symbols 2", "DejaVu Sans", "FreeSans",
    ],
};

/// What a font file says about itself.
#[derive(Clone, Debug, PartialEq)]
pub struct FaceInfo {
    pub family: String,
    /// The weights it covers.
    pub from: u16,
    pub to: u16,
    pub italic: bool,
}

/// A font file the person added to the app.
#[derive(Clone)]
pub struct AddedFace {
    pub family: String,
    pub path: PathBuf,
    pub from: u16,
    pub to: u16,
    pub italic: bool,
}

/// Reads the name, weight and slant of a single font.
pub fn inspect(bytes: &[u8]) -> Result<FaceInfo, String> {
    match bytes.get(..4) {
        Some(b"wOFF" | b"wOF2") => return Err("Web fonts cannot be used. Add the .ttf or .otf file of the font instead.".into()),
        Some(b"ttcf") => return Err("It holds several fonts. Add them as separate .ttf or .otf files.".into()),
        _ => {}
    }
    let broken = "It is not a font that can be read. Use a .ttf or .otf file.";
    let range = Face::parse(bytes, 0).map_err(|_| broken)?.variation_axes().into_iter().find(|a| a.tag == Tag::from_bytes(b"wght")).map(|a| (a.min_value as u16, a.max_value as u16));
    let mut db = Database::new();
    db.load_font_data(bytes.to_vec());
    let face = db.faces().next().ok_or(broken)?;
    let (from, to) = range.unwrap_or((face.weight.0, face.weight.0));
    // The same characters the page leaves out, so both know the font by one name.
    let family: String = face.families.first().ok_or(broken)?.0.chars().filter(|c| !c.is_control() && !"\"'\\,;{}<>".contains(*c)).collect();
    let family = family.trim().to_owned();
    if family.is_empty() { Err(broken.into()) } else { Ok(FaceInfo { family, from, to, italic: face.style != Style::Normal }) }
}

struct Own {
    id: ID,
    from: u16,
    to: u16,
    italic: bool,
}

/// The installed fonts. Reading their names takes a moment, so it happens once per run.
struct Library {
    /// Fonts added to the app by lower-case family. They come before installed ones of the same name, as in the page.
    added: HashMap<String, Vec<Own>>,
    db: Arc<Database>,
    /// Lower-case family name to the name as stored. CSS names ignore case.
    families: HashMap<String, String>,
    /// Lower-case PostScript name to face. Web views accept these as family names too.
    faces: HashMap<String, ID>,
    fallbacks: Mutex<HashMap<(String, u16, bool), Option<String>>>,
}

static SYSTEM: OnceLock<Library> = OnceLock::new();
static ADDED: RwLock<Vec<AddedFace>> = RwLock::new(Vec::new());
/// The system's fonts and the added ones, until those change.
static LIBRARY: Mutex<Option<Arc<Library>>> = Mutex::new(None);

pub fn set_added(faces: Vec<AddedFace>) {
    *ADDED.write().unwrap() = faces;
    *LIBRARY.lock().unwrap() = None;
}

/// Names of the installed families.
pub fn families() -> Vec<String> {
    system().db.faces().filter_map(|f| Some(f.families.first()?.0.clone())).collect::<std::collections::BTreeSet<_>>().into_iter().collect()
}

fn library() -> Arc<Library> {
    let mut library = LIBRARY.lock().unwrap();
    library.get_or_insert_with(|| {
        let system = system();
        let (mut db, mut added) = (system.db.clone(), HashMap::<String, Vec<Own>>::new());
        for f in ADDED.read().unwrap().iter() {
            for id in Arc::make_mut(&mut db).load_font_source(Source::File(f.path.clone())) {
                added.entry(f.family.to_lowercase()).or_default().push(Own { id, from: f.from, to: f.to, italic: f.italic });
            }
        }
        Arc::new(Library { added, db, families: system.families.clone(), faces: system.faces.clone(), fallbacks: Mutex::default() })
    }).clone()
}

fn system() -> &'static Library {
    SYSTEM.get_or_init(|| {
        let mut db = Database::new();
        db.load_system_fonts();
        // macOS has a font with a box for every character, which would hide the fonts that have the real one.
        let boxes: Vec<_> = db.faces().filter(|f| f.post_script_name.contains("LastResort")).map(|f| f.id).collect();
        boxes.into_iter().for_each(|id| db.remove_face(id));
        let (mut families, mut faces) = (HashMap::new(), HashMap::new());
        for face in db.faces() {
            for (name, _) in &face.families {
                families.entry(name.to_lowercase()).or_insert_with(|| name.clone());
            }
            faces.entry(face.post_script_name.to_lowercase()).or_insert(face.id);
        }
        Library { added: HashMap::new(), db: Arc::new(db), families, faces, fallbacks: Mutex::default() }
    })
}

/// Reads the installed fonts ahead of the first export, without holding up the caller.
pub fn warm_up() {
    std::thread::spawn(library);
}

impl Library {
    fn family(&self, name: &str, weight: u16, italic: bool) -> Option<ID> {
        let name = name.to_lowercase();
        if let Some(own) = self.added.get(&name) {
            // As CSS does: bold text rather takes a heavier font, ordinary text a lighter one.
            let far = |f: &Own| if weight < f.from { (weight <= 500, f.from - weight) } else { (weight > 500 && weight > f.to, weight.saturating_sub(f.to)) };
            return own.iter().min_by_key(|f| (f.italic != italic, far(f))).map(|f| f.id);
        }
        let Some(family) = self.families.get(&name) else { return self.faces.get(&name).copied() };
        let style = if italic { Style::Italic } else { Style::Normal };
        self.db.query(&Query { families: &[Family::Name(family)], weight: Weight(weight), stretch: Stretch::Normal, style })
    }

    /// Finds one CSS family. Generic and system names stand for the first installed font of a list.
    fn css(&self, name: &str, weight: u16, italic: bool) -> Option<ID> {
        // Fontconfig's own answer comes first where there is one.
        let configured = |family: Family| if cfg!(any(target_os = "macos", target_os = "windows")) { None } else { self.family(self.db.family_name(&family), weight, italic) };
        let (list, first) = match name.to_ascii_lowercase().as_str() {
            "-apple-system" | "blinkmacsystemfont" | "-webkit-system-font" | "system-ui" | "ui-sans-serif" => (PLATFORM.ui, None),
            "ui-monospace" => (PLATFORM.ui_mono, None),
            "ui-serif" => (PLATFORM.ui_serif, None),
            "ui-rounded" => (PLATFORM.ui_rounded, None),
            "sans-serif" => (PLATFORM.sans, configured(Family::SansSerif)),
            "serif" => (PLATFORM.serif, configured(Family::Serif)),
            "monospace" => (PLATFORM.mono, configured(Family::Monospace)),
            "cursive" => (PLATFORM.cursive, None),
            "fantasy" => (PLATFORM.fantasy, None),
            _ => return self.family(name, weight, italic),
        };
        first.or_else(|| list.iter().find_map(|n| self.family(n, weight, italic)))
    }

    /// The font used when nothing that was asked for is installed.
    fn last_resort(&self, weight: u16, italic: bool) -> Option<ID> {
        self.css("serif", weight, italic).or_else(|| self.css("system-ui", weight, italic)).or_else(|| self.db.faces().next().map(|f| f.id))
    }

    /// Family that can draw all of `text`: the platform's usual choice, else any installed font.
    fn fallback(&self, db: &Database, text: &str, weight: u16, italic: bool) -> Option<String> {
        let key = (text.to_owned(), weight, italic);
        if let Some(hit) = self.fallbacks.lock().unwrap().get(&key) {
            return hit.clone();
        }
        let usual = PLATFORM.fallback.iter().chain(PLATFORM.emoji).find(|n| self.family(n, weight, italic).is_some_and(|id| draws(db, id, text)));
        let found = usual.map(|n| n.to_string()).or_else(|| {
            let mut faces: Vec<_> = self.db.faces().collect();
            faces.sort_by_key(|f| (f.families[0].0.starts_with('.'), f.style != Style::Normal, f.weight.0.abs_diff(weight)));
            faces.into_iter().find(|f| draws(db, f.id, text)).map(|f| f.families[0].0.clone())
        });
        self.fallbacks.lock().unwrap().insert(key, found.clone());
        found
    }
}

fn face<T>(db: &Database, id: ID, read: impl FnOnce(&Face) -> Option<T>) -> Option<T> {
    db.with_face_data(id, |data, index| read(&Face::parse(data, index).ok()?)).flatten()
}

/// Whether the font has every character, in an outline or picture format the exporters can read.
fn draws(db: &Database, id: ID, text: &str) -> bool {
    const FORMATS: [&[u8; 4]; 7] = [b"glyf", b"CFF ", b"CFF2", b"sbix", b"CBDT", b"COLR", b"SVG "];
    face(db, id, |f| {
        let readable = FORMATS.iter().any(|t| f.raw_face().table(Tag::from_bytes(t)).is_some());
        (readable && text.chars().all(|c| f.glyph_index(c).is_some_and(|g| g.0 != 0))).then_some(())
    })
    .is_some()
}

/// Keeps the font's file mapped while `db` lives. Otherwise it is opened again for every glyph.
fn keep_open(db: &mut Arc<Database>, id: ID) {
    if matches!(db.face(id).map(|f| &f.source), Some(Source::File(_))) {
        // SAFETY: the file is only read, and installed fonts are replaced rather than edited in place.
        unsafe { Arc::make_mut(db).make_shared_face_data(id) };
    }
}

/// One font out of a CSS `font-family` list. `family` is a name `usvg` resolves back to `id`.
#[derive(Clone)]
pub struct Choice {
    pub family: String,
    pub id: ID,
    /// The system font brings its own fonts for other scripts, which come before the rest of the list.
    pub system: bool,
}

/// The fonts of one export.
pub struct Fonts {
    library: Arc<Library>,
    pub db: Arc<Database>,
    stacks: HashMap<(String, u16, bool), Rc<Vec<Choice>>>,
}

impl Fonts {
    pub fn new() -> Self {
        let library = library();
        Fonts { db: library.db.clone(), library, stacks: HashMap::new() }
    }

    /// The installed fonts of a CSS `font-family` value in order. Empty only without any fonts at all.
    pub fn stack(&mut self, css: &str, weight: u16, italic: bool) -> Rc<Vec<Choice>> {
        let key = (css.to_owned(), weight, italic);
        if let Some(hit) = self.stacks.get(&key) {
            return hit.clone();
        }
        let names = css.split(',').map(|n| n.trim().trim_matches(['\'', '"']).trim()).filter(|n| !n.is_empty());
        let mut stack: Vec<Choice> = Vec::new();
        for name in names {
            if let Some(id) = self.library.css(name, weight, italic).filter(|id| stack.iter().all(|c| c.id != *id)) {
                let system = cfg!(target_os = "macos") && matches!(name.to_ascii_lowercase().as_str(), "-apple-system" | "blinkmacsystemfont" | "system-ui");
                stack.push(Choice { family: name.to_owned(), id, system });
            }
        }
        if stack.is_empty() {
            stack.extend(self.library.last_resort(weight, italic).map(|id| Choice { family: "serif".into(), id, system: false }));
        }
        stack.iter().for_each(|c| keep_open(&mut self.db, c.id));
        let stack = Rc::new(stack);
        self.stacks.insert(key, stack.clone());
        stack
    }

    pub fn resolver(&self) -> resvg::usvg::FontResolver<'static> {
        resolver(self.library.clone())
    }

    pub fn draws(&self, id: ID, text: &str) -> bool {
        draws(&self.db, id, text)
    }

    pub fn emoji(&mut self, text: &str) -> Option<Choice> {
        let choice = PLATFORM.emoji.iter().find_map(|n| Some(Choice { family: n.to_string(), id: self.library.family(n, 400, false)?, system: false }))?;
        keep_open(&mut self.db, choice.id);
        self.draws(choice.id, text).then_some(choice)
    }

    pub fn fallback(&mut self, text: &str, weight: u16, italic: bool) -> Option<Choice> {
        let family = self.library.fallback(&self.db, text, weight, italic)?;
        let id = self.library.family(&family, weight, italic)?;
        keep_open(&mut self.db, id);
        Some(Choice { family, id, system: false })
    }

    /// Extra space after each character in ems. CoreText applies the `trak` table of Apple's fonts,
    /// which tightens or loosens text depending on its size; `usvg` does not.
    pub fn tracking(&self, id: ID, size: f32) -> f32 {
        let track = |f: &Face| {
            let data = &f.tables().trak.as_ref()?.horizontal;
            let values = data.tracks.into_iter().find(|t| t.value == 0.0)?.values;
            let points: Vec<_> = data.sizes.into_iter().map(|s| s.0).zip(values).collect();
            let after = points.iter().position(|p| p.0 >= size).unwrap_or(points.len());
            let value = match (after.checked_sub(1).map(|i| points[i]), points.get(after)) {
                (Some((s0, v0)), Some(&(s1, v1))) => f32::from(v0) + (size - s0) / (s1 - s0) * (f32::from(v1) - f32::from(v0)),
                (Some((_, v)), None) | (None, Some(&(_, v))) => f32::from(v),
                (None, None) => 0.0,
            };
            Some(value / f32::from(f.units_per_em()))
        };
        if cfg!(target_os = "macos") { face(&self.db, id, track).unwrap_or(0.0) } else { 0.0 }
    }

    /// The weight a variable font has unless told otherwise.
    pub fn default_weight(&self, id: ID) -> Option<f32> {
        face(&self.db, id, |f| f.variation_axes().into_iter().find(|a| a.tag == Tag::from_bytes(b"wght")).map(|a| a.def_value))
    }

    /// Start and width in ems of each group of letters that is shaped together, left to right.
    pub fn clusters(&self, id: ID, text: &str, weight: f32, size: f32) -> Vec<(usize, f32)> {
        let shaped = self.db.with_face_data(id, |data, index| {
            let mut face = rustybuzz::Face::from_slice(data, index)?;
            face.set_variations(&[(b"wght", weight), (b"opsz", size)].map(|(tag, value)| rustybuzz::Variation { tag: Tag::from_bytes(tag), value }));
            let mut buffer = rustybuzz::UnicodeBuffer::new();
            buffer.push_str(text);
            buffer.guess_segment_properties();
            let glyphs = rustybuzz::shape(&face, &[], buffer);
            let mut out: Vec<(usize, f32)> = Vec::new();
            for (info, position) in glyphs.glyph_infos().iter().zip(glyphs.glyph_positions()) {
                let (start, width) = (info.cluster as usize, position.x_advance as f32 / face.units_per_em() as f32);
                match out.last_mut() {
                    Some(last) if last.0 == start => last.1 += width,
                    _ => out.push((start, width)),
                }
            }
            Some(out)
        });
        shaped.flatten().unwrap_or_default()
    }

    /// Width of a space in ems.
    pub fn space(&self, id: ID) -> f32 {
        face(&self.db, id, |f| Some(f32::from(f.glyph_hor_advance(f.glyph_index(' ')?)?) / f32::from(f.units_per_em()))).unwrap_or(0.25)
    }
}

/// The same choices for text that reaches `usvg` as it is, such as text inside embedded SVG images.
fn resolver(library: Arc<Library>) -> resvg::usvg::FontResolver<'static> {
    use resvg::usvg::{FontFamily, FontStyle};
    let other = library.clone();
    resvg::usvg::FontResolver {
        select_font: Box::new(move |font, db| {
            let italic = font.style() != FontStyle::Normal;
            let named = font.families().iter().find_map(|f| {
                let name = match f {
                    FontFamily::Serif => "serif",
                    FontFamily::SansSerif => "sans-serif",
                    FontFamily::Cursive => "cursive",
                    FontFamily::Fantasy => "fantasy",
                    FontFamily::Monospace => "monospace",
                    FontFamily::Named(name) => name,
                };
                library.css(name, font.weight(), italic)
            });
            let id = named.or_else(|| library.last_resort(font.weight(), italic))?;
            keep_open(db, id);
            Some(id)
        }),
        select_fallback: Box::new(move |c, used, db| {
            let library = &other;
            let base = library.db.face(*used.first()?)?;
            let (weight, italic) = (base.weight.0, base.style != Style::Normal);
            let id = library.family(&library.fallback(db, c.encode_utf8(&mut [0; 4]), weight, italic)?, weight, italic)?;
            keep_open(db, id);
            (!used.contains(&id)).then_some(id)
        }),
    }
}
