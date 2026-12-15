# Mobile hand-over: BB-168 Intelligent Leave Request

**For:** the BizBuddy mobile app (iOS + Android). **Label:** MUST CHANGE.
**Server:** v2.14.0, live after the next deploy. **Web:** already built and tested for the request form.
**This file is complete on its own.** It also changes one rule in section 6b (BB-160) of `docs/mobile-update-2026-12-04-handover.md`: see "Filing on the same day" below.

> Don't change session, token or biometric handling as part of this.

## Why
An employee who leaves sick in the middle of a shift had to type the leave times by hand, and the leave could cover hours they had already worked. Now the server works out the leave from the **shift minus the punches**. The employee only picks the dates.

| That day | The leave covers |
|---|---|
| Scheduled, no punch | the whole shift |
| Worked part of it | only the rest. Shift 6:45 AM – 2:45 PM, clocked out 10:00 AM → 10:00 AM – 2:45 PM, 4.75h |
| Worked the whole shift | nothing: the day can't be taken |
| Still clocked in | nothing yet: they must clock out first |
| No shift scheduled | as today, with optional From / To times |

## If the app isn't updated
Nothing crashes, but the old form can be refused with the new errors below, and it may show the wrong hours. Make sure the app shows the server's `message` for any 400 / 409.

---

## 1. Leave request form

### 1a. Ask the server what the leave covers
Call this after the employee picks dates, and again when they tick / untick a shift, change the times, or return to the screen after clocking out:

```
GET /api/leaves/affected-schedules
    ?startDate=2026-12-24&endDate=2026-12-25
    &includeWeekends=true
    &excludedShiftIds=id1,id2        (optional: shifts the employee unticked)
    &fromTime=09:00&toTime=12:00     (optional: only for days without a shift)
```

Response (shortened):
```json
{
  "data": [
    { "userShiftId": "…", "assignedDate": "2026-12-24T00:00:00.000Z", "shiftName": "Regular Shift",
      "startTimeLocal": "6:45 AM", "endTimeLocal": "2:45 PM", "zoneLabel": "Los Angeles",
      "scheduledHours": 8, "isFallback": false }
  ],
  "days": [
    { "date": "2026-12-24", "status": "partial", "scheduledHours": 8, "hours": 4.75,
      "shifts":  [{ "shiftName": "Regular Shift", "start": "6:45 AM", "end": "2:45 PM", "hours": 8, "zoneLabel": "Los Angeles" }],
      "leave":   [{ "shiftName": "Regular Shift", "start": "10:00 AM", "end": "2:45 PM", "hours": 4.75, "zoneLabel": "Los Angeles" }],
      "punches": [{ "in": "6:45 AM", "out": "10:00 AM", "open": false }] }
  ],
  "totalHours": 4.75,
  "refusedDays": [],
  "punchOverlaps": []
}
```
- `data`: the shifts, for the checkboxes. **Use `startTimeLocal` / `endTimeLocal`.** Don't format `startTime` / `endTime`: converting them to the phone's zone shows the wrong hour.
- `days`: what the leave covers. All times are ready-made text.

### 1b. Show one row per entry in `days`
| `status` | Show |
|---|---|
| `leave` | "Dec 24 · 6:45 AM – 2:45 PM · 8h" |
| `partial` | "Dec 24 · Leave 10:00 AM – 2:45 PM · 4.75h" and, smaller, "Worked 6:45 AM – 10:00 AM" |
| `worked` | red: "You worked your whole shift on Dec 24" |
| `clocked_in` | red: "Clock out first to file leave for the rest of Dec 24" |
| `default` (no shift) | as today, with the optional From / To times |
| `off` | grey: "No hours" |

`leave[]` can have several entries on a day with several shifts. List each one.

### 1c. Rules
1. **Total** = `totalHours`, next to the leave balance. Don't add up hours in the app.
2. **Disable Submit** while `refusedDays` isn't empty, or `totalHours` is 0.
3. **Hide the From / To pickers** unless at least one day has `status: "default"`.
4. **Several shifts in one day:** let the employee untick a shift (send its `userShiftId` in `excludedShiftIds`).

### 1d. Submit
`POST /api/leaves/submit`: same request as today. Send the unticked shifts as an **array**: `"excludedShiftIds": ["id1"]`. Don't send leave times for scheduled days.

| Answer | Meaning |
|---|---|
| 409 `LEAVE_DAY_CLOCKED_IN` | still clocked in on a day (`days[]` lists them) |
| 409 `LEAVE_DAY_WORKED` | the whole shift was worked on a day (`days[]`) |
| 400 `LEAVE_NO_HOURS` | nothing to take |
| 409 `LEAVE_OVERLAPS_PUNCH` | now only for days **without** a shift |
| 400 `LEAVE_NOTICE_REQUIRED` | too soon, see below |

Show `message` as sent and keep the form filled in.

## 2. Filing on the same day (changes BB-160)
When the company requires notice (`leaveNoticeEnabled`), **days the employee already punched are exempt**. Someone who goes home sick can file that same day.
- Don't block today in the date picker. Keep the hint ("Leave must be filed 14 days ahead, except for a day you already worked part of").
- The server decides: it refuses with `LEAVE_NOTICE_REQUIRED` when a day before the earliest date has no punch.

## 3. Leave details
`GET /api/leaves/:id/days` → `data[]`, one row per day (two when a day is part paid, part unpaid).
- **Pending request (new):** answers with `preview: true` and `totalHours`. `isPaid` is `null` until it's approved: show no Paid / Unpaid label.
- `windows[]`: `{ shiftName, start, end, hours, zoneLabel }`, the times covered.
- **Shortened (new):** `shortened: true` with `originalHours`. The employee worked part of an approved leave day, so the rest was returned to their balance. Show "10:00 AM – 2:45 PM · 4.75h · shortened from 8h".
- `reverted: true`: the whole day was returned (BB-125, unchanged).

## 4. Test before release
Use the test company Little Sprouts, not a live one.
1. Future day with a shift, no punch → whole shift, the right total.
2. Clock in, clock out early, file for today → only the rest of the shift.
3. Still clocked in → red row, Submit off. Clock out and go back → it updates.
4. Whole shift worked → red row, Submit off.
5. Two shifts in a day, untick one → the total drops; submit → the details show only the other.
6. Day without a shift → From / To still works.
7. Notice rule on: today with a punch is accepted; tomorrow is refused with the server's message.
8. Phone set to another time zone → the same times as the web.

## Please answer
1. Does the form already call `affected-schedules`, and can the employee untick a shift?
2. Does it format shift times in the phone's zone today?
3. Does it show the server's `message` on 400 / 409?
4. Does the app show `/api/leaves/:id/days`?
5. Which app version will include this?
