import { Router } from "express";
import { config } from "../config.js";
import { pool } from "../db.js";

export const healthRouter = Router();

healthRouter.get("/health", async (_req, res) => {
  try {
    await pool.query("SELECT 1");
    res.json({ status: "ok", database: "ok", version: config.version });
  } catch {
    res.status(503).json({ status: "degraded", database: "unreachable", version: config.version });
  }
});
