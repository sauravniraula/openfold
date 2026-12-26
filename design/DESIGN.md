# Canvas design

Tokens are in `src/renderer/src/theme.css`, components in `src/renderer/src/app.css`, reading styles in `src/renderer/src/lib/markdown.css`. This file says how to use them.

## Direction: sheets on a desk

The window, tab bar, layers, properties and workspace are one flat, neutral surface: the desk. Documents and boards are sheets on it. What you pick up (the active tab, toolbars, menus, dialogs) is raised above both. Nothing else gets a surface, so there are no boxes inside boxes.

- **Quiet, then exact.** Panels have no frames. Precision shows in alignment, equal row heights and measured guides.
- **One ink.** Black, or white in the dark theme, marks what is selected, active or running. Greys are neutral, and nothing in the interface is tinted. Two exceptions: small accessible colours may tell people apart in live editing, and only there, always beside a name (`components/presence.css`); and Google’s mark on its button keeps the colours that Google asks for. Solid hairlines are what is selected, dashed ones are what it lines up with.
- **Interface and content have different voices.** The interface is set in Schibsted Grotesk. Documents, boards and exports use the system face, so a label is never mistaken for content.
- **Boards are paper, reading is not.** In the dark theme the interface, the source editor and the Markdown preview go dark. Boards, the cards on them, HTML previews and exports keep their own colours.

## Tokens

| Group | Tokens | Use |
| --- | --- | --- |
| Surfaces | `--bar`, `--panel`, `--raised` | Desk, sheet, picked up. In dark each step is lighter |
| Fields | `--field` | Filled inputs. No outline until hover |
| Text | `--ink`, `--muted` | Content and labels, secondary text. No third grey: it would fail contrast on the desk |
| Lines | `--line`, `--line-strong` | Hairlines, hover outlines and tracks |
| Fills | `--soft`, `--hover` | Hover, pressed. Translucent, so they work on every surface |
| Accent | `--accent`, `--accent-soft`, `--accent-faint`, `--accent-strong`, `--on-accent` | Selection, what comes with a selection, hover on filled, text on filled |
| Status | `--danger`, `--danger-soft`, `--warn`, `--warn-soft` | Errors and removal, caution |
| Kinds | `--kind-canvas`, `--kind-markdown`, `--kind-html` | Only the icon of a document, through `KindIcon`. All three are ink: the shape tells them apart |
| Snapping | `--guide` | Guides and gap labels |
| Depth | `--lift-1`, `--lift-2`, `--lift-3`, `--board-edge` | Resting sheet or button, floating bar or popup, dialog, edge of a board |
| Code | `--code-*` | Source editor |
| Reading | `--md-*` | Markdown in the dark preview pane only |

**Type.** 11, 12, 13, 15 and 26 px. 13 is the default; 12 for secondary lines and shortcuts; 15 for titles of dialogs and sections; 26 only on the start screen. Weights 400, 500 (names, buttons) and 600 (titles). Sentence case everywhere.

**Space.** Multiples of 4, with 6 for the strip of desk around a sheet (`--inset`) and between fields. Controls and rows are 28 high (`--control`). `Layers.tsx` counts on it: change `ROW` too.

**Radius.** 5 to 6 for rows and fields, 7 to 8 for buttons, 10 for sheets and cards, 11 to 14 for things that float. Inside a rounded container, subtract the padding.

**Icons.** Lucide, with stroke width from `--icon-stroke`. 13 to 14 px in rows, 15 to 16 in bars and menus, 18 in the toolbar. `BoardIcon` is ours. Lucide names its flip icons after the axis, so “Flip horizontally” uses `FlipVertical2` and the other way round. Never use an emoji or a character as an icon.

**Motion.** Hover and selection are instant. `--fast` (120 ms) for menus and switches, `--slow` (200 ms) for dialogs and messages. All of it sits in the one `prefers-reduced-motion: no-preference` block at the end of `app.css`; add new motion there.

## Themes

`lib/theme.ts` sets `data-theme` on `<html>`. Never use `prefers-color-scheme` in CSS. Give every new colour a value in both blocks of `theme.css`, and judge each theme by itself: shadows carry depth in light, lighter surfaces and thin inner edges carry it in dark.

`.world`, `.overlay` and `.pane.preview.html` always use the light values. `.pane.preview.markdown` follows the theme: `markdown.css` writes each colour as `var(--md-name, <light value>)`, and `theme.css` defines the names for that pane in dark only. Never define an `--md-*` value anywhere else, or cards and exports change.

## Components

| Class | Notes |
| --- | --- |
| bare `button` | Icon button. `aria-pressed` gives the selected look |
| `.button`, `button.primary`, `button.danger` | Buttons with words. One primary per view at most |
| `.menu` | A button in the top bar with its menu. `wide` on `Menu` shows the label, as for Export. A `null` item draws a line |
| `.popup` | The surface for everything that opens: tool menus, right-click menu, colour popover. Put `role="menuitem"`, `menuitemradio`, `kbd`, `hr` and `h3` inside |
| `.menu.context` | Right-click menu, in `ContextMenu.tsx`. Lines group by purpose, shortcuts on the right, `button.danger` for Delete |
| `.tool-split` | Tool button, then `.tool-more` with `aria-expanded`, then a `.popup` that opens above |
| `.shape-grid` | Grid of icon buttons in a popup. `--columns` defaults to 5 |
| `.toolbar`, `.zoombar` with `.floating` | Bars over the board, with `<i>` between groups. They have their own layer, so panning does not repaint their shadow |
| `.inspector section` | One property group with a hairline above. Inside: `.color`, `.grid2`, `.row`, `.checks` |
| `.row` | Icon actions. `<i>` separates groups, 8 icons fit in a line |
| `.num` | Filled number field with its label inside |
| `.color` | Name on the left, `.color-value` on the right, which opens `.color-popup` |
| `.tree`, `.layers` | Rows with hairlines per level. Set `--depth`. In layers, `.on` is what was picked; what is in a selected folder looks as always |
| `.pages`, `.page-section`, `.page` | Left panel of a board: the pages, and below them the layers of the open one. The open page is lifted like the active tab. Titles fold their section |
| `.workspace`, `.workspace-head`, `.workspace-state` | Sidebar content, its title row, and its empty and error text |
| `.kinds`, `.recent` | Start screen: what to make, one row for each kind with its shortcut, then recent files or how to begin. No drawings anywhere on it, also when nothing is there yet: icons and words say it |
| `.segmented` | View switch. Words disappear in a small document area; the names stay |
| `.dialog` | A native `<dialog>`; its `::backdrop` is the scrim. `.dialog-head`, `.dialog-body`, and `.foot` for its buttons. The head and the buttons stay while the body scrolls. `.dialog-head.back` starts with a button back; a `small` in the title shows a state with its `.status-mark`, and `.bad` makes it an error |
| `.part`, `.part-head`, `.lead`, `.points` | Inside a dialog: topics with a hairline between them and no cards, a title with one action, an opening title, and facts with an icon each |
| `.setting` + `.switch` | Label, one sentence saying what happens, switch with `role="switch"`. The switch for a whole dialog goes in its head, without a sentence |
| `.setup`, `.block` | Numbered steps, and in a step the text to copy with its button. A `.segmented` above them picks whose steps |
| `.app-list`, `.notice` | Rows with one action, a `button.quiet` that turns red under the pointer. Inline error with its ways out: `.actions`, then an `hr` and a `form` for the second one |
| `.mcp-button`, `.status-mark` | `data-state` is `on`, `off` or `error`; each has its own shape. Sync uses them too, with `busy` (half filled) and `offline` (struck through) from `sync.css` |
| `.device-code` | The code that is compared between the app and the browser, in groups of four through `spell`. The same size on both sides |
| `.quiet.plain` | A quiet action that takes nothing away, such as Open or Copy link, so it does not turn red |
| `.menu-text` | A menu named by what is chosen in it: the workspace, first in the top bar of the web version. `.note` in a row says something about it, such as one’s role |
| `.approval` | Permission dialog: `.facts`, `.points`, `.caution`, `.approval-actions`. `.approval.short` when only a message is left |

Only in the web version, in `web/web.css`:

| Class | Notes |
| --- | --- |
| `.gate`, `.gate-sheet`, `.gate-lead`, `.gate-foot` | A page before the app: one sheet on the desk with the mark, a title, one primary button, and the other way out below a hairline. Works at 320 px |
| `.button-link` | A link that looks like a button, with `primary` or `button`. For the next step when it is another page |
| `.form`, `.field`, `.form-error` | Through `Form` and `Field` in `web/forms.tsx`: label above, hint or error below the field, other errors above the button. `.form.line` puts the button beside its one field |
| `.select`, `.check` | A native select and checkbox that look like the fields |
| `.or`, `.google` | Hairline with a word between two ways to do something, and Google’s button |
| `.app-list.people`, `.row-actions`, `.sure` | A person with a role and actions. `.sure` replaces them and asks once more, with the keyboard on it |

`components/Dialog.tsx` is the frame of a dialog for new ones: head, body, foot, focus and Escape. A field with `data-first` gets the keyboard.

## Rules

1. Take colours, shadows and durations from tokens. If a value is missing, add a token for both themes.
2. State is never colour alone: add a shape, weight, icon or word.
3. Only one thing in a bar is solid black (white in dark): the tool in hand.
4. A property is one row. Anything that needs more room opens beside the panel.
5. Errors name the problem and hold the way out. Put them where the problem is; use a toast only when there is no such place.
6. Empty states say what goes there and offer the first step.
7. Text needs 4.5:1 and marks need 3:1, on the desk as well as on a sheet.
8. No blur and no shadow on anything inside `.world`. Do not animate anything that repaints while panning.
9. No border or padding on `.canvas`: pointer positions are measured from its edge. Its outline is a shadow for that reason.
10. The size, border and title of `.doc-card` repeat what `lib/export.ts` draws. Change both or neither.
11. `markdown.css` is turned into vector drawing: only solid backgrounds, borders, radii, text and images.

## States without colour

The accent is black, so a state must differ in more than darkness.

| State | Look |
| --- | --- |
| Hover | Faint grey fill. The icon goes from grey to ink |
| Pressed down | Darker fill |
| On, in a panel | Lifted like the active tab: raised surface with a shadow |
| On, in a floating bar | Grey fill and a heavier icon, beside grey icons that are off |
| Tool in hand | Solid accent |
| Row in a menu | Solid accent under the pointer or the arrow keys |
| Focus | A 2 px ring. Only the keyboard shows it, and it never replaces a fill |

On the board, chrome stays behind the drawing: hairlines, four small corner squares, nothing on the sides. Dragging a side resizes and dragging just outside a corner turns; only the cursor says so. Handles vanish during a drag, and the outline too while something moves. Every black line has a faint white one under it (`.casing`, drawn first) and handles are white with a black edge, so they read on a black shape and on a dark board. Anything new in `.overlay` needs the same pair.

## Popups and the keyboard

A popup opened from the keyboard takes the focus, on the current choice. Escape closes only the popup and returns the focus. Arrow keys move inside it and must not reach the board. A popup opened by pointer leaves the keyboard with the board. Clicking outside applies a half-typed value; Escape drops it. `Color` in `Inspector.tsx` does all of this.

## Permission dialog

The question is always in our words. Whatever the app sends (its name, its address) appears only in the list of facts, as plain text in `<bdi>`, and a name that only the app vouches for is marked as unverified. Show the full host name. For a website the caution repeats it, and nothing else the app sent.

Both answers look the same and are disabled for the first second. Then focus goes to Don’t allow, which is also what Escape means. A request that runs out closes by itself. An answer that comes too late says so, and that nothing was allowed. The list of what the app can do must match what the server permits.

## Reference pages

Open these in a browser. They load the real stylesheets and follow the system; add `?dark` or `?light` for the other theme. `reference.css` only arranges the pages.

- `start.html`: start screen with recent files, first run
- `controls.html`: shape menu, line menu, right-click menu, properties
- `workspace.html`: sidebar in the window, new file, rename with an error, drag target, empty, loading, error, collapsed
- `mcp-settings.html`: entry point, off, just turned on, apps connected, connect another app, any other app, port in use
- `mcp-approval.html`: app on this computer, website, first second with a hostile name, too late
- `sync.html`: entry point, off, signing in, signed in, offline, needs attention
- `web.html`: sign in and up, invitation, connecting a computer, no access, workspace menu, people, account, signed out while working

## Drawings, mark and icon

See `BRAND.md`. In code: `Mark` and `LineArt` in `components/Art.tsx`, `BoardIcon` in `components/icons.tsx`.
