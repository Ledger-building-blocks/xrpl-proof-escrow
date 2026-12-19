/* Round 56: one release secret, two escrows. Real pattern copied: signature/approval replay, where one approval is
   accepted for something it was never given for (Nomad 2022 and many "replay" bugs). Checkers publish their shares of an
   escrow's secret on the ledger; once enough have, anyone can rebuild it. If the organization locked a second escrow
   with the SAME secret (by a race, by mistake or on purpose for an insider "partner"), that escrow can be released by
   anyone, with no delivery checked. "BLOCKED" is good. */
import * as xrpl from "xrpl";
import * as pe from "../blocks/proof-escrow.js";
const results = [], controls = [];
async function attack(a, n, fn) { let v; try { v = (await fn()) ? "GOT THROUGH" : "BLOCKED"; } catch (e) { v = "BLOCKED"; if (process.env.WHY) console.log("   why: " + e.message); } results.push(v); console.log(`${v === "BLOCKED" ? "✓ BLOCKED    " : "✗ GOT THROUGH"}  [${a}] ${n}`); }
async function control(n, fn) { let ok = false; try { ok = !!(await fn()); } catch (e) { console.log("   why: " + e.message); } controls.push(ok); console.log(`${ok ? "✓ WORKS      " : "✗ BROKEN     "}  [honest] ${n}`); }
const W = () => xrpl.Wallet.generate(), org = W().address, partnerA = W().address, insider = W().address, checker = W();
const d = await pe.deal(3, 2), other = await pe.deal(3, 2);
/* fake ledger: the org's open escrows and its past transactions; attest always succeeds */
const ledger = ({ open = [], history = [] }) => ({
  autofill: async t => ({ ...t, Fee: "12", Sequence: 1, LastLedgerSequence: 99999 }), submitAndWait: async () => ({ result: { validated: true, hash: "OK", meta: { TransactionResult: "tesSUCCESS" } } }),
  async request(q) { if (q.command === "ledger_entry") { const e = open.find(x => x.Account === q.escrow.owner && x._seq === q.escrow.seq); if (!e) throw new Error("entryNotFound"); return { result: { node: e } }; }
    if (q.command === "account_objects") return { result: { account_objects: q.account === org ? open : [] } };
    if (q.command === "account_tx") return { result: { transactions: q.account === org ? history : [] } }; throw new Error("unexpected " + q.command); } });
const esc = (seq, dest, condition) => ({ LedgerEntryType: "Escrow", Account: org, Destination: dest, Amount: "100000000000", Condition: condition, index: "E" + seq, PreviousTxnLgrSeq: seq, _seq: seq });
const attestA = (L, extra = {}) => pe.attest(L, checker, { owner: org, sequence: 1, share: d.shares[0], proofNft: "00".repeat(32), condition: d.condition, ...extra }).then(() => true);

await attack("one secret, two escrows", "Escrow A (real partner) and escrow B (insider) share one secret; a checker approves A", async () =>
  attestA(ledger({ open: [esc(1, partnerA, d.condition), esc(2, insider, d.condition)] })));
await attack("one secret, two escrows", "Escrow B with A's secret was already finished earlier (so the key is already public)", async () =>
  attestA(ledger({ open: [esc(1, partnerA, d.condition)], history: [{ tx_json: { TransactionType: "EscrowFinish", Account: insider, Owner: org, OfferSequence: 2, Condition: d.condition }, meta: { TransactionResult: "tesSUCCESS" } }] })));
await attack("one secret, two escrows", "A cancelled escrow used the same secret before (its key may have been shared already)", async () =>
  attestA(ledger({ open: [esc(1, partnerA, d.condition)], history: [{ tx_json: { TransactionType: "EscrowCreate", Account: org, Destination: insider, Condition: d.condition, Sequence: 9 }, meta: { TransactionResult: "tesSUCCESS" } }, { tx_json: { TransactionType: "EscrowCreate", Account: org, Destination: partnerA, Condition: d.condition, Sequence: 1 }, meta: { TransactionResult: "tesSUCCESS" } }] })));
await attack("one secret, two escrows", "Checker approves without saying which secret its share belongs to (the escrow could have been swapped)", async () =>
  pe.attest(ledger({ open: [esc(1, partnerA, d.condition)] }), checker, { owner: org, sequence: 1, share: d.shares[0], proofNft: "00".repeat(32) }).then(() => true));
await attack("one secret, two escrows", "The escrow on the ledger has a different secret than the one the checker holds a share for", async () =>
  attestA(ledger({ open: [esc(1, partnerA, other.condition)] })));
await control("One escrow, its own secret: the checker approves", async () => attestA(ledger({ open: [esc(1, partnerA, d.condition), esc(2, insider, other.condition)], history: [{ tx_json: { TransactionType: "EscrowCreate", Account: org, Destination: partnerA, Condition: d.condition, Sequence: 1 }, meta: { TransactionResult: "tesSUCCESS" } }] })));
const t = results.filter(v => v !== "BLOCKED").length, b = controls.filter(x => !x).length;
console.log(`\n${results.length} round-56 attacks: ${results.length - t} blocked, ${t} got through · ${controls.length} honest checks: ${controls.length - b} work`);
if (t || b) process.exitCode = 1;
