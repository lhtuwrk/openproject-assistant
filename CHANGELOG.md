# Changelog

All notable changes to this project are documented in this file.
The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/).

## [1.6.3]

### Added
- Jira style and OpenProject's own look: work-package lists, stories and Backlogs look as before but open and respond far faster, because OpenProject's own app no longer runs on them. The filter, Gantt, view settings and other rarer tools open OpenProject's own page when you press them. Settings → Appearance → Fast pages turns it off.
- New style "Cards" (Settings → Appearance → Style): our own fast pages for work-package lists, stories, Backlogs, notifications and the project list, on the usual links. Click a story to open it beside the list, drag its edge to any width, or open it on its own across the whole window. Every field, the title and the description are changed by clicking them, your own comments with Edit. Comments can be quoted, files deleted, relations and watchers added and taken off, the parent set, subtasks reordered, deleted or added from existing stories, and the story duplicated, moved or deleted from its ⋯ menu; an administrator's own buttons (custom actions) are there too, with a format bar for text and Undo; status choices open instantly because they are remembered. The side menu shows the sprints around today first, and pins, quote, activity filter and Burndown button come along. It moves like Liquid Glass in iOS 26: menus grow out of their button, the chosen tab and row flow to the next one, buttons swell and light up when pressed. Settings → Background colour gives its pages another colour: eight ready-made ones or any of your own. Log time sits on every story (the button, T, or a click on Spent time): hours, day, activity and comment, on the story or one of its subtasks, with Undo. Drop files anywhere on an open story to attach them, or a picture into the text you are writing; each file shows its progress, with Cancel and Try again. In a narrow list the title keeps its room: the other columns shrink to an icon or a picture, with the words in the tooltip. Resolving a story with open subtasks, or without its Fixed in version, asks first, as in the other styles. Type @ in a description or comment to mention someone, # and a number or part of a title to link a story.
- Planning: Edit setup changes the grouping, order, minutes or breaks of a started quest, then Continue quest goes on where you were.
- Work-package list: search loaded rows (`+` requires every keyword), filter any column from its heading box, and open a story by clicking its title, with a legend for the subtask bar colours.
- Work-package list and Planning: the row checkboxes are gone; Ctrl+click or Shift+click rows to select several (in Planning, a level's name selects all of it).
- Work-package list: change the selected rows in a popup (status, assignee, priority, version, story points, added label or release), from the action bar or right-click Bulk edit, without leaving the list.
- Planning: All stories has a search box, and in narrow windows its status and assignee shrink to dots and pictures.
- My board: a story's number opens its page, the side panel shows its details, and in narrow windows status shrinks to a dot.
- A new My board page (in the rail): your assigned tasks in lanes — Now (overdue, due soon, in progress), Next (due this sprint), Later, and Ready to close (resolved) — with today's logged hours against 8, an overdue count, a strip of your recently worked-on tasks, and a side panel to change status, log time in one tap (0.25, 0.5, 1, 2 h or your own), resolve, and see subtasks. Drag a card to Now (due today), Next (due on the sprint's last day) or Ready to close (resolves it). Keys: j / k, l, r, /. It reads your saved My tasks list (set its id on the page; leave it empty for every open task assigned to you).
- The work-package list keeps its row checkboxes, now with a bar over the ticked rows: Move to another version, Resolve, and add a release to Fixed in version. Right-click still offers Defer.
- Planning: in All stories, tick several stories (or a whole level, or shift-click a range) and plan, defer or reset them all at once, with one Undo.
- Planning: All stories shows each story's points as an editable field.
- Planning: All stories lets you assign a member from each row's avatar, or to every ticked story at once with Assign… in the bulk bar.
- Planning: ticked stories can be moved to another version (with Undo), resolved, or given a release in Fixed in version from the bulk bar.
- iOS style: a Compact layout switch (Settings → Appearance and Quick settings, off by default) tightens rows, cards, margins and large titles on the work-package list and page, Backlogs, notifications, projects and wiki, so more fits on screen.
- iOS style: the work-package list hides the Author, Updated on and Version columns while a story is open beside the list, so clicks and hovers feel lighter. The same place can also hide the toolbar's Burndown, card/table, Details, Gantt and Zen buttons, and the ⓘ and ⋯ buttons on each row (right-click a row for its menu). Settings → Appearance is now split into Look, Work-package list and Speed. Smooth hover (on by default) stops OpenProject re-checking the whole list on every idle mouse move, which took 50–300 ms each time.
- iOS style: the split view no longer shows a second resize grip beside the real one when the Gantt timeline is hidden.
- Dragging the split-view divider is smooth: the handle follows the pointer with an accent line and the list and panel take the new width once, on release (Escape cancels), instead of re-laying out the whole list on every move.
- Burndown: the status bands are lighter, and each band's name is a small tag (colour dot and name), placed in the empty days to the right of the latest point with a line to its band, so no status goes unnamed and no tag overlaps another.
- Burndown: the Remaining area can be split into one coloured band per status, with each band named on the chart and in the legend (switch it with the Progress chip), so you see where the remaining points sit — specified, in progress, ready to test, suspended and so on — instead of one total.
- Burndown: clicking a day has a new Progress tab listing that day's stories under their status, and the day's summary line shows the points left in every status.
- Each day's story list (status and points) is now saved with the day's snapshot, so the Progress tab works for past days after a Refresh.
- The page-loading indicator now matches the style: iOS style, Jira style and UI 2.0 draw the OpenProject mark as a single line (iOS on a frosted veil) instead of OpenProject's five blue bars. Going back from a work package to the list now refreshes the list quietly, with no loading veil over it.
- Pins: you can now pin any link, not just sprints — right-click a link (or the page) and choose Pin this link / Pin this page, or press the + beside your pins to pin the page you're on. Rename a pin, give it a colour from the pencil on its tab, and drag pins to reorder them (a line shows where it will land and the others slide aside). Pins now match each style — frosted spring pills in iOS, glass with a glow and shine in UI 2.0, flat tabs with a coloured underbar in Jira style — and the pin for the page you're on is outlined.
- Settings → Appearance: "Type and priority as icons" (off by default) shows only the icon in the work-package list's Type and Priority columns, with the name on hover, and narrows both columns to fit (headed "T" and "P"), in Jira style and iOS style.
- Settings → Appearance: "Labels as tags" (on by default) shows the comma-separated Label field as one tag per label in the work-package list and the Details sidebar, in Jira style and iOS style.
- iOS style: each row of Child work items ends in a small trash button that deletes the child after an iOS-style confirmation; a child that isn't a Task asks a second time, since deleting it also deletes the work packages under it. Shown only for children you are allowed to delete.
- iOS style: Child work items can be reordered by dragging the grip at the end of each row (or, with the grip focused, the up and down arrow keys). OpenProject keeps no order among children, so the order is saved in this browser only; new children are added at the end.
- Jira style: on the work-package list grouped by Status, drag a row (or every ticked row) to where a blue line shows: within its group it changes its place (kept in this browser only), onto another status group it also changes the status, at once and without reloading the page; only statuses OpenProject allows for that work package are applied.
- Jira style: Child work items get a checkbox on each row; ticking rows shows a red Delete (n) button in the header beside the "done" count, which deletes them all after one confirmation (a non-Task asks a second time).
- Jira style: each Child work item row also ends in a trash button, and a row is dragged by hovering anywhere on it (a "Drag to reorder" tooltip shows) to reorder, saved in this browser only, as in iOS style.
- Child work items (Jira style and iOS style): while the children load, a skeleton of the section — its heading, bar and three placeholder rows — holds their place, so the page no longer jumps when they appear. A quick load shows no flash of it, and a refresh after an edit keeps the current rows up.
- A new Package tab (off by default in Settings) tracks the team's manual release pipeline on a free-form, drag-and-drop canvas you can reshape under Manage templates — add steps and decisions, connect and label them — and turns a QA-flagged repackage into tasks with an assignee, whose status only that person can change.
- Package tab: Dependencies reads the team's dependency workbook from SharePoint (or a downloaded copy) and lists the services marked as changed for the next package.
- Package tab: Dependencies now lets you pick which tab of the workbook to read — a sheet picker on the full page, and the chosen tab's name shown in the summary and beside the flow — since a workbook like this usually has several same-shaped tabs (last sprint's, this sprint's, a patch build's) and the one actually in use isn't always the first.
- Package tab: reverted the REST-API read added for Dependencies — back to `_layouts/15/download.aspx` (which every test here passed), after the REST path hit a real, tenant-specific SharePoint error that couldn't be chased without access to it.
- Package tab: the Dependencies panel beside the flow syncs the sheet itself once when you open a package, has its own reload button for syncing again on demand, and can be collapsed to a thin strip or resized by dragging its left edge.
- Package tab: Dependencies now reads the sheet's tick-boxes themselves (Excel's own Form Control checkboxes, the usual way a "Has change" / "Merged to ch-app" grid like this is built) instead of only plain cell values, which were blank for every row.
- Package tab: a Dependencies summary now sits beside the pipeline — which services changed and whether each is merged/released, at a glance. In the Prepare step, "the dependency sheet is checked" and "versions follow the odd/even rule" tick themselves once the sheet confirms it; a manual click always overrides.
- Package tab: a package whose stored data was missing its own pipeline graph (from an older or interrupted save) no longer crashes the page on load — it's repaired in place instead.
- Package tab: the pipeline canvas got a visual pass — a type icon and clock/checklist/gate badges on each step, a green check and a travelled green edge behind a finished step, a pulsing accent outline on the current one, a readable diamond for the repackage decision, and a progress bar on both the package list and its detail page.
- Package tab: the pipeline now follows the team's package process step by step — each step carries the day and time it is due, its checklist, and the dependency-sheet check that belongs to it. Building ch-app waits until every changed service is merged into ch-app, and the package itself records the sprint, its Postgres/Oracle/mock versions (flagged when the odd/even rule is broken) and its number of processes. Steps can be reopened and packages deleted.
- The current sprint's version is now tracked from its first day even if the chart is never opened, so everyone's Burndown names the same stories that moved out. Someone who starts late sees the chart at once, and the stories that left before, including ones handed to another project, are looked up a few a minute in the background (a chip next to the sprint's name shows how far along) and added when done, so the chart ends up the same as their teammates'.
- Planning: edit priority/label, upload attachments, link related stories, and see time already logged without leaving the sprint board.
- Settings → Appearance: Jira style and UI 2.0 are now one **Style** dropdown (Jira style, UI 2.0 (glass), iOS or plain OpenProject) instead of two switches. Quick settings has the same dropdown, under Appearance next to Theme.
- iOS style: the text editor (description, comments) looks like iOS — the format bar is a grey rounded capsule of borderless buttons (blue while a format is on), the writing area is a white rounded card with a soft blue ring while you type, its menus and link pop-up are frosted pull-downs, and Save / Cancel are round buttons under it (Save filled blue) instead of a boxed pair.
- iOS style: every click answers at once — buttons, tabs, rows and menu items dip as the pointer goes down; a value picked (status, priority, assignee, type…) or a title/number confirmed with Enter shows as applied before the server answers, a status picked from the status button shows on it in its colour, a saved field glows once and a save that fails puts the editor back with a short shake; clicking a list row marks it and dims the side panel while the story loads, and resting the pointer on a story loads it in the background so it opens almost at once.
- iOS style (experimental): a work package's page and side panel as iOS grouped lists — a large title, status and type capsules, fields in rounded cards with the label on the left and the value on the right (two columns of fields when the panel is wide enough), the tabs as a segmented control and activity entries as cards. No divider lines or panel borders: on the full page the sidebar and the content are one grey surface where only the white cards stand out, field rows are split by short, faint hairlines, the panes have slim rounded scrollbars, editable text gets a soft rounded highlight on hover and the status menu is a frosted pull-down.
- iOS style: the work-package list is an iOS inset-grouped list on the grey background — each status group is its own rounded white card with its name and a count capsule above it (no grey band or black minus box), separators are short inset hairlines, the Sum row closes the card, priority shows as a coloured dot (red for urgent), empty "-" values fade, the view title is larger and sits on the grey with no white box or hover border (a faint tint on hover, a white rounded field while you rename it), "Create new work package" is a small blue capsule under the list instead of a full-width white bar, "Total sum" is a plain line on the grey, and when the table is wider than the page its side-scroll bar is the same slim bar as the sidebar's.
- iOS style: work packages get the Jira skin's layout, drawn the iOS way — a Child work items section under the description (in the side panel and on the full page) lists each child with its type, #id, title, assignee and status in one rounded card, with a done count, a thin progress capsule and "+ Create child" / "Add existing" pills; the title, assignee and status can be changed right there. On the full page the status and the field cards move to a column on the right, next to the description, children and tabs (one column again in a narrow window).
- iOS style: the work-package type beside the title is a capsule tinted in the type's colour with its icon, set a little apart from the title; clicking it gives an iOS pop-up button (filled, rounded, the type's icon, up/down chevrons) instead of OpenProject's white box, and its list opens as a rounded pull-down like the status menu, each type with its icon and a checkmark on the current one.
- iOS style: editing a status in the work-package list gives the same iOS pop-up button (filled, rounded, the status pill, up/down chevrons) instead of OpenProject's white box, and its list opens as the same pull-down as the status menu of the details view, each status with its colour dot; while its options load it shows the current status and a spinner, as the details view's status button does, instead of an empty box.
- iOS style: the Watchers tab is an iOS list — the watchers sit in a rounded white card under a WATCHING header, one row each with a round avatar, the name and a quiet round × that turns red on hover, split by inset hairlines; "Type to search" is a filled, rounded iOS search field with a magnifier (no box or chevron) whose results open as the same frosted pull-down as the assignee picker.
- iOS style: the Backlogs page joins the iOS look — each sprint and product backlog is a section on the grey background with its name, dates, a points capsule, a chevron to fold it and a "…" button whose menu is the same frosted pull-down as the status menu, above a rounded white card of stories (type, #id, title, status capsule, points) split by inset hairlines; closed stories fade instead of being struck through, and editing a story turns its fields into filled, rounded iOS fields in one row. Works in light and dark.
- iOS style: project wiki pages join the iOS look — a large title with pill buttons ("+ Wiki page" in the accent, "More" as a frosted pull-down), the page as a readable rounded card (bigger text, bold headings, rounded code wells, tables as inset-grouped cards with grey header labels, quotes as a grey bar) and no empty card on a page with nothing on it yet; the page tree in the sidebar is an iOS outline with rounded rows, grey round disclosure chevrons and the current page as an accent tint instead of a solid blue bar. The editor, history and diff pages get the same cards and pills. Works in light and dark.
- Planning (experimental): ask Claude about the story on the table — a short requirement summary in Vietnamese and English, suggested subtasks, the main test cases as QA notes, and a live chat — through a small local helper that uses your own Claude subscription, no API key. A floating Claude button on the backlog's work-package list and story pages opens the same live chat about whatever you're currently looking at; it can propose renaming a story, rewriting its description, adding subtasks or posting a comment, which happens only when you press Apply, and the changed spot on the page lights up afterwards. The assistant can now also propose changing a story's status, assignee, points, priority, label or sprint, relating it to another story, editing its subtasks, or creating a new story from a list — each shown as "old → new", applied only when you press Apply, with Undo; and it can look things up itself (another story, a search, comments, other sprints, hours, workload). The assistant popup is wider and can be resized from its corner, and it now also knows the sprint's burndown history, a story's parent, related stories and text attachments, so it can answer "is the sprint on track?". The AI features have their own mark — the OpenProject logo with Claude's spark — that moves differently while Claude thinks, writes, drafts a change or applies it.
- Planning: open any level in the lobby to see its stories (ID, title, assignee, status, points, labels), drag a story to reorder it or onto another level (or pick a level from its dropdown) to move it by hand, and copy the whole setup — grouping, order, splits, minutes, breaks, window — to paste into Planning on another machine.

### Changed
- Cards style: Burndown opens as a sheet in the same look, with the background colour you chose and each status in the colour it has in the list. It is there at once instead of after seconds of grey boxes, slides in smoothly and stays as you left it until you leave the page.
- The first time a sprint's Burndown is opened it shows how far it is ("24 of 60 stories") instead of only a spinner, and gets there sooner: the sprint you opened is fetched before the others. When it can't be fetched it says so, with a Try again button.
- Burndown opens faster in the other styles' drawer too: a list it has been opened from before is recognised without asking OpenProject.
- Resolving a User story now asks for its Fixed in version too, as for a Bug. "Resolve without" still skips it; the types are set in Settings.
- Work package type icons are now our own instead of look-alikes of Jira's: Task is a to-do list, User story a person, Epic stacked layers, Bug a beetle and Feature a sparkle — in the iOS and Jira skins (list, story page, type picker), Time log, Planning and the #id chips.
- iOS skin: editing a row's priority in the list now opens the same pop-up button and frosted menu as its status and type, with the priority's dot on the value and on each choice and a checkmark on the current one.
- iOS skin: the text editor's format bar on a work package is now frosted glass, so the description no longer shows through it when it sticks to the top while you scroll.
- iOS skin: the Log time dialog is now an iOS form sheet — rounded grouped sheet over a dimmed, blurred backdrop, the fields on one white card with filled inputs, and capsule Cancel / Save buttons.
- iOS skin: focus rings are never cut off any more. When a ring would be clipped (a list cell, a scrolling panel, a rounded card, the window edge) it is drawn on the inside edge of the focused control instead, and a wrapper that hid part of the control lets it show while it has focus.
- UI 2.0 now looks like Apple's OS 26/27: grey grouped background, white rounded cards, capsule buttons and status, a segmented control for tabs, and glass menus. Pages open straight in the chosen skin instead of flashing the Jira look first. The story page reads like iOS Settings (label left, value right, empty fields faded), the Backlogs page joins UI 2.0 with a card per sprint, and tabs, buttons and rows respond to the pointer (Settings → Animations turns it off).
- UI 2.0: the description (and other long-text fields) applies as soon as you click away, with no check button to press. It is never saved over someone else's change: if the text was changed by another person while you were editing, it stays in the editor with a note instead.
- UI 2.0: a change shows the moment you make it (picking a status, priority, assignee or other value, pressing Enter in a title or number) instead of after the server answers; if the save fails, the field comes back with a short shake so nothing is lost.
- UI 2.0 feels smoother: clicking a story answers at once (the row is chosen and the panel dims while it loads, then the new story fades in), a story you rest the pointer on is loaded in the background so it opens almost at once, pages crossfade instead of flashing, loading shows grey placeholder rows instead of a spinner, the side panel and tab content fade in, a just-saved field glows briefly, and long Backlogs and activity lists scroll lighter. The comment box is never posted by clicking away.
- Jira style: the work-package list gives its spare width to the Summary column instead of leaving it empty and truncating titles, right-aligns time columns, and shows a group's Points/hours totals on its header row instead of a separate Sum row further down.
- Jira style: an editable cell shows a dotted underline on hover so it's clear which fields can be clicked to edit, empty fields stay quiet until the row is hovered, Story Points get a visual chip, long Summary text gets a tooltip with the full text, and the "Story Points" column heading is shortened to "Points".

### Fixed
- Editing one of your own comments, in Planning and in the Cards style, saves again.
- Cards style: texts that mention someone with "@" can be saved again.
- Quick settings: × and Escape close the panel again.
- Backlog tabs that Chrome restores at startup no longer load without the chosen style now and then.
- Sprint names now follow OpenProject in months with three sprints: 18–31 December is 26.12.C (it showed as 27.01.A), so Burndown opens and tracks the right version, and Fixed in version suggests the right release for it and later sprints.
- Burndown: rebuilding a past day from the activity feed no longer cuts a status such as "Ready to test" down to "Ready".
- iOS style: scrolling, opening stories and editing fields are much smoother. The skin no longer re-checks the whole page after every change OpenProject makes; it retouches only the rows and fields that changed. The large panels, the header, the sidebar and the list's column titles drop their background blur (they sit on the plain grey, so it was invisible but costly), and the page background no longer repaints on every scroll. Hovering a list row reacts at once: the tint no longer fades in or restyles everything inside the row, and the background loading of a hovered story waits until the pointer rests on it (300 ms), runs one story at a time when the page is idle, and skips the story already open, so skimming the list no longer fires a stream of requests that held up the click. The biggest cost was in rules that were not even in use: every page carried the CSS of all three styles (UI 2.0, the Jira style and the iOS sheets for every page type), several thousand rules Chrome tried on all ~7,000 elements of the list each time the pointer moved (a quarter of a second per move). Now a page loads only the chosen style, and only the iOS sheets for its own page type; switching style still applies to open tabs at once. The header's project pull-down and the list's view-settings and Create menus are now recognised once by the skin script instead of by selectors that made Chrome re-walk every element's ancestors on each restyle.
- iOS style: the sign-in page is now an iOS sign-in sheet — a frosted rounded card with a large "Sign in" title, the username and password as one rounded group (label on the left, field on the right, a hairline between them, no light-blue autofill), and a full-width blue Sign in button — instead of OpenProject's grey box.
- iOS style: the project list (/projects) now follows the skin — a large "Projects" title, pill toolbar buttons, the table as one rounded grouped card with small grey column labels, 44px rows with inset hairlines and project names in body text, and "Per page" as a small segmented control.
- iOS style: the header's "Select a project" drop-down is now an iOS pull-down — a frosted rounded panel, a filled rounded search field, rounded rows with the current project in blue with a check, and "Projects list" as a small pill under a hairline; while it loads, an iOS activity spinner (grey ticking spokes) replaces OpenProject's bouncing bars.
- iOS style: the notification centre (/notifications) now follows the skin — a large title, Unread / All as a segmented control, pill toolbar buttons, the notifications as one rounded grouped card with a blue dot on unread rows (as in Mail), grey detail lines, the status as a soft tinted chip with a dot (green when done, blue in progress, grey otherwise) in place of OpenProject's solid badge, round row buttons, count capsules in the sidebar and on the rows, and the work package it opens styled like the split view of the list.
- iOS style: the attribute pickers in a work package (Assignee, Accountable, Version, Priority…) — the field being edited is a filled rounded search field with a round clear button and a chevron, and its list the frosted pull-down of the type picker: round avatars, the typed letters in bold instead of blue, a checkmark on the current value, quiet "no items" text.
- iOS style: the Relations tab in a work package — each group (Related to, Blocks…) as a rounded grouped card under its section header, rows with the #id, type, title and the status as the list's soft tinted chip, round quiet info / remove buttons (remove turns red), "Create new relation" as an accent add row and "Group by" as a small pill.
- iOS style: editable cells in the work-package list (title, priority, type, points…) no longer show OpenProject's border on hover; the value sits in a soft rounded fill instead, the status chip deepens a touch, and keyboard focus gets the focus ring.
- iOS style: editing a row's type in the work-package list now uses the same picker as the details view — a filled pop-up button with the type's icon and up/down chevrons, and a frosted list with each type's icon and a checkmark on the current one. Its label in the list shows that type icon before the name too.
- iOS style: the work-package list's ⋮ view menu (Configure view, Sort by, Save, Export…) is now an iOS context menu — a frosted rounded panel with the label on the left and its symbol on the right, hairlines between rows, wider gaps between its groups, and Delete in red — instead of OpenProject's plain list. The Create button's type menu gets the same panel, with each type in normal case beside a dot of its colour instead of coloured capitals.
- iOS style: pinned sprints in the header now show as a light grey capsule with dark text and a blue pin, matching the bar, instead of a dark capsule with grey text when the computer is set to dark mode.
- Backlogs: folding or unfolding a sprint under the iOS or UI 2.0 style no longer leaves a stray "TypeIDSummaryAssigneeLabelStatusPoints" line above its stories; the Jira style's column headers were redrawn on that click whichever style was on.
- iOS style: the sidebar on work-package pages showed two scrollbars side by side; only the list's own slim bar is left.
- UI 2.0 (glass): the soft background and the floating work-package table now show in light mode too, the detail tabs (Overview, Activity…) are no longer cut in half, and in dark mode the page buttons, the view title, the pinned-sprint chips and the comment box no longer show white boxes or bright borders.
- Jira style: editing an existing time entry's Hours in the My time card no longer double-counts it as new time on top of what was already logged for that day — the card now shows the real change, not the entry's whole value again.

## [1.6.2] - 2026-10-30

### Added
- A sprint or saved view in the project sidebar can be pinned for one-click access from anywhere on the backlog, via a pin icon on the entry and quick-jump tabs added to the header.
- Planning: your own comments on a story can be edited in place, @mentions included.
- Planning: a subtask's title and type can be edited in place on the Subtasks tab, next to its status and assignee.
- Planning: the Subtasks tab suggests the subtasks the team usually creates, learned from the project's last three sprints (or a per-project template the facilitator can edit), each with a readable title of its own.
- Planning: a story can be written straight into the sprint, or cloned from an existing one, in a large dialog laid out like the story: its title, type, story points, assignee, version and rendered description can be changed first, and subtasks (the suggested ones, the original's own or new ones) created with it. A new story also picks its priority and label, which is what puts it in a level, and it joins that level as soon as it is created — mid-session too.
- Resolving a Bug, or a story related to a Bug, asks for its Fixed in version with the sprint's release already added (2.47 for sprint 26.10.B, one up each sprint), and saves it with the status. The starting sprint, release and types are set in Settings.

- The current sprint's version is now tracked from its first day even if the chart is never opened, so everyone's Burndown names the same stories that moved out. Someone who starts late sees the chart at once, and the stories that left before, including ones handed to another project, are looked up a few a minute in the background and added when done, so the chart ends up the same as their teammates'.

### Changed
- Burndown keeps the current sprint and the one before it; older sprints are cleared.
- Planning: planning a story that is still New or Reopened asks for confirmation first.
- Planning: a new subtask is created when you click outside its title field, not only on Enter.
- Planning: how long a story gets no longer depends on its points or its priority — planning is what produces the estimates, and a story's priority has already had its say by choosing the level it sits in. Each level now carries a Min/story rate, set under Edit grouping, so a sprint-goal story is always worth more of the session than a side quest by the ratio you chose. A sprint that fits gets exactly those minutes and ends early; a crowded one shrinks every level together, and the lobby warns when a level is down to under 2 minutes a story.
- Opening the status menu or a field's dropdown (assignee, priority, version…) on a work package shows a spinner on it while its choices load, instead of looking frozen.
- Status changes save faster: the open-subtasks and auto-progress checks reuse the work package already on screen and no longer hold the save for extra requests.
- Jira style: after a status change in the work-package list, the row pulses while it saves, then moves itself into the matching status group with a flying animation, scrolls into view and highlights for a second. If the new status takes it out of the list's filters, a note says so.
- Jira style: status, assignee and accountable open the same searchable picker everywhere (work-package header, list rows, Details sidebar, Relations tab), not OpenProject's own menus.
- Jira style: status lozenges, ticket keys (#123), priority icons, avatars and "Unassigned" look the same in the list, Backlogs, Child work items, Relations and the sidebar; "in progress" is blue everywhere, the subtask bar and its popover included.
- Jira style: the Relations tab is laid out like Child work items, and the confirmation dialogs and settings drawer follow the Jira style look in light and dark.

### Fixed
- Planning: after creating a subtask or posting a comment, the field no longer keeps the old text, so the next subtask doesn't reuse the previous title.
- Jira style: a subtask's status picker on the story page offers the moves allowed from its current status and assignee, not the ones from before its last change.
- Planning: a subtask's or story's status list refreshes after its assignee changes, and no longer shows the moves from its previous status.
- Jira style: after changing a subtask's status, assignee or title on the story page, the story's own status button opens again instead of doing nothing.
- Burndown: removing a tracked version while the versions sheet is still loading no longer leaves the list of versions to add empty and stuck.
- Burndown: today's Scope tab keeps naming the stories that moved in, moved out or changed points; the live sync no longer wipes them a second after the chart opens, and a scope change during the day is named at the next sync.
- Jira style dark mode: avatar initials, error states and popup shadows are readable on the dark background.
- Jira style: the quote no longer overlaps the page count, the work-package page no longer scrolls sideways, the heading above the tabs names the open tab, and child rows you can't edit no longer look clickable.

## [1.6.1] - 2026-10-14

### Changed
- Burndown: the chart is taller with a grid line every few points, so a change of a few points shows as a clear turn of the line.

### Fixed
- Burndown drawer: the sidebar resize bar no longer shows over the chart (the drawer has no sidebar).

## [1.6.0] - 2026-10-14

### Added
- Planning: the facilitator can edit how stories are grouped into levels (labels, priority, type, status, assignee), add or remove levels, and choose how stories are sorted inside a level (priority then label order, story points, or ticket number).

### Changed
- Burndown: each day counts from 00:00 to 23:59 ICT and is locked when it ends; today is live. The cutoff time settings are gone, and stored days of tracked versions are rebuilt once on update.
- Burndown: each date on the chart is the start of that day, so the segment to the next date is that day's progress; today is a dashed live point. Clicking a segment names the day(s) it covers.
- Burndown: the chart covers the whole version, from its first day; a version's start and end dates are taken from OpenProject.
- Burndown: the current sprint's version is always tracked and shown, also when other versions are tracked.
- Burndown: a loading state (spinner and placeholder tiles) shows while the page or the drawer gathers its data.
- Burndown drawer: shows the same dates as the page; plans saved with the old Monday start move to the version's first day, which "Hide first day" then hides.
- Burndown: the Ideal line starts from what was left when the sprint's work started, instead of from today's total scope.
- Burndown: a sprint runs to its version's last working day (Thursday), as in OpenProject, instead of the next planning Friday.
- Burndown redesign: a pace strip (remaining, burned today, days left); Done statuses and weekend days in menus on one line; the legend's Done chip shows the Done line; a day strip under the chart; clicking a day opens its burned, scope and status-move detail full width below; Snapshot table, CFD and Flow open as rows under the chart.
- Burndown: the chart leaves out the version's first day (the planning day) by default; Days menu → Hide first day turns it back on (remembered). The menu also holds the weekend days.
- Burndown page bar: a sprint stepper (‹ sprint ›, Custom range… for any dates) and a Main view switch.
- Versions open as a side sheet: tracked versions (the current sprint marked always shown), search, project filter, closed versions and work package types; changes save at once.

### Fixed
- "Show burndown chart" on a backlog tab left open while the extension was updated reloads the page instead of failing.
- Burndown: the chart redraws when today's numbers change (hourly sync, or opening today's stories), so the burned count matches the stories listed; the open day stays open.
- Burndown day detail lists one story per row, so story titles show in full.
- Popup: Burndown opens again; Chrome blocked its page ("ERR_BLOCKED_BY_CLIENT") because the drawer had made it reachable only through a per-session address.
- Popup: Burndown, Time log and Planning reuse only a tab where the page is running; tabs left on Chrome's "blocked" page after the extension was reloaded are closed and the page opens in a new tab.
- The current sprint is found when its version name has a double space (e.g. "Credit Utility  26.12.C").
- Planning: the time bank in the top bar counts down live and turns red once the current level runs over its budget.
- #123 chips: a reference OpenProject shows twice in a row (link plus its title) shows as one chip, and text being edited in the rich text editor is no longer turned into chips.

## [1.5.4] - 2026-10-06

### Added
- With Jira style on, a floating "Child work items" button on work-package pages (full page and split view) jumps to the child work items, so they are one click away under a long description.

### Changed
- The quote of the day in the work-package list's bottom bar is larger, in the main text colour and kept to one line.

### Fixed
- Dark mode: the Time and costs report table (cells, headers, links, hover) and its group-by bars now follow the dark theme instead of staying light.

## [1.5.3] - 2026-10-06

### Changed
- The OpenProject host is no longer built in. A setup page opens on install (and after updating) to enter it and allow Chrome access to that one site; change it any time from Settings → Change host. Backlog content scripts are now registered at runtime for the chosen host.

## [1.5.2]

### Added
- With Jira style on, work-package pages (full page and split view) list the child work items under the description, with their progress, assignee and status.
- With Jira style on, the Relations tab no longer repeats the children (nor counts them in its label); the Child work items section (shown even before the first child) has Create child (a new-item row: type, subject, Enter to create) and Add existing (search the project, make it a child).
- A child work item's assignee and status can be changed straight from that list; Confirm open subtasks and Auto 100 % on resolve still apply.
- The Children table in a work package's Relations tab has an Assignee column for reassigning children, with or without Jira style (own Settings switch).
- Dark mode for the backlog (Catppuccin Mocha, with Jira style on), following the Theme choice in Settings.
- Smoother backlog: the side menu and the story detail glide in, menus, dialogs and drop-downs ease in, buttons give press feedback, rows and avatars react to hover, and the subtask bar animates when counts change (off when reduced motion is requested).
- The Activity tab can show All, Comments or History and hide the automatic progress updates children cause, with or without Jira style (own Settings switch).
- The popup's settings button opens Quick settings in a drawer on the right of the page: every feature switch and the theme, saved on click, with a link to all settings (Chrome's side panel where a page can't host it).
- The Files tab shows attachments as cards with image thumbnails, file-type tiles, size, date and uploader, with a toggle back to OpenProject's list (own Settings switch).
- With Jira style on, a "Welcome back" greeting sits beside the work-package list title.
- A random motivational quote shows in the work-package list's bottom bar, a new one each time you open the list (own Settings switch).
- An Animations switch in Settings turns the slide, fade and hover effects off; they also pause while you drag.
- Going back from a story to the work-package list within 15 seconds no longer reloads it (own Settings switch); saving clears it at once.

### Fixed
- Assignee avatars in the work-package list are round again instead of stretched.
- Subtask progress bars show correct counts for parents with more than 200 subtasks, and retry after a failed load instead of staying blank.
- The subtask bar of the open work package refreshes in the work-package list after an edit.
- The subtask popover no longer jumps to the top-left of the screen after scrolling.
- Time log opens for projects that hide their member list instead of showing "Session expired".
- Time log hover popover closes when the grid is refreshed.
- A time log group that fails to save no longer appears saved.
- The profile picture is kept when the backlog is briefly unreachable.
- "My time" in the popup always matches the selected sprint.

### Changed
- Page changes in the work-package views are handled once per frame instead of piling up repeated checks, and failed subtask lookups wait a few seconds before retrying.
- Time log loads large time-entry ranges in parallel and switches groups without reloading.
- Settings uses two columns on wide screens, with each switch next to its feature name.
