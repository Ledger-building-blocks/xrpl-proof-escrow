/* Round 80: an error is only a claim. A second, outside review pointed out that retry decisions leaned on the wording
   of error messages. Followed up, that turned into a way to pay twice with an honest server: the xrpl library reports
   "the latest ledger is past this transaction's LastLedgerSequence" WITHOUT looking the transaction up, and a payment
   can land in the very last ledger it was allowed in. Read as "never applied", it gets sent again.
   Now every submit asks the validated ledger about the exact transaction before it says what happened.
   "BLOCKED" is good. */
import fs from "node:fs";
import * as xrpl from "xrpl";
import * as pgp from "../blocks/proof-gated-payout.js";
const results = [], controls = [];
async function attack(a, n, fn) { let v; try { v = (await fn()) ? "GOT THROUGH" : "BLOCKED"; } catch (e) { v = "BLOCKED"; if (process.env.WHY) console.log("   why: " + e.message); } results.push(v); console.log(`${v === "BLOCKED" ? "✓ BLOCKED    " : "✗ GOT THROUGH"}  [${a}] ${n}`); }
async function control(n, fn) { let ok = false; try { ok = !!(await fn()); } catch (e) { console.log("   why: " + e.message); } controls.push(ok); console.log(`${ok ? "✓ WORKS      " : "✗ BROKEN     "}  [honest] ${n}`); }
const W = () => xrpl.Wallet.generate();
const LIB = last => `The latest ledger sequence ${last + 1} is greater than the transaction's LastLedgerSequence (${last}).\nPreliminary result: tesSUCCESS`;

/* ---- proof-gated payout: the same thing where it costs money ---- */
function payoutWorld(says, landedCode) {
  const issuer = W().address, partner = W().address, paid = []; let seq = 5, first = true;
  const NFT = "000B0000" + Buffer.from(xrpl.decodeAccountID(issuer)).toString("hex").toUpperCase() + "00001B59" + "00000001";
  const c = { autofill: async tx => ({ ...tx, Fee: "12", Sequence: seq++, LastLedgerSequence: 99 }),
    request: async q => q.command === "account_nfts" ? { result: { account_nfts: [{ NFTokenID: NFT, NFTokenTaxon: 7001, Issuer: issuer, URI: xrpl.convertStringToHex(JSON.stringify({ id: "D-1", pa: partner, s: 0 })) }] } }
      : q.command === "account_tx" ? { result: { transactions: [] } }   // the server's history hasn't caught up
      : q.command === "tx" ? (() => { const t = paid.find(p => p.hash === q.transaction); if (!t || !landedCode) { const e = new Error("txnNotFound"); throw e; } return { result: { hash: t.hash, validated: true, meta: { TransactionResult: landedCode } } }; })()
      : q.command === "ledger" ? { result: { ledger_index: 100, validated: true, ledger: { ledger_index: 100, close_time: Math.floor(Date.now() / 1000) - 946684800 } } } : (() => { throw new Error("not mocked"); })(),
    submitAndWait: async blob => { const hash = xrpl.hashes.hashSignedTx(blob); if (first) { first = false; if (landedCode) paid.push({ hash }); throw new Error(says); } paid.push({ hash }); return { result: { hash, validated: true, meta: { TransactionResult: "tesSUCCESS" } } }; } };
  const o = { payoutLimit: { asset: "XRP", max: 1e9 }, proofIssuer: issuer, confirm: async () => true, claims: new pgp.ProofClaims() };
  const sign = w => pgp.presignPayout(c, w, { destination: partner, amount: "1000000", proofNftId: NFT });
  return { c, o, sign, paid };
}
await attack("paid twice", "A payout lands in its last allowed ledger, the library says it expired, and a fresh payment for the same delivery is settled", async () => {
  const w = payoutWorld(LIB(99), "tesSUCCESS"), p = W(); try { await pgp.settlePayout(w.c, await w.sign(p), w.o); } catch (_) {} try { await pgp.settlePayout(w.c, await w.sign(p), w.o); } catch (_) {} return w.paid.length !== 1; });
await attack("paid twice", "That landed payout is reported to the caller as failed", async () => { const w = payoutWorld(LIB(99), "tesSUCCESS"), a = await w.sign(W()); return (await pgp.settlePayout(w.c, a, w.o)) !== a.hash; });
await attack("paid twice", "An error worded like a refusal (tefPAST_SEQ) frees the proof while the first payout is still unaccounted for", async () => {
  const w = payoutWorld("tefPAST_SEQ", null), p = W(); w.c.request = (orig => async q => q.command === "ledger" ? { result: { ledger_index: 90, validated: true, ledger: { ledger_index: 90, close_time: Math.floor(Date.now() / 1000) - 946684800 } } } : orig(q))(w.c.request);
  try { await pgp.settlePayout(w.c, await w.sign(p), w.o); } catch (_) {} try { await pgp.settlePayout(w.c, await w.sign(p), w.o); } catch (_) {} return w.paid.length !== 0; });

/* ---- honest use ---- */
await control("A payout that definitely never applied frees the proof, so a new payment can be settled", async () => { const w = payoutWorld(LIB(99), null), p = W(); let failed = false; try { await pgp.settlePayout(w.c, await w.sign(p), w.o); } catch (e) { failed = e.notApplied === true; } return failed && !!(await pgp.settlePayout(w.c, await w.sign(p), w.o)) && w.paid.length === 1; });
await control("Every block that submits carries the same check, word for word", async () => {
  const texts = fs.readdirSync(new URL("../blocks/", import.meta.url)).filter(f => f.endsWith(".js")).map(f => fs.readFileSync(new URL("../blocks/" + f, import.meta.url), "utf8")).filter(s => s.includes("async function afterError("))
    .map(s => s.slice(s.indexOf("async function afterError("), s.indexOf("look it up before retrying)`; throw e;\n}", s.indexOf("async function afterError("))));
  return texts.length >= 1 && new Set(texts).size === 1 && !fs.readdirSync(new URL("../blocks/", import.meta.url)).some(f => f.endsWith(".js") && /LastLedgerSequence\/i\.test/.test(fs.readFileSync(new URL("../blocks/" + f, import.meta.url), "utf8"))); });

const through = results.filter(r => r !== "BLOCKED").length, broken = controls.filter(c => !c).length;
console.log(`\nRound 80 (payouts): ${results.length} attacks: ${results.length - through} blocked, ${through} got through · ${controls.length} honest checks: ${controls.length - broken} work`);
if (through || broken) process.exit(1);
