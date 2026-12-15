# Changelog — v2.14.1

**Branch:** `release/v2.14.1` (pushed 2026-12-15), from `origin/master` (after PR #148).

**Tickets:**
- BB-121 Calendar cutoff page released. **Tested locally by the user**; the production check comes after the client release.

**Schema change:** NO. **SQL / data scripts:** none. **Env:** none. `CUTOFF_CALENDAR_PREVIEW` is no longer read and can be removed from local `.env` files.

**Order:** merge → deploy the server → the client release → pick Calendar per company.

**Live impact:** none until the client release. After it, companies stay on List until someone picks Calendar; a company that already saved "calendar" switches right away.

**Client impact:** `docs/client-update-BB-121-calendar-release.md`. **Mobile impact:** none.

---

# BB-121 — Calendar cutoff page released

## What
The server always answered "List" and refused "Calendar" (held back since v2.12.0). Each company's own choice is now saved and returned.

## Changes
- `companySettingsController.js`: returns the stored `cutoffPageView` (List by default), accepts "calendar"; the local preview switch and 400 `CUTOFF_CALENDAR_NOT_AVAILABLE` are removed.
- Docs: the client hand-off, and a note at the top of `client-update-BB-121.md`.

## Endpoints
`GET` / `PATCH /api/company-settings` → `cutoffPageView`: `"list"` | `"calendar"`. Who can change it is the same: admin, superadmin, supervisor.

## Open
- The Calendar works out the amounts shown before approval in the browser. The server decides what is paid. Compare one approved day with the List page in production.
