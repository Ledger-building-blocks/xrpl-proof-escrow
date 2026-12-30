/* Round 79: "paid" and "done" must mean final, and a payment must be checked at the moment it is paid.
   An outside review pointed at three things, and each one was reproduced before it was fixed:
   - the proof-gated payout checked a payment in one step and paid it in another, with nothing tying the two together,
     so two payments for one delivery could both pass the check before either landed (the classic double-withdrawal
     race: checked twice, paid twice), and an unchecked or swapped payment could be settled;
   - a treasury release was reported as done on the server's first answer, which is only a forecast: the transaction
     can still fail, and a "try again later" answer can still go through;
   - a submit answer that didn't come from a validated ledger was read as final.
   "BLOCKED" is good. */
import * as xrpl from "xrpl";
import * as pgp from "../blocks/proof-gated-payout.js";
const results = [], controls = [];
async function attack(a, n, fn) { let v; try { v = (await fn()) ? "GOT THROUGH" : "BLOCKED"; } catch (e) { v = "BLOCKED"; if (process.env.WHY) console.log("   why: " + e.message); } results.push(v); console.log(`${v === "BLOCKED" ? "✓ BLOCKED    " : "✗ GOT THROUGH"}  [${a}] ${n}`); }
async function control(n, fn) { let ok = false; try { ok = !!(await fn()); } catch (e) { console.log("   why: " + e.message); } controls.push(ok); console.log(`${ok ? "✓ WORKS      " : "✗ BROKEN     "}  [honest] ${n}`); }
const W = () => xrpl.Wallet.generate();
const fast = async fn => { const realT = globalThis.setTimeout; globalThis.setTimeout = (f, ms) => realT(f, Math.min(ms || 0, 1)); try { return await fn(); } finally { globalThis.setTimeout = realT; } };

/* ---------- proof-gated payouts: a pretend ledger with one real proof ---------- */
function world({ submit } = {}) {
  const issuer = W().address, partner = W().address, paid = []; let seq = 5;
  const nftFor = n => "000B0000" + Buffer.from(xrpl.decodeAccountID(issuer)).toString("hex").toUpperCase() + "00001B59" + String(n).padStart(8, "0");
  const NFT = nftFor(1), NFT2 = nftFor(2);
  const c = {
    autofill: async tx => ({ ...tx, Fee: "12", Sequence: seq++, LastLedgerSequence: 2000 }),
    request: async q => q.command === "account_nfts" ? { result: { account_nfts: [NFT, NFT2].map(id => ({ NFTokenID: id, NFTokenTaxon: 7001, Issuer: issuer, URI: xrpl.convertStringToHex(JSON.stringify({ id: "D-" + id.slice(-2), pa: partner, s: 0 })) })) } }
      : q.command === "account_tx" ? { result: { transactions: paid.filter(t => t.Account === q.account || t.Destination === q.account).map(t => ({ tx_json: t, meta: { TransactionResult: "tesSUCCESS" }, validated: true })) } }
      : q.command === "ledger" ? { result: { ledger_index: 1990, validated: true, ledger: { ledger_index: 1990, close_time: Math.floor(Date.now() / 1000) - 946684800 } } }
      : (() => { throw new Error("not mocked " + q.command); })(),
    submitAndWait: async blob => { if (submit) { const r = await submit(blob, paid); if (r) return r; } paid.push(xrpl.decode(blob)); return { result: { hash: xrpl.hashes.hashSignedTx(blob), validated: true, meta: { TransactionResult: "tesSUCCESS" } } }; } };
  const opt = () => ({ payoutLimit: { asset: "XRP", max: 1e9 }, proofIssuer: issuer, confirm: async () => true, claims: pgp.ProofClaims ? new pgp.ProofClaims() : undefined });
  const sign = (w, proof = NFT, to = partner) => pgp.presignPayout(c, w, { destination: to, amount: "1000000", proofNftId: proof });
  return { c, opt, sign, paid, partner, NFT, NFT2 };
}
const settleAll = async (c, list, o) => (await Promise.allSettled(list.map(p => pgp.settlePayout(c, p, o)))).filter(r => r.status === "fulfilled").length;

await attack("paid twice", "One payer signs two payments for the same delivery; both are sent to be paid at the same moment", async () => {
  const w = world(), p = W(), o = w.opt(); await settleAll(w.c, [await w.sign(p), await w.sign(p)], o); return w.paid.length !== 1; });
await attack("paid twice", "Two funders each sign a payment for the same delivery; the facilitator settles both at the same moment", async () => {
  const w = world(), o = w.opt(); await settleAll(w.c, [await w.sign(W()), await w.sign(W())], o); return w.paid.length !== 1; });
await attack("paid twice", "Both payments were checked (both pass) before either was paid, then paid one after the other", async () => {
  const w = world(), o = w.opt(), a = await w.sign(W()), b = await w.sign(W());
  const va = await pgp.verifyPayout(w.c, a, o), vb = await pgp.verifyPayout(w.c, b, o);
  if (va.ok && vb.ok) for (const p of [a, b]) try { await pgp.settlePayout(w.c, p, o); } catch (_) {}
  return w.paid.length !== 1; });
await attack("paid twice", "The connection drops after the payment is sent; the facilitator settles a fresh payment for the same proof", async () => {
  let first = true; const w = world({ submit: async (blob, paid) => { if (first) { first = false; paid.push(xrpl.decode(blob)); throw new Error("WebSocket closed"); } } }), o = w.opt();
  const p = W(); try { await pgp.settlePayout(w.c, await w.sign(p), o); } catch (_) {}
  w.paid.length = 0; w.paid.hidden = true;   // the server hasn't caught up: the first payment isn't in its history yet
  try { await pgp.settlePayout(w.c, await w.sign(p), o); } catch (_) {} return w.paid.length !== 0; });
await attack("unchecked", "A signed payment that was never checked against any proof is handed straight to settle", async () => {
  const w = world(), p = W(), blob = p.sign({ TransactionType: "Payment", Account: p.address, Destination: W().address, Amount: "999", Fee: "12", Sequence: 1, LastLedgerSequence: 9 }).tx_blob;
  try { await pgp.settlePayout(w.c, { blob }); } catch (_) {} try { await pgp.settlePayout(w.c, { blob, proofNftId: w.NFT }, w.opt()); } catch (_) {} return w.paid.length !== 0; });
await attack("unchecked", "A payment passes the check, then is swapped for one to a different account before it is paid", async () => {
  const w = world(), o = w.opt(), p = W(), a = await w.sign(p); if (!(await pgp.verifyPayout(w.c, a, o)).ok) return false;
  a.blob = p.sign({ TransactionType: "Payment", Account: p.address, Destination: W().address, Amount: "1000000", Fee: "12", Sequence: 9, LastLedgerSequence: 2000 }).tx_blob;
  try { await pgp.settlePayout(w.c, a, o); } catch (_) {} return w.paid.length !== 0; });
await attack("unchecked", "The payment object changes its contents between the check and the send (a getter that answers differently the second time)", async () => {
  const w = world(), o = w.opt(), p = W(), good = await w.sign(p), evil = p.sign({ TransactionType: "Payment", Account: p.address, Destination: W().address, Amount: "5", Fee: "12", Sequence: 9, LastLedgerSequence: 2000 }).tx_blob;
  let n = 0; const tricky = { proofNftId: w.NFT, get blob() { return n++ === 0 ? good.blob : evil; } };
  try { await pgp.settlePayout(w.c, tricky, o); } catch (_) {} return w.paid.some(t => t.Destination !== w.partner); });
await attack("unchecked", "Settle is called with no outside confirmation check configured", async () => {
  const w = world(); try { await pgp.settlePayout(w.c, await w.sign(W()), { payoutLimit: { asset: "XRP", max: 1e9 }, proofIssuer: "x" }); } catch (_) {} return w.paid.length !== 0; });
await attack("unchecked", "A signed payment with no expiry, so it could be held and sent months later", async () => {
  const w = world(), p = W(), o = w.opt(), tx = { TransactionType: "Payment", Account: p.address, Destination: w.partner, Amount: "1000000", Fee: "12", Sequence: 1, InvoiceID: await pgp.invoiceIdFor(w.NFT) };
  return (await pgp.verifyPayout(w.c, { blob: p.sign(tx).tx_blob, proofNftId: w.NFT }, o)).ok; });
await attack("not final", "The server answers before the payout is in a validated ledger: reported as paid", async () => {
  const w = world({ submit: async blob => ({ result: { hash: xrpl.hashes.hashSignedTx(blob), validated: false, meta: { TransactionResult: "tesSUCCESS" } } }) });
  let e; try { await pgp.settlePayout(w.c, await w.sign(W()), w.opt()); return true; } catch (x) { e = x; } return !e.unknownOutcome || !/^[0-9A-F]{64}$/.test(e.hash); });
await attack("not final", "After that not-final answer, a second payment for the same proof is settled (the first may still land)", async () => {
  let n = 0; const w = world({ submit: async blob => n++ === 0 ? { result: { hash: "X", validated: false, meta: { TransactionResult: "tesSUCCESS" } } } : null }), o = w.opt(), p = W();
  try { await pgp.settlePayout(w.c, await w.sign(p), o); } catch (_) {} try { await pgp.settlePayout(w.c, await w.sign(p), o); } catch (_) {} return w.paid.length !== 0; });
await attack("not final", "Escrow lock and escrow release answered from a ledger that isn't validated: reported as done", async () => {
  const c = { autofill: async t => ({ ...t, Fee: "12", Sequence: 3, LastLedgerSequence: 99 }), submitAndWait: async () => ({ result: { hash: "H", validated: false, meta: { TransactionResult: "tesSUCCESS" } } }) };
  const cond = await pgp.makeCondition(); let got = 0;
  try { await pgp.lockEscrow(c, W(), { destination: W().address, amount: "10", condition: cond.condition }); got++; } catch (_) {}
  try { await pgp.releaseEscrow(c, W(), { owner: W().address, sequence: 3, ...cond }); got++; } catch (_) {} return got; });
await attack("not final", "The settled hash is whatever the server says it is, not the hash of the payment that was sent", async () => {
  const w = world({ submit: async (blob, paid) => { paid.push(xrpl.decode(blob)); return { result: { hash: "AB".repeat(32), validated: true, meta: { TransactionResult: "tesSUCCESS" } } }; } });
  const a = await w.sign(W()); return (await pgp.settlePayout(w.c, a, w.opt())) !== a.hash; });

/* ---------- honest use ---------- */
await control("A checked payout is paid once and returns the hash of the payment that was sent", async () => { const w = world(), a = await w.sign(W()); return (await pgp.settlePayout(w.c, a, w.opt())) === a.hash && w.paid.length === 1; });
await control("Two different deliveries are each paid, even at the same moment", async () => { const w = world(), o = w.opt(); return (await settleAll(w.c, [await w.sign(W(), w.NFT), await w.sign(W(), w.NFT2)], o)) === 2 && w.paid.length === 2; });
await control("A payout the ledger turns down for good frees the proof, so a corrected payment can be paid", async () => {
  let n = 0; const w = world({ submit: async blob => n++ === 0 ? { result: { hash: xrpl.hashes.hashSignedTx(blob), validated: true, meta: { TransactionResult: "tecUNFUNDED_PAYMENT" } } } : null }), o = w.opt(), p = W();
  let failed = false; try { await pgp.settlePayout(w.c, await w.sign(p), o); } catch (e) { failed = /tecUNFUNDED/.test(e.message); }
  return failed && !!(await pgp.settlePayout(w.c, await w.sign(p), o)) && w.paid.length === 1; });
await control("A payment that fails the check is refused with the reason, and the proof stays free", async () => { const w = world(), o = w.opt(); let why = "";
  try { await pgp.settlePayout(w.c, await w.sign(W(), w.NFT, W().address), o); } catch (e) { why = e.message; } return /proof names/.test(why) && !!(await pgp.settlePayout(w.c, await w.sign(W()), o)); });

const through = results.filter(r => r !== "BLOCKED").length, broken = controls.filter(c => !c).length;
console.log(`\nRound 79 (payouts): ${results.length} attacks: ${results.length - through} blocked, ${through} got through · ${controls.length} honest checks: ${controls.length - broken} work`);
if (through || broken) process.exit(1);
