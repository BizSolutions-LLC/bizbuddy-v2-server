// src/config/companyTypes.js
//
// Single source of truth for company-type routing.
// Add new companyIds here when onboarding clients with custom compute strategies.

const BNC_COMPANY_IDS = new Set(["cmo5xr1nm0qyvsq4tdeejn5bj"]);

// BB-171 (user, 2026-12-15): companies whose Training hours stay out of overtime.
// Training is paid in full under TR and never counts toward the cutoff's 80h; a
// fixed-hours employee's day-off training is TR too, not OT. Everyone else keeps the
// BB-149 rule (Training counts like any worked hour).
const TRAINING_NOT_OT_COMPANY_IDS = new Set(["cmnegwuxm0004rf7fzo6wjrw2"]); // PadPro
const trainingCountsTowardOt = (companyId) => !TRAINING_NOT_OT_COMPANY_IDS.has(companyId);

module.exports = { BNC_COMPANY_IDS, TRAINING_NOT_OT_COMPANY_IDS, trainingCountsTowardOt };
