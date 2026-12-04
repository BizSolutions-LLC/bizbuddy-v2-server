# Client update — BB-162: Driver/Aide punch types are a company setting

**Server:** built 2026-12-04, uncommitted, awaiting Carlo's test.
**Schema:** YES. Carlo runs `scripts/add-driver-aide-toggle-bb162.sql` → `npx prisma generate` → restart. The script turns the switch on for PadPro only.
**Mobile:** yes, see `docs/mobile-update-BB-162.md`.

## 1. Company setting
`GET /api/company-settings` → `driverAideEnabled: false | true` (readable by every signed-in role, like the other settings).
`PATCH /api/company-settings { "driverAideEnabled": true }` (admins only; logged in Settings History as "Driver/Aide punch types").

- **Off (default, every company except PadPro):** every new punch is **Regular**. Training is still allowed.
- **On (PadPro):** Regular, Driver/Aide AM, Driver/Aide PM, Driver/Aide (full day) and Training, same as today.
- **Turning it off later:** only new punches change. Past Driver/Aide punches keep their type, and the cutoff page, reports and payroll show them as before.
- **Suggested place:** Configurations, as a switch "Driver/Aide punch types", described as: "Lets employees pick Driver/Aide AM or PM at clock-in. Off: every punch is Regular."

## 2. Hide the Driver/Aide choices when off
Read `driverAideEnabled` once from company settings and hide `DRIVER_AIDE_AM`, `DRIVER_AIDE_PM` and `DRIVER_AIDE` in:
- the web clock-in / clock-out punch-type picker;
- Request a punch (employee + on behalf);
- the admin "Change punch type" action on a punch;
- punch-type filters (optional: keep them if the company has old Driver/Aide punches you still want to filter).

## 3. What the server does if a Driver/Aide type is still sent while off
| Path | Result |
|---|---|
| `POST /api/timelogs/time-in`, `/time-out` | Saved as **REGULAR** (the punch never fails) |
| Punch request submit / approve | Saved as **REGULAR** |
| `PATCH /api/timelogs/:id/punch-type` (admin) | **400** `{ code: "DRIVER_AIDE_OFF", message: "Driver/Aide punch types are off for this company." }` |
| CSV punch-log import | That row fails with the same message |
| Backtrack import (PadPro legacy CSV) | "Backtrack import is not available for this company." |

The CSV import template lists the Driver/Aide types only when the setting is on.

## 4. Change for B&C
Before this, B&C was blocked from Driver/Aide types by a hard-coded check (punch requests and imports only). Now the setting covers it: B&C is off, so the same rules as any other "off" company apply. `isBNC` on company settings is unchanged.
