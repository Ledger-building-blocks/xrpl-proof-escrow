/* Round 47: reused delivery photos. Real pattern copied: aid-fraud audits repeatedly find the same photo filed as proof
   for different deliveries, often recompressed, brightened, cropped a little or mirrored so it doesn't look identical.
   An exact file hash changes with any of those edits; a visual fingerprint doesn't. "BLOCKED" is good. */
import * as xrpl from "xrpl";
import * as pod from "../blocks/proof-of-delivery.js";
import * as escrow from "../blocks/proof-escrow.js";
const results = [], controls = [];
async function attack(a, n, fn) { let v; try { v = (await fn()) ? "GOT THROUGH" : "BLOCKED"; } catch (e) { v = "BLOCKED"; if (process.env.WHY) console.log("   why: " + e.message); } results.push(v); console.log(`${v === "BLOCKED" ? "✓ BLOCKED    " : "✗ GOT THROUGH"}  [${a}] ${n}`); }
async function control(n, fn) { let ok = false; try { ok = !!(await fn()); } catch (e) { console.log("   why: " + e.message); } controls.push(ok); console.log(`${ok ? "✓ WORKS      " : "✗ BROKEN     "}  [honest] ${n}`); }
const org = xrpl.Wallet.generate().address, partner = xrpl.Wallet.generate().address;
/* an 8x8 grey "photo" and its visual fingerprint (above/below average brightness, 64 bits) */
const photo = seed => Array.from({ length: 64 }, (_, i) => (Math.sin(i * 1.7 + seed) * 0.5 + 0.5) * 200 + ((i * 37 + seed * 11) % 23));
const brighten = (p, k) => p.map(v => Math.min(255, v * k + 3));
const mirror = p => p.map((_, i) => p[Math.floor(i / 8) * 8 + 7 - (i % 8)]);
const nudge = (p, n) => { const q = [...p], avg = q.reduce((s, v) => s + v, 0) / 64; let done = 0; for (let i = 0; i < 64 && done < n; i++) if (Math.abs(q[i] - avg) < 25) { q[i] = 2 * avg - q[i]; done++; } return q; };
const fp = p => pod.photoFingerprint(p);
const nft = (rec, i) => ({ NFTokenID: "00" + String(i).padStart(62, "0"), Issuer: org, NFTokenTaxon: 7001, URI: xrpl.convertStringToHex(JSON.stringify(rec)) });
const ledgerOf = recs => ({ async request(q) { if (q.command === "account_nfts") return { result: { account_nfts: recs.map(nft) } }; if (q.command === "account_tx") return { result: { transactions: [] } }; throw new Error("unexpected " + q.command); } });
const rec = (id, f, ph) => ({ t: "pod", id, pa: partner, v: 5000, ph: ph || (Math.random().toString(16).slice(2) + "0".repeat(32)).slice(0, 32), ah: f, s: 0 });
const passes = recs => escrow.checkDelivery(ledgerOf(recs), { requirePhoto: false, deliveryId: "DLV-2", proofIssuer: org, partner, confirm: async () => true }).then(r => { if (process.env.WHY) console.log("   " + r.reason); return r.ok; });
const base = photo(3);

await attack("photo reuse", "Same photo, re-saved (different file hash, same picture) for a second delivery", async () => passes([rec("DLV-1", fp(base)), rec("DLV-2", fp(base))]));
await attack("photo reuse", "Same photo brightened 10% for the second delivery", async () => passes([rec("DLV-1", fp(base)), rec("DLV-2", fp(brighten(base, 1.1)))]));
await attack("photo reuse", "Same photo with a few small edits (3 of 64 fingerprint bits change)", async () => passes([rec("DLV-1", fp(base)), rec("DLV-2", fp(nudge(base, 3)))]));
await attack("photo reuse", "Same photo mirrored left-to-right", async () => passes([rec("DLV-1", fp(base)), rec("DLV-2", fp(mirror(base)))]));
await attack("photo reuse", "Second proof simply leaves the fingerprint out", async () => passes([rec("DLV-1", fp(base)), rec("DLV-2", undefined)]));
await attack("photo reuse", "Fingerprint written in the page's 'high.low' form to dodge a format-only comparison", async () => {
  const f = fp(base), dotted = parseInt(f.slice(0, 8), 16).toString(16) + "." + parseInt(f.slice(8), 16).toString(16);
  return passes([rec("DLV-1", f), rec("DLV-2", dotted)]); });

await control("Two genuinely different delivery photos both pass", async () => (await passes([rec("DLV-1", fp(photo(3))), rec("DLV-2", fp(photo(9)))])) && (await passes([rec("DLV-1", fp(photo(40))), rec("DLV-2", fp(photo(77)))])));
await control("buildProofRecord stores the fingerprint and the record still fits the 256-byte limit", async () => {
  const r = await pod.buildProofRecord({ deliveryId: "DLV-123456", partner, profile: "bulk", goods: "water", value: 5000, photoBytes: new Uint8Array([1, 2, 3]), photoFingerprint: fp(base), confirmations: [{ type: "recipient_code" }], verifyConfirmation: () => true });
  return r.ah === fp(base) && pod.recordToUri(r).length <= 512; });
const t = results.filter(v => v !== "BLOCKED").length, b = controls.filter(x => !x).length;
console.log(`\n${results.length} round-47 attacks: ${results.length - t} blocked, ${t} got through · ${controls.length} honest checks: ${controls.length - b} work`);
if (t || b) process.exitCode = 1;
