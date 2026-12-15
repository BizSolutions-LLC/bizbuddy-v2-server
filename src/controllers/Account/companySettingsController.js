// src/controllers/Account/companySettingsController.js
const { prisma }           = require("@config/connection");
const { BNC_COMPANY_IDS }  = require("@config/companyTypes");
const { BREADCRUMB_INTERVAL_MINUTES } = require("@services/Locations/breadcrumbService"); // BB-163

// BB-121 local Calendar preview (user, 2026-12-11): CUTOFF_CALENDAR_PREVIEW=on in a LOCAL
// .env makes every company read as "calendar" so the Calendar page can be tested, and
// nothing about the page type is saved (local uses the production database). Missing or
// anything else, as on Render: List only, "calendar" refused, exactly as released.
const CALENDAR_PREVIEW = process.env.CUTOFF_CALENDAR_PREVIEW === "on";
const CUTOFF_PAGE_VIEW_OUT = CALENDAR_PREVIEW ? "calendar" : "list";
const {
  COMPANY_CREDIT_SELECT,
  loadCreditCompany,
  normalizeCreditSettings,
} = require("@services/Leave/leaveCreditService");
const {
  AREAS: SETTINGS_AREAS,
  recordDiff,
  listHistory,
} = require("@services/Company/companySettingsEventService");

// BB-151: the fields PATCH /api/company-settings writes and returns; also the
// "before" snapshot for the settings history.
const SETTINGS_SELECT = {
  id: true,
  defaultShiftHours: true,
  minimumLunchMinutes: true,
  gracePeriodMinutes: true,
  otBasis: true,
  dailyOtThresholdHours: true,
  weeklyOtThresholdHours: true,
  cutoffOtThresholdHours: true,
  country: true,
  currency: true,
  language: true,
  timeZone: true,
  driverAideThresholdMinutes:    true,
  shiftAssignmentWindowMinutes:  true,
  earlyClockInGraceMinutes:      true,
  earlyClockOutGraceMinutes:     true,
  autoClockOutWarningHours:      true,
  autoClockOutGraceHours:        true,
  autoClockOutNotifyEmails:      true,
  multiApprovalEnabled:          true,
  secondaryApproverId:           true,
  leaveConflictAutoRevert:       true,
  autoBreakBasis:                true,
  autoLunchEnabled:              true,
  autoCoffeeEnabled:             true,
  ettEnabled:                    true,
  suiEnabled:                    true,
  cutoffPageView:                true,
  taskReportEnabled:             true, // BB-129
  taskReportMode:                true, // BB-129 phase 1
  taskReportFormWindowHours:     true, // BB-129 phase 2
  taskReportFaceCapture:         true, // BB-141
  taskReportFaceCaptureClockIn:  true, // BB-141
  punchDeviceProofEnabled:       true, // BB-134
  breadcrumbsEnabled:            true, // BB-128 part 2
  patientBillingEnabled:         true, // BB-154
  driverAideEnabled:             true, // BB-162
  leaveNoticeEnabled:            true, // BB-160
  leaveNoticeDays:               true, // BB-160
  otPreApprovalEnabled:          true, // BB-161
  otPreApprovalLeadDays:         true, // BB-161
  ...COMPANY_CREDIT_SELECT,
};
const CUTOFF_FIELDS = ["seedStartDate", "durationDays", "paymentOffsetDays"];

// BB-098: leave credit settings, returned by GET and PATCH alike.
const _formatLeaveCredits = (c) => ({
  leaveGrantEnabled:         c.leaveGrantEnabled,
  leaveGrantMode:            c.leaveGrantMode,
  leaveGrantHours:           c.leaveGrantHours != null ? Number(c.leaveGrantHours) : null,
  leaveYearStartMonth:       c.leaveYearStartMonth,
  leaveYearStartDay:         c.leaveYearStartDay,
  leaveExpirationEnabled:    c.leaveExpirationEnabled,
  leaveCreditLifetimeYears:  c.leaveCreditLifetimeYears,
  leaveExpiryReminderDays:   c.leaveExpiryReminderDays,
  leaveRegularizationMonths: c.leaveRegularizationMonths,
  leaveRegularizationGrant:  c.leaveRegularizationGrant,
  leaveCreditsInitializedAt: c.leaveCreditsInitializedAt,
});

const LEAVE_CREDIT_FIELDS = [
  "leaveGrantMode",
  "leaveGrantHours",
  "leaveYearStartMonth",
  "leaveYearStartDay",
  "leaveCreditLifetimeYears",
  "leaveExpiryReminderDays",
  "leaveRegularizationMonths",
  "leaveRegularizationGrant",
];

// Validates the leave credit part of a settings PATCH. Toggles can be turned
// off any time, but turning one on before setup — or turning expiration on at
// all — has to go through POST /leave-balances/credit-setup/apply, which previews
// what would expire first.
async function _leaveCreditUpdate(companyId, body) {
  const touched = LEAVE_CREDIT_FIELDS.some((k) => body[k] !== undefined);
  const grant = body.leaveGrantEnabled;
  const expiration = body.leaveExpirationEnabled;
  if (!touched && grant === undefined && expiration === undefined) return { data: {} };

  const company = await loadCreditCompany(prisma, companyId);
  const data = {};

  if (touched) {
    const { settings, errors } = normalizeCreditSettings(body, company);
    if (errors.length) return { error: errors.join("; ") };
    Object.assign(data, settings);
  }
  if (grant !== undefined) {
    if (Boolean(grant) && !company.leaveCreditsInitializedAt)
      return { error: "Run the leave credit setup (preview, then apply) before turning on leave grants" };
    data.leaveGrantEnabled = Boolean(grant);
  }
  if (expiration !== undefined) {
    if (Boolean(expiration) && !company.leaveExpirationEnabled)
      return { error: "Turn on leave expiration through the leave credit setup (preview, then apply)" };
    data.leaveExpirationEnabled = Boolean(expiration);
  }
  return { data };
}

exports.getSettings = async (req, res) => {
  try {
    const company = await prisma.company.findFirst({
      where: { id: req.user.companyId },
      select: {
        id: true,
        name: true,
        defaultShiftHours: true,
        minimumLunchMinutes: true,
        gracePeriodMinutes: true,
        otBasis: true,
        dailyOtThresholdHours: true,
        weeklyOtThresholdHours: true,
        cutoffOtThresholdHours: true,
        country: true,
        currency: true,
        language: true,
        timeZone: true,
        driverAideThresholdMinutes:    true,
        shiftAssignmentWindowMinutes:  true,
        earlyClockInGraceMinutes:      true,
        earlyClockOutGraceMinutes:     true,
        autoClockOutWarningHours:      true,
        autoClockOutGraceHours:        true,
        autoClockOutNotifyEmails:      true,
        multiApprovalEnabled:          true,
        secondaryApproverId:           true,
        leaveConflictAutoRevert:       true,
        companyCutoffSettings:         true,
        autoBreakBasis:               true,
        autoLunchEnabled:             true,
        autoCoffeeEnabled:            true,
        ettEnabled:                   true,
        suiEnabled:                   true,
        cutoffPageView:               true,
        taskReportEnabled:            true, // BB-129
        taskReportMode:               true, // BB-129 phase 1
        taskReportFormWindowHours:    true, // BB-129 phase 2
        taskReportFaceCapture:        true, // BB-141
        taskReportFaceCaptureClockIn: true, // BB-141
        punchDeviceProofEnabled:      true, // BB-134
        breadcrumbsEnabled:           true, // BB-128 part 2
        patientBillingEnabled:        true, // BB-154
        driverAideEnabled:            true, // BB-162
        leaveNoticeEnabled:           true, // BB-160
        leaveNoticeDays:              true, // BB-160
        otPreApprovalEnabled:         true, // BB-161
        otPreApprovalLeadDays:        true, // BB-161
        ...COMPANY_CREDIT_SELECT,
      },
    });
    const formatted = {
      ...company,
      ..._formatLeaveCredits(company),
      timezone:                 company.timeZone,
      autoClockOutWarningHours: company.autoClockOutWarningHours != null
        ? parseFloat(company.autoClockOutWarningHours) : 0.5,
      autoClockOutGraceHours:   company.autoClockOutGraceHours != null
        ? parseFloat(company.autoClockOutGraceHours)   : 1.0,
      autoClockOutNotifyEmails: Array.isArray(company.autoClockOutNotifyEmails)
        ? company.autoClockOutNotifyEmails : [],
      cutoffSettings: company.companyCutoffSettings
        ? {
            seedStartDate:     company.companyCutoffSettings.seedStartDate.toISOString().slice(0, 10),
            durationDays:      company.companyCutoffSettings.durationDays,
            paymentOffsetDays: company.companyCutoffSettings.paymentOffsetDays,
          }
        : null,
    };

    delete formatted.timeZone;
    delete formatted.companyCutoffSettings;

    formatted.breadcrumbsEnabled = company.breadcrumbsEnabled === true;
    // BB-163: fixed every-minute collection, no longer a setting. Still sent so the
    // app (which reads it) collects every minute without a new release.
    formatted.breadcrumbIntervalMinutes = BREADCRUMB_INTERVAL_MINUTES;
    // BB-121 (user, 2026-12-04): only the List type ships for now; Calendar comes later.
    // Local preview flag: "calendar" for every company (see CALENDAR_PREVIEW).
    formatted.cutoffPageView = CUTOFF_PAGE_VIEW_OUT;

    formatted.isBNC = BNC_COMPANY_IDS.has(company.id);

    return res.json({ data: formatted });
  } catch (e) {
    res.status(400).json({ error: e.message });
  }
};

exports.updateSettings = async (req, res) => {
  try {
    // BB-121 (during development): a supervisor may change the cutoff page type,
    // but only when the request carries nothing else. Every other setting stays
    // admin/superadmin only.
    const bodyKeys = Object.keys(req.body || {});
    const isCutoffPageViewOnly = bodyKeys.length === 1 && bodyKeys[0] === "cutoffPageView";
    const canUpdate =
      ["admin", "superadmin"].includes(req.user.role) ||
      (req.user.role === "supervisor" && isCutoffPageViewOnly);
    if (!canUpdate)
      return res.status(403).json({ error: "Forbidden" });

    if (req.body.timezone && !req.body.timeZone) {
      req.body.timeZone = req.body.timezone;
    }

    const {
      defaultShiftHours,
      minimumLunchMinutes,
      gracePeriodMinutes,
      dailyOtThresholdHours,
      weeklyOtThresholdHours,
      cutoffOtThresholdHours,
      otBasis,
      country,
      currency,
      language,
      timeZone,
      driverAideThresholdMinutes,
      shiftAssignmentWindowMinutes,
      earlyClockInGraceMinutes,
      earlyClockOutGraceMinutes,
      autoClockOutWarningHours,
      autoClockOutGraceHours,
      autoClockOutNotifyEmails,
      multiApprovalEnabled,
      secondaryApproverId,
      leaveConflictAutoRevert,
      cutoffSettings,
      autoBreakBasis,
      autoLunchEnabled,
      autoCoffeeEnabled,
      ettEnabled,
      suiEnabled,
      cutoffPageView,
      taskReportEnabled,
      taskReportMode,
      taskReportFormWindowHours,
      taskReportFaceCapture,
      taskReportFaceCaptureClockIn,
      punchDeviceProofEnabled,
      breadcrumbsEnabled,
      patientBillingEnabled, // BB-154
      driverAideEnabled, // BB-162
      leaveNoticeEnabled, // BB-160
      leaveNoticeDays, // BB-160
      otPreApprovalEnabled, // BB-161
      otPreApprovalLeadDays, // BB-161
    } = req.body;

    const VALID_OT_BASES = ["daily", "weekly", "cutoff"];

    // BB-121: reject unknown values instead of defaulting, so a client bug
    // can't silently switch the whole company's cutoff page.
    const VALID_CUTOFF_PAGE_VIEWS = ["list", "calendar"];
    if (cutoffPageView !== undefined && !VALID_CUTOFF_PAGE_VIEWS.includes(cutoffPageView))
      return res.status(400).json({ error: `cutoffPageView must be one of: ${VALID_CUTOFF_PAGE_VIEWS.join(", ")}` });
    // BB-121 (user, 2026-12-04): Calendar isn't released yet; only List can be chosen.
    if (cutoffPageView === "calendar" && !CALENDAR_PREVIEW)
      return res.status(400).json({ code: "CUTOFF_CALENDAR_NOT_AVAILABLE", error: "The Calendar cutoff page isn't available yet. Use List." });

    // BB-129 phase 1: same rule — unknown documentation modes are rejected.
    const VALID_TASK_REPORT_MODES = ["freeform", "forms"];
    if (taskReportMode !== undefined && !VALID_TASK_REPORT_MODES.includes(taskReportMode))
      return res.status(400).json({ error: `taskReportMode must be one of: ${VALID_TASK_REPORT_MODES.join(", ")}` });

    // BB-129 phase 2: questionnaire answer window, whole hours, 1 hour to 90 days.
    if (
      taskReportFormWindowHours !== undefined &&
      !(Number.isInteger(taskReportFormWindowHours) && taskReportFormWindowHours >= 1 && taskReportFormWindowHours <= 2160)
    )
      return res.status(400).json({ error: "taskReportFormWindowHours must be a whole number of hours from 1 to 2160 (90 days)." });

    // BB-160: leave notice rule, whole calendar days 1–365.
    if (
      leaveNoticeDays !== undefined &&
      !(Number.isInteger(leaveNoticeDays) && leaveNoticeDays >= 1 && leaveNoticeDays <= 365)
    )
      return res.status(400).json({ error: "leaveNoticeDays must be a whole number of days from 1 to 365." });

    // BB-161: OT pre-approval lead time, whole calendar days 1–60.
    if (
      otPreApprovalLeadDays !== undefined &&
      !(Number.isInteger(otPreApprovalLeadDays) && otPreApprovalLeadDays >= 1 && otPreApprovalLeadDays <= 60)
    )
      return res.status(400).json({ error: "otPreApprovalLeadDays must be a whole number of days from 1 to 60." });

    // BB-163: breadcrumbIntervalMinutes is no longer a setting (fixed 1 minute);
    // a value sent by an older client is ignored, never an error.

    // BB-141: face capture sub-switches. Turning documentation off (or face capture
    // off) turns the switches under it off too. Face capture only applies in custom
    // forms mode; in free-form mode the switches are kept but have no effect.
    const faceCapture = {
      ...(taskReportFaceCapture !== undefined && { taskReportFaceCapture: Boolean(taskReportFaceCapture) }),
      ...(taskReportFaceCaptureClockIn !== undefined && { taskReportFaceCaptureClockIn: Boolean(taskReportFaceCaptureClockIn) }),
    };
    if (faceCapture.taskReportFaceCapture === false) faceCapture.taskReportFaceCaptureClockIn = false;
    if (taskReportEnabled !== undefined && !taskReportEnabled) {
      faceCapture.taskReportFaceCapture = false;
      faceCapture.taskReportFaceCaptureClockIn = false;
    }

    const leaveCredits = await _leaveCreditUpdate(req.user.companyId, req.body);
    if (leaveCredits.error) return res.status(400).json({ error: leaveCredits.error });

    // BB-151: snapshot for the settings history.
    const [before, cutoffBefore] = await Promise.all([
      prisma.company.findUnique({ where: { id: req.user.companyId }, select: SETTINGS_SELECT }),
      prisma.companyCutoffSettings.findUnique({ where: { companyId: req.user.companyId } }),
    ]);

    // Local Calendar preview: a request that only picks the page type saves nothing;
    // answer from the stored settings (no write, so no settings-history row either).
    const previewOnly = CALENDAR_PREVIEW && isCutoffPageViewOnly;
    const updated = previewOnly
      ? await prisma.company.findUnique({
          where: { id: req.user.companyId },
          select: { companyCutoffSettings: true, ...SETTINGS_SELECT },
        })
      : await prisma.company.update({
      where: { id: req.user.companyId },
      data: {
        ...(defaultShiftHours !== undefined && {
          defaultShiftHours:
            defaultShiftHours === null ? null : Number(defaultShiftHours) || null,
        }),
        ...(minimumLunchMinutes !== undefined && {
          minimumLunchMinutes:
            minimumLunchMinutes === null ? null : Number(minimumLunchMinutes) || 0,
        }),
        ...(gracePeriodMinutes !== undefined && {
          // BB-121: 0 = grace off (utils/graceRules.js); null = back to the default 15.
          gracePeriodMinutes:
            gracePeriodMinutes === null
              ? 15
              : Number.isInteger(Number(gracePeriodMinutes)) && Number(gracePeriodMinutes) >= 0
                ? Number(gracePeriodMinutes)
                : 15,
        }),
        // ── OT configuration ────────────────────────
        ...(otBasis !== undefined && {
          otBasis: VALID_OT_BASES.includes(otBasis) ? otBasis : "daily",
        }),
        ...(dailyOtThresholdHours !== undefined && {
          dailyOtThresholdHours:
            dailyOtThresholdHours === null ? 8 : Number(dailyOtThresholdHours) || 8,
        }),
        ...(weeklyOtThresholdHours !== undefined && {
          weeklyOtThresholdHours:
            weeklyOtThresholdHours === null ? 40 : Number(weeklyOtThresholdHours) || 40,
        }),
        ...(cutoffOtThresholdHours !== undefined && {
          cutoffOtThresholdHours:
            cutoffOtThresholdHours === null ? 80 : Number(cutoffOtThresholdHours) || 80,
        }),
        // ─────────────────────────────────────────────
        ...(timeZone !== undefined && { timeZone }),
        country,
        currency,
        language,
        ...(driverAideThresholdMinutes !== undefined &&
          driverAideThresholdMinutes !== null && {
            driverAideThresholdMinutes:
              Number.isInteger(driverAideThresholdMinutes) && driverAideThresholdMinutes > 0
                ? driverAideThresholdMinutes
                : undefined,
          }),
        ...(shiftAssignmentWindowMinutes !== undefined && {
          shiftAssignmentWindowMinutes:
            Number.isInteger(shiftAssignmentWindowMinutes) && shiftAssignmentWindowMinutes >= 0
              ? shiftAssignmentWindowMinutes
              : 30,
        }),
        ...(earlyClockInGraceMinutes !== undefined && {
          earlyClockInGraceMinutes:
            earlyClockInGraceMinutes === null
              ? null
              : Number.isInteger(earlyClockInGraceMinutes) && earlyClockInGraceMinutes > 0
                ? earlyClockInGraceMinutes
                : undefined,
        }),
        ...(earlyClockOutGraceMinutes !== undefined && {
          // BB-121: 0 = early clock-out grace off (utils/graceRules.js); null = default 20.
          earlyClockOutGraceMinutes:
            earlyClockOutGraceMinutes === null
              ? 20
              : Number.isInteger(earlyClockOutGraceMinutes) && earlyClockOutGraceMinutes >= 0
                ? earlyClockOutGraceMinutes
                : undefined,
        }),
        // ── Auto clock-out config ─────────────────────────────────────────────
        ...(autoClockOutWarningHours !== undefined && {
          autoClockOutWarningHours:
            autoClockOutWarningHours === null ? 0.5 : Math.max(0, Number(autoClockOutWarningHours) || 0.5),
        }),
        ...(autoClockOutGraceHours !== undefined && {
          autoClockOutGraceHours:
            autoClockOutGraceHours === null ? 1.0 : Math.max(0, Number(autoClockOutGraceHours) || 1.0),
        }),
        ...(autoClockOutNotifyEmails !== undefined && {
          autoClockOutNotifyEmails: Array.isArray(autoClockOutNotifyEmails)
            ? autoClockOutNotifyEmails.filter((e) => typeof e === "string" && e.trim())
            : [],
        }),
        ...(multiApprovalEnabled !== undefined && {
          multiApprovalEnabled: Boolean(multiApprovalEnabled),
        }),
        ...(secondaryApproverId !== undefined && {
          secondaryApproverId: secondaryApproverId || null,
        }),
        ...(leaveConflictAutoRevert !== undefined && {
          leaveConflictAutoRevert: Boolean(leaveConflictAutoRevert),
        }),
        // ── Auto-break configuration ──────────────────────────────────────────
        ...(autoBreakBasis !== undefined && {
          autoBreakBasis: ["department", "shift"].includes(autoBreakBasis) ? autoBreakBasis : null,
        }),
        ...(autoLunchEnabled !== undefined && { autoLunchEnabled: Boolean(autoLunchEnabled) }),
        ...(autoCoffeeEnabled !== undefined && { autoCoffeeEnabled: Boolean(autoCoffeeEnabled) }),
        // ── Employer ETT / SUI ───────────────────────────────────────────────
        ...(ettEnabled !== undefined && { ettEnabled: Boolean(ettEnabled) }),
        ...(suiEnabled !== undefined && { suiEnabled: Boolean(suiEnabled) }),
        // ── BB-121 cutoff page type ──────────────────────────────────────────
        // Never saved while the local Calendar preview is on.
        ...(cutoffPageView !== undefined && !CALENDAR_PREVIEW && { cutoffPageView }),
        // ── BB-129 clock-out documentation (trial) ─────────────────────────────
        ...(taskReportEnabled !== undefined && { taskReportEnabled: Boolean(taskReportEnabled) }),
        ...(taskReportMode !== undefined && { taskReportMode }),
        ...(taskReportFormWindowHours !== undefined && { taskReportFormWindowHours }),
        ...faceCapture, // BB-141
        // ── BB-134 device proof on punches ───────────────────────────────────
        ...(punchDeviceProofEnabled !== undefined && { punchDeviceProofEnabled: Boolean(punchDeviceProofEnabled) }),
        // ── BB-128 part 2 GPS breadcrumbs ────────────────────────────────────
        ...(breadcrumbsEnabled !== undefined && { breadcrumbsEnabled: Boolean(breadcrumbsEnabled) }),
        // ── BB-154 patient billing (turning it off hides patients; nothing is deleted) ──
        ...(patientBillingEnabled !== undefined && { patientBillingEnabled: Boolean(patientBillingEnabled) }),
        // ── BB-162 Driver/Aide punch types (off: new punches are Regular; old punches unchanged) ──
        ...(driverAideEnabled !== undefined && { driverAideEnabled: Boolean(driverAideEnabled) }),
        // ── BB-160 leave notice rule (new requests only; filed leaves unchanged) ──
        ...(leaveNoticeEnabled !== undefined && { leaveNoticeEnabled: Boolean(leaveNoticeEnabled) }),
        ...(leaveNoticeDays !== undefined && { leaveNoticeDays }),
        // ── BB-161 OT pre-approval rule (OT only when requested ahead; cutoff capped) ──
        ...(otPreApprovalEnabled !== undefined && { otPreApprovalEnabled: Boolean(otPreApprovalEnabled) }),
        ...(otPreApprovalLeadDays !== undefined && { otPreApprovalLeadDays }),
        // ── BB-098 leave credits ─────────────────────────────────────────────
        ...leaveCredits.data,
        // ─────────────────────────────────────────────────────────────────────
      },
      select: { companyCutoffSettings: true, ...SETTINGS_SELECT },
    });

    // Upsert cutoff settings if provided
    if (cutoffSettings?.seedStartDate && cutoffSettings?.durationDays) {
      const duration = Math.max(1, Math.round(Number(cutoffSettings.durationDays)));
      await prisma.companyCutoffSettings.upsert({
        where:  { companyId: req.user.companyId },
        create: {
          companyId:         req.user.companyId,
          seedStartDate:     new Date(cutoffSettings.seedStartDate),
          durationDays:      duration,
          paymentOffsetDays: cutoffSettings.paymentOffsetDays != null
            ? Math.max(0, Number(cutoffSettings.paymentOffsetDays)) : 5,
        },
        update: {
          seedStartDate:     new Date(cutoffSettings.seedStartDate),
          durationDays:      duration,
          ...(cutoffSettings.paymentOffsetDays != null && {
            paymentOffsetDays: Math.max(0, Number(cutoffSettings.paymentOffsetDays)),
          }),
        },
      });
    }

    const cutoff = await prisma.companyCutoffSettings.findUnique({
      where: { companyId: req.user.companyId },
    });

    // BB-151: one history row per page area that changed (none when nothing changed).
    const { companyCutoffSettings: _ignored, ...updatedSettings } = updated;
    await recordDiff({
      req, companyId: req.user.companyId, area: "general",
      before, after: updatedSettings, fields: Object.keys(SETTINGS_SELECT),
    });
    await recordDiff({
      req, companyId: req.user.companyId, area: "cutoff",
      before: cutoffBefore, after: cutoff, fields: CUTOFF_FIELDS,
    });

    res.json({
      data: {
        ...updated,
        ..._formatLeaveCredits(updated),
        breadcrumbIntervalMinutes: BREADCRUMB_INTERVAL_MINUTES, // BB-163: fixed
        cutoffPageView: CUTOFF_PAGE_VIEW_OUT, // BB-121: List only for now; "calendar" under the local preview flag
        cutoffSettings: cutoff
          ? {
              seedStartDate:     cutoff.seedStartDate.toISOString().slice(0, 10),
              durationDays:      cutoff.durationDays,
              paymentOffsetDays: cutoff.paymentOffsetDays,
            }
          : null,
      },
    });
  } catch (e) {
    console.error("updateSettings error:", e);
    res.status(400).json({ error: e.message });
  }
};

// BB-151: GET /api/company-settings/history (admin/superadmin, route-guarded).
// Query: from, to (YYYY-MM-DD or ISO), area, field, actorId, limit (≤ 100), cursor.
exports.getSettingsHistory = async (req, res) => {
  try {
    const { from, to, area, field, actorId, limit, cursor } = req.query;
    if (area && !SETTINGS_AREAS.includes(area))
      return res.status(400).json({ error: `area must be one of: ${SETTINGS_AREAS.join(", ")}` });
    for (const [k, v] of Object.entries({ from, to }))
      if (v && Number.isNaN(new Date(v).getTime()))
        return res.status(400).json({ error: `${k} must be a date (YYYY-MM-DD)` });

    const page = await listHistory(req.user.companyId, { from, to, area, field, actorId, limit, cursor });
    return res.json({ data: page.items, meta: { nextCursor: page.nextCursor, available: page.available } });
  } catch (e) {
    console.error("getSettingsHistory error:", e);
    return res.status(500).json({ error: "Failed to load the settings history" });
  }
};

exports.getCheckSettings = async (req, res) => {
  try {
    const { companyId } = req.user;

    const company = await prisma.company.findUnique({
      where: { id: companyId },
      select: {
        checkTemplate: true,
        checkPositions: true,
      },
    });

    if (!company) {
      return res.status(404).json({
        success: false,
        message: "Company not found",
      });
    }

    // Return saved positions or defaults
    const defaultPositions = {
      date: { x: 480, y: 95 },
      amountWords: { x: 90, y: 135 },
      amountNumber: { x: 455, y: 133 },
      payeeName: { x: 90, y: 170 },
      payeeAddress: { x: 90, y: 185 },
    };

    return res.status(200).json({
      success: true,
      data: {
        checkTemplate: company.checkTemplate || 'default',
        checkPositions: company.checkPositions || defaultPositions,
      },
    });

  } catch (error) {
    console.error("Error fetching check settings:", error);
    return res.status(500).json({
      success: false,
      message: "Failed to fetch check settings",
    });
  }
};

exports.updateCheckSettings = async (req, res) => {
  try {
    const { companyId } = req.user;
    const { checkTemplate, checkPositions } = req.body;

    // Validate positions
    if (checkPositions) {
      const requiredFields = ['date', 'amountWords', 'amountNumber', 'payeeName', 'payeeAddress'];
      for (const field of requiredFields) {
        if (!checkPositions[field] || 
            typeof checkPositions[field].x !== 'number' || 
            typeof checkPositions[field].y !== 'number') {
          return res.status(400).json({
            success: false,
            message: `Invalid position data for ${field}`,
          });
        }
      }
    }

    // BB-151: snapshot for the settings history.
    const before = await prisma.company.findUnique({
      where: { id: companyId },
      select: { checkTemplate: true, checkPositions: true },
    });

    const updatedCompany = await prisma.company.update({
      where: { id: companyId },
      data: {
        checkTemplate: checkTemplate || 'default',
        checkPositions: checkPositions,
      },
      select: {
        checkTemplate: true,
        checkPositions: true,
      },
    });

    await recordDiff({ req, companyId, area: "check", before, after: updatedCompany });

    return res.status(200).json({
      success: true,
      message: "Check settings updated successfully",
      data: updatedCompany,
    });

  } catch (error) {
    console.error("Error updating check settings:", error);
    return res.status(500).json({
      success: false,
      message: "Failed to update check settings",
    });
  }
};

exports.getCheckTemplates = async (req, res) => {
  try {
    // Pre-defined templates for common banks
    const templates = {
      default: {
        name: "Default Template",
        positions: {
          date: { x: 480, y: 95, fontSize: 10 },
          amountWords: { x: 90, y: 135, fontSize: 10 },
          amountNumber: { x: 455, y: 133, fontSize: 14 },
          payeeName: { x: 90, y: 170, fontSize: 11 },
          payeeAddress: { x: 90, y: 185, fontSize: 9 },
        },
      },
      bofa: {
        name: "Bank of America",
        positions: {
          date: { x: 480, y: 95, fontSize: 10 },
          amountWords: { x: 90, y: 135, fontSize: 10 },
          amountNumber: { x: 455, y: 133, fontSize: 14 },
          payeeName: { x: 90, y: 170, fontSize: 11 },
          payeeAddress: { x: 90, y: 185, fontSize: 9 },
        },
      },
      chase: {
        name: "Chase Bank",
        positions: {
          date: { x: 490, y: 90 },
          amountWords: { x: 95, y: 130 },
          amountNumber: { x: 460, y: 128 },
          payeeName: { x: 95, y: 165 },
          payeeAddress: { x: 95, y: 180 },
        },
      },
      wells_fargo: {
        name: "Wells Fargo",
        positions: {
          date: { x: 475, y: 92 },
          amountWords: { x: 88, y: 132 },
          amountNumber: { x: 450, y: 130 },
          payeeName: { x: 88, y: 168 },
          payeeAddress: { x: 88, y: 183 },
        },
      },
      quickbooks: {
        name: "QuickBooks Compatible",
        positions: {
          date: { x: 485, y: 98 },
          amountWords: { x: 92, y: 138 },
          amountNumber: { x: 458, y: 136 },
          payeeName: { x: 92, y: 173 },
          payeeAddress: { x: 92, y: 188 },
        },
      },
    };

    return res.status(200).json({
      success: true,
      data: { templates },
    });

  } catch (error) {
    console.error("Error fetching templates:", error);
    return res.status(500).json({
      success: false,
      message: "Failed to fetch templates",
    });
  }
};

exports.generateTestCheckPDF = async (req, res) => {
  try {
    const { companyId } = req.user;

    // Fetch company settings
    const company = await prisma.company.findUnique({
      where: { id: companyId },
      select: {
        name: true,
        addressLine1: true,
        city: true,
        state: true,
        postalCode: true,
        checkTemplate: true,
        checkPositions: true,
      },
    });

    if (!company) {
      return res.status(404).json({
        success: false,
        message: 'Company not found',
      });
    }

    // ✅ CREATE MOCK PAYROLL DATA
    const mockPayrollRun = {
      payDate: new Date(),
      periodStart: new Date(new Date().setDate(new Date().getDate() - 14)),
      periodEnd: new Date(),
    };

    const mockEmployee = {
      employeeId: 'TEST-001',
      employeeName: 'John Sample Employee',
      position: 'Software Engineer',
      checkNumber: '1001',
      payType: 'hourly',
      driverPayRate: 15,
      payrollDetails: {
        payType: 'hourly',
        payRate: 30,
        driverPayRate: 15,
      },
      hoursData: {
        regularHours: 80,
        overtimeHours: 5,
        driverHours: 10,
        ptoHours: 8,
        ptoHoursBalance: 32,
      },
      
      // Earnings
      earnings: {
        regularHours: 2400.00,
        overtimeHours: 225.00,
        __fallback_driver: 150.00,
      },
      grossPay: 2775.00,
      
      // Taxes
      taxes: {
        federalTax: 315.00,
        stateTax: 131.25,
        fica: 162.75,
        medicare: 38.06,
        sdi: 28.88,
      },
      totalTaxes: 675.94,
      
      // Deductions
      deductions: {
        healthInsurance: 150.00,
        retirement401k: 131.25,
      },
      totalDeductions: 281.25,
      
      // Net Pay
      netPay: 1817.81,
      
      // Employee address prints on the pay stub, not the cheque face
      address: '123 Main Street',
      city: 'Anytown',
      state: 'CA',
      postalCode: '12345',
    };

    const mockEarningTypes = [
      { id: 'regularHours', label: 'Regular Hours Pay', code: 'regular_hours' },
      { id: 'overtimeHours', label: 'Overtime Hours', code: 'overtime' },
    ];

    const mockDeductionTypes = [
      { id: 'healthInsurance', label: 'Health Insurance' },
      { id: 'retirement401k', label: '401(k) Contribution' },
    ];

    // ✅ ADD: Mock YTD data
    const mockYTD = {
      grossEarnings: 8325.00,    // 3 pay periods
      regularPay: 7200.00,
      overtimePay: 675.00,
      driverPay: 450.00,
      
      federalTax: 945.00,
      stateTax: 393.75,
      fica: 488.25,
      medicare: 114.18,
      sdi: 86.64,
      totalTaxes: 2027.82,
      
      healthInsurance: 450.00,
      retirement401k: 393.75,
      totalDeductions: 843.75,
      
      netPay: 5453.43,
      
      payPeriodsIncluded: 3,
    };

    // ✅ PASS YTD TO GENERATOR
    const generateCheckPDF = require('@utils/generateCheckPDF');
    const pdfBuffer = await generateCheckPDF(
      mockPayrollRun,
      mockEmployee,
      company,
      mockEarningTypes,
      mockDeductionTypes,
      mockYTD  // ✅ Pass YTD data
    );

    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader('Content-Disposition', 'inline; filename="test_check.pdf"');
    res.send(pdfBuffer);

  } catch (error) {
    console.error('Error generating test check:', error);
    res.status(500).json({
      success: false,
      message: 'Failed to generate test check',
      error: error.message,
    });
  }
};