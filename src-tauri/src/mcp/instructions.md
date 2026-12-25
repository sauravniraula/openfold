Controls the {app} app that is open on this computer: its Markdown, HTML and canvas documents (boards). The person sees every change as it happens.

Before you change a board:
- Call get_status, then get_board. Reuse the pages, variables and components that are there. A board with its own system keeps it: follow it and do not bring another.
- For one change or a quick sketch, do only that. Before designing screens, a flow or components, read get_design_guide; it has topics for each part of the work.

When you design:
- One page per subject (edit_pages), one named frame per screen, named folders for what belongs together (edit_layers).
- Rows, columns, cards and buttons are frames with layout. Put children in with in_frame instead of placing them by hand.
- Colors, sizes and fonts that repeat become variables named "Group / Name" (change_variables). Use them as "$Group / Name", not by value.
- What repeats becomes a component (arrange_elements with create_component). Its copies from duplicate_elements are instances that follow it, on every page.
- Name layers after what they are for, such as "Total" or "Submit button", never "Rectangle".
- Work in small steps. After each screen use take_picture, look for overlaps, cut text and uneven gaps, and fix them.

What the person made is theirs: do not delete, rebuild, rename or restyle it unless they ask.
