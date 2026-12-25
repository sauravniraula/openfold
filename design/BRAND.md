# Openpleat brand

## The idea

A page that opens out into space without edges. The mark is both in one shape: a page with a folded corner whose right edge runs down, turns, and carries on as the horizon. The page is too large for the tile and runs off its left side, so the tile is a window onto something bigger.

The small mark is the app icon in one colour. It keeps the tile on purpose: without it, the page and its sweep look like a boot.

That turn is called the **sweep**. It is the one gesture of the brand: in the icon, the mark, the foot of the document icons, the banner and the line drawings in the app. A straight edge goes straight down, then flows out to the right and ends level.

## Colour

Black and white, and greys that are exactly neutral (red, green and blue equal). No tints, and no green. Black is `#111111` in the mark and wordmark. The app icon uses a slight grey gradient for depth; nothing else has one.

## Files

| File in `build/` | Use |
| --- | --- |
| `icon.svg`, `icon.png` | App icon: Dock, Finder, installers. Source for all platform sizes. 824 px tile with a 100 px margin, transparent corners |
| `mark.svg` | One-colour mark: about box, start screen, small places. In the app use `Mark` from `components/Art.tsx` |
| `tray.png`, `tray@2x.png` | Menu bar, 18 pt template image. Black on transparent; macOS recolours it |
| `wordmark.svg`, `wordmark-dark.svg` | Mark and name, for light and for dark backgrounds. Outlines, so no font is needed |
| `doc-board`, `doc-markdown`, `doc-html` (`.svg`, `.png`) | Icons of files the app opens. The symbol tells them apart, not a colour |
| `banner.svg`, `banner.png` | Top of the README, 1280 x 480 |
| `dmg.tiff` (from `dmg.png`, `dmg@2x.png`) | Window of the macOS disk image, 660 x 400 pt below the title bar. App icon at 180,212 and Applications at 480,212, both 128 pt |

The name is set in Schibsted Grotesk Bold (SIL Open Font License), slightly tightened. The font is also the interface font.

After changing the two sizes, join them again so that the picture is sharp on every screen: `tiffutil -cathidpicheck dmg.png dmg@2x.png -out dmg.tiff`.

The disk image is light everywhere because Finder writes file names in black on a picture, also in dark mode. It leaves out the name, which the title bar and the icon already show.

## Space and size

- **Clear space:** at least a quarter of the mark's height on every side. The app icon has its margin built in.
- **Smallest size:** mark 16 px, wordmark 16 px high, app icon 16 px, document icons 16 px (32 px to tell them apart easily).
- **Pixel grid:** the mark is drawn on 18 units. Use 18, 36, 54 or 72 px where you can; every straight edge is then sharp.

## Drawings in the app

`LineArt` in `components/Art.tsx` has four: `drop`, `folder`, `apps`, `request`. All are 1.5 px lines that stand on a horizon.

- Solid lines are what is there. Dashed lines are what is missing, or not verified. In the approval dialog the asking app is dashed for that reason.
- They belong in empty places only. Not in errors, loading, full lists or settings that are off, and never beside work.
- In low windows they give way to words and tools.

## A board is not the brand

`BoardIcon` stays a separate icon. The mark stands for the whole app, a board is one of its three kinds of document, and a filled tile would shout next to the outline icons in tabs, menus and lists. It shares the sweep: a page and a shape joined by it.

## Do not

- Take the page out of its tile, or put the mark in another circle or box.
- Tint it, or place it on a busy picture. On dark use white, on light use black.
- Flip or rotate it. The land always runs to the right.
- Close the gap of the fold, or draw text lines on the page.
- Type the name in another font next to the mark, or in capitals.
- Use the app icon inside the interface as decoration.
