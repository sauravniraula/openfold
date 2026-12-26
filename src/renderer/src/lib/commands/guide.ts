import { choice, command, object, READS, type Command } from './schema'

/**
 * How to build a board like a designer, for AI apps. The server's prompt and skill pass on this text, and its short
 * instructions (src-tauri/src/mcp/instructions.md) point here.
 *
 * Code in the text is a field, a value or a tool with fields, such as `edit_layers {action: "group"}`. guide.test.ts checks that
 * all of it exists and runs the examples on one board in this order, so nothing that is renamed later goes unnoticed. An id in
 * angle brackets is one that an earlier reply gave: of what was made with that ref, or of its copy.
 */

export interface Step { say: string; tool: string; args: object }
interface Topic { title: string; about: string; rules: string[]; steps: Step[]; mistakes: string[] }

/** A frame that is a part and not a screen. Without these it has a title above it and a grey outline. */
const PART = { hide_title: true, stroke_width: 0 }
const CLEAR = '#ffffff00'

export const TOPICS: Record<string, Topic> = {
  overview: {
    title: 'Designing a board',
    about: 'what to do first, and how much structure a job needs',
    rules: [
      'Look before you draw. `get_status` tells which documents are open and what the person has selected, which is what they mean by "this". `get_board` lists the pages, the variables, and the folders and components of one page. `take_picture` shows how it looks.',
      'A board with a system keeps it. Use its variables, components, spacing and naming, also where you would have chosen others. Add only what is missing, and name it the way the board does.',
      'Match the effort to the job. One change or a quick sketch: do just that, without new pages, variables or components. One screen or diagram: a named frame, auto layout, and variables for values that repeat. Several screens or a set of parts: all of it, in the order below.',
      'Order for larger work: variables, then the parts you know will repeat, then one screen until it is right, then the others from the same parts. A mistake is cheap to fix before it is copied.',
      'Decide what a screen is for and which one thing on it matters most. Make that the largest or strongest and everything else quieter. When everything stands out, nothing does.',
      'Use real words and believable data, such as "Dinner with Maya" and "$24.50", not "Lorem ipsum" or "Title". Ask when a fact matters and you do not know it.',
      'Work in steps a person can follow: about one section or one component per call. Each call that changes the board is one undo step.',
      'What the person made is theirs. Do not delete, rebuild, restyle, rename or move it unless they asked for that. Put new work beside it, and mention a problem in theirs instead of fixing it unasked.'
    ],
    steps: [{ say: 'See what is there before anything else.', tool: 'get_board', args: {} }],
    mistakes: ['Drawing without `get_board`, and so making a second set of colors or a second button.', 'Bringing a design system to someone who asked for a box and an arrow.', 'Making everything in one huge call and looking only at the end.']
  },

  structure: {
    title: 'Pages, frames, folders and names',
    about: 'pages, frames, folders and names',
    rules: [
      'A page is one subject: a flow, a set of parts, an exploration. Name it after that, such as "Sign-up" or "Components". A small job needs one page. Rename an empty "Page 1" instead of leaving it behind.',
      '`edit_pages {action: "add"}` does not take the person to the new page. Pass its name as `page` to the other tools. `edit_pages {action: "show"}` changes what the person sees, so use it when there is something to look at.',
      'A screen is one frame with the size of the device: 390 x 844 phone, 820 x 1180 tablet, 1440 x 900 desktop, 1920 x 1080 slide. Longer pages keep the width and grow in height.',
      'Lay out screens in reading order: a flow from left to right with 80 to 120 between frames, alternatives of a screen beneath it with 160 between rows. Same top edge for all in a row.',
      'A frame shows its name above it on the board. Keep that for screens. Frames inside a screen take `hide_title` true and `stroke_width` 0, and `fill` "#ffffff00" when they only hold things together.',
      'A folder keeps together what belongs together but is not one auto layout frame: an illustration of many paths, a drawing with its labels. `edit_layers {action: "group"}` with a `name` makes one. What is on a frame already moves with it and needs no folder.',
      'Give each layer the `name` of what it is for: "Total", "Email field", "Submit button". Name it when you create it. Two or three levels are enough; no folder around a single thing.',
      'Use the same names for the same parts in every screen. Names are how the person, and you in a later session, find things with `read_elements {search: "Total"}`.'
    ],
    steps: [
      { say: 'The board is new, so its empty page gets the name of the subject.', tool: 'edit_pages', args: { action: 'rename', page: 'Page 1', name: 'Expenses' } },
      { say: 'Screens side by side, 100 apart.', tool: 'create_elements', args: { page: 'Expenses', elements: [
        { type: 'frame', ref: 'home', name: 'Home', x: 0, y: 0, width: 390, height: 844, layout: { direction: 'vertical', gap: 24, padding: [64, 24, 24, 24] } },
        { type: 'frame', ref: 'detail', name: 'Expense', x: 490, y: 0, width: 390, height: 844, layout: { direction: 'vertical', gap: 24, padding: [64, 24, 24, 24] } }] } }
    ],
    mistakes: ['Layers called "Rectangle" or "Frame 12".', 'All screens on top of each other at 0, 0, or flows that jump around.', 'One page per screen, so that no flow can be seen as a whole.', 'Folders in folders in folders that each hold one thing.']
  },

  variables: {
    title: 'Variables',
    about: 'named colors, sizes and fonts',
    rules: [
      'A variable is a color, size or font with a name, shared by all pages. Changing it changes everything that follows it. Read those in `get_board` first and use them before adding any.',
      'Make one for a value that has a job and is used about three times or more. A value used once stays plain. A sketch needs none.',
      'Name them "Group / Name", after the job and not the look: "Text / Muted", not "Grey 3". The name then stays true when the color changes.',
      'A useful start is 8 to 10 colors: Surface / Page, Surface / Card, Text / Strong, Text / Muted, Line / Soft, Accent / Main, Accent / On (what is written on the accent), and Status / Error and Status / Success if they occur.',
      'Give a color a `dark` value if there will be dark screens. A frame with `theme` "dark" then shows those values for everything on it, so a dark version of a screen is a copy of it with one field changed.',
      'Sizes: spacing 4, 8, 12, 16, 24, 32, 48, 64 as "Space / 16" and so on, two or three radii, and the text sizes in use. Add the steps you use, not all of them.',
      'Use one as "$Group / Name" in place of the value: colors in `fill`, `stroke`, `text_color` and wherever else a `color` goes, sizes in `font_size`, `radius`, `width`, `height`, `stroke_width` and in `gap` and `padding` of `layout`, fonts in `font`. Setting a plain value ends the link.',
      'Four different paddings are plain numbers: only a single `padding` can follow a size.',
      '`change_variables` changes one `kind` per call. Use `new_name` to rename: everything keeps following it.'
    ],
    steps: [
      { say: 'Colors by their job, with dark values.', tool: 'change_variables', args: { kind: 'color', set: [
        { name: 'Surface / Page', light: '#f6f5f2', dark: '#141413' }, { name: 'Surface / Card', light: '#ffffff', dark: '#20201e' },
        { name: 'Text / Strong', light: '#1c1b19', dark: '#f3f2ee' }, { name: 'Text / Muted', light: '#625f58', dark: '#aeaba3' },
        { name: 'Line / Soft', light: '#e2dfd8', dark: '#34332f' }, { name: 'Accent / Main', light: '#1f6b4f', dark: '#7fd1ae' }, { name: 'Accent / On', light: '#ffffff', dark: '#0d2a1f' }] } },
      { say: 'Only the sizes this design uses.', tool: 'change_variables', args: { kind: 'size', set: [
        { name: 'Space / 4', value: 4 }, { name: 'Space / 12', value: 12 }, { name: 'Space / 16', value: 16 }, { name: 'Space / 24', value: 24 }, { name: 'Radius / Card', value: 16 }, { name: 'Radius / Control', value: 10 },
        { name: 'Text / Title', value: 28 }, { name: 'Text / Body', value: 16 }, { name: 'Text / Small', value: 13 }] } },
      { say: 'What was made before follows them as well.', tool: 'update_elements', args: { updates: [{ ids: ['<home>', '<detail>'], fill: '$Surface / Page', layout: { gap: '$Space / 24' } }] } }
    ],
    mistakes: ['Typing the hex value of a variable instead of its name: it looks right and never follows.', 'Names after the look, such as "Green", or without a group in a long list.', 'Twenty greys that nobody can tell apart.', 'A second set next to the one the board has.']
  },

  layout: {
    title: 'Auto layout and spacing',
    about: 'rows, columns, cards and spacing',
    rules: [
      'Rows, columns, lists, cards, buttons, fields and whole screens are frames with `layout`. They stay right when a text gets longer. Place by hand only what is free: illustrations, diagrams, something that overlaps on purpose.',
      'Put children in with `in_frame` and leave out `x` and `y`. They follow each other in the order they are created. A frame can be in a frame: a card is a column whose rows are frames of their own.',
      'Three ways to size: a frame hugs what is in it (`width` or `height` "hug" in `layout`), keeps a fixed size (give it a `width`), or fills its frame (`fill_width`). A screen is fixed, its sections fill, a button hugs.',
      'Text longer than a label needs `fill_width`, or it keeps a width of its own and runs out of the frame instead of wrapping.',
      'Title on the left and value on the right: a row with `fill_width` and `distribute` "space-between". Or give the text that may grow `fill_width`, and it takes what is left.',
      'Take all spacing from 4, 8, 12, 16, 24, 32, 48, 64. Space inside a group is smaller than the space around it, about half: 4 between a title and its subtitle, 12 to 16 between rows, 24 to 32 between sections.',
      'Margins of a screen: 16 to 24 on a phone, 64 or more on a desktop, where text and cards stay within about 1200. Padding of a card 16 to 24. Of a button 12 above and below, 20 at the sides: `padding` [12, 20, 12, 20].',
      'What can be tapped is at least 44 high on a phone and 32 with a mouse.',
      'A corner inside a rounded frame has the outer `radius` minus the `padding`, but not less than 4.',
      'To change the order, use `edit_layers {action: "move"}` with `below`: the lowest layer comes first in a row or column. To add a gap somewhere, nest a frame; do not add empty boxes.'
    ],
    steps: [
      { say: 'A card in the screen: a column of a heading and rows.', tool: 'create_elements', args: { elements: [
        { type: 'text', ref: 'title', name: 'Screen title', in_frame: '<home>', fill_width: true, text: 'This week', font_size: '$Text / Title', font_weight: 600, line_height: 1.2, text_color: '$Text / Strong' },
        { type: 'frame', ref: 'card', name: 'Spending card', in_frame: '<home>', fill_width: true, ...PART, fill: '$Surface / Card', radius: '$Radius / Card', layout: { direction: 'vertical', gap: '$Space / 16', padding: '$Space / 24' } },
        { type: 'frame', ref: 'row', name: 'Expense row', in_frame: 'card', fill_width: true, ...PART, fill: CLEAR, layout: { direction: 'horizontal', gap: '$Space / 12', padding: 0, align: 'center' } },
        { type: 'frame', ref: 'words', name: 'Expense text', in_frame: 'row', fill_width: true, ...PART, fill: CLEAR, layout: { direction: 'vertical', gap: '$Space / 4', padding: 0 } },
        { type: 'text', ref: 'what', name: 'Expense name', in_frame: 'words', fill_width: true, text: 'Dinner with Maya', font_size: '$Text / Body', font_weight: 500, text_color: '$Text / Strong' },
        { type: 'text', ref: 'when', name: 'Expense date', in_frame: 'words', fill_width: true, text: 'Thursday, split in two', font_size: '$Text / Small', text_color: '$Text / Muted' },
        { type: 'text', ref: 'sum', name: 'Expense amount', in_frame: 'row', text: '$24.50', font_size: '$Text / Body', font_weight: 600, text_align: 'right', text_color: '$Text / Strong' }] } }
    ],
    mistakes: ['Working out `x` and `y` for every line of a list.', 'The same gap everywhere, so that nothing belongs together.', 'Spacing such as 13 or 22 that comes from nowhere.', 'A fixed `height` on a frame with text, which then runs over the edge.']
  },

  type_and_color: {
    title: 'Type and color',
    about: 'text sizes, weights, contrast and choosing colors',
    rules: [
      'Four or five text sizes are enough. For apps 13, 16, 20, 28; for web pages and slides also 40 and 64. Neighbouring sizes differ by a fifth or more, or the difference looks like a mistake. Nothing beneath 12, and nothing beneath 24 on a slide.',
      'Make rank with size first, then weight, then color. Two weights do: 400 for reading, 600 for titles and buttons, perhaps 500 for names in lists.',
      '`line_height` 1.4 to 1.5 for reading, 1.1 to 1.25 for titles from 24 up. `letter_spacing` -0.02 from 32 up, and 0 below that.',
      'Lines of 45 to 75 characters: a `width` of about 480 to 640 for text of 16. Align left. Center only short things, such as an empty state.',
      'One font family, at most two. The usual font is fine. Look a family up with `list_fonts` before using it, and make it a variable when it is used throughout.',
      'Contrast to what is behind: 4.5 to 1 for text, 3 to 1 for text from 24 up and for icons and the edges of fields. On white, #767676 is the lightest grey for text.',
      'Mostly neutrals, and one accent for the thing to do and for what is selected. If the accent is on more than about a tenth of a screen, it no longer points anywhere.',
      'Take the accent from the subject or the brand, not from habit: no purple gradient because it is an app. Give neutrals a slight tint towards it. Never pure black text on pure white in large amounts.',
      'Red, amber and green mean error, warning and success. Say it with a word or an icon too, because not everyone sees the difference.',
      'Separate with space first, then a small change of `fill`, then a line of 1. One soft shadow in `effects` for what floats: y 4, blur 16, opacity 0.08. Not a border and a shadow and a fill at once.'
    ],
    steps: [
      { say: 'A clear order of rank: title, reading text, and one part that stands out.', tool: 'create_elements', args: { elements: [
        { type: 'text', ref: 'heading', name: 'Expense title', in_frame: '<detail>', fill_width: true, text: 'Dinner with Maya', font_size: '$Text / Title', font_weight: 600, line_height: 1.2, text_color: '$Text / Strong' },
        { type: 'text', ref: 'body', name: 'Expense note', in_frame: '<detail>', fill_width: true, text_runs: [{ text: 'You paid for both. Maya owes you ' }, { text: '$24.50', font_weight: 600, text_color: '$Text / Strong' }, { text: ' and gets a reminder on Sunday.' }], font_size: '$Text / Body', line_height: 1.5, text_color: '$Text / Muted' }] } }
    ],
    mistakes: ['Light grey text that looks elegant and cannot be read.', 'Everything in 600.', 'A different color for each card without a meaning.', 'Sizes such as 15, 16 and 17 next to each other.']
  },

  components: {
    title: 'Components',
    about: 'parts that repeat, instances and variants',
    rules: [
      'What appears three times or more, or on more than one screen, is a component: buttons, fields, list rows, navigation. `get_board` marks main components with component and instances with instance_of, for one page at a time, so look at the page that holds the parts too.',
      'Build it once with variables and auto layout, in one frame, and look at it with `take_picture`. Then `arrange_elements {action: "create_component"}` makes it the main component and returns its id. `edit_layers {action: "rename"}` gives it a name such as "Button".',
      'Keep main components on a page of their own, such as "Components", once there are more than a few. Instances follow them from every page.',
      '`duplicate_elements` of a main component makes an instance. With `to_page` it goes to another page. `dx` and `dy` count from the main component: where it should be minus where the main one is. An instance that lands on a frame with `layout` becomes its child: before those it lands above, or last if it lands beneath them all.',
      'An instance keeps the build of its main component. You can give its parts another `text`, `fill` or `hidden`, with `update_elements` and the ids in the reply, where from says which part each one is. `arrange_elements {action: "reset_overrides"}` takes that back.',
      'To change all of them, change the main component. Do not edit instances one by one, and use `arrange_elements {action: "detach_instance"}` only for a real exception.',
      'States and kinds of one part are variants. Name the main components "Button / Primary" and "Button / Secondary", then `arrange_elements {action: "combine_variants"}`. `arrange_elements {action: "switch_variant", variant: "Secondary"}` changes an instance and keeps its text.',
      'An instance that is one frame with `layout` can have its own `width` through `transform_elements`, or `fill_width` on its frame.'
    ],
    steps: [
      { say: 'A page for the parts. The person stays on theirs.', tool: 'edit_pages', args: { action: 'add', name: 'Components' } },
      { say: 'Build the part once. Its height is 44, enough for a finger.', tool: 'create_elements', args: { page: 'Components', elements: [
        { type: 'frame', ref: 'button', name: 'Button / Primary', x: 0, y: 0, ...PART, fill: '$Accent / Main', radius: '$Radius / Control', layout: { direction: 'horizontal', gap: 8, padding: [11, 20, 11, 20], align: 'center', distribute: 'center' } },
        { type: 'text', ref: 'label', name: 'Label', in_frame: 'button', text: 'Add expense', font_size: '$Text / Body', font_weight: 600, text_color: '$Accent / On' }] } },
      { say: 'Make it a main component. The reply has its id as component.', tool: 'arrange_elements', args: { ids: ['<button>'], action: 'create_component' } },
      { say: 'Put an instance on the screen Expense, which starts at 490, 0, beneath what is there.', tool: 'duplicate_elements', args: { ids: ['<component>'], to_page: 'Expenses', dx: 514, dy: 600 } },
      { say: 'Give it its own words and the width of the screen.', tool: 'update_elements', args: { updates: [{ ids: ['<copy of label>'], text: 'Settle up' }, { ids: ['<copy of button>'], fill_width: true }] } }
    ],
    mistakes: ['Copying a finished button by creating it again with the same fields.', 'Making a component of something that occurs once.', 'Detaching instances to change what is different, instead of giving a part its own text or making a variant.', 'Deleting a main component: its instances become ordinary elements.']
  },

  diagrams: {
    title: 'Diagrams and flows',
    about: 'boxes, connectors and flows',
    rules: [
      'One direction, left to right or top to bottom, with the main path on one straight line and exceptions beside it.',
      'A shape has a meaning: `rectangle` for a step, `diamond` for a question, `cylinder` for stored data, `sticky` for a remark. Steps have the same size and the same style.',
      'Attach every `arrow` with `from` and `to` naming an `element`, so that it follows when something moves. Give the `side` when the closest one is not what you want.',
      'Leave 80 to 120 between shapes, so that an arrow and its label have room, and use `route` "elbow" as soon as shapes are not on one line. No arrow crosses a shape.',
      'Write on a shape with its own `text`, two to five words. Label the ways out of a question with small texts next to the arrows.',
      'More than about twelve shapes: split into areas, each a named frame, or into two diagrams.',
      'Color says one thing, such as who does it, and a small legend explains it. One color otherwise.',
      '`arrange_elements {action: "align_center_y"}` and `arrange_elements {action: "distribute_x"}` tidy a row that was placed by hand.'
    ],
    steps: [
      { say: 'Shapes first, then the arrows between them, all in one call.', tool: 'create_elements', args: { page: 'Expenses', elements: [
        { type: 'rectangle', ref: 'pay', name: 'Step: Pay', x: 0, y: 1020, width: 160, height: 72, text: 'Pay the bill', fill: '$Surface / Card', stroke: '$Text / Muted', stroke_width: 1.5, text_color: '$Text / Strong' },
        { type: 'diamond', ref: 'shared', name: 'Question: Shared?', x: 260, y: 996, width: 180, height: 120, text: 'Shared?', fill: '$Surface / Card', stroke: '$Text / Muted', stroke_width: 1.5, text_color: '$Text / Strong' },
        { type: 'rectangle', ref: 'split', name: 'Step: Split', x: 540, y: 1020, width: 160, height: 72, text: 'Split it', fill: '$Surface / Card', stroke: '$Text / Muted', stroke_width: 1.5, text_color: '$Text / Strong' },
        { type: 'arrow', name: 'Pay to Shared?', from: { element: 'pay', side: 'right' }, to: { element: 'shared', side: 'left' }, stroke: '$Text / Muted', stroke_width: 1.5 },
        { type: 'arrow', name: 'Shared? to Split', from: { element: 'shared', side: 'right' }, to: { element: 'split', side: 'left' }, stroke: '$Text / Muted', stroke_width: 1.5 },
        { type: 'text', name: 'Label: Yes', x: 476, y: 1030, text: 'Yes', font_size: '$Text / Small', text_color: '$Text / Muted' }] } }
    ],
    mistakes: ['Arrows given as coordinates that only seem to touch.', 'Arrows that double back, or cross where another order would avoid it.', 'Whole sentences in the shapes.']
  },

  documents: {
    title: 'Text, documents and images',
    about: 'Markdown and HTML, on a board or as files, and images',
    rules: [
      'Choose by what it is: writing is a Markdown document, a working page is HTML, and what is looked at as a whole is a board. `create_document` makes each. Do not lay out an essay as text elements.',
      'On a board, a brief, notes or a table is a `markdown` card with its source in `content`, and a live example is an `html` card. Text that belongs to a design is `text`.',
      'A card is about 480 to 720 wide and as high as its content. Its `name` shows as its title, so the source needs no title of its own.',
      'Change a card with `edit_text {element, edits}`, and only the part that is different, not the whole source.',
      'A Markdown document: one title, then sections with headings that say something, short paragraphs, lists for things that are a list, tables for comparing.',
      'HTML: one complete file with its styles in it. It runs on its own, apart from the app and from other files on the board.',
      'Images come in with `path` or `src`. Set `image_fit` to "fill" when the box has other proportions than the picture, or it is stretched. An icon that needs the colors of the board goes in with `add_svg`, which makes shapes of it.',
      'New files go into the library that `get_status` names, with names a person would give. Do not close, overwrite or export anything nobody asked for.'
    ],
    steps: [
      { say: 'Notes beside the screens, as a card.', tool: 'create_elements', args: { page: 'Expenses', elements: [{ type: 'markdown', ref: 'notes', name: 'Decisions', x: 980, y: 0, width: 520, height: 160, content: '- Amounts are always shown in full\n- Reminders go out on Sunday\n' }] } },
      { say: 'Later, change only what is different.', tool: 'edit_text', args: { element: '<notes>', edits: [{ old: 'on Sunday', new: 'on Sunday evening' }] } }
    ],
    mistakes: ['A picture of text where real text would do.', 'Replacing a whole document to change one line.', 'A long specification in a sticky note.']
  },

  checking: {
    title: 'Checking the work',
    about: 'what to look for before saying it is done',
    rules: [
      'Take a picture after each screen or component, not only at the end: `take_picture {ids}` with the frame. Then a closer one of dense parts with `region`, since small faults disappear in a large picture.',
      'Look for: text that is cut off or runs over an edge, things that overlap, uneven gaps, edges that almost line up, a word alone on the last line, text that is hard to read, empty placeholders.',
      'Replies tell some of it: text_needs_height means a shape is too low for its text. Set `height` to at least that.',
      'Squint: is the most important thing the first you see? If not, make the others quieter before you make it louder.',
      'Check that links hold: `read_elements {detail: "full"}` shows "$Name" where a variable is followed. A plain color among them was forgotten. `get_board` shows uses 0 for variables nobody follows; remove those you added.',
      'Test one long text and one missing value. A name of 40 characters should wrap or be cut by `max_lines`, not push things out.',
      'Compare screens next to each other: the same margins, title position and names for the same parts.',
      'Repair what you find and look again. If a call went wrong, `undo_redo` takes it back, but only your own last steps: the person may have worked in the meantime.',
      'At the end, say what you made, on which page, and what is open or assumed. `edit_pages {action: "show"}` and `set_board {fit}` bring the person there, if they are not busy elsewhere. Save only if it was asked for or the document has a file and that is what they expect.'
    ],
    steps: [
      { say: 'Look at one screen.', tool: 'take_picture', args: { ids: ['<home>'], max_size: 1200 } },
      { say: 'See whether everything on it follows the variables.', tool: 'read_elements', args: { ids: ['<card>', '<what>', '<sum>'], detail: 'full' } }
    ],
    mistakes: ['Saying it is done without having looked.', 'Seeing a fault and describing it instead of repairing it.', 'Starting over because of one fault.']
  }
}

const NAMES = Object.keys(TOPICS)

export function guideText(name: string): string {
  if (name === 'all') return NAMES.map(guideText).join('\n\n')
  const { title, rules, steps, mistakes } = TOPICS[name], list = (all: string[]) => all.map((s) => `- ${s}`).join('\n')
  return [
    `# ${title}`, list(rules),
    `## Example\n\n${steps.map(({ say, tool, args }, i) => `${i + 1}. ${say} \`${tool}\` with:\n\n\`\`\`json\n${JSON.stringify(args)}\n\`\`\``).join('\n\n')}`,
    ...(steps.some((s) => JSON.stringify(s.args).includes('"<')) ? ['An id in angle brackets stands for one that an earlier reply gave.'] : []),
    `## Mistakes to avoid\n\n${list(mistakes)}`,
    ...(name === 'overview' ? [`## Topics\n\nCall \`get_design_guide\` with a \`topic\` before that part of the work:\n\n${list(NAMES.slice(1).map((n) => `\`${n}\`: ${TOPICS[n].about}`))}`] : [])
  ].join('\n\n')
}

export const guideCommands: Command[] = [
  command<{ topic?: string }>('get_design_guide', 'How to build a board like an experienced designer: structure, variables, auto layout, components, type, color and checks, with examples for these tools. Read the overview before designing a screen, a flow or a set of components, and a topic before that part of the work. Not needed for a single change or a quick sketch.',
    object({ topic: choice(`overview when left out. ${NAMES.slice(1).map((n) => `${n}: ${TOPICS[n].about}.`).join(' ')} all: everything at once, which is long.`, [...NAMES, 'all']) }),
    (a) => guideText(a.topic ?? 'overview'), READS)
]
