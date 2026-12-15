// src/routes/index.js

const express = require("express");
const router = express.Router();

const accountRoutes = require("@routes/Account/accountRoutes");
const companyRoutes = require("@routes/Superadmin/companyRoutes");
const departmentsRoutes = require("@routes/Account/departmentRoutes");
const employeeRoutes = require("@routes/Features/employeeRoutes");
const userPresenceRoutes = require("@routes/Features/userPresenceRoutes");
const leavesRoutes = require("@routes/Features/leaveRoutes");
const locationRoutes = require("@routes/Features/locationRoutes");
const { blockSystemAgentArea } = require("@utils/systemAgent"); // BB-120: payroll is off-limits to B. Buddy
const payrollRoutes = require("@routes/Features/payrollRoutes");
const timeLogsRoutes = require("@routes/Features/timeLogRoutes.js");
const shiftRoutes = require("@routes/Features/shiftRoutes");
const shiftAssignmentRoutes = require("@routes/Features/shiftAssignmentRoutes");
const shiftSchedulesRoutes = require("@routes/Features/shiftScheduleRoutes");
const userShiftRoutes = require("@routes/Features/userShiftRoutes");
const employeeLocationRestrictionRoutes = require("@routes/Features/employeeLocationRestrictionRoutes");
const analyticsRoutes = require("@routes/Features/analyticsRoutes");
const paymentsRoutes = require("@routes/Account/paymentRoutes");
const subscriptionPlansRoutes = require("@routes/Superadmin/subscriptionPlanRoutes");
const subscriptionsRoutes = require("@routes/Superadmin/subscriptionRoutes");
const leavePolicyRoutes = require("@routes/Features/leavePolicyRoutes");
const leaveBalanceRoutes = require("@routes/Features/leaveBalanceRoutes");
const overtimeRoutes = require("@routes/Features/overtimeRoutes");
const companySettingsRoutes = require("@routes/Account/companySettingsRoutes");
const employmentDetailRoutes = require("@routes/Features/employmentDetailRoutes");
const accountDeletionRoutes = require("@routes/Features/accountDeletionRoutes");
const conflictRoutes = require("@routes/Features/conflictRoutes");
const contestPolicyRoutes = require("@routes/Features/contestPolicyRoutes");
const requestPunchRoutes = require("@routes/Features/requestPunchLogRoutes");
const punchLogImportRoutes = require("@routes/Features/punchLogImportRoutes");
const scheduleImportRoutes = require("@routes/Features/scheduleImportRoutes");
const backtrackPunchLogImportRoutes = require("@routes/Features/backtrackPunchLogImportRoutes");
const companyInformationRoutes = require("@routes/PayrollSystem/companyInformationRoutes");
const deductionsRoutes = require("@routes/Deductions/deductionsRoutes");
const payrollSystemRoutes = require("@routes/PayrollSystem/payrollSystemRoutes");
const employeePayrollDetailsRoutes = require("@routes/PayrollSystem/employeePayrollDetailsRoutes");
const cutOffDetailsRoutes = require("@routes/Features/cutoffPeriodRoutes");
const notificationRoutes = require('./notificationRoutes');
const systemAdminRoutes = require("@routes/Analytics/systemAdminRoutes");
const cutoffRoutes = require("./Cutoff/cutoffRoutes");
const dashboardRoutes = require("@routes/Features/dashboardRoutes");
const feedbackRoutes = require("@routes/Features/feedbackRoutes");
const punchLogsBootstrapRoutes = require("@routes/Features/punchLogsBootstrapRoutes");
const payrollExportRoutes = require("@routes/Payroll/payrollExportRoutes");
const disbursementRoutes = require("@routes/Disbursement/disbursementRoutes");
const yearlyTotalHoursReportRoutes = require("@routes/Reports/yearlyTotalHoursReportRoutes");
const leaveReportRoutes = require("@routes/Reports/leaveReportRoutes");
const employeeReportRoutes = require("@routes/Reports/employeeReportRoutes"); // BB-119
const departmentReportRoutes = require("@routes/Reports/departmentReportRoutes"); // BB-119
const contestReportRoutes = require("@routes/Reports/contestReportRoutes"); // BB-119
const punchLogReportRoutes = require("@routes/Reports/punchLogReportRoutes"); // BB-119
const setupGuideRoutes = require("@routes/Company/setupGuideRoutes");
const dailyTaskReportRoutes = require("@routes/Features/dailyTaskReportRoutes"); // BB-129
const taskReportFormRoutes = require("@routes/Features/taskReportFormRoutes"); // BB-129 phase 1
const patientRoutes = require("@routes/Features/patientRoutes"); // BB-154
const holidayRoutes = require("@routes/Features/holidayRoutes"); // BB-169
const patientHoursReportRoutes = require("@routes/Reports/patientHoursReportRoutes"); // BB-154
const mileageReportRoutes = require("@routes/Reports/mileageReportRoutes"); // BB-163
const employeeMapRoutes = require("@routes/Features/employeeMapRoutes"); // BB-128
const punchFacePhotoRoutes = require("@routes/Features/punchFacePhotoRoutes"); // BB-141
const employeeLoginRoutes = require("@routes/Security/employeeLoginRoutes"); // BB-137

const contactRoutes = require("@routes/Public/contactRoutes"); // BB-145 (public, no sign-in)
const testRoutes = require("@routes/testRoutes");

router.use("/public", contactRoutes); // BB-145: POST /api/public/contact
router.use("/account", accountRoutes);
router.use("/company", companyRoutes);
router.use("/departments", departmentsRoutes);
router.use("/payments", paymentsRoutes);
router.use("/subscription-plans", subscriptionPlansRoutes);
router.use("/subscriptions", subscriptionsRoutes);
router.use("/employee", employeeRoutes);
router.use("/timelogs", timeLogsRoutes);
router.use("/task-reports", dailyTaskReportRoutes); // BB-129
router.use("/task-report-forms", taskReportFormRoutes); // BB-129 phase 1
router.use("/patients", patientRoutes); // BB-154 patient billing
router.use("/holidays", holidayRoutes); // BB-169 holidays + Holiday Leave
router.use("/presence", userPresenceRoutes);
router.use("/leaves", leavesRoutes);
router.use("/location", locationRoutes);
router.use("/employee-map", employeeMapRoutes); // BB-128
router.use("/face-photos", punchFacePhotoRoutes); // BB-141
router.use("/employee-logins", employeeLoginRoutes); // BB-137 (admins only, 404 otherwise)
router.use("/payroll", blockSystemAgentArea, payrollRoutes); // BB-120: no B. Buddy
router.use("/shifts", shiftRoutes);
router.use("/shift-assignments", shiftAssignmentRoutes);
router.use("/shiftschedules", shiftSchedulesRoutes);
router.use("/usershifts", userShiftRoutes);
router.use("/employee-location-restriction", employeeLocationRestrictionRoutes);
router.use("/analytics", analyticsRoutes);
router.use("/leave-policies", leavePolicyRoutes);
router.use("/leave-balances", leaveBalanceRoutes);
router.use("/overtime", overtimeRoutes);
router.use("/company-settings", companySettingsRoutes);
router.use("/company-setup", setupGuideRoutes); // BB-115
router.use("/employment-details", employmentDetailRoutes);
router.use("/account-deletion", accountDeletionRoutes);
router.use("/conflicts", conflictRoutes);
router.use("/contest-policy", contestPolicyRoutes);
router.use("/request-punch-log", requestPunchRoutes);
router.use("/punch-log-import", punchLogImportRoutes);
router.use("/schedule-import", scheduleImportRoutes);
router.use("/backtrack-punch-log-import", backtrackPunchLogImportRoutes);
router.use("/payroll-system", blockSystemAgentArea, payrollSystemRoutes); // BB-120
router.use("/company-information", blockSystemAgentArea, companyInformationRoutes); // BB-120
router.use("/deductions", deductionsRoutes);
router.use("/employee-payroll-details", blockSystemAgentArea, employeePayrollDetailsRoutes); // BB-120
router.use("/cutoff-periods", cutOffDetailsRoutes);
router.use('/notifications', notificationRoutes);
router.use("/cutoff", cutoffRoutes);
router.use("/dashboard", dashboardRoutes);
router.use("/feedback", feedbackRoutes);
router.use("/punch-logs", punchLogsBootstrapRoutes);
router.use("/payroll-export", blockSystemAgentArea, payrollExportRoutes); // BB-120
router.use("/disbursements", blockSystemAgentArea, disbursementRoutes); // BB-120
router.use("/reports", yearlyTotalHoursReportRoutes);
router.use("/reports", leaveReportRoutes);
router.use("/reports", employeeReportRoutes); // BB-119
router.use("/reports", departmentReportRoutes); // BB-119
router.use("/reports", contestReportRoutes); // BB-119
router.use("/reports", punchLogReportRoutes); // BB-119
router.use("/reports", patientHoursReportRoutes); // BB-154
router.use("/reports", mileageReportRoutes); // BB-163

router.use("/analytics", analyticsRoutes);
router.use("/system-admin", systemAdminRoutes);
router.use("/test", testRoutes);

router.get("/", (req, res) => {
    res.status(200).json({ message: "Server is up and running!" });
});

module.exports = router;