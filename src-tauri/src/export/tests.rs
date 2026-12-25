use super::*;

const FONT: &str = "Inter, -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, 'Helvetica Neue', Arial, sans-serif";

fn drawing(w: f32, h: f32, body: &str) -> String {
    format!(r#"<svg xmlns="http://www.w3.org/2000/svg" width="{w}" height="{h}" viewBox="0 0 {w} {h}">{body}</svg>"#)
}

fn words(attrs: &str, text: &str) -> String {
    format!(r#"<text font-family="{FONT}" xml:space="preserve" {attrs}>{text}</text>"#)
}

fn tree(svg: &str) -> usvg::Tree {
    let mut fonts = Fonts::new();
    parse(&text::prepare(svg, &mut fonts).unwrap(), &fonts).unwrap()
}

/// Text, x offset and glyph number of everything that is laid out, in drawing order.
fn glyphs(svg: &str) -> Vec<(String, f32, u16)> {
    fn walk(group: &usvg::Group, out: &mut Vec<(String, f32, u16)>) {
        for node in group.children() {
            match node {
                usvg::Node::Text(t) => out.extend(t.layouted().iter().flat_map(|s| &s.positioned_glyphs).map(|g| (g.text.clone(), g.transform().tx, g.id.0))),
                usvg::Node::Group(g) => walk(g, out),
                _ => {}
            }
        }
    }
    let mut out = Vec::new();
    walk(tree(svg).root(), &mut out);
    out
}

fn width(svg: &str) -> f32 {
    tree(svg).root().abs_bounding_box().width()
}

fn pixels(svg: &str) -> tiny_skia::Pixmap {
    tiny_skia::Pixmap::decode_png(&to_png(svg, 1.0).unwrap()).unwrap()
}

fn rgb(map: &tiny_skia::Pixmap, x: u32, y: u32) -> (u8, u8, u8) {
    let p = map.pixel(x, y).unwrap();
    (p.red(), p.green(), p.blue())
}

/// Occurrences in the PDF source. Writers differ in the spaces they leave before brackets and names.
fn count(pdf: &[u8], what: &str) -> usize {
    let tight = |s: &str| s.replace(" /", "/").replace(" [", "[");
    tight(&String::from_utf8_lossy(pdf)).matches(&tight(what)).count()
}

/// Text of a PDF as another program reads it, page by page. `None` where poppler is not installed.
fn read_back(pdf: &[u8]) -> Option<Vec<String>> {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("a.pdf");
    std::fs::write(&path, pdf).unwrap();
    let out = std::process::Command::new("pdftotext").arg(&path).arg("-").output().ok()?;
    assert!(out.status.success(), "{}", String::from_utf8_lossy(&out.stderr));
    Some(String::from_utf8(out.stdout).unwrap().split_terminator('\u{c}').map(str::to_owned).collect())
}

fn base64(data: &[u8]) -> String {
    const SET: &[u8; 64] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
    data.chunks(3).flat_map(|c| {
        let n = (u32::from(c[0]) << 16) | (u32::from(*c.get(1).unwrap_or(&0)) << 8) | u32::from(*c.get(2).unwrap_or(&0));
        (0..4).map(move |i| if i <= c.len() { SET[(n >> (18 - 6 * i)) as usize & 63] as char } else { '=' })
    }).collect()
}

fn image(mime: &str, data: &[u8], w: u32, h: u32) -> String {
    format!(r#"<image href="data:{mime};base64,{}" width="{w}" height="{h}" preserveAspectRatio="none"/>"#, base64(data))
}

#[test]
fn png_has_the_requested_scale_and_colours() {
    let map = tiny_skia::Pixmap::decode_png(&to_png(&drawing(100.0, 50.0, r##"<rect width="100" height="50" fill="#ff0000"/>"##), 2.0).unwrap()).unwrap();
    assert_eq!((map.width(), map.height()), (200, 100));
    assert_eq!(rgb(&map, 199, 0), (255, 0, 0));
}

#[test]
fn huge_drawings_are_scaled_to_fit() {
    let svg = drawing(40_000.0, 100.0, r#"<rect width="40000" height="100"/>"#);
    let map = tiny_skia::Pixmap::decode_png(&to_png(&svg, 2.0).unwrap()).unwrap();
    assert_eq!((map.width(), map.height()), (16_000, 40));
    assert_eq!(count(&to_pdf(&svg).unwrap(), "/MediaBox [0 0 14400 3"), 1);
}

#[test]
fn pdf_page_is_the_size_of_the_drawing() {
    assert_eq!(count(&to_pdf(&drawing(100.0, 50.0, r#"<rect width="9" height="9"/>"#)).unwrap(), "/MediaBox [0 0 75 37.5]"), 1);
}

#[test]
fn reports_problems_in_plain_words() {
    for svg in ["<nope", "", "<html/>", r#"<svg xmlns="http://www.w3.org/2000/svg" width="0" height="5"/>"#] {
        assert!(to_png(svg, 1.0).unwrap_err().starts_with("The drawing could not be read"), "{svg}");
        assert!(to_pdf(svg).is_err());
        assert!(to_pdf_pages(svg, &[]).is_err());
    }
    let avif = drawing(9.0, 9.0, &image("image/avif", b"\0\0\0\x1cftypavif", 9, 9));
    assert_eq!(to_pdf(&avif).unwrap_err(), "An image could not be exported (AVIF). Replace it with a PNG or JPEG version.");
    assert_eq!(guarded::<()>(|| panic!("inside a library")).unwrap_err(), "Something in this document could not be converted.");
}

#[test]
fn deep_nesting_does_not_crash() {
    let deep = drawing(9.0, 9.0, &format!("{}<rect width=\"9\" height=\"9\"/>{}", r#"<g opacity="0.9">"#.repeat(900), "</g>".repeat(900)));
    let _ = to_pdf(&deep);
    let _ = to_png(&deep, 1.0);
}

#[test]
fn drawings_never_read_files() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("secret.png");
    std::fs::write(&path, to_png(&drawing(9.0, 9.0, r##"<rect width="9" height="9" fill="#f00"/>"##), 1.0).unwrap()).unwrap();
    let map = pixels(&drawing(9.0, 9.0, &format!(r#"<image href="{}" width="9" height="9"/>"#, path.display())));
    assert_eq!(map.pixel(4, 4).unwrap().alpha(), 0);
}

/// Widths measured with `measureText` in WebKit on macOS, in the app's own font stack.
#[test]
#[cfg(target_os = "macos")]
fn text_is_as_wide_as_in_the_web_view() {
    if !std::path::Path::new("/System/Library/Fonts/SFNS.ttf").exists() || Fonts::new().stack("Inter", 400, false)[0].family == "Inter" {
        return;
    }
    let line = "The quick brown fox jumps over the lazy dog";
    for (attrs, expected) in [
        (r#"font-size="12""#, 252.36), (r#"font-size="15""#, 305.38), (r#"font-size="15" font-weight="600""#, 317.84), (r#"font-size="15" font-weight="650""#, 320.96),
        (r#"font-size="15" font-weight="700""#, 324.07), (r#"font-size="15" font-style="italic""#, 305.73), (r#"font-size="24""#, 455.26), (r#"font-size="48""#, 896.25),
    ] {
        let got = width(&drawing(999.0, 99.0, &words(attrs, line)));
        // WebKit also spaces the last letter, which nothing follows.
        assert!((got - expected).abs() < 0.5, "{attrs}: {got} instead of {expected}");
    }
    let mono = format!(r#"<text font-family="'SF Mono', SFMono-Regular, Menlo, Consolas, monospace" font-size="13">{line}</text>"#);
    assert!((width(&drawing(999.0, 99.0, &mono)) - 336.55).abs() < 0.1);
}

#[test]
fn text_length_is_honoured() {
    for text in ["Hello world", "Hello 👍 world", "Hi مرحبا ok"] {
        let got = glyphs(&drawing(999.0, 99.0, &words(r#"font-size="15" x="10" textLength="200""#, text)));
        let last = got.iter().map(|g| g.1).fold(0.0, f32::max);
        assert!((185.0..210.0).contains(&last), "{text}: {last}");
    }
}

#[test]
fn every_script_finds_a_font() {
    // Each line mixes scripts, because that is where characters used to disappear.
    for text in ["Hi 👨‍👩‍👧 there friend", "Flags 🇳🇵 1️⃣ ❤️ 👍🏽 done", "Hello 中文字 and 日本語 ok", "Korean 한국어 ok", "Hello مرحبا world", "Shalom שלום (עולם) ok", "Thai ภาษาไทย ok", "हिन्दी text", "∑ ✓ → ★ ⌘ ok", "é ü ñ Привет Ελληνικά"] {
        let got = glyphs(&drawing(999.0, 99.0, &words(r#"font-size="20" x="5""#, text)));
        assert!(got.iter().all(|g| g.2 != 0), "missing glyphs in {text}: {got:?}");
        let plain = |s: &str| { let mut c: Vec<char> = s.chars().filter(|c| c.is_alphanumeric()).collect(); c.sort(); c };
        assert_eq!(plain(&got.iter().map(|g| g.0.as_str()).collect::<String>()), plain(text), "{text}");
    }
}

#[test]
fn mixed_lines_keep_their_order_and_alignment() {
    let at = |got: &[(String, f32, u16)], c: &str| got.iter().find(|g| g.0.starts_with(c)).unwrap_or_else(|| panic!("{c} in {got:?}")).1;
    let got = glyphs(&drawing(999.0, 99.0, &words(r#"font-size="20" x="0""#, "ab שלום cd")));
    assert!(at(&got, "a") < at(&got, "ם") && at(&got, "ם") < at(&got, "ש") && at(&got, "ש") < at(&got, "c"), "{got:?}");

    let place = |anchor: &str| at(&glyphs(&drawing(999.0, 99.0, &words(&format!(r#"font-size="20" x="300" text-anchor="{anchor}""#), "ab 👍 cd"))), "a");
    let (start, middle, end) = (place("start"), place("middle"), place("end"));
    assert!((start - 300.0).abs() < 0.01 && ((start + end) / 2.0 - middle).abs() < 0.01 && end < 250.0, "{start} {middle} {end}");

    // Hebrew: the bracket pair is mirrored, so the left one on screen is the last one typed.
    let got = glyphs(&drawing(999.0, 99.0, &words(r#"font-size="20""#, "a שלום (עולם) b")));
    let shape = |c: &str| glyphs(&drawing(99.0, 99.0, &format!(r#"<text font-family="'.SF Hebrew'" font-size="20">{c}</text>"#)))[0].2;
    let (open, close) = (got.iter().find(|g| g.0 == "(").unwrap(), got.iter().find(|g| g.0 == ")").unwrap());
    assert!(close.1 < open.1, "{got:?}");
    if Fonts::new().stack("'.SF Hebrew'", 400, false)[0].family == ".SF Hebrew" && Fonts::new().stack("Inter", 400, false)[0].family != "Inter" {
        assert_eq!((close.2, open.2), (shape("("), shape(")")), "brackets are mirrored");
    }

    // Syllables made of several letters are as wide as all of them, so the next word is clear of them.
    let gap = |s: &str| at(&glyphs(&drawing(999.0, 99.0, &words(r#"font-size="20""#, s))), "x");
    assert!(gap("हिन्दी x") - gap("ह x") > 20.0);

    // The app writes one tspan per line; each keeps its own place.
    let lines = words(r#"font-size="20" text-anchor="middle""#, r#"<tspan x="200" y="20">one 👍</tspan><tspan x="200" y="50">two &amp; more</tspan>"#);
    let got = glyphs(&drawing(999.0, 99.0, &lines));
    assert_eq!(got.iter().map(|g| g.0.as_str()).collect::<String>(), "one 👍two & more");
}

#[test]
fn colour_emoji_are_drawn_in_colour() {
    let svg = drawing(60.0, 60.0, &words(r##"font-size="40" x="5" y="45" fill="#000""##, "🍎"));
    if Fonts::new().emoji("🍎").is_none() {
        return;
    }
    let red = pixels(&svg).pixels().iter().filter(|p| p.alpha() == 255 && p.red() > 150 && p.green() < 90).count();
    assert!(red > 100, "{red} red pixels");
    assert!(count(&to_pdf(&svg).unwrap(), "/Subtype /Type3") > 0);
}

#[test]
fn pdf_text_can_be_searched() {
    let body = words(r#"font-size="20" x="5" y="30""#, "Quarterly report 👍 été 中文") + &words(r#"font-size="15" x="5" y="60" font-weight="650" textLength="120" lengthAdjust="spacingAndGlyphs""#, "Office &lt;files&gt;");
    let Some(pages) = read_back(&to_pdf(&drawing(400.0, 90.0, &body)).unwrap()) else { return eprintln!("pdftotext is not installed; skipped") };
    for part in ["Quarterly report", "👍", "été", "中文", "Office <files>"] {
        assert!(pages[0].contains(part), "{part} in {pages:?}");
    }
}

#[test]
fn shapes_keep_their_look() {
    let map = pixels(&drawing(100.0, 100.0, concat!(
        r##"<rect width="100" height="100" fill="#fff"/><clipPath id="c"><rect width="20" height="20" rx="2"/></clipPath>"##,
        r##"<g clip-path="url(#c)"><rect width="50" height="50" fill="#0f0"/></g>"##,
        r##"<g transform="translate(60 0)" opacity="0.5"><rect width="20" height="20" fill="#000"/></g>"##,
        r##"<g transform="translate(40 60) rotate(90 10 10)"><rect width="20" height="5" fill="#00f"/></g>"##,
        r##"<line x1="0" y1="50" x2="100" y2="50" stroke="#f00" stroke-width="4" stroke-dasharray="16 12"/>"##,
    )));
    assert_eq!((rgb(&map, 10, 10), rgb(&map, 30, 10)), ((0, 255, 0), (255, 255, 255)), "clip path");
    assert!((126..=129).contains(&rgb(&map, 70, 10).0), "opacity");
    assert_eq!((rgb(&map, 57, 70), rgb(&map, 45, 62)), ((0, 0, 255), (255, 255, 255)), "rotation");
    assert_eq!((rgb(&map, 8, 50), rgb(&map, 22, 50)), ((255, 0, 0), (255, 255, 255)), "dashes");
}

#[test]
fn every_image_format_is_embedded() {
    let half = to_png(&drawing(8.0, 8.0, r##"<rect width="8" height="8" fill="#f00"/>"##), 1.0).unwrap();
    let vector = br##"<svg xmlns="http://www.w3.org/2000/svg" width="4" height="4"><rect width="4" height="4" fill="#f00"/></svg>"##;
    let fixture = |name: &str| std::fs::read(format!("{}/tests/fixtures/{name}", env!("CARGO_MANIFEST_DIR"))).unwrap();
    // The declared type of the last one is wrong on purpose.
    for (mime, data) in [("image/png", half.clone()), ("image/svg+xml", vector.to_vec()), ("image/gif", fixture("red.gif")), ("image/jpeg", fixture("red.jpg")), ("image/webp", fixture("red.webp")), ("image/jpeg", half)] {
        let svg = drawing(20.0, 40.0, &image(mime, &data, 20, 40));
        let (r, g, b) = rgb(&pixels(&svg), 10, 35);
        assert!(r > 240 && g < 20 && b < 20, "{mime}: {r} {g} {b}");
        to_pdf(&svg).unwrap();
    }
}

#[test]
fn photos_are_turned_upright() {
    // Red on the left, blue on the right, 24 by 12.
    let photo = std::fs::read(format!("{}/tests/fixtures/sides.jpg", env!("CARGO_MANIFEST_DIR"))).unwrap();
    let turned = |orientation: u8| {
        let mut data = photo[..2].to_vec();
        data.extend(b"\xff\xe1\x00\x22Exif\0\0II*\0\x08\0\0\0\x01\0\x12\x01\x03\0\x01\0\0\0");
        data.extend([orientation, 0, 0, 0, 0, 0, 0, 0]);
        data.extend(&photo[2..]);
        let map = pixels(&drawing(40.0, 40.0, &image("image/jpeg", &data, 40, 40)));
        let red = |x, y| rgb(&map, x, y).0 > 128;
        [red(20, 5), red(35, 20), red(20, 35), red(5, 20)]
    };
    let sides = |o| { let [top, right, bottom, left] = turned(o); match (top && !bottom, right && !left, bottom && !top, left && !right) { (true, ..) => "top", (_, true, ..) => "right", (_, _, true, _) => "bottom", _ => "left" } };
    assert_eq!([1, 2, 3, 4, 5, 6, 7, 8].map(sides), ["left", "right", "right", "left", "top", "top", "bottom", "bottom"]);
}

#[test]
fn pages_end_at_safe_places() {
    let room = 100.0;
    assert_eq!(paginate(90.0, room, &[], &[]), [(0.0, 90.0)]);
    assert_eq!(paginate(250.0, room, &[40.0, 80.0, 120.0, 170.0, 200.0], &[]), [(0.0, 80.0), (80.0, 170.0), (170.0, 250.0)]);
    // Useless offsets are ignored.
    assert_eq!(paginate(250.0, room, &[f32::NAN, -5.0, 0.0, 900.0], &[]), [(0.0, 100.0), (100.0, 200.0), (200.0, 250.0)]);
    // A block taller than a page is cut between its lines, even when columns are not aligned.
    assert_eq!(paginate(150.0, room, &[], &[(92.0, 110.0), (80.0, 95.0)]), [(0.0, 80.0), (80.0, 150.0)]);
    // An image taller than a page can only be cut.
    assert_eq!(paginate(150.0, room, &[], &[(0.0, 150.0)]), [(0.0, 100.0), (100.0, 150.0)]);
}

#[test]
fn a_block_taller_than_a_page_is_cut_between_lines() {
    let (svg, _) = long_document(60);
    let Some(pages) = read_back(&to_pdf_pages(&svg, &[]).unwrap()) else { return eprintln!("pdftotext is not installed; skipped") };
    for i in 0..60 {
        assert_eq!(pages.iter().filter(|p| p.contains(&format!("Line {i} of"))).count(), 1, "line {i}");
    }
}

fn long_document(lines: usize) -> (String, Vec<f32>) {
    let height = lines as f32 * 30.0 + 80.0;
    let mut body = format!(r##"<rect width="760" height="{height}" fill="#fff"/><g transform="translate(40 40)">"##);
    for i in 0..lines {
        body += &words(&format!(r#"font-size="15" y="{}""#, i * 30 + 20), &format!("Line {i} of the document"));
    }
    (drawing(760.0, height, &(body + "</g>")), (1..lines).map(|i| 40.0 + i as f32 * 30.0).collect())
}

#[test]
fn long_documents_become_a4_pages() {
    let (svg, breaks) = long_document(120);
    let pdf = to_pdf_pages(&svg, &breaks).unwrap();
    assert_eq!(count(&pdf, "/MediaBox [0 0 595.276 841.89]"), 4);
    assert_eq!(count(&pdf, "/FontFile2"), 1, "pages share one font");
    let Some(pages) = read_back(&pdf) else { return eprintln!("pdftotext is not installed; skipped") };
    assert_eq!(pages.len(), 4);
    // Every line is on exactly one page.
    for i in 0..120 {
        assert_eq!(pages.iter().filter(|p| p.contains(&format!("Line {i} of"))).count(), 1, "line {i}");
    }
}

#[test]
fn trailing_padding_does_not_add_a_page() {
    let body = format!(r##"<rect width="760" height="1150" fill="#fff"/>{}"##, words(r#"y="30" font-size="15""#, "Only line"));
    assert_eq!(count(&to_pdf_pages(&drawing(760.0, 1150.0, &body), &[60.0, 1100.0]).unwrap(), "/MediaBox"), 1);
}

#[test]
fn blocks_across_a_cut_show_on_both_pages() {
    let half = to_png(&drawing(8.0, 8.0, r##"<rect width="8" height="8" fill="#f00"/>"##), 1.0).unwrap();
    let pdf = to_pdf_pages(&drawing(760.0, 2000.0, &image("image/png", &half, 700, 2000)), &[]).unwrap();
    assert_eq!((count(&pdf, "/MediaBox"), count(&pdf, "/Subtype /Image")), (2, 1), "the picture is stored once");
}

/// The markup that `elementSvg` and `boardSvg` write for effects.
/// A PDF as another program draws it, at one pixel per CSS pixel. `None` where poppler is not installed.
fn drawn_back(pdf: &[u8]) -> Option<tiny_skia::Pixmap> {
    let dir = tempfile::tempdir().unwrap();
    std::fs::write(dir.path().join("a.pdf"), pdf).unwrap();
    let out = std::process::Command::new("pdftoppm").args(["-png", "-r", "96", "-singlefile", "a.pdf", "a"]).current_dir(dir.path()).output().ok()?;
    assert!(out.status.success(), "{}", String::from_utf8_lossy(&out.stderr));
    Some(tiny_skia::Pixmap::decode_png(&std::fs::read(dir.path().join("a.png")).unwrap()).unwrap())
}

#[test]
fn holes_and_masks_are_cut_out() {
    // The markup of `boardSvg`: a square with a hole, and a turned, blended square that only shows inside a circle and a corner.
    let svg = drawing(200.0, 100.0, concat!(
        r##"<rect width="200" height="100" fill="#ffffff"/><g style="isolation:isolate"><g transform="translate(0 0)"><path d="M0 0L100 0L100 100L0 100ZM30 30L30 70L70 70L70 30Z" fill="#ff0000" stroke="none" stroke-width="0"/></g>"##,
        r##"<g transform="translate(100 0)"><rect width="100" height="100" fill="#ffff00"/></g>"##,
        r##"<clipPath id="mask-2"><path d="M0 50C0 22 22 0 50 0C78 0 100 22 100 50C100 78 78 100 50 100C22 100 0 78 0 50Z"/></clipPath>"##,
        r##"<g transform="translate(100 0) rotate(90 50 50)" clip-path="url(#mask-2)" style="mix-blend-mode:multiply"><rect width="50" height="100" fill="#00ffff"/></g></g>"##
    ));
    let check = |map: &tiny_skia::Pixmap, what: &str| {
        for (x, y, want) in [(10, 10, (255, 0, 0)), (50, 50, (255, 255, 255)), (50, 85, (255, 0, 0)), (150, 20, (0, 255, 0)), (150, 80, (255, 255, 0)), (104, 4, (255, 255, 0))] {
            let got = rgb(map, x, y);
            let far = |a: u8, b: u8| a.abs_diff(b) > 3;
            assert!(!far(got.0, want.0) && !far(got.1, want.1) && !far(got.2, want.2), "{what} at {x}, {y}: {got:?}, not {want:?}");
        }
    };
    check(&pixels(&svg), "PNG");
    if let Some(map) = drawn_back(&to_pdf(&svg).unwrap()) {
        check(&map, "PDF");
    }
}

#[test]
fn draws_line_ends_corners_and_translucent_colors() {
    let line = |y: u32, cap: &str| format!(r##"<path d="M40 {y}L80 {y}" fill="none" stroke="#000000" stroke-width="20" stroke-linejoin="round" stroke-linecap="{cap}"/>"##);
    let corner = |x: u32, join: &str| format!(r##"<path d="M{} 180L{x} 180L{x} 140" fill="none" stroke="#000000" stroke-width="20" stroke-linejoin="{join}" stroke-linecap="butt"/>"##, x - 30);
    let body = [
        line(20, "butt"), line(50, "round"), line(80, "square"), corner(50, "miter"), corner(110, "round"), corner(170, "bevel"),
        // A dot, as icons draw them: a line of almost no length.
        r##"<path d="M150 50L150.01 50" fill="none" stroke="#000000" stroke-width="16" stroke-linecap="round"/>"##.into(),
        r##"<rect x="120" y="80" width="40" height="30" fill="#ff000080"/>"##.into(),
    ].concat();
    let map = pixels(&drawing(200.0, 200.0, &body));
    let alpha = |x: u32, y: u32| map.pixel(x, y).unwrap().alpha();
    // Just past the end in the middle, and at the outer edge there.
    assert_eq!([(35, 20), (35, 50), (35, 80)].map(|(x, y)| alpha(x, y)), [0, 255, 255]);
    assert_eq!([(32, 42), (32, 72)].map(|(x, y)| alpha(x, y)), [0, 255]);
    // The tip of each corner.
    assert_eq!([58, 118, 178].map(|x| alpha(x, 188)), [255, 0, 0]);
    assert_eq!([55, 115].map(|x| alpha(x, 186)), [255, 255]);
    assert_eq!([alpha(150, 50), alpha(144, 50), alpha(150, 70)], [255, 255, 0]);
    assert!((126..=130).contains(&alpha(140, 95)));
}

#[test]
fn draws_effects_like_the_screen() {
    let at = |map: &tiny_skia::Pixmap, x, y| { let c = map.pixel(x, y).unwrap().demultiply(); (c.red(), c.green(), c.blue(), c.alpha()) };
    // Upside down, the shadow still falls down.
    let shadow = drawing(120.0, 120.0, r##"<g transform="translate(40 40) rotate(180 20 20)"><filter id="k-fx" filterUnits="userSpaceOnUse" x="-60" y="-60" width="160" height="160" color-interpolation-filters="sRGB"><feGaussianBlur in="SourceAlpha" stdDeviation="1"/><feOffset dx="0" dy="20" result="b0"/><feFlood flood-color="#000000" flood-opacity="1"/><feComposite in2="b0" operator="in" result="s0"/><feMerge result="all"><feMergeNode in="s0"/><feMergeNode in="SourceGraphic"/></feMerge></filter><g transform="rotate(-180 20 20)"><g filter="url(#k-fx)"><g transform="rotate(180 20 20)"><rect width="40" height="40" fill="#ffffff"/></g></g></g></g>"##);
    let map = pixels(&shadow);
    assert_eq!(at(&map, 60, 60), (255, 255, 255, 255));
    let below = at(&map, 60, 90);
    assert!(below.0 == 0 && below.3 > 250, "{below:?}");
    assert_eq!(at(&map, 60, 30).3, 0);
    // What is behind is blurred inside the outline and sharp around it.
    let backdrop = drawing(100.0, 100.0, r##"<rect width="100" height="100" fill="#ffffff"/><g id="under-1"><g transform="translate(0 0)"><rect width="50" height="100" fill="#000000"/></g></g><clipPath id="under-1-box"><path transform="translate(20 20)" d="M0 0L60 0L60 40L0 40Z"/></clipPath><filter id="under-1-blur" filterUnits="userSpaceOnUse" x="0" y="0" width="100" height="100" color-interpolation-filters="sRGB"><feGaussianBlur stdDeviation="8"/></filter><g clip-path="url(#under-1-box)"><g filter="url(#under-1-blur)"><rect width="100" height="100" fill="#ffffff"/><use href="#under-1"/></g></g>"##);
    let map = pixels(&backdrop);
    let (inside, outside) = (at(&map, 45, 40), at(&map, 45, 90));
    assert!(inside.0 > 40 && inside.0 < 215, "{inside:?}");
    assert_eq!(outside, (0, 0, 0, 255));
    // Elements mix with each other, not with the paper.
    let blend = drawing(60.0, 20.0, r##"<rect width="60" height="20" fill="#ff0000"/><g style="isolation:isolate"><g transform="translate(0 0)"><rect width="40" height="20" fill="#ffff00"/></g><g transform="translate(20 0)" style="mix-blend-mode:multiply"><rect width="40" height="20" fill="#00ffff"/></g></g>"##);
    let map = pixels(&blend);
    assert_eq!((at(&map, 30, 10), at(&map, 50, 10)), ((0, 255, 0, 255), (0, 255, 255, 255)));
    for svg in [shadow, backdrop, blend] {
        assert!(to_pdf(&svg).unwrap().starts_with(b"%PDF"));
    }
}

/// Every test that adds fonts, one after the other: the list is shared by the whole app.
#[test]
fn added_fonts_are_used_and_come_before_installed_ones() {
    let Some(path) = ["/System/Library/Fonts/Supplemental/Courier New.ttf", "/usr/share/fonts/truetype/dejavu/DejaVuSansMono.ttf"].map(std::path::PathBuf::from).into_iter().find(|p| p.exists()) else { return };
    let bytes = std::fs::read(&path).unwrap();
    let info = super::inspect(&bytes).unwrap();
    assert_eq!((info.from, info.to, info.italic), (400, 400, false));
    let svg = |font: &str| format!(r#"<svg xmlns="http://www.w3.org/2000/svg" width="300" height="40"><text x="5" y="28" font-size="24" font-family="'{font}', sans-serif">iiii WWWW</text></svg>"#);
    let picture = |font: &str| to_png(&svg(font), 1.0).unwrap();
    let before = picture("Only In Openpleat");
    let mut fonts = Fonts::new();
    let id = |fonts: &mut Fonts, name: &str, weight| fonts.stack(name, weight, false)[0].id;
    let missing = id(&mut fonts, "'Only In Openpleat', sans-serif", 400);
    // The name the app gives a font counts, not the one in the file.
    let face = |from, to| super::AddedFace { family: "Only In Openpleat".into(), path: path.clone(), from, to, italic: false };
    super::set_added(vec![face(400, 400), face(700, 900)]);
    let mut fonts = Fonts::new();
    let (plain, bold) = (id(&mut fonts, "'only in openpleat', sans-serif", 400), id(&mut fonts, "'Only In Openpleat', sans-serif", 600));
    assert!(plain != missing && bold != missing && plain != bold);
    assert_eq!(id(&mut fonts, "'Only In Openpleat'", 500), plain);
    assert!(picture("Only In Openpleat") != before, "the picture shows the added font");
    assert!(to_pdf(&svg("Only In Openpleat")).unwrap().starts_with(b"%PDF"));
    super::set_added(vec![]);
    assert!(picture("Only In Openpleat") == before);
}
