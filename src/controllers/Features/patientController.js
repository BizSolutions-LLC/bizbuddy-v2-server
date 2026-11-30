// src/controllers/Features/patientController.js
//
// BB-154 (patient billing): patient registry. Logic in services/Features/patientService.js.

const svc = require("@services/Features/patientService");

const handle = (name, fn) => async (req, res) => {
  try {
    return await fn(req, res);
  } catch (err) {
    if (err instanceof svc.PatientError)
      return res.status(err.status).json({ message: err.message, ...(err.code && { code: err.code }) });
    console.error(`[BB-154 patients] ${name} error:`, err);
    return res.status(500).json({ message: "Something went wrong with the patient registry." });
  }
};

const list = handle("list", async (req, res) => res.json({ data: await svc.list(req.user, req.query) }));
const getOne = handle("getOne", async (req, res) => res.json({ data: await svc.getOne(req.user, req.params.id) }));
const create = handle("create", async (req, res) =>
  res.status(201).json({ message: "Patient added.", data: await svc.create(req.user, req.body) }));
const update = handle("update", async (req, res) =>
  res.json({ message: "Patient updated.", data: await svc.update(req.user, req.params.id, req.body) }));
const remove = handle("remove", async (req, res) =>
  res.json({ message: "Patient deleted.", data: await svc.remove(req.user, req.params.id) }));

module.exports = { list, getOne, create, update, remove };
