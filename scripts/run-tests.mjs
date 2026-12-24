// SPDX-License-Identifier: Apache-2.0
/* Runs every test file, counts what actually ran, and refuses to pass if the README claims different numbers.
   This is what `npm test` runs. The counts in the README are therefore checked on every run, by the same run that
   produces them, so they can't quietly fall behind the tests.

     node scripts/run-tests.mjs           run everything; fail on any failure or on a README number that is off
     node scripts/run-tests.mjs --write   run everything, then put the real numbers into the README

   An attack counts when a test prints "✓ BLOCKED". An honest-use check counts when a test prints "✓ WORKS". */
import fs from "node:fs";
import { spawnSync } from "node:child_process";
const root = new URL("../", import.meta.url), write = process.argv.includes("--write");
const FIRST = ["pages.test.js", "boundaries.test.js", "blocks.test.js"];
const natural = (a, b) => a.localeCompare(b, "en", { numeric: true });
const all = fs.readdirSync(new URL("test/", root)).filter(f => f.endsWith(".test.js"));
const files = [...FIRST.filter(f => all.includes(f)), ...all.filter(f => !FIRST.includes(f)).sort(natural)];
let attacks = 0, honest = 0;
for (const f of files) {
  const r = spawnSync(process.execPath, ["test/" + f], { cwd: root, encoding: "utf8", maxBuffer: 1 << 28 });
  const out = (r.stdout || "") + (r.stderr || "");
  process.stdout.write(out);
  if (r.status !== 0) { console.error(`\nFAILED: test/${f} (exit ${r.status === null ? r.signal : r.status})`); process.exit(1); }
  if (/^\s*✗/m.test(out)) { console.error(`\nFAILED: test/${f} printed a ✗ line (an attack got through or a check broke)`); process.exit(1); }
  attacks += (out.match(/✓ BLOCKED/g) || []).length; honest += (out.match(/✓ WORKS/g) || []).length;
}
console.log(`\n${files.length} test files · ${attacks} attacks blocked · ${honest} honest-use checks work`);

// every place the README states one of these numbers
const CLAIMS = [
  [/(\d+)(?= attacks, all blocked)/g, attacks, "attacks"],
  [/(\d+)(?= checks that honest use)/g, honest, "honest-use checks"],
  [/(\d+)(?= honest checks)/g, honest, "honest-use checks"],
];
const readmeUrl = new URL("README.md", root); let readme = fs.readFileSync(readmeUrl, "utf8"), found = 0; const wrong = [];
for (const [re, real, what] of CLAIMS) readme = readme.replace(re, n => { found++; if (Number(n) !== real) wrong.push(`README says ${n} ${what}, the tests ran ${real}`); return write ? String(real) : n; });
if (!found) { console.error("FAILED: the README no longer states its test counts where this check can find them"); process.exit(1); }
if (write) { fs.writeFileSync(readmeUrl, readme); console.log(wrong.length ? "README updated: " + wrong.join("; ") : "README already matched"); }
else if (wrong.length) { console.error("FAILED: " + wrong.join("; ") + ". Run `node scripts/run-tests.mjs --write` and commit the README."); process.exit(1); }
else console.log("README counts match what ran.");
