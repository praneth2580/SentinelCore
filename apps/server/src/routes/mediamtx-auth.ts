import { timingSafeEqual } from "node:crypto";
import { Router } from "express";
import { can, canSeeCamera, loadActiveUser } from "../auth/access.js";
import { verifyMediaToken } from "../auth/media-tokens.js";
import { config, INTERNAL_USER } from "../config.js";
import { pool } from "../db.js";

// MediaMTX calls this for every read, publish, playback and API request
// (authMethod: http in infra/mediamtx/mediamtx.yml). 200 allows it; anything else denies it.
// Not under /api, so the web app never proxies it to browsers.
export const mediamtxAuthRouter = Router();

type AuthRequest = {
  user?: string;
  password?: string;
  action?: string;   // read | publish | playback | api | metrics | pprof
  path?: string;
  protocol?: string; // rtsp | rtmp | hls | webrtc | srt
  query?: string;
};

function isInternalPassword(password: string | undefined): boolean {
  const given = Buffer.from(password ?? "");
  const expected = Buffer.from(config.internalApiToken);
  return given.length === expected.length && timingSafeEqual(given, expected);
}

mediamtxAuthRouter.post("/mediamtx/auth", async (req, res) => {
  const { user, password, action, path, protocol, query } = (req.body ?? {}) as AuthRequest;

  // The AI engine, the backend and test publishers authenticate as the internal user.
  if (user === INTERNAL_USER && isInternalPassword(password)) {
    res.sendStatus(200);
    return;
  }

  // Browsers watch live video over WebRTC with a media token issued by GET /api/cameras.
  if (action === "read" && protocol === "webrtc" && path) {
    const token = new URLSearchParams(query ?? "").get("st");
    const userId = token ? verifyMediaToken(token, path) : null;
    if (userId) {
      // Checked live, so deleted, disabled or expired users and removed rights stop working straight away.
      const viewer = await loadActiveUser(userId);
      const { rows } = await pool.query<{ id: string }>("SELECT id FROM cameras WHERE stream_path = $1", [path]);
      if (viewer && rows[0] && can(viewer, "live.view") && canSeeCamera(viewer, rows[0].id)) {
        res.sendStatus(200);
        return;
      }
    }
  }

  res.sendStatus(401);
});
