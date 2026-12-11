/* Round 28: the organization sabotages its own escrow by handing the checkers shares that don't open it. After the
   partner delivers, the approvals can't release the money, and the organization takes it back at the refund date.
   "BLOCKED" is good: the checkers must be able to catch this BEFORE the partner delivers. */
import * as pe from "../blocks/proof-escrow.js";
const results = [], controls = [];
async function attack(a, n, fn) { let v; try { v = (await fn()) ? "GOT THROUGH" : "BLOCKED"; } catch (e) { v = "BLOCKED"; } results.push(v); console.log(`${v === "BLOCKED" ? "✓ BLOCKED    " : "✗ GOT THROUGH"}  [${a}] ${n}`); }
async function control(n, fn) { let ok = false; try { ok = !!(await fn()); } catch (_) {} controls.push(ok); console.log(`${ok ? "✓ WORKS      " : "✗ BROKEN     "}  [honest] ${n}`); }
const real = await pe.deal(3, 2), decoy = await pe.deal(3, 2);
await attack("escrow", "Organization gives the checkers shares from a DIFFERENT secret than the escrow's lock (nobody can tell until it's too late)", async () =>
  await pe.sharesOpenCondition(decoy.shares, real.condition, 2));   // got through = the decoy shares look fine
await attack("escrow", "Organization gives one checker a garbage share (2 of 3 must then be exactly the right two)", async () => {
  const s = [{ ...real.shares[0], y: "00".repeat(32) }, real.shares[1], real.shares[2]];
  return (await pe.sharesOpenCondition(s, real.condition, 2, { everyGroup: true }));
});
await control("Real shares open the escrow's lock, from every pair of checkers", async () => pe.sharesOpenCondition(real.shares, real.condition, 2, { everyGroup: true }));
const t = results.filter(v => v !== "BLOCKED").length, b = controls.filter(x => !x).length;
console.log(`\n${results.length} round-28 attacks: ${results.length - t} blocked, ${t} got through · ${controls.length} honest checks: ${controls.length - b} work`);
if (t || b) process.exitCode = 1;
