//! Converts the app's own SVG to PDF and PNG without a browser.

mod fonts;
mod images;
mod text;

use fonts::Fonts;
use krilla::geom::{PathBuilder, Rect, Size, Transform};
use krilla::page::PageSettings;
use krilla::paint::FillRule;
use krilla::surface::Surface;
use krilla::{Document, SerializeSettings};
use krilla_svg::{SurfaceExt, SvgSettings};
use resvg::{tiny_skia, usvg};
use std::collections::HashMap;
use usvg::roxmltree::{self, Node};

pub use fonts::{families, inspect, set_added, warm_up, AddedFace, FaceInfo};

const MAX_SIDE: f32 = 16_000.0;
const MAX_AREA: f32 = 120_000_000.0;
/// Points per CSS pixel.
const POINTS: f32 = 0.75;
/// Longest page side PDF readers accept, in points.
const MAX_PAGE: f32 = 14_400.0;
const A4: (f32, f32) = (595.276, 841.89);
const MARGIN: f32 = 42.52;

/// Runs a conversion on its own thread. A panic inside a library becomes an error instead of taking the
/// app down, and deeply nested drawings get enough stack.
fn guarded<T: Send>(work: impl FnOnce() -> Result<T, String> + Send) -> Result<T, String> {
    std::thread::scope(|scope| {
        let thread = std::thread::Builder::new().name("export".into()).stack_size(64 << 20).spawn_scoped(scope, work);
        thread.map_err(|e| format!("The export could not start: {e}"))?.join().unwrap_or_else(|_| Err("Something in this document could not be converted.".into()))
    })
}

fn parse(svg: &str, fonts: &Fonts) -> Result<usvg::Tree, String> {
    let problem = images::Problem::default();
    let options = usvg::Options {
        fontdb: fonts.db.clone(),
        font_resolver: fonts.resolver(),
        image_href_resolver: images::resolver(problem.clone()),
        ..Default::default()
    };
    let tree = usvg::Tree::from_str(svg, &options).map_err(|e| format!("The drawing could not be read: {e}"))?;
    let problem = problem.lock().unwrap().take();
    problem.map_or(Ok(tree), Err)
}

pub fn to_png(svg: &str, scale: f32) -> Result<Vec<u8>, String> {
    guarded(|| {
        let mut fonts = Fonts::new();
        let tree = parse(&text::prepare(svg, &mut fonts)?, &fonts)?;
        let (w, h) = (tree.size().width(), tree.size().height());
        let scale = if scale.is_finite() && scale > 0.0 { scale } else { 1.0 };
        let scale = scale.min(MAX_SIDE / w).min(MAX_SIDE / h).min((MAX_AREA / (w * h)).sqrt());
        let mut map = tiny_skia::Pixmap::new((w * scale).round().max(1.0) as u32, (h * scale).round().max(1.0) as u32)
            .ok_or("The image is too large to export.")?;
        resvg::render(&tree, tiny_skia::Transform::from_scale(scale, scale), &mut map.as_mut());
        map.encode_png().map_err(|e| format!("The image could not be written: {e}"))
    })
}

fn document() -> Document {
    Document::new_with(SerializeSettings { render_svg_glyph_fn: krilla_svg::render_svg_glyph, ..Default::default() })
}

fn finish(document: Document) -> Result<Vec<u8>, String> {
    use krilla::error::KrillaError;
    document.finish().map_err(|e| match e {
        KrillaError::Image(..) => "An image in this document is damaged and could not be exported.".into(),
        KrillaError::Font(..) => "A font in this document could not be exported.".into(),
        _ => "The PDF could not be written.".to_string(),
    })
}

/// Draws a whole page from one drawing. `draw` gets the size in points of the drawing.
fn page(document: &mut Document, width: f32, height: f32, draw: impl FnOnce(&mut Surface) -> Option<()>) -> Result<(), String> {
    let mut page = document.start_page_with(PageSettings::from_wh(width, height).ok_or("The drawing has no size.")?);
    let mut surface = page.surface();
    let drawn = draw(&mut surface);
    surface.finish();
    page.finish();
    drawn.ok_or_else(|| "The drawing could not be converted.".into())
}

/// One page of exactly the drawing's size, or scaled down when that is more than a PDF page can be.
pub fn to_pdf(svg: &str) -> Result<Vec<u8>, String> {
    guarded(|| {
        let mut fonts = Fonts::new();
        let tree = parse(&text::prepare(svg, &mut fonts)?, &fonts)?;
        let (w, h) = (tree.size().width(), tree.size().height());
        let scale = POINTS.min(MAX_PAGE / w).min(MAX_PAGE / h);
        let (pw, ph) = ((w * scale).min(MAX_PAGE), (h * scale).min(MAX_PAGE));
        let mut out = document();
        page(&mut out, pw, ph, |s| s.draw_svg(&tree, Size::from_wh(pw, ph)?, SvgSettings::default()))?;
        finish(out)
    })
}

/// A4 pages from one tall drawing. `breaks` are the heights where a page may end, such as the gaps
/// between lines and blocks; each page takes as much as fits. A stretch without any is cut between lines
/// of text. Every page holds only its own part of the drawing, and all pages share fonts and images.
pub fn to_pdf_pages(svg: &str, breaks: &[f32]) -> Result<Vec<u8>, String> {
    guarded(|| {
        let mut fonts = Fonts::new();
        let svg = text::prepare(svg, &mut fonts)?;
        let source = Source::new(&svg)?;
        let tree = parse(&source.tagged, &fonts)?;
        let (w, h) = (tree.size().width(), tree.size().height());
        let scale = ((A4.0 - 2.0 * MARGIN) / w).min(POINTS);
        let room = (A4.1 - 2.0 * MARGIN) / scale;

        let mut extents = HashMap::new();
        collect_extents(tree.root(), &mut extents);
        drop(tree);
        let solid: Vec<_> = source.doc.descendants().filter(|n| matches!(n.tag_name().name(), "text" | "image"))
            .filter_map(|n| extents.get(&Source::id(n)).copied()).collect();
        let mut pages = paginate(h, room, breaks, &solid);
        // Padding below the last block must not leave an empty sheet. Backgrounds do not count.
        let shows = |top: f32| solid.iter().chain(extents.values().filter(|(t, b)| b - t < h * 0.98)).any(|(_, bottom)| *bottom > top + 0.5);
        while pages.len() > 1 && !shows(pages[pages.len() - 1].0) {
            pages.pop();
        }

        let mut out = document();
        for (top, bottom) in pages {
            let part = parse(&source.part(&extents, top, bottom, room), &fonts)?;
            page(&mut out, A4.0, A4.1, |s| {
                s.push_transform(&Transform::from_translate((A4.0 - w * scale) / 2.0, MARGIN - top * scale));
                let mut clip = PathBuilder::new();
                clip.push_rect(Rect::from_xywh(0.0, top * scale, w * scale, (bottom - top) * scale)?);
                s.push_clip_path(&clip.finish()?, &FillRule::NonZero);
                s.draw_svg(&part, Size::from_wh(w * scale, h * scale)?, SvgSettings::default())?;
                s.pop();
                s.pop();
                Some(())
            })?;
        }
        finish(out)
    })
}

/// Top and bottom of each page. `solid` holds the text lines and images, which a cut must not go through.
fn paginate(height: f32, room: f32, breaks: &[f32], solid: &[(f32, f32)]) -> Vec<(f32, f32)> {
    let mut pages = Vec::new();
    let mut top = 0.0;
    // Half a pixel of rounding is not worth another page.
    while height - top > room + 0.5 {
        let safe = breaks.iter().copied().filter(|b| *b > top + 1.0 && *b <= top + room + 0.01).fold(f32::NAN, f32::max);
        let bottom = if safe.is_nan() {
            // A block taller than the page: move the cut up until it is between lines.
            let mut cut = top + room;
            while let Some(&(t, _)) = solid.iter().find(|(t, b)| b - t <= room && *t < cut - 0.01 && *b > cut + 0.01) {
                cut = t;
            }
            if cut > top + 1.0 { cut } else { top + room }
        } else {
            safe
        };
        pages.push((top, bottom));
        top = bottom;
    }
    pages.push((top, height));
    pages
}

type Extents = HashMap<String, (f32, f32)>;

/// Vertical extent of every element that has an id.
fn collect_extents(group: &usvg::Group, out: &mut Extents) {
    for node in group.children() {
        if !node.id().is_empty() {
            let b = node.abs_stroke_bounding_box();
            let e = out.entry(node.id().to_owned()).or_insert((b.top(), b.bottom()));
            *e = (e.0.min(b.top()), e.1.max(b.bottom()));
        }
        if let usvg::Node::Group(g) = node {
            collect_extents(g, out);
        }
    }
}

/// A drawing that can be cut into pages by leaving out the elements a page does not show.
struct Source<'a> {
    svg: &'a str,
    doc: roxmltree::Document<'a>,
    /// The drawing with an id on every element, to find where each one ends up.
    tagged: String,
}

impl<'a> Source<'a> {
    fn new(svg: &'a str) -> Result<Self, String> {
        let doc = roxmltree::Document::parse(svg).map_err(|e| format!("The drawing could not be read: {e}"))?;
        let (mut tagged, mut done) = (String::with_capacity(svg.len() * 2), 0);
        for node in doc.descendants().filter(|n| n.is_element() && n.tag_name().name() != "tspan" && !n.has_attribute("id")) {
            let start = node.range().start;
            let name = svg[start..].find(|c: char| c.is_whitespace() || c == '/' || c == '>').map_or(svg.len(), |i| start + i);
            tagged.push_str(&svg[done..name]);
            tagged.push_str(&format!(r#" id="{}""#, Self::id(node)));
            done = name;
        }
        tagged.push_str(&svg[done..]);
        Ok(Source { svg, doc, tagged })
    }

    fn id(node: Node) -> String {
        node.attribute("id").map_or_else(|| format!("page-part-{}", node.id().get()), str::to_owned)
    }

    fn part(&self, extents: &Extents, top: f32, bottom: f32, room: f32) -> String {
        let mut out = String::new();
        self.cut(self.doc.root_element(), extents, (top, bottom, room), &mut out);
        out
    }

    fn cut(&self, node: Node, extents: &Extents, page: (f32, f32, f32), out: &mut String) {
        let name = node.tag_name().name();
        let inside = matches!(name, "svg" | "g") && !node.has_attribute("mask") && !node.has_attribute("filter");
        if let (true, Some(first), Some(last)) = (inside, node.first_child(), node.last_child()) {
            out.push_str(&self.svg[node.range().start..first.range().start]);
            node.children().filter(Node::is_element).for_each(|n| self.cut(n, extents, page, out));
            out.push_str(&self.svg[last.range().end..node.range().end]);
            return;
        }
        let (top, bottom, room) = page;
        let shown = match extents.get(&Self::id(node)) {
            // A line of text that touches a break belongs to one page, not to both.
            Some(&(t, b)) if name == "text" && b - t <= room => (top..bottom).contains(&((t + b) / 2.0)),
            Some(&(t, b)) => b > top && t < bottom,
            None => matches!(name, "defs" | "style" | "clipPath" | "mask" | "filter" | "pattern" | "marker" | "symbol" | "linearGradient" | "radialGradient"),
        };
        if shown {
            out.push_str(&self.svg[node.range()]);
        }
    }
}

#[cfg(test)]
mod tests;
