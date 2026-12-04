# Mobile update — BB-162: Driver/Aide punch types are a company setting

**Server:** built 2026-12-04, uncommitted, awaiting Carlo's test. No new endpoint.

## What changed
Driver/Aide punch types (`DRIVER_AIDE_AM`, `DRIVER_AIDE_PM`, `DRIVER_AIDE`) are now a company switch, **off by default**. Only PadPro has it on.

`GET /api/company-settings` → `driverAideEnabled: false | true` (the app can already call this endpoint as an employee).

## What the app should do
- **Off:** don't show the Driver/Aide choices at clock-in or clock-out. Treat every punch as **Regular**, and send `punchType: "REGULAR"` or leave it out. Training stays available.
- **On (PadPro):** no change from today.
- Read the setting when the clock-in screen opens (or at sign-in and on app resume), so a change by the admin is picked up without reinstalling.

## Safety net on the server
If an older app build still sends a Driver/Aide type while the switch is off, `POST /api/timelogs/time-in`, `/time-out` and punch requests save it as **REGULAR**. The punch never fails, so no error handling is needed.

## Questions for the mobile dev
1. Where does the app show the punch-type choice today (clock-in only, or clock-out too)?
2. Does the app cache company settings? If yes, how often does it refresh?
