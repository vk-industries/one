import { config } from "../config.js";

/** DISABLED_TOOLS=video-bg-remover,minicpm-studio switches tools off (small Render plans, maintenance). */
export const toolGate = (id) => (_req, res, next) =>
  config.disabledTools.includes(id)
    ? res.status(503).json({ error: "This tool is switched off on the server right now.", code: "tool_disabled" })
    : next();
