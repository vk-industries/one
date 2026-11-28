// Re-computes which entries of package-lock.json are still reachable after dependencies were removed from package.json.
// (npm itself would do this with `npm install`, but that needs network access.)  Usage: node scripts/prune-lock.mjs
import { readFileSync, writeFileSync } from "node:fs";

const pkg = JSON.parse(readFileSync("package.json", "utf8"));
const lock = JSON.parse(readFileSync("package-lock.json", "utf8"));
const P = lock.packages;

P[""].dependencies = pkg.dependencies;
if (!pkg.devDependencies) delete P[""].devDependencies;
P[""].name = pkg.name; P[""].version = pkg.version;
if (pkg.engines) P[""].engines = pkg.engines;

const resolve = (from, name) => {
  let base = from;
  for (;;) {
    const cand = `${base ? base + "/" : ""}node_modules/${name}`;
    if (P[cand]) return cand;
    if (!base) return null;
    const i = base.lastIndexOf("/node_modules/");
    base = i === -1 ? "" : base.slice(0, i);
  }
};

const keep = new Set([""]);
const queue = [""];
while (queue.length) {
  const cur = queue.pop();
  const e = P[cur];
  const deps = { ...e.dependencies, ...e.optionalDependencies };
  for (const [n, meta] of Object.entries(e.peerDependencies || {})) if (!(e.peerDependenciesMeta?.[n]?.optional)) deps[n] = meta;
  for (const name of Object.keys(deps)) {
    const r = resolve(cur, name);
    if (r && !keep.has(r)) { keep.add(r); queue.push(r); }
  }
}
const before = Object.keys(P).length;
for (const k of Object.keys(P)) if (!keep.has(k)) delete P[k];
writeFileSync("package-lock.json", JSON.stringify(lock, null, 2) + "\n");
console.log(`lockfile: ${before} → ${Object.keys(P).length} packages`);
