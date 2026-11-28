import fs from "node:fs";
import path from "node:path";
import { ROOT } from "../config.js";

let cached = null;
/** Which Python to run: PYTHON_BIN → project venv → /opt/venv (Docker) → system python. */
export function pythonBin() {
  if (cached) return cached;
  const win = process.platform === "win32";
  const candidates = [
    process.env.PYTHON_BIN,
    path.join(ROOT, ".venv", win ? "Scripts/python.exe" : "bin/python"),
    "/opt/venv/bin/python",
  ].filter(Boolean);
  cached = candidates.find((c) => path.isAbsolute(c) ? fs.existsSync(c) : true) || (win ? "python" : "python3");
  return cached;
}
export const script = (name) => path.join(ROOT, "services", name);
