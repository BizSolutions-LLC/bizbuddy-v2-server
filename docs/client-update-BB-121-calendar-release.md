# Client update: BB-121, release the Calendar cutoff page

**Decision (2026-12-15):** testing is complete and the Calendar goes to production. Please remove "Coming soon" and turn the page on.

**Tested by Carlo** on the local build with B&C, BizSolutions LLC and PadPro data. The problems found are items 1–11 in `docs/client-update-BB-121.md`, and their fixes are in client v2.21.0.

**Server:** next release (v2.14.1). **Deploy the server first.** Until then it answers "list" and refuses "calendar" (400 `CUTOFF_CALENDAR_NOT_AVAILABLE`).
**Schema, SQL, mobile:** none.

## 1. What changes on the server
| | Before | From v2.14.1 |
|---|---|---|
| `GET /api/company-settings` → `cutoffPageView` | always `"list"` | the company's own choice, `"list"` by default |
| `PATCH /api/company-settings { "cutoffPageView": "calendar" }` | 400 | saved, and logged in Settings History |

## 2. What to change on the client
1. **`lib/cutoffCalendarPreview.js`:** set `CALENDAR_PREVIEW_ONLY = false`. This one switch:
   - lets `useCutoffPageView.js` follow the company setting in production;
   - turns on the action buttons in `CutoffPeriodsCalendar.jsx` and `CutoffReviewCalendar.jsx`, and hides their preview banners.
2. **`CompanyConfigurations.jsx`, `CUTOFF_PAGE_VIEWS` (~line 1801):** with the switch off, the label reads "Calendar (dev only)". Replace both versions with one:
   `{ id: "calendar", label: "Calendar", desc: "Days grouped in a calendar, with a side panel to review and approve." }`
   The "Coming soon" badge then never shows and can be removed.
3. **`CompanyConfigurations.jsx`, Quick Guide (~line 115):** "Calendar — coming soon (local development only for now)" → "Calendar — days in a calendar, with a side panel to review and approve".
4. **Comments** that say "dev only" or "parked": update or remove.
5. **Keep** `?view=list`: it's a quick way back to the List for one browser tab.

Afterwards, a search for `coming soon`, `dev only` and `CALENDAR_PREVIEW_ONLY` should find nothing that still blocks the Calendar.

## 3. Rollout
- Nothing changes for a company until it picks Calendar in **Configurations → Cutoff Page**. A company that already saved "calendar" earlier switches as soon as both releases are live.
- The choice applies to the **whole company**.
- Start with **BizSolutions LLC**, then PadPro and B&C.
- To go back, pick **List**. Approvals aren't affected: both pages use the same data.

## 4. Check in production (BizSolutions LLC, an open cutoff)
Actions here change real payroll data. Reset anything approved only as a test.
1. Configurations → Cutoff Page: no "Coming soon". Pick Calendar, reload: it stays.
2. The cutoff list and review open as Calendar, with no preview banner, and the buttons work.
3. Approve one day, then compare its hours with the List (`?view=list`): **they must match**.
4. Reset it: back to pending on both pages.
5. A day over 8h: Approve OT, then Reset OT.
6. Edit needs a reason. A day with two shifts asks which shift.
7. A locked or processed cutoff is read only.
8. Sign in as a supervisor: only the people they're allowed to see.
9. Pick List again: the old pages return.

**If an amount differs between the two pages, trust the saved hours** (after approval) and report it. The Calendar works out the amounts shown *before* approval in the browser (`docs/BB-121-client-computation-audit.md` in the client repo); the server decides what is paid.
