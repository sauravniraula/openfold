//! Rewrites the text of a drawing so that `usvg` lays it out like the web view.
//!
//! `usvg` damages lines that need more than one font: a joined emoji or an Arabic word can wipe out the
//! text around it. So every line is split into runs that one font can draw, each placed on its own.
//! Font weights between the hundreds and Apple's size-specific tracking are spelled out as well.

use super::fonts::{Choice, Fonts};
use resvg::usvg::{self, roxmltree};
use roxmltree::{Document, Node};
use std::fmt::Write;
use std::ops::Range;
use unicode_bidi::{BidiInfo, Level};
use unicode_segmentation::UnicodeSegmentation;

const XML: &str = "http://www.w3.org/XML/1998/namespace";

pub fn escape(text: &str) -> String {
    text.replace('&', "&amp;").replace('<', "&lt;").replace('>', "&gt;").replace('"', "&quot;")
}

struct Run {
    range: Range<usize>,
    font: Choice,
    rtl: bool,
    /// Known in advance for the scripts `usvg` measures wrongly.
    width: Option<f32>,
}

struct Look<'a> {
    family: &'a str,
    size: f32,
    weight: f32,
    /// `weight` as `usvg` accepts it.
    rounded: u16,
    italic: bool,
    spacing: f32,
}

fn inherited<'a>(node: Node<'a, '_>, name: &str) -> Option<&'a str> {
    node.ancestors().find_map(|n| n.attribute(name))
}

fn number(value: Option<&str>) -> Option<f32> {
    value?.trim().trim_end_matches("px").parse().ok().filter(|v: &f32| v.is_finite())
}

pub fn prepare(svg: &str, fonts: &mut Fonts) -> Result<String, String> {
    let doc = Document::parse(svg).map_err(|e| format!("The drawing could not be read: {e}"))?;
    let (mut out, mut done) = (String::with_capacity(svg.len() + svg.len() / 4), 0);
    for node in doc.descendants().filter(Node::is_text) {
        let Some(parent) = node.parent().filter(|p| matches!(p.tag_name().name(), "text" | "tspan" | "a")) else { continue };
        if !parent.ancestors().any(|n| n.has_tag_name((parent.tag_name().namespace().unwrap_or(""), "text"))) || parent.ancestors().any(|n| n.tag_name().name() == "textPath") {
            continue;
        }
        if let Some(text) = line(node, parent, fonts)? {
            out.push_str(&svg[done..node.range().start]);
            out.push_str(&text);
            done = node.range().end;
        }
    }
    out.push_str(&svg[done..]);
    Ok(out)
}

/// Replacement for one text node, or `None` when it is fine as it is.
fn line(node: Node, parent: Node, fonts: &mut Fonts) -> Result<Option<String>, String> {
    let alone = parent.children().count() == 1;
    let keep = parent.ancestors().find_map(|n| n.attribute((XML, "space"))) == Some("preserve");
    let mut text = node.text().unwrap_or_default().replace(['\n', '\r', '\t', '\u{85}', '\u{2028}', '\u{2029}'], " ");
    if alone && !keep {
        text = text.split_whitespace().collect::<Vec<_>>().join(" ");
    }
    if text.trim().is_empty() {
        return Ok(None);
    }

    let weight = match inherited(parent, "font-weight") {
        Some("bold") => 700.0,
        value => number(value).unwrap_or(400.0).clamp(1.0, 1000.0),
    };
    // CSS looks for a bolder face first above 400 and for a lighter one first below it.
    let rounded = if weight > 400.0 { (weight / 100.0).ceil() } else { (weight / 100.0).floor() }.clamp(1.0, 9.0) as u16 * 100;
    let look = Look {
        family: inherited(parent, "font-family").unwrap_or("serif"),
        size: number(inherited(parent, "font-size")).unwrap_or(12.0),
        weight,
        rounded,
        italic: matches!(inherited(parent, "font-style"), Some("italic" | "oblique")),
        spacing: number(inherited(parent, "letter-spacing")).unwrap_or(0.0),
    };
    let stack = fonts.stack(look.family, rounded, look.italic);
    let first = stack.first().ok_or("No fonts were found on this computer, so text cannot be exported.")?;
    let length = number(parent.attribute("textLength")).filter(|v| *v > 0.0);
    let runs = split(&text, &look, &stack, fonts);
    let x = parent.attribute("x").map_or((parent.tag_name().name() == "text").then_some(0.0), |x| number(Some(x))).filter(|_| alone);
    let runs = if x.is_some() { syllables(&text, runs, &look, fonts) } else { runs };

    if let [run @ Run { width: None, .. }] = runs.as_slice() {
        let attrs = attributes(run, &look, first, fonts);
        if attrs.is_empty() {
            return Ok(None);
        }
        let fit = length.map(|l| fit(l, run, &look, fonts)).unwrap_or_default();
        return Ok(Some(format!(r#"<tspan{}{attrs}{fit}>{}</tspan>"#, space(keep || alone), escape(&text))));
    }

    let attrs: Vec<String> = runs.iter().map(|r| attributes(r, &look, first, fonts)).collect();
    let mut out = String::new();
    // Without a known start the runs still get the right fonts, only not their own places.
    let Some(x) = x else {
        for (run, attrs) in runs.iter().zip(&attrs) {
            let _ = write!(out, "<tspan{}{attrs}>{}</tspan>", space(keep), escape(&text[run.range.clone()]));
        }
        return Ok(Some(out));
    };

    let widths = measure(&text, &runs, &attrs, &look, fonts)?;
    let natural: f32 = widths.iter().sum();
    let scale = length.filter(|_| natural > 0.0).map_or(1.0, |l| l / natural);
    let anchor = match inherited(parent, "text-anchor") { Some("middle") => 0.5, Some("end") => 1.0, _ => 0.0 };
    let mut places = vec![0.0; runs.len()];
    let mut at = x - natural * scale * anchor;
    for i in visual_order(&text, &runs) {
        places[i] = at;
        at += widths[i] * scale;
    }
    // Written in reading order, which is what copying and searching a PDF follow.
    for (i, run) in runs.iter().enumerate() {
        let part = &text[run.range.clone()];
        let fit = if length.is_some() && run.width.is_none() && !part.trim().is_empty() { fit(widths[i] * scale, run, &look, fonts) } else { String::new() };
        let _ = write!(out, r#"<tspan{} x="{:.3}" text-anchor="start"{}{fit}>{}</tspan>"#, space(true), places[i], attrs[i], escape(part));
    }
    Ok(Some(out))
}

fn space(keep: bool) -> &'static str {
    if keep { r#" xml:space="preserve""# } else { "" }
}

/// Text in Apple's fonts only differs in spacing, so its letters must not be squeezed to fit.
fn fit(length: f32, run: &Run, look: &Look, fonts: &Fonts) -> String {
    let adjust = if fonts.tracking(run.font.id, look.size) == 0.0 { "spacingAndGlyphs" } else { "spacing" };
    format!(r#" textLength="{length:.3}" lengthAdjust="{adjust}""#)
}

fn attributes(run: &Run, look: &Look, first: &Choice, fonts: &Fonts) -> String {
    let mut out = String::new();
    if run.font.id != first.id {
        let _ = write!(out, r#" font-family="'{}'""#, escape(&run.font.family));
    }
    if look.weight != f32::from(look.rounded) {
        let _ = write!(out, r#" font-weight="{}""#, look.rounded);
    }
    // `usvg` leaves a variable font at its own default for 400, and that is lighter in some fonts.
    if let Some(default) = fonts.default_weight(run.font.id) {
        if look.weight != f32::from(look.rounded) || (look.weight == 400.0 && default != 400.0) {
            let _ = write!(out, r#" font-variation-settings="'wght' {}""#, look.weight);
        }
    }
    let tracking = fonts.tracking(run.font.id, look.size) * look.size;
    if tracking != 0.0 {
        let _ = write!(out, r#" letter-spacing="{:.4}""#, look.spacing + tracking);
    }
    out
}

/// Characters that only change their neighbours, so a font need not have them.
fn ignorable(c: char) -> bool {
    matches!(c, '\u{ad}' | '\u{61c}' | '\u{200b}'..='\u{200f}' | '\u{202a}'..='\u{202e}' | '\u{2060}'..='\u{206f}' | '\u{fe00}'..='\u{fe0f}' | '\u{feff}' | '\u{e0000}'..='\u{e0fff}')
}

/// Whether a character is shown as a colour picture: asked for by a variation selector, or by default.
fn emoji(cluster: &str) -> bool {
    if cluster.contains('\u{fe0e}') {
        return false;
    }
    cluster.contains('\u{fe0f}')
        || cluster.chars().next().is_some_and(|c| {
            matches!(c, '\u{1f000}'..='\u{1faff}' | '\u{231a}' | '\u{231b}' | '\u{23e9}'..='\u{23ec}' | '\u{23f0}' | '\u{23f3}' | '\u{25fd}' | '\u{25fe}' | '\u{2614}' | '\u{2615}'
                | '\u{2648}'..='\u{2653}' | '\u{267f}' | '\u{2693}' | '\u{26a1}' | '\u{26aa}' | '\u{26ab}' | '\u{26bd}' | '\u{26be}' | '\u{26c4}' | '\u{26c5}' | '\u{26ce}' | '\u{26d4}'
                | '\u{26ea}' | '\u{26f2}' | '\u{26f3}' | '\u{26f5}' | '\u{26fa}' | '\u{26fd}' | '\u{2705}' | '\u{270a}' | '\u{270b}' | '\u{2728}' | '\u{274c}' | '\u{274e}'
                | '\u{2753}'..='\u{2755}' | '\u{2757}' | '\u{2795}'..='\u{2797}' | '\u{27b0}' | '\u{27bf}' | '\u{2b1b}' | '\u{2b1c}' | '\u{2b50}' | '\u{2b55}')
        })
}

/// Splits a line wherever the font or the direction changes.
fn split(text: &str, look: &Look, stack: &[Choice], fonts: &mut Fonts) -> Vec<Run> {
    let first = &stack[0];
    if text.is_ascii() {
        return vec![Run { range: 0..text.len(), font: first.clone(), rtl: false, width: None }];
    }
    let bidi = BidiInfo::new(text, Some(Level::ltr()));
    let mut runs: Vec<Run> = Vec::new();
    for (start, cluster) in text.grapheme_indices(true) {
        let base: String = cluster.chars().filter(|c| !ignorable(*c)).collect();
        let lead = base.chars().next();
        let picture = if emoji(cluster) { lead.and_then(|c| fonts.emoji(c.encode_utf8(&mut [0; 4]))) } else { None };
        let font = picture
            .or_else(|| stack.iter().take_while(|c| !c.system).chain(stack.iter().find(|c| c.system)).find(|c| fonts.draws(c.id, &base)).cloned())
            .or_else(|| stack.iter().any(|c| c.system).then(|| fonts.fallback(&base, look.rounded, look.italic)).flatten())
            .or_else(|| stack.iter().find(|c| fonts.draws(c.id, &base)).cloned())
            .or_else(|| fonts.fallback(&base, look.rounded, look.italic))
            // Some fonts lack only an accent; the letter matters more.
            .or_else(|| lead.and_then(|c| fonts.fallback(c.encode_utf8(&mut [0; 4]), look.rounded, look.italic)))
            .unwrap_or_else(|| first.clone());
        let (range, rtl) = (start..start + cluster.len(), bidi.levels[start].is_rtl());
        match runs.last_mut() {
            Some(last) if last.rtl == rtl && (last.font.id == font.id || base.is_empty()) => last.range.end = range.end,
            _ => runs.push(Run { range, font, rtl, width: None }),
        }
    }
    // Brackets and spaces beside right-to-left words are drawn with them, or they would not be mirrored.
    let words = |run: &Run| run.rtl && text[run.range.clone()].contains(char::is_alphabetic);
    let mut i = 0;
    while i < runs.len() {
        let part = &text[runs[i].range.clone()];
        let loose = runs[i].rtl && !part.contains(char::is_alphanumeric);
        if loose && i > 0 && words(&runs[i - 1]) && fonts.draws(runs[i - 1].font.id, part) {
            runs[i - 1].range.end = runs[i].range.end;
            runs.remove(i);
        } else if loose && runs.get(i + 1).is_some_and(|next| words(next) && fonts.draws(next.font.id, part)) {
            runs[i + 1].range.start = runs[i].range.start;
            runs.remove(i);
        } else {
            i += 1;
        }
    }
    runs.dedup_by(|next, last| {
        let same = next.rtl == last.rtl && next.font.id == last.font.id;
        if same {
            last.range.end = next.range.end;
        }
        same
    });
    // One font can draw both directions, and `usvg` orders those correctly by itself.
    if runs.iter().all(|r| r.font.id == runs[0].font.id) {
        runs.truncate(1);
        runs[0].range = 0..text.len();
    }
    runs
}

/// Splits the scripts that build syllables out of several letters into those syllables. `usvg` takes a
/// syllable to be as wide as its widest letter, which would pile them on top of each other.
fn syllables(text: &str, runs: Vec<Run>, look: &Look, fonts: &Fonts) -> Vec<Run> {
    let mut out = Vec::with_capacity(runs.len());
    for run in runs {
        let part = &text[run.range.clone()];
        let built = part.contains(|c| matches!(c, '\u{900}'..='\u{109f}' | '\u{1780}'..='\u{17ff}' | '\u{a980}'..='\u{a9ff}' | '\u{aa60}'..='\u{aa7f}'));
        if !built || run.rtl || BidiInfo::new(part, Some(Level::ltr())).has_rtl() {
            out.push(run);
            continue;
        }
        let clusters = fonts.clusters(run.font.id, part, look.weight, look.size);
        if clusters.is_empty() {
            out.push(run);
            continue;
        }
        for (i, (start, width)) in clusters.iter().enumerate() {
            let end = clusters.get(i + 1).map_or(part.len(), |next| next.0);
            out.push(Run { range: run.range.start + start..run.range.start + end, font: run.font.clone(), rtl: false, width: Some(width * look.size + look.spacing) });
        }
    }
    out
}

/// Indexes of the runs from left to right.
fn visual_order(text: &str, runs: &[Run]) -> Vec<usize> {
    let bidi = BidiInfo::new(text, Some(Level::ltr()));
    let Some(paragraph) = bidi.paragraphs.first() else { return (0..runs.len()).collect() };
    let (levels, spans) = bidi.visual_runs(paragraph, paragraph.range.clone());
    let mut order = Vec::with_capacity(runs.len());
    for span in spans {
        let mut inside: Vec<usize> = (0..runs.len()).filter(|&i| span.contains(&runs[i].range.start) && !order.contains(&i)).collect();
        if levels[span.start].is_rtl() {
            inside.reverse();
        }
        order.extend(inside);
    }
    order.extend((0..runs.len()).filter(|i| !order.contains(i)).collect::<Vec<_>>());
    order
}

/// Width of each run, taken from `usvg` itself so that it agrees with the final layout.
fn measure(text: &str, runs: &[Run], attrs: &[String], look: &Look, fonts: &Fonts) -> Result<Vec<f32>, String> {
    let style = if look.italic { "italic" } else { "normal" };
    let mut svg = format!(
        r#"<svg xmlns="http://www.w3.org/2000/svg" width="1" height="1" xml:space="preserve" font-family="{}" font-size="{}" font-weight="{}" font-style="{style}">"#,
        escape(look.family), look.size, look.rounded
    );
    for (i, (run, attrs)) in runs.iter().zip(attrs).enumerate().filter(|(_, (run, _))| run.width.is_none()) {
        let _ = write!(svg, r#"<text id="{i}"{attrs}>{}</text>"#, escape(&text[run.range.clone()]));
    }
    svg.push_str("</svg>");
    let options = usvg::Options { fontdb: fonts.db.clone(), font_resolver: super::fonts::resolver(), ..Default::default() };
    let tree = usvg::Tree::from_str(&svg, &options).map_err(|e| format!("The text could not be measured: {e}"))?;

    let spacing = |run: &Run| look.spacing + fonts.tracking(run.font.id, look.size) * look.size;
    let mut widths: Vec<f32> = runs.iter().map(|r| r.width.unwrap_or_else(|| {
        // Spaces draw nothing, so `usvg` drops a run made of them.
        let spaces = text[r.range.clone()].chars().filter(|c| c.is_whitespace()).count() as f32;
        spaces * (fonts.space(r.font.id) * look.size + spacing(r))
    })).collect();
    fn walk(group: &usvg::Group, found: &mut impl FnMut(&usvg::Text)) {
        for node in group.children() {
            match node {
                usvg::Node::Text(t) => found(t),
                usvg::Node::Group(g) => walk(g, found),
                _ => {}
            }
        }
    }
    walk(tree.root(), &mut |t| {
        if let Some(i) = t.id().parse::<usize>().ok().filter(|i| *i < runs.len()) {
            // `usvg` leaves out the space after the last letter, but the next run needs it.
            widths[i] = t.bounding_box().width() + spacing(&runs[i]);
        }
    });
    Ok(widths)
}
