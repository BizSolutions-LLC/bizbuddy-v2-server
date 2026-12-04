# Client update — BB-163: every-minute GPS + clearer "No location" on Routes

**Server:** built 2026-12-04, uncommitted, awaiting Carlo's test. **No schema change.**
**Mobile:** yes, see `docs/mobile-update-BB-163.md`.

## 1. The interval is no longer a setting
Team decision: when GPS breadcrumbs are on, the phone collects **every minute**, for every company.

- `GET /api/company-settings` always returns `breadcrumbIntervalMinutes: 1`.
- `PATCH /api/company-settings` **ignores** `breadcrumbIntervalMinutes` (no error, nothing saved, no history row).
- **Remove the interval input** from Configurations. Keep the `breadcrumbsEnabled` switch. Suggested description: "Records the location of clocked-in employees every minute, from clock-in to clock-out."
- `/api/employee-map/routes` `summary.intervalMinutes` and `/live` `tracking.intervalMinutes` are `1`. Live `staleAfterMinutes` is now `3` (was 15 at 5 min).
- A gap now starts after **3 minutes** without a point (3 × the interval).

## 2. Routes: richer gaps (`tracks[]`, additive)
New fields on each track:
```json
{
  "expectedPoints": 88,
  "coverage": 0.08,
  "gapMinutes": 79,
  "stationaryMinutes": 0,
  "gaps": [
    {
      "from": "2026-12-03T08:05:00.000Z",
      "to": "2026-12-03T08:39:00.000Z",
      "minutes": 35,
      "movedMeters": 5120,
      "cause": "app_closed",
      "edge": null,
      "open": false
    }
  ]
}
```
- **`expectedPoints`**: one point per minute from clock-in to clock-out (or now, if still clocked in), clipped to the selected day or range, **minus stationary gaps**.
- **`coverage`**: points ÷ expected, from 0 to 1.
- **`gapMinutes`**: total of the gaps that are missing data (every cause except `stationary`).
- **`stationaryMinutes`**: total of the `stationary` gaps (stayed in one place).
- **`movedMeters`**: the straight-line distance between the points on either side of the gap; the real path is unknown. `null` when one side has no location.
- **`cause`**, the likely reason, read from the points around the gap:

| cause | Suggested text |
|---|---|
| `stationary` | "Stayed in one place" (not a problem; neutral style, not a warning) |
| `app_closed` | "App wasn't sending in the background" |
| `background_paused` | "Phone paused background location" |
| `low_battery` | "Low battery" |
| `unknown` | (no reason shown) |

- **`edge`**:
  - `"start"`: clock-in → first point.
  - `"end"`: last point → clock-out.
  - `null`: between two points.
  - Before this change, edge gaps were not listed at all.
- **`open: true`**: an end gap on a punch still clocked in ("No updates since 1:32 AM").
- **`points[].source`**: `foreground` | `background` | `locate` | `null`. Optional, e.g. for a tooltip.

### Why `stationary` (found 2026-12-04 in PadPro's Dec 1–3 data)
While moving, phones send every minute. Standing still, they often go silent for 40–300 minutes and then resume on their own (the phone pauses location when it doesn't move). A gap whose two sides are **under 150 m apart** is therefore "stayed in one place", not lost data. It isn't counted in `gapMinutes` or in coverage. Its `movedMeters` is still sent.

## 3. Suggested card and map
```
Carlo Corcuera
12:05 AM – 1:32 AM
9.9 mi · 7 of 88 points (8%) · 79 min without updates
No updates 12:05–12:39 AM · 35 min · moved 3.2 mi · App wasn't sending in the background
```
```
Josefina Chavez
6:56 AM – 2:45 PM
1.2 mi · 23 points · stayed in one place 4 h 8 min
Stayed in one place 9:12 AM–1:20 PM · 4 h 8 min
```
- List **stationary** gaps in a neutral style (or collapse them), and **missing-data** gaps as warnings.
- The gap count on the card ("3 gaps") should count only the missing-data gaps.
- On the map, a stationary gap needs no dashed line, because both points are at the same place.
- Use "No updates from the phone" instead of "No location".
- Show `movedMeters` in the mi/km unit already selected. Hide it below about 50 m (that's GPS noise, not movement).
- Show coverage % on every card. Optionally use colour: under 50% amber, under 20% red.
- On the map, draw the leg across a gap as a **dashed** line ("straight line, real route unknown"), not solid. Use `gaps[].from` / `to` to find the two points.
- Still true: `distanceMeters` already includes those straight legs between accurate points, so mileage across a gap is a straight-line estimate.

## 4. Not changed
- One card per punch with at least one point. A punch with no points still has no card.
- Low accuracy, jumps, pins, the 90-day retention and the 50,000-point cap.

## Next (not built)
A mileage report from the Employee Page (miles per day). A small per-punch mileage summary would be kept longer than the 90-day raw points.

---

## 5. Mileage report (Excel), part 2, built 2026-12-04
A button on the **Employee Page** (e.g. "Mileage report") that downloads an Excel file.

```http
GET /api/reports/mileage?from=YYYY-MM-DD&to=YYYY-MM-DD&departmentId=&employeeIds=a,b
```
- **Access:** admins and superadmins see the whole company; supervisors see their department + direct reports (same as the Employee Report); employees get 403. Hide the button for employees.
- **Range:** at most **31 days**; default the last 7 days (to = today). GPS points are kept 90 days, so older days have no data (the file says so).
- **Filters (optional):** `departmentId`; `employeeIds` (comma list), e.g. pre-filled with the employee whose page is open.
- **Response:** `.xlsx` with `Content-Disposition: attachment; filename="BizBuddy_Mileage_<Company>_<from>_to_<to>.xlsx"`. Download it as a blob, like the Patient Hours report.
- **Errors (JSON `{ message, code }`):**
  - 400 `INVALID_QUERY`: bad dates, from after to, or more than 31 days.
  - 403 `FORBIDDEN`: not a supervisor or admin.

**What's in the file:**
- **Summary:**
  - Figures: total miles (+ km), employees, days with GPS, days without GPS data, coverage, hours without updates, hours in one place.
  - One line per employee: miles, km, days with / without GPS, average mi/day, coverage, hours without updates, hours in one place, flags (fake GPS, impossible travel).
- **Daily:** one row per employee per day: punches, first clock-in, last clock-out, GPS / "No GPS data", miles, km, points, coverage, hours without updates, longest gap, hours in one place, flags (incl. "Still clocked in").
- The miles are the same numbers the Routes map shows for that day.

Suggested dialog: date range (default last 7 days, max 31) + department + employee(s), and a note "Based on GPS points (kept 90 days)."
