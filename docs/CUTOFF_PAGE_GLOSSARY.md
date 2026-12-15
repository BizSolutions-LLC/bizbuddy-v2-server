# Cutoff Page Glossary

Plain-language meaning of every word on the cutoff approval page (List and Calendar), for the
server team, the client side and the designer.

- **Meaning**: what the business means. This is the rule.
- **Server today**: what the code does now.
- **⚠**: the two don't match yet. See "Still open" at the end.

Agreed with Carlo on 2026-11-27 (BB-121). It sits beside `TIMEKEEPING_GLOSSARY.md`, which holds the
formula-level terms; where the two differ, this file is newer.

---

## 1. The three live companies

| Company | Type | OT rule | Lunch |
|---|---|---|---|
| **PadPro** | DayCare (Driver/Aide + Regular) | **Cutoff**: over **80h per cutoff** (company setting; confirmed 2026-12-11) (**Training not counted**, it's paid under TR: BB-171) | No lunch break. A punched lunch is taken off, never paid (minimum lunch = 0). |
| **B&C** | B&C | **Daily**: over **8h per day**, whatever the schedule says | Per shift template: auto-lunch "Deducted" = unpaid, not deducted = paid (record only). |
| **BizSolutions LLC** | DayCare (Regular) | **Daily**: over **8h per day**, verified OT only | Departments set to Unpaid, minimum lunch 60 min. |

---

## 2. Time

| Term | Meaning |
|---|---|
| **Company time zone** | The zone everything on the page is **shown** in: dates, the calendar day, clock times, scheduled times, late/early, hours. Never the viewer's or the employee's zone. |
| **Shift time zone** | The zone a shift was **entered** in (BizSolutions: Manila). The shift is read in its own zone, then shown in the company zone, with the shift-zone times in small grey text below when they differ. Example: Manila 8:00 AM – 5:00 PM shows as **4:00 PM – 1:00 AM**, with "8:00 AM – 5:00 PM Manila" underneath. |
| **Day of a punch** | The company-zone date of the clock-in. An LA Wed 4 PM punch on a Manila Thu shift sits on **Wednesday**. |

---

## 3. A punch

| Term | Meaning |
|---|---|
| **Punch** | One clock-in plus clock-out by one employee. |
| **Raw clock-in / clock-out** | What the employee actually clocked. Kept forever: after approval it's in `originalTimeIn` / `originalTimeOut`. |
| **Clocked** | Raw clock-out minus raw clock-in. Real time on the clock, before any rule. |
| **Paid** | The hours payroll pays for the punch (`actualHours`). After approval, this is the number the page leads with; the raw punch is a small grey line underneath. |
| **Late** | Clock-in after the shift start. Within the **grace period** it's forgiven: hours count from the shift start. |
| **Undertime** | Clock-out before the shift end. |
| **Over 8h** | Daily companies only: the day's hours are past 8h, so an OT decision is needed. |
| **Segment** | PadPro Driver/Aide only: one punch split into **AM / Regular / PM**, each approved on its own. |
| **Training** | A training punch. Paid at its net hours (no 8h cap), and counts toward OT. **PadPro: never OT, TR only** (BB-171). |

---

## 4. Statuses

**A punch (or segment): one status per punch.**

| Status | Meaning |
|---|---|
| **Pending** | Not decided yet. Not paid. |
| **Approved** | Admin/HR approved it for that day. Paid at its approved hours. Shown with **how** it was approved: Scheduled (and which shift), Raw, or Edit (`approvalMode`). |
| **Excluded** (also shown as **Rejected**) | Not recorded, not billed, not paid. **Rejected and Excluded are the same thing**: the server stores both as `excluded`, keeping the reason and note. |

**A cutoff: one status per pay period.**

| Status | Meaning |
|---|---|
| **Open** | Punches can be approved, excluded and reset. |
| **Locked** | Frozen for review. No punch or OT decision can change. |
| **Processed** | Payroll export created. Frozen. |
| **Reopen** | Processed → Open again, with a reason. Asks you to confirm "already paid" once the pay date has passed. Shown as "Reopened ×N". |

---

## 5. Actions on a punch

| Action | Meaning | Server today |
|---|---|---|
| **Sync Records** | Brings the cutoff up to date with the latest punches and settings. | Runs as a job with 3 steps (new employees → new pending rows → recalculate the cutoff's punches + OT). Shows progress and "Last synced … by …". **Doesn't approve or change times.** While it runs, every action on that cutoff is paused (409 `SYNC_IN_PROGRESS`). Admins/superadmins only; not on locked/processed cutoffs. Details: `client-update-BB-121-sync.md`. |
| **Scheduled** (Approve Schedule) | We trust the employee worked their schedule, so **pay the shift as scheduled, period**: shift start → shift end, minus unpaid lunch. The punch times don't matter. Example: 4:00 PM – 1:00 AM = 9h − 1h lunch = **8h**. | DayCare: same. On a multi-shift day the **picked shift** is required (`SHIFT_REQUIRED`). **With OT** = the full shift plus the real time after the shift end. Driver/Aide: full segment windows. ⚠ B&C still uses its old Scheduled rule (cut, don't fill); see "Still open". |
| **Raw** (Approve Raw) | Pay what was really clocked, **with the company's grace settings**: late **within** the grace period counts from the shift start, late **beyond** grace counts from the real clock-in; early clock-out **within** Early Clock-Out Grace counts to the shift end, **beyond** it counts to the real clock-out. Early clock-in and staying late count as real time. | Same. Unpaid lunch comes off. The punch's own times stay as clocked. Example Nov 25: 3:52 PM → 11:57 PM (63 min early, beyond 20) = 8.08h − 1h = **7.08h**. |
| **Edit** | Force new clock-in/out times, approve them, and say **why**. | Same. **The reason is required** (5–500 characters, `EDIT_REASON_REQUIRED`). No snapping. Unpaid lunch comes off. Can pay more than was clocked. |
| **Exclude / Reject** | Don't record, bill or pay this punch. | Same: 0h, reason and note kept. |
| **Reset** (Undo) | Back to **pending**, on the **raw clock-in and clock-out**, whatever was approved before. | Same: the original times are restored and that day's OT is recomputed. |
| **Bulk approve** | Approve several punches at once, same mode for all. | Same result per punch as one by one. Edit isn't available in bulk. |
| **Honor Punch / Keep Leave** | A punch on an approved leave day: **Honor Punch** pays the punch and gives that day's leave back. **Keep Leave** excludes the punch and keeps the leave. | Same. Only the punched leave day is reverted. |

**Lunch (all approve actions on regular punches)** follows the settings:
- **Paid** department: nothing comes off.
- **Unpaid** department:
  - auto-lunch marked "Deducted": its minutes come off;
  - auto-lunch not deducted: nothing comes off;
  - punched lunch: the punched time comes off, or the company minimum if that's longer;
  - no lunch: the company minimum comes off.

---

## 6. Overtime

| Term | Meaning |
|---|---|
| **OT rule (basis)** | How OT is measured, per company: **Daily** = hours past the threshold in one day (B&C, BizSolutions: 8h). **Cutoff** = hours past the threshold in the whole period (PadPro: 80h). **Weekly** = not built yet: it can be selected but calculates nothing (to be blocked). |
| **OT block** | The OT waiting for a decision: **one per employee per day** (Daily) or **one per employee per cutoff** (Cutoff). Created by the server **after** the punches are approved, from approved hours only. |
| **Approve OT / Exclude OT** | The decision on an OT block. Only approved OT is paid, on top of the regular hours. **Reset OT** sends a decided block back to pending (open periods only); resetting the day's punch also reopens it. |
| **With OT** | Means something different for each company. **DayCare** (PadPro, BizSolutions): Scheduled "With OT" keeps the **real clock-out past the shift end** instead of cutting it, so the extra time reaches the OT block. **B&C:** Scheduled always cuts at the shift end; their OT is decided on the day's OT block. |
| **OT to decide** | Sum of the pending OT blocks. |

---

## 7. Other

| Term | Meaning |
|---|---|
| **Fixed Hours** | Chosen departments are paid a **flat amount per cutoff** (e.g. 80h, paid leave included), not their punches. Scheduled-day punches are excluded automatically. Only **off-day** punches can be approved, as OT. The page shows the clean scheduled hours first and the punched hours in grey as "not paid". |
| **Multi-shift day** | More than one shift on the same day. **Scheduled** opens a picker to choose **which shift** is being approved. The pick is **required**, and that shift is paid. The page then shows it next to the status, e.g. "Scheduled · Whole Day 2" (`approvalMode` + `approvedShift`). Bulk Scheduled skips multi-shift days (`needsShiftPick`), so they're approved one by one. Raw and Edit don't need a pick. **No shift that day:** Scheduled is greyed out ("No shift found for this day. Add the shift first, then approve."), the server refuses it (`NO_SHIFT_FOR_DAY`), and Raw / Edit / Exclude stay available. The picker list is `availableShifts` on each row. |
| **Grace period** | Minutes late that are forgiven (company setting, e.g. 15). |
| **Early Clock-Out Grace** | PadPro Driver/Aide: a clock-out within N minutes (e.g. 20) before the PM shift end counts as the PM end. |
| **Early Clock-Out Grace** (Raw) | Minutes before the shift end that still count as a **complete** day under Raw (company setting, default 20). |
| **Early Clock-In Grace** | Raises a "too early" flag only. Scheduled pays from the shift start anyway; Raw counts the early time. |
| **Face scan (face photo)** | A selfie taken by the mobile app at the punch, as **proof that the employee made the punch** (BB-141). It is **not** part of the questionnaire, and it doesn't change hours or pay. See section 8. |

---

## 8. Face scan: set per company

Face scan is controlled by each company's settings. If they're off, no photo exists and the page shows nothing.

**When it applies.** All of these must be on in Configurations:

| Setting | Where | Effect |
|---|---|---|
| **Clock-Out Documentation** | Trial Features / Employee Documentation | Must be on. |
| **Mode = Forms** (questionnaires) | same | Must be Forms. Free-form mode never asks for a face scan. |
| **Face capture** (`taskReportFaceCapture`) | sub-switch under documentation | Photo **required at every clock-out**. |
| **Face capture at clock-in** (`taskReportFaceCaptureClockIn`) | sub-switch | Photo **also required at clock-in**. |

Turning documentation off turns both face switches off.

**What employees get while it applies**
- The punch needs the photo. The app takes it, and a punch without it is refused.
- **Clocking in or out from the browser is refused** (`WEB_PUNCH_DISABLED`): face scan is mobile only.

**On the cutoff page**

| Situation | What the page shows |
|---|---|
| Company doesn't use face scan, or a punch made before it was on | Nothing: no photo box. |
| Punch with photos, **pending** | Clock-in and/or clock-out photo, opened through a link valid for 5 minutes. |
| Punch where **every part is approved** | Photos **hidden**. They were proof for the decision, and the decision is made. |
| Punch **reset** to pending | Photos shown again. |
| Photo older than **90 days** | Gone: storage deletes it automatically. |

**Who can see it:** admins and supervisors of the company (supervisors currently see the whole company, not only their team; open question from BB-141), B. Buddy included. Employees never see it on this page.

**What it means for a decision.** The photo answers "was this really the employee at the punch?". If it doesn't match, the usual actions apply: **Exclude** the punch, or **Edit** with a reason. There is no separate "photo rejected" status.

---

## Decisions (Carlo, 2026-11-27)

1. **Scheduled = the full shift, period** (minus unpaid lunch). Nov 25 = **8h**. Built for DayCare.
2. **Multi-shift: the picker is required** for Scheduled, and the picked shift is shown on the page. Built (new columns `approvalMode`, `approvedShiftId`).
3. **Edit needs a reason.** Built (DayCare and B&C).
4. **Weekly OT:** stays available. No company uses it yet.
5. **Grace rules belong to Raw:** late within grace = full start, beyond = real; early clock-out within Early Clock-Out Grace = full end, beyond = real. Built.

**Still open**
- **B&C Scheduled:** B&C's own approval still cuts and doesn't fill (late beyond grace and early clock-out keep the real time). Switching it to "full shift, period" changes B&C pay. Confirm with B&C first.
- **Honor Punch** (punch on a leave day) still uses the old cut-don't-fill rule on DayCare regular punches.
