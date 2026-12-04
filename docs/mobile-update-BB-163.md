# Mobile update — BB-163: GPS every minute

**Server:** built 2026-12-04, uncommitted, awaiting Carlo's test. No new endpoint.

## What changed
Team decision: when the company has GPS breadcrumbs on (`breadcrumbsEnabled`), the app collects the location **every minute** while the employee is clocked in. There is no longer an interval choice.

- `GET /api/company-settings` now always returns `breadcrumbIntervalMinutes: 1`. If the app already reads this field, it switches to every minute with no app change. **Please confirm.**
- Upload is unchanged: `POST /api/timelogs/location-breadcrumbs`, `{ samples }` with 1–50 samples, until `collectUntil`. At 1 per minute, sending a batch every 5–10 minutes (5–10 samples) is fine.

## Why it matters
On the Routes map, a gap is now any 3 minutes without a point. A real test on 2026-12-03 (BizSolutions LLC, about 87 min of driving) saved only 7 points, with gaps of 35, 17 and 27 minutes. The route was real, but the app stopped sending while it was in the background.

## What the data shows (PadPro, Dec 1–3, 113 punches)
- When the app sends, it sends every minute (median gap 1.1 min). 98.7% of points are `background`, so background sending works.
- Then it often goes silent for 40–300 minutes and resumes on its own. It's most visible for staff who stay at the center all day (2–7% coverage), and least for drivers (60–90%).
- The server now treats a silent stretch whose two sides are under 150 m apart as "stayed in one place", so this is fine **if it's intended**. We need to know what the app does.

## Phones to look at
These names are for the mobile dev's follow-up only.
- **App punches with ZERO points:** at PadPro, Eduardo Aviso (Dec 1–3), Ma. Cristina Dino (Dec 2–3) and Violeta Ardevela (Dec 1–3); at BizSolutions LLC, Junalyn Labarejos (Dec 1–3) and Salome Canonigo (Dec 2–3). Likely location permission denied, "While using" only, or an old app version.
- **Two points all day** (one at clock-in, then nothing): Gerard Joseph Backeng (Dec 2–3) and Arnold Capati (Dec 3). Likely battery saver or "While using".
- **Points up to about 5 h after clock-out:** Jonel Olleres (Dec 1, 195 points), Mario Amgao (Dec 1, 209 points), Lennie Capulong (Dec 1–2). Their clock-outs read 2:45 PM, which looks like an auto clock-out set to the shift end while the phone kept sending. See question 7.

## Please check
1. **Background:** does the app keep collecting while backgrounded or locked, from time-in until `collectUntil` (Android foreground service; iOS "Always" permission + background location updates)?
2. **1-minute timer on iOS:** iOS may slow down timers in the background. Do we use significant-change or distance filters? A distance filter of about 50 m, combined with the 1-minute timer, keeps the battery reasonable.
3. **Send `source`** (`foreground` | `background` | `locate`) **and `batteryLevel`** on every sample. The server uses them to explain each gap to the admin (app closed / background paused / low battery).
4. **Queue offline:** keep points taken with no signal and upload them later with their real `recordedAt` (the server accepts late uploads).
5. **Battery:** please give us a rough figure for an 8-hour shift at 1 per minute, so we can tell the client what to expect.
6. **Pausing when still:** does the app use a distance filter (what value?), iOS `pausesLocationUpdatesAutomatically`, or an Android stationary mode? Pausing while still is fine and saves battery. Please confirm it's intended, and that the app resumes as soon as the phone moves.
7. **Stop at clock-out:** the app must stop collecting at clock-out. That includes a clock-out it didn't make itself (auto clock-out, or an admin clocking the employee out). The auto clock-out job already emits the socket event `timeLogUpdated` with `type: "autoClockOut"` to the employee. Stop on that event, or when `GET /api/timelogs/user` shows the punch closed, or once `collectUntil` has passed, whichever comes first. Location after the shift is off-the-clock data we shouldn't collect.
8. **Permission check at clock-in:** if location permission is missing or "While using" only, could the app show a one-time prompt to set "Always" (iOS) / "Allow all the time" (Android)? The six phones above suggest this is common.
