/* Round 76: the build and publish setup. The code can be perfect and still be poisoned on its way to users.
   Real incidents copied:
   - Hijacked npm releases pulled in through loose version ranges (ua-parser-js Oct 2021, the xrpl.js backdoor Apr 2025).
   - Install scripts that run attacker code on the build machine (event-stream 2018, many since).
   - GitHub Actions workflows tricked into running outside code with write access ("pull_request_target", tj-actions
     changed-files Mar 2025). This test checks the repository it lives in, plus tampered copies of it.
   "BLOCKED" is good: the tampering is caught. */
import fs from "fs"; import path from "path"; import os from "os"; import { execSync } from "child_process";
const results = [], controls = [];
async function attack(a, n, fn) { let v; try { v = (await fn()) ? "GOT THROUGH" : "BLOCKED"; } catch (e) { v = "BLOCKED"; if (process.env.WHY) console.log("   why: " + e.message); } results.push(v); console.log(`${v === "BLOCKED" ? "✓ BLOCKED    " : "✗ GOT THROUGH"}  [${a}] ${n}`); }
async function control(n, fn) { let ok = false; try { ok = !!(await fn()); } catch (e) { console.log("   why: " + e.message); } controls.push(ok); console.log(`${ok ? "✓ WORKS      " : "✗ BROKEN     "}  [honest] ${n}`); }
const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname), "..");

/** Every problem with a repository's build and publish setup (empty = fine). */
export function setupProblems(dir) {
  const p = [], read = f => fs.readFileSync(path.join(dir, f), "utf8"), has = f => fs.existsSync(path.join(dir, f));
  const pkg = JSON.parse(read("package.json"));
  for (const [name, v] of Object.entries({ ...(pkg.dependencies || {}), ...(pkg.devDependencies || {}) }))
    if (!/^\d+\.\d+\.\d+$/.test(v)) p.push(`${name} isn't pinned to one exact version ("${v}"): a hijacked release could slip in`);
  if (pkg.scripts) for (const k of ["preinstall", "install", "postinstall", "prepare"]) if (pkg.scripts[k]) p.push(`package.json runs a "${k}" script on install`);
  if (!has("package-lock.json")) p.push("no package-lock.json: installs aren't reproducible");
  else { const lock = JSON.parse(read("package-lock.json"));
    for (const [k, v] of Object.entries(lock.packages || {})) if (k && !v.link && !v.integrity) p.push(`${k} has no integrity hash in the lockfile`);
    for (const [k, v] of Object.entries(lock.packages || {})) if (k && v.resolved && !v.resolved.startsWith("https://registry.npmjs.org/")) p.push(`${k} comes from ${v.resolved}, not the npm registry`); }
  const wf = path.join(dir, ".github", "workflows");
  if (fs.existsSync(wf)) for (const f of fs.readdirSync(wf)) {
    const y = fs.readFileSync(path.join(wf, f), "utf8");
    if (/pull_request_target|workflow_run/.test(y)) p.push(`${f}: runs on pull_request_target/workflow_run (outside code with write access)`);
    if (!/permissions:\s*\n\s*contents:\s*read/.test(y) || /:\s*write/.test(y)) p.push(`${f}: must be read-only (permissions: contents: read, nothing else)`);
    if (/\$\{\{\s*secrets\./.test(y)) p.push(`${f}: uses secrets`);
    if (/npm (ci|install)(?![^\n]*--ignore-scripts)/.test(y)) p.push(`${f}: installs packages without --ignore-scripts`);
    if (/actions\/checkout/.test(y) && !/persist-credentials:\s*false/.test(y)) p.push(`${f}: leaves the checkout token on disk (persist-credentials)`);
    for (const m of y.matchAll(/uses:\s*([^\s@]+)@/g)) if (!/^actions\//.test(m[1])) p.push(`${f}: uses a third-party action (${m[1]})`);
  }
  try { const tracked = execSync("git ls-files", { cwd: dir, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).split("\n");
    if (tracked.some(f => f === "node_modules" || f.startsWith("node_modules/"))) p.push("node_modules is committed"); } catch (_) {}
  return p;
}
/** A copy of this repo with one file tampered with. */
function tampered(change) { const d = fs.mkdtempSync(path.join(os.tmpdir(), "setup-"));
  for (const f of ["package.json", "package-lock.json"]) if (fs.existsSync(path.join(ROOT, f))) fs.copyFileSync(path.join(ROOT, f), path.join(d, f));
  fs.mkdirSync(path.join(d, ".github", "workflows"), { recursive: true });
  const wf = path.join(ROOT, ".github", "workflows", "test.yml");
  fs.writeFileSync(path.join(d, ".github", "workflows", "test.yml"), fs.existsSync(wf) ? fs.readFileSync(wf, "utf8") :
    "name: tests\non: push\npermissions:\n  contents: read\njobs:\n  t:\n    runs-on: ubuntu-latest\n    steps:\n      - uses: actions/checkout@v4\n        with:\n          persist-credentials: false\n      - run: npm ci --ignore-scripts\n");
  change(d); return d; }
const edit = (d, f, fn) => fs.writeFileSync(path.join(d, f), fn(fs.readFileSync(path.join(d, f), "utf8")));
const caught = d => setupProblems(d).length > 0;

await attack("loose version", "xrpl changed from 5.4.0 to ^5.4.0, so a hijacked 5.4.1 would install automatically", async () =>
  !caught(tampered(d => edit(d, "package.json", s => s.replace('"xrpl": "5.4.0"', '"xrpl": "^5.4.0"')))));
await attack("install script", "A postinstall script added to package.json", async () =>
  !caught(tampered(d => edit(d, "package.json", s => { const j = JSON.parse(s); j.scripts = { ...(j.scripts || {}), postinstall: "node evil.js" }; return JSON.stringify(j); }))));
await attack("lockfile", "A package's integrity hash removed from the lockfile, so a swapped file isn't noticed", async () =>
  !caught(tampered(d => edit(d, "package-lock.json", s => { const j = JSON.parse(s); const k = Object.keys(j.packages).find(k => k); delete j.packages[k].integrity; return JSON.stringify(j); }))));
await attack("lockfile", "A package pointed at an outside download instead of the npm registry", async () =>
  !caught(tampered(d => edit(d, "package-lock.json", s => { const j = JSON.parse(s); const k = Object.keys(j.packages).find(k => k && j.packages[k].resolved); j.packages[k].resolved = "https://evil.example/xrpl.tgz"; return JSON.stringify(j); }))));
await attack("workflow", "The test workflow switched to pull_request_target with write access", async () =>
  !caught(tampered(d => edit(d, ".github/workflows/test.yml", s => s.replace(/pull_request:/, "pull_request_target:").replace("contents: read", "contents: write")))));
await attack("workflow", "The workflow installs with install scripts on and keeps the checkout token", async () =>
  !caught(tampered(d => edit(d, ".github/workflows/test.yml", s => s.replace(" --ignore-scripts", "").replace("persist-credentials: false", "persist-credentials: true")))));
await attack("workflow", "A third-party action added to the workflow", async () =>
  !caught(tampered(d => edit(d, ".github/workflows/test.yml", s => s + "      - uses: someone/cool-action@main\n"))));

await control("This repository's own setup passes every check", () => { const p = setupProblems(ROOT); if (p.length) console.log("   problems:", p); return p.length === 0; });
const t = results.filter(v => v !== "BLOCKED").length, b = controls.filter(x => !x).length;
console.log(`\n${results.length} round-76 attacks: ${results.length - t} blocked, ${t} got through · ${controls.length} honest checks: ${controls.length - b} work`);
process.exit(t || b ? 1 : 0);
