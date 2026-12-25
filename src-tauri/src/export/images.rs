//! Reads the images embedded in a drawing.

use resvg::usvg::{ImageHrefResolver, ImageKind, Options, Tree};
use std::sync::{Arc, Mutex};

/// Set when an image cannot be exported, so it is reported instead of quietly left out.
pub type Problem = Arc<Mutex<Option<String>>>;

/// Accepts embedded data only: a drawing must never pull in files from disk or the network.
pub fn resolver(problem: Problem) -> ImageHrefResolver<'static> {
    ImageHrefResolver {
        resolve_data: Box::new(move |mime, data, options| {
            let kind = read(mime, data, options);
            if kind.is_none() {
                let format = mime.trim_start_matches("image/").to_uppercase();
                *problem.lock().unwrap() = Some(format!("An image could not be exported ({format}). Replace it with a PNG or JPEG version."));
            }
            kind
        }),
        resolve_string: Box::new(|_, _| None),
    }
}

/// Goes by the content, as web views do, because declared types are often wrong.
fn read(mime: &str, data: Arc<Vec<u8>>, options: &Options) -> Option<ImageKind> {
    match data.as_slice() {
        [0x89, b'P', b'N', b'G', ..] => Some(ImageKind::PNG(data)),
        [b'G', b'I', b'F', b'8', ..] => Some(ImageKind::GIF(data)),
        [b'R', b'I', b'F', b'F', _, _, _, _, b'W', b'E', b'B', b'P', ..] => Some(ImageKind::WEBP(data)),
        [0xff, 0xd8, 0xff, ..] => Some(upright(&data).unwrap_or(ImageKind::JPEG(data))),
        _ if mime.starts_with("image/svg") => Tree::from_data_nested(&data, options).ok().map(ImageKind::SVG),
        _ => None,
    }
}

/// Phones store photos sideways with a note on how to turn them, which web views follow and the
/// exporters ignore. Wraps such a photo in a small drawing that turns it.
fn upright(data: &Arc<Vec<u8>>) -> Option<ImageKind> {
    let (w, h, orientation) = photo(data)?;
    let matrix = match orientation {
        2 => format!("-1 0 0 1 {w} 0"),
        3 => format!("-1 0 0 -1 {w} {h}"),
        4 => format!("1 0 0 -1 0 {h}"),
        5 => "0 1 1 0 0 0".into(),
        6 => format!("0 1 -1 0 {h} 0"),
        7 => format!("0 -1 -1 0 {h} {w}"),
        8 => format!("0 -1 1 0 0 {w}"),
        _ => return None,
    };
    let (tw, th) = if orientation > 4 { (h, w) } else { (w, h) };
    let svg = format!(r#"<svg xmlns="http://www.w3.org/2000/svg" width="{tw}" height="{th}"><image href="photo" width="{w}" height="{h}" transform="matrix({matrix})"/></svg>"#);
    let photo = data.clone();
    let image_href_resolver = ImageHrefResolver { resolve_data: Box::new(|_, _, _| None), resolve_string: Box::new(move |_, _| Some(ImageKind::JPEG(photo.clone()))) };
    Tree::from_str(&svg, &Options { image_href_resolver, ..Default::default() }).ok().map(ImageKind::SVG)
}

/// Stored width, height and EXIF orientation of a JPEG.
fn photo(data: &[u8]) -> Option<(u16, u16, u16)> {
    let be = |at: usize| Some(u16::from_be_bytes([*data.get(at)?, *data.get(at + 1)?]));
    let (mut at, mut orientation) = (2, 1);
    loop {
        let (marker, len) = (be(at)?, usize::from(be(at + 2)?));
        match marker {
            0xffe1 => orientation = exif(data.get(at + 4..at + 2 + len)?).unwrap_or(orientation),
            // Frame headers, apart from the three markers in this range that are something else.
            0xffc0..=0xffcf if ![0xffc4, 0xffc8, 0xffcc].contains(&marker) => return Some((be(at + 7)?, be(at + 5)?, orientation)),
            0xffda => return None,
            _ => {}
        }
        at += 2 + len;
    }
}

fn exif(segment: &[u8]) -> Option<u16> {
    let tiff = segment.strip_prefix(b"Exif\0\0")?;
    let little = tiff.starts_with(b"II");
    let short = |at: usize| {
        let bytes = [*tiff.get(at)?, *tiff.get(at + 1)?];
        Some(if little { u16::from_le_bytes(bytes) } else { u16::from_be_bytes(bytes) })
    };
    let (a, b) = (short(4)?, short(6)?);
    let (hi, lo) = if little { (b, a) } else { (a, b) };
    let ifd = (usize::from(hi) << 16) | usize::from(lo);
    (0..usize::from(short(ifd)?)).map(|i| ifd + 2 + i * 12).find(|&at| short(at) == Some(0x0112)).and_then(|at| short(at + 8))
}
