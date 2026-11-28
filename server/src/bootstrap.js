// MUST be the first import of server.js.
// 1) loads .env (local dev only; on Render the dashboard/render.yaml provides real env vars)
// 2) points every temp-file API at ONE private work directory and wipes it,
//    so nothing a user uploaded can survive a restart.
import "dotenv/config";
import { initWorkdir } from "./lib/workdir.js";

initWorkdir();
