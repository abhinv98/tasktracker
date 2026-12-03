# UI lab, 3 Dec 2026: three trial Dashboards and their design systems

Three alternative versions of the main Dashboard and the frame around it were built on the staging
copy in one afternoon, behind a switch (Current, 1, 2, 3). Abhinav looked at them and asked for all
three to be removed and the current UI kept. He did not say what was wrong with them. This file keeps
what each one was, so a later search for a better, more current dashboard UI starts from here and not
from zero.

The reference he gave was the Claude Console home: dark, a quiet grouped sidebar, the greeting as the
title, a few calm stat panels. His brief: "something similar like this but using our colours, still
occupying the full space of the main content area", three versions to switch between, "each with a
different UX layout with maximum efficiency", so that "people also feel good about using the
application".

## Where everything is

- The code is deleted from the branch but stays in git history on `hrms`:
  - `e622ab2`: the plumbing (the switch, the Dashboard's data split from its layout, the navigation and
    top bar as hooks, the `Shell` slot). Pixel-identical to the current Dashboard when it was made.
  - `2fae801`: version 1. `4a44013`: version 2. `9016201`: version 3. All merged at `5562c25`.
  - To read a file again: `git show 5562c25:src/components/ui-lab/v1/Dashboard.tsx`. To bring the whole
    lab back: `git checkout 5562c25 -- src/components/ui-lab src/app/ui-lab src/lib/uiLab.tsx
    src/components/dashboard src/components/layout "src/app/(dashboard)/layout.tsx"
    "src/app/(dashboard)/dashboard/page.tsx" src/app/layout.tsx`.
  - The contract the three versions were built against: `git show 5562c25:src/components/ui-lab/README.md`.
- Screenshots, the dealt style sheets and version 1's notes are on Abhinav's Mac, not in the repo
  (the screenshots show client names): `/Users/sheeshtem/.claude/plans/ui-lab-2026-12-03/`.

## What all three shared

- **Colours:** the app's own CSS variables from `src/app/globals.css`, no new hue. The brand clay is
  `--accent-admin`; green `--accent-employee`; blue `--accent-manager`; `--danger`, `--warning`.
  New tokens were only mixes of these (`color-mix`).
- **Type:** the system face, as the app uses on purpose. No web fonts.
- **Light theme only.** The reference is dark; a dark version was never tried.
- **Full width:** every layout ran to the edges of the main area, no centred column.
- **Flat surfaces:** panels separated by one 1px line or one tone step, no shadows, no gradients,
  numbers set as type and not in icon tiles.
- **Method:** the `design-taste-frontend` skill's app-screen run (`references/app-screens.md`), one
  dealt style per version with `--keep palette,type`.
- **Same data, same actions:** each drew from `useAdminDashboard()` / `useEmployeeDashboard()` and
  kept every navigation item and every handler of the current Dashboard.

## Version 1: Morning brief

The closest to the reference. The Dashboard is read like a brief.

- **Style dealt:** editorial-greeting, seed 775371163. One redraw: the style's centred 1100px column
  was dropped for the full width, keeping its 12-column grid.
- **Screen's question:** admin, "What needs me today, and is the agency's work on track?"; employee,
  "What do I work on now?"
- **Shell:** open plane. A 240px labelled sidebar on the page ground with quiet group headings. No top
  bar: search, the running timer and the bell sit at the top of the sidebar; Go to HRMS, name, role
  and sign out at its foot. On a phone the sidebar folds into a 48px bar with a menu sheet.
- **Layout:** at 1440, main is 1200px; 40px gutters leave 1120. Twelve columns with 16px gaps
  (column 78.67px). Rows close on 12: 8 + 4, 6 + 6, 4 + 4 + 4, 12. Panel radius 12px.
- **The face:** the greeting is the title, in the system serif
  (`ui-serif, "New York", "Iowan Old Style", Georgia, serif`), and directly under it one sentence
  states today's first true fact with a button for it. Priority of the fact: own overdue, overdue on
  my briefs, review queue, client requests, no assignee or deadline, due today, briefs due today,
  else a calm line. On staging it read: "Nothing is overdue and no client is waiting. eCultify and
  Parimatch have a brief due today. [Open briefs]".
- **Signature element:** "Your day", a full-width time axis of today (09:00 to 19:00) with calls as a
  pale blue fill, interviews as a blue outline, my tasks due as an ink tick, briefs due as a
  brand-coloured dot, and a clay "Now" line. An agenda list on a phone.
- **Order of blocks:** greeting and finding; Your day; four figures as plain type (active briefs,
  open tasks, client requests, teams); Needs attention beside Your week; overdue alerts and action
  needed; Brands beside Briefs by status; client approvals, my tasks, teams.
- **Tokens:** `--v1-gap: 16px; --v1-pad: 40px; --v1-radius: 12px;`
  `--v1-hover: rgba(23,23,23,.04); --v1-active: rgba(23,23,23,.07); --lane: 30px`.
- **Left unfinished:** never seen with real meetings, interviews or tasks (the staging dummy logins
  have none); no build check; phone widths only lightly looked at.

## Version 2: Triage desk

The Dashboard as a desk where you clear what is waiting.

- **Style dealt:** framed-sheet, seed 1823424601.
- **Shell:** a tinted L-frame. A 228px sidebar and a 48px top bar share one warm stone ground with no
  rule between them; the page is a white sheet inset 8px from the right and bottom, 1px edge, 16px
  corners, no shadow. On a phone the frame goes and the sheet is the screen.
- **Layout:** inside the sheet, one 24px gutter. A 360px queue on the left, the open item on the
  right, both running to the sheet's edges.
- **The queue:** one list merged from what the current Dashboard scatters over panels, grouped as On
  now, Late, Due today, Waiting on you, To sort out, Coming up, Later this week, with filters that
  show counts. Up/down or j/k move, Enter opens the item's page. The first item is selected on load.
  The selected item opens on the right with its facts and its actions (resume, extend the deadline,
  confirm contact, delete, contact manager, open, join).
- **Second tab:** "Work in hand" (admin) or "All my tasks" (employee): brands, briefs by status, my
  tasks, client approvals, teams. When the queue is empty these fill the desk, under a plain
  "Desk clear".
- **The face:** the frame tinted one step toward the brand clay, "the product's own stone".
- **Signature element:** a "day line", a ruler of today with calls, deadlines and the time now.
- **Tokens:** `--v2-frame: color-mix(in srgb, var(--accent-admin) 5%, #f5f4f1);`
  `--v2-pill: color-mix(in srgb, var(--text-primary) 7%, var(--v2-frame));`
  `--v2-hover: color-mix(in srgb, var(--text-primary) 4%, var(--v2-frame));`
  `--v2-edge: color-mix(in srgb, var(--accent-admin) 7%, var(--border));`
  `--v2-sel: color-mix(in srgb, var(--text-primary) 5%, #fff); --v2-gutter: 24px`.
- **Left unfinished:** the dummy logins had nothing waiting, so on staging it mostly showed the empty
  state; the queue was only seen full with sample rows put in from the browser. The employee's
  Kanban/List toggle was dropped. Finished meetings showed only on the day line. One label on the day
  line could sit over an hour mark.

## Version 3: Control room

For overseeing the agency's work at a glance: the most data, the least chrome.

- **Style dealt:** accent-ladder, seed 194864453 (one redraw).
- **Shell:** a 56px icon rail in place of the labelled sidebar; it opens to 224px with labels and
  remembers the choice. Every item has a label on hover and focus, groups are split by hairlines,
  the active item sits on a pale tint of the clay. A slim 48px top line carries the page title,
  search, the running timer, Go to HRMS, the bell and an account menu. On a phone the rail becomes a
  full-screen menu sheet.
- **Layout:** at 1440 with the rail closed, main is 1384px; 24px gutters leave 1336 = 936 + 16 + 384.
  One 16px gap across and down. Radius 10px. A 384px side column.
- **Screen's question:** "Where does the work stand, and where is it stuck?"
- **Order of blocks:** title row ("All brands", "Your brands" or "Your queue" in place of a
  greeting); figures led by "Past their date"; a strip of the next 14 days; a brands-by-stage board
  with every open brief as one coloured square. Side column: the decisions list with every action,
  Echo action items, interviews, meetings, your week, load by brief owner, my tasks, client
  approvals, my teams.
- **The move:** the clay at full strength only on small marks (tiles falling due inside the window,
  the active rail icon); its pale tints carry areas; red only for what is late.
- **Tokens:** `--v3-rail: 56px; --v3-rail-open: 224px; --v3-top: 48px; --v3-gap: 16px;`
  `--v3-pad: 24px; --v3-radius: 10px; --v3-side: 384px;`
  `--v3-tint-1: color-mix(in srgb, var(--accent-admin) 12%, var(--bg-primary));`
  `--v3-tint-2: color-mix(in srgb, var(--accent-admin) 26%, white);`
  `--v3-step: color-mix(in srgb, var(--bg-primary) 55%, white)`, and a 5px diagonal hatch.
- **Left unfinished:** the employee's Kanban/List toggle was dropped; the overdue and action-needed
  actions were never run on real rows. One open question it raised: on the same staging data it
  counted 24 open briefs as past their date (13 being worked, 11 waiting on review or the client),
  where the current Dashboard says "None overdue". Nobody checked which is right.

## What this round did not try

Worth knowing before the next search, so it does not repeat this one:

- A dark theme, which is what the reference actually is.
- Any typeface other than the system one.
- A top-navigation layout with no sidebar at all.
- Anything conversational or AI-led on the Dashboard (asking for what you need, a summary written
  for you), which is where "a dashboard of the modern AI world" probably points.
- Motion.
- A test with people who use the app daily. The pass line set for this round was never run: Abhinav
  and Sakshi doing the same three jobs in each version (clear an overdue alert, find tasks due today,
  check one brand's briefs), with a version passing only if both would use it daily and no job took
  more clicks than today.
- Real data: the staging dummy logins have almost no tasks, meetings or alerts, so every version was
  judged mostly on its empty states. The next round should be looked at as a login that has real work.

## Two bugs found in the current Dashboard along the way (still there)

- An employee's stat tiles link to My Tasks and Work Log, which are admin-only pages, so the click
  bounces back to the Dashboard.
- Resume, Extend, Delete and the Yes/No confirm on overdue alerts have no error handling: a refused
  change fails silently.
