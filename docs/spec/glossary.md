# Glossary

Use one name per thing, the same way in the UI copy, this spec and the code.

**Wrong names (look-up only)** lists words people use by mistake for a term: old names from the prototype, everyday words and words from other apps. They are not synonyms or alternatives, and none of them is ever correct. The column exists only to find the right term: when someone uses one of these words, in an issue, a finding, a review or a request, read it as the term, and answer, write and code with the term alone. Don't use a wrong name anywhere, not in the copy, the code, the spec, commit messages or replies, not even in brackets beside the term, except to point out that it's wrong. When a word turns up that isn't listed, add it to its term.

**A test enforces the column.** [`scripts/check-glossary.ts`](../../scripts/check-glossary.ts) (`pnpm glossary`) reads the wrong names from this table and fails on each one it finds in the copy, the code and the docs, inside identifiers too (`isArmed`). So a word added here is checked from then on. A word too common for a machine to tell from a wrong use, such as "event" (a DOM event) or "duration" (Temporal's), goes on the check's list of unchecked words with its reason, and is left to review. A wrong name that is the whole of a quote or a code span, as in `"block" (never "tile")`, points out that it's wrong and passes. The prototype isn't checked: its copy predates this glossary.

| Term | Meaning | Wrong names (look-up only) | Notes |
| --- | --- | --- | --- |
| **Week** | The one reusable plan, Monday to Sunday. It has no dates. | plan, schedule, timetable, calendar, grid | Code: `Plan` |
| **Activity** | Something you budget time for, like a class, your job or the gym. It has a name, a color, a shape and a budget. | category, project, item, task, event | Code: `Activity` |
| **Activities list** | Every activity with what it has left to place: a pane beside the week on wide screens, and the Activities page. | ledger, sidebar, legend, budget list | |
| **Emblem** | An activity's color in its shape, drawn small beside its name, on its blocks and in the pickers. It tells activities apart without relying on color alone. | swatch, icon, badge, dot, marker | Code: `.emblem` |
| **Budget** | How many hours an activity needs, counted per week ("4 h per week") or per day on a number of days ("1 h 30 min per day, 3 days"). | goal, target, quota, allowance, hours | Code: `mode`, `budgetMinutes` (type `BudgetMinutes`), `days` (type `DayCount`); counted per week, type `WeeklyBudget`; all activities' together, type `TotalBudget` |
| **Block** | One piece of an activity on the week: a day, a start time and a length. You add, move, resize and remove blocks. | tile, event, appointment, session, entry, chunk, card | Code: `Block` |
| **Slot** | A 15-minute cell on the week. An empty slot has no block. Blocks start and end on slots. | cell, time slot, quarter hour, gap | Everything snaps to 15 min |
| **Length** | How long a block is, in minutes. | duration, size, height | Code: `length`, type `Length` |
| **Overnight block** | A block that runs past midnight into the next day, for example a night shift from Tuesday 22:00 to Wednesday 02:00. It is one block, drawn in two parts. Sunday night runs into Monday morning. | night block, split block, wrapping block | |
| **Default length** | The length a new block gets: the per-day budget for per-day activities, otherwise 1 h 30 min, and never more than what is left. | default duration, standard length | |
| **Placed** | The total length of an activity's blocks. | scheduled, used, booked, planned | Code: type `Placed` |
| **Left to place** | Budget minus placed. At zero it reads "All placed". Below zero it is "Over budget". | remaining, hours left, still to plan, overbooked (for over budget) | |
| **Placing** | The mode you are in after picking an activity: every click or tap on an empty slot adds a block of it, until you press Done or nothing is left. | armed, arm, placement mode, paint mode, brush | |
| **Reorder** | Move an activity to another position in the Activities list, with its drag handle or the arrow keys on it. The order is the same everywhere the list shows. | sort, rearrange, rank, move up / move down | Code: `list.move` in `src/plan/activity/list.ts` |
| **Add block** | Click or tap an empty slot when you are not placing, then choose the activity. | quick add, new block, slot menu | Phone: a bottom sheet. Desktop: a menu |
| **First free slot** | The earliest gap that fits the default length, scanning Monday to Sunday. | next free slot, auto-place, auto-fill | |
| **Day hours** | The hours you are usually awake and planning, by default 07:00 to 22:00. The week opens scrolled to them, and "First free slot" only looks inside them. The week always shows all 24 hours. | hours shown, visible hours, waking hours, working hours | Code: `dayHours`, type `DayHours`, with `start` and `end` |
| **Example week** | Sample activities and blocks shown on first run, until you keep them or start empty. | sample week, demo, sample data, example plan | |
| **Export / Import** | Save the whole database as a `.db` file, or replace this browser's data with one. | backup / restore, download / upload, save file / load file | Settings › Your data |

Words not to use in the app: **tile** (say "block"), **ledger** (it's the "Activities" list), **arm / armed** (say "placing"), and **event, appointment, task, session** (they suggest dates or to-dos, and this is one reusable week). Code may keep internal names that aren't user-facing, but prefer the glossary terms for new code.

The technical terms for syncing between devices (**node**, **cluster**, **group**, **server**, **change**, **snapshot**) are in [Network](network.md).
