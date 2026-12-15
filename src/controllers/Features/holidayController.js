// src/controllers/Features/holidayController.js
//
// BB-169: company holidays + Identified Holiday Leave. Logic in services/Features/holidayService.js.

const svc = require("@services/Features/holidayService");

const handle = (name, fn) => async (req, res) => {
  try {
    return await fn(req, res);
  } catch (err) {
    if (err instanceof svc.HolidayError)
      return res.status(err.status).json({ message: err.message, ...(err.code && { code: err.code }) });
    console.error(`[BB-169 holidays] ${name} error:`, err);
    return res.status(500).json({ message: "Something went wrong with holidays." });
  }
};

const list = handle("list", async (req, res) => res.json({ data: await svc.list(req.user, req.query) }));
const getOne = handle("getOne", async (req, res) => res.json({ data: await svc.getOne(req.user, req.params.id) }));
const create = handle("create", async (req, res) =>
  res.status(201).json({ message: "Holiday added.", data: await svc.create(req.user, req.body) }));
const update = handle("update", async (req, res) => {
  const data = await svc.update(req.user, req.params.id, req.body);
  return res.json({
    message: data.applyCleared ? "Holiday updated. The Holiday Leave was cleared: compute and apply it again." : "Holiday updated.",
    data,
  });
});
const remove = handle("remove", async (req, res) =>
  res.json({ message: "Holiday deleted.", data: await svc.remove(req.user, req.params.id) }));
const compute = handle("compute", async (req, res) => res.json({ data: await svc.compute(req.user, req.params.id) }));
const apply = handle("apply", async (req, res) =>
  res.json({ message: "Holiday Leave applied.", data: await svc.apply(req.user, req.params.id) }));

module.exports = { list, getOne, create, update, remove, compute, apply };
