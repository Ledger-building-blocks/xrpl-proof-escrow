// SPDX-License-Identifier: Apache-2.0
/* Round 85: five AIs read the escrow and the payout side by side (Dec 30, 2026). Every claim was tried on the code as it
   was before anything was changed; the ones that worked are here, with one more found while fixing them (tickets).
   "BLOCKED" is good: the trick didn't work. */
import * as xrpl from "xrpl";
import * as pe from "../blocks/proof-escrow.js"; import * as pgp from "../blocks/proof-gated-payout.js"; import * as pod from "../blocks/proof-of-delivery.js";
import { quorumClient } from "../blocks/ledger-quorum.js";
const results = [], controls = [];
async function attack(a, n, fn) { let v; try { v = (await fn()) ? "GOT THROUGH" : "BLOCKED"; } catch (e) { v = "GOT THROUGH"; console.log("   crashed: " + e.message); } results.push(v); console.log(`${v === "BLOCKED" ? "✓ BLOCKED    " : "✗ GOT THROUGH"}  [${a}] ${n}`); }
async function control(n, fn) { let ok = false; try { ok = !!(await fn()); } catch (e) { console.log("   why: " + e.message); } controls.push(ok); console.log(`${ok ? "✓ WORKS      " : "✗ BROKEN     "}  [honest] ${n}`); }
const W = () => xrpl.Wallet.generate(), hex = o => xrpl.convertStringToHex(JSON.stringify(o)), memo = o => [{ Memo: { MemoData: hex(o) } }];
const NOW = () => Math.floor(Date.now() / 1000) - 946684800, CUR = 100000;
const no = (r, re) => r.ok === false && re.test(r.reason || "");
const threw = async (p, re) => { try { await p; return false; } catch (e) { return re.test(e.message); } };
let n = 0; const H = () => (++n).toString(16).padStart(64, "0").toUpperCase();

/* A pretend ledger that behaves like the real one: accounts have histories, escrows open and close, proofs burn. */
function world() {
  const hist = [], escrows = [], nfts = []; let seq = 100, serial = 0;
  const add = (tx, meta = {}) => { const e = { tx_json: { ...tx }, hash: H(), ledger_index: CUR - 1, validated: true, meta: { TransactionResult: "tesSUCCESS", ...meta } }; hist.unshift(e); return e; };
  const w = { hist, escrows, nfts, sent: [], fee: "12", time: null, index: CUR,
    lock(owner, dest, { amount = "5000000", condition, m, ticket = 0, days = 30 }) { const s = ticket ? 0 : ++seq, id = ticket || s;
      const e = add({ TransactionType: "EscrowCreate", Account: owner, Destination: dest, Amount: amount, Condition: condition, Sequence: s, ...(ticket ? { TicketSequence: ticket } : {}), Memos: memo(m) });
      escrows.push({ LedgerEntryType: "Escrow", Account: owner, Destination: dest, Amount: amount, Condition: condition, CancelAfter: (w.time ?? NOW()) + days * 86400, PreviousTxnID: e.hash, index: H(), _seq: id }); return id; },
    finish(owner, id) { const i = escrows.findIndex(e => e.Account === owner && e._seq === id), [e] = escrows.splice(i, 1); add({ TransactionType: "EscrowFinish", Account: e.Destination, Owner: owner, OfferSequence: id, Condition: e.Condition, Sequence: 1 }); },
    mint(issuer, rec) { const id = "00080000" + Buffer.from(xrpl.decodeAccountID(issuer)).toString("hex").toUpperCase() + "00001B59" + String(++serial).padStart(8, "0"), URI = hex(rec);
      nfts.push({ NFTokenID: id, NFTokenTaxon: 7001, Issuer: issuer, URI }); add({ TransactionType: "NFTokenMint", Account: issuer, NFTokenTaxon: 7001, URI, Sequence: ++seq }, { nftoken_id: id }); return id; },
    burn(id) { nfts.splice(nfts.findIndex(x => x.NFTokenID === id), 1); },
    pay(from, to, amount, invoice, meta) { add({ TransactionType: "Payment", Account: from, Destination: to, Amount: amount, InvoiceID: invoice, Sequence: ++seq }, { delivered_amount: amount, ...meta }); },
    autofill: async tx => ({ Fee: w.fee, Sequence: ++seq, LastLedgerSequence: w.index + 20, ...tx }),
    submitAndWait: async blob => { const d = xrpl.decode(blob), hash = xrpl.hashes.hashSignedTx(blob); w.sent.push(d); hist.unshift({ tx_json: d, hash, ledger_index: w.index, validated: true, meta: { TransactionResult: "tesSUCCESS", delivered_amount: d.Amount } }); return { result: { hash, validated: true, meta: { TransactionResult: "tesSUCCESS" } } }; },
    async request(q) {
      const page = (list, field, lim) => { const at = Number(q.marker || 0); return { result: { validated: true, [field]: structuredClone(list.slice(at, at + lim)), ...(at + lim < list.length ? { marker: String(at + lim) } : {}) } }; };
      if (q.command === "ledger") return { result: { validated: true, ledger_index: w.index, ledger: { ledger_index: w.index, close_time: w.time ?? NOW() } } };
      if (q.command === "account_nfts") return page(nfts.filter(x => !x.owner || x.owner === q.account).filter(x => x.Issuer === q.account), "account_nfts", w.nftPage || 400);
      if (q.command === "account_tx") { const l = hist.filter(t => [t.tx_json.Account, t.tx_json.Destination, t.tx_json.Owner].includes(q.account)); return page(q.forward ? [...l].reverse() : l, "transactions", q.limit || 200); }
      if (q.command === "account_objects") return page(escrows.filter(e => e.Account === q.account || e.Destination === q.account), "account_objects", 400);
      if (q.command === "ledger_entry") { const e = escrows.find(x => x.Account === q.escrow.owner && x._seq === q.escrow.seq); if (!e) throw Object.assign(new Error("entryNotFound"), { data: { error: "entryNotFound" } }); return { result: { validated: true, node: structuredClone(e) } }; }
      if (q.command === "tx") { const t = hist.find(x => x.hash === q.transaction); if (!t) throw Object.assign(new Error("txnNotFound"), { data: { error: "txnNotFound" } }); return { result: structuredClone(t) }; }
      throw Object.assign(new Error("actNotFound"), { data: { error: "actNotFound" } });
    } };
  return w; }
const org = W(), partner = W().address, issuer = W().address, other = W(), stranger = W().address, V = [W(), W(), W()].map(x => x.address);
const fp = s => pod.photoFingerprint(Array.from({ length: 64 }, (_, i) => (Math.sin(i * 1.7 + s) * 0.5 + 0.5) * 200 + ((i * 37 + s * 11) % 23)));
const rec = (id, s = 3, x = {}) => ({ t: "pod", id, pa: partner, v: 100, ph: String(s).padStart(2, "0").repeat(16), ah: fp(s), s: 0, ...x });
const need = (d, x = {}) => ({ t: "pe", d, pi: issuer, v: V, k: 2, mv: 100, ...x });
const LIM = { asset: "XRP", max: 5 }, check = (w, sequence, o = {}) => pe.checkEscrowDelivery(w, { owner: org.address, sequence, confirm: async () => true, payoutLimit: LIM, ...o });
const D = await pe.deal(3, 2), D2 = await pe.deal(3, 2);
const lockIt = (w, o = {}) => pe.lockForDelivery(w, org, { partner, amount: "5000000", condition: D.condition, requirement: { deliveryId: "D-1", proofIssuer: issuer, verifiers: V, k: 2, minValue: 100 }, ...o });

/* ---------- one secret, one escrow, ever ---------- */
await attack("lock", "New money is locked with the secret of an escrow that was already released: anyone can take it, the secret is public", async () => { const w = world(), s = w.lock(org.address, partner, { condition: D.condition, m: need("D-0") }); w.finish(org.address, s); return !(await threw(lockIt(w), /can't be used/)) || w.sent.length > 0; });
await attack("lock", "The secret of an open escrow, written in small letters, looks new", async () => { const w = world(); w.lock(org.address, partner, { condition: D.condition, m: need("D-0") }); return !(await threw(lockIt(w, { condition: D.condition.toLowerCase() }), /can't be used/)) || w.sent.length > 0; });
await attack("lock", "A payout that needs 4 approvals is locked with 2", async () => { const w = world(); return !(await threw(lockIt(w, { minApprovals: 4 }), /at least 4 approvals/)) || w.sent.length > 0; });
await attack("clock", "This computer's clock is 20 days behind, so a 14-day refund date lands in the past", async () => { const w = world(); w.time = NOW() + 20 * 86400; await lockIt(w, { refundAfterDays: 14 }); return w.sent[0].CancelAfter < w.time + 14 * 86400; });
await attack("clock", "The partner's clock is 20 days behind: a refund date 5 days away looks like plenty of time", async () => { const w = world(); w.time = NOW() + 20 * 86400; const s = w.lock(org.address, partner, { condition: D.condition, m: need("D-1"), days: 5 });
  const r = await pe.checkEscrowTerms(w, { owner: org.address, sequence: s, partner, trustedVerifiers: V }); return !r.problems.some(p => /take the money back/.test(p)); });

/* ---------- one delivery, one payment ---------- */
await attack("double dip", "The second escrow for a delivery that was already paid: the first one was made with a ticket", async () => { const w = world(); w.mint(issuer, rec("D-1")); w.lock(org.address, partner, { condition: D2.condition, m: need("D-1"), ticket: 77 }); w.finish(org.address, 77); const s = w.lock(org.address, partner, { condition: D.condition, m: need("D-1") }); return !no(await check(w, s), /already paid by another escrow \(sequence 77\)/); });
await attack("double dip", "Two open escrows for one delivery, the other one made with a ticket", async () => { const w = world(); w.mint(issuer, rec("D-1")); w.lock(org.address, partner, { condition: D2.condition, m: need("D-1"), ticket: 78 }); const s = w.lock(org.address, partner, { condition: D.condition, m: need("D-1") }); return !no(await check(w, s), /another open escrow \(sequence 78\)/); });
await control("An escrow made with a ticket is itself checked and approved", async () => { const w = world(); w.mint(issuer, rec("D-1")); const s = w.lock(org.address, partner, { condition: D.condition, m: need("D-1"), ticket: 79 }); return (await check(w, s)).ok === true && (await pe.secretUsedOnlyHere(w, { owner: org.address, sequence: s, condition: D.condition })) === null; });
await attack("double dip", "The server drops the question \"is that other escrow still open?\", and it is taken as closed", async () => { const w = world(); w.mint(issuer, rec("D-1")); const o = w.lock(org.address, partner, { condition: D2.condition, m: need("D-1") }), s = w.lock(org.address, partner, { condition: D.condition, m: need("D-1") }), r = w.request; w.request = async q => { if (q.command === "ledger_entry" && q.escrow.seq === o) throw new Error("timeout"); return r(q); }; return (await check(w, s)).ok; });
const opt = (o = {}) => ({ proofIssuer: issuer, confirm: async () => true, payoutLimit: { asset: "XRP", max: 100 }, claims: new pgp.ProofClaims(), ...o });
const sign = (w, id, amount = "50000000", by = org) => pgp.presignPayout(w, by, { destination: partner, amount, proofNftId: id });
await attack("double pay", "A second proof is minted for the same delivery, and it is paid again", async () => { const w = world(), a = w.mint(issuer, rec("D-1")), o = opt(); await pgp.settlePayout(w, await sign(w, a), o); const b = w.mint(issuer, rec("D-1", 9)); const p = await sign(w, b); return !(await threw(pgp.settlePayout(w, p, { ...o, claims: new pgp.ProofClaims() }), /already paid/)); });
await attack("double pay", "The same, with the first proof burned after it was paid", async () => { const w = world(), a = w.mint(issuer, rec("D-1")), o = opt(); await pgp.settlePayout(w, await sign(w, a), o); w.burn(a); const b = w.mint(issuer, rec("D-1", 9)); return !(await threw(pgp.settlePayout(w, await sign(w, b), { ...o, claims: new pgp.ProofClaims() }), /already paid/)); });
await attack("double pay", "Two proofs of one delivery are both sent to be paid at the same moment", async () => { const w = world(), a = w.mint(issuer, rec("D-1")), b = w.mint(issuer, rec("D-1", 9)), o = opt(), ps = [await sign(w, a), await sign(w, b, "50000000", other)]; await Promise.allSettled(ps.map(p => pgp.settlePayout(w, p, o))); return w.sent.length !== 1; });
await attack("double pay", "The proof leaves its delivery number out, so nobody can notice a second one", async () => { const w = world(), a = w.mint(issuer, rec(undefined)); return (await pgp.verifyPayout(w, await sign(w, a), opt())).ok; });
await control("A payment that definitely never applied frees the delivery again", async () => { const w = world(), a = w.mint(issuer, rec("D-1")), o = opt(), sub = w.submitAndWait; w.submitAndWait = async () => { w.index += 5000; throw new Error("expired"); };
  const p = await sign(w, a); if (!(await threw(pgp.settlePayout(w, p, o), /expired/))) return false; w.submitAndWait = sub; await pgp.settlePayout(w, await sign(w, a), o); return w.sent.length === 1; });
await control("Two deliveries, each with its own proof, are both paid", async () => { const w = world(), o = opt(); await pgp.settlePayout(w, await sign(w, w.mint(issuer, rec("D-1"))), o); await pgp.settlePayout(w, await sign(w, w.mint(issuer, rec("D-2", 9))), o); return w.sent.length === 2; });

/* ---------- a stranger stops the partner from being paid ---------- */
await attack("blocked payout", "A stranger sends the partner one drop carrying the proof's public number: \"already paid\", forever", async () => { const w = world(), a = w.mint(issuer, rec("D-1")); w.pay(stranger, partner, "1", await pgp.invoiceIdFor(a)); const r = await pgp.verifyPayout(w, await sign(w, a), opt()); return !(r.ok && r.otherPayments.length === 1 && r.otherPayments[0].from === stranger); });
await attack("blocked payout", "The same with a payment that says 50 XRP and delivers one drop", async () => { const w = world(), a = w.mint(issuer, rec("D-1")); w.pay(stranger, partner, "50000000", await pgp.invoiceIdFor(a), { delivered_amount: "1" }); return !(await pgp.verifyPayout(w, await sign(w, a), opt())).ok; });
await attack("blocked payout", "A stranger fills the partner's history: with the other payers named, theirs is read instead", async () => { const w = world(), a = w.mint(issuer, rec("D-1")); for (let i = 0; i < 450; i++) w.pay(stranger, partner, "1", "00".repeat(32)); return !(await pgp.verifyPayout(w, await sign(w, a), opt({ maxPages: 2, funders: [other.address] }))).ok; });
await control("Without that list a filled history still stops the payment", async () => { const w = world(), a = w.mint(issuer, rec("D-1")); for (let i = 0; i < 450; i++) w.pay(stranger, partner, "1", "00".repeat(32)); return no(await pgp.verifyPayout(w, await sign(w, a), opt({ maxPages: 2 })), /too long/); });
await control("A real earlier payment by someone unknown still counts", async () => { const w = world(), a = w.mint(issuer, rec("D-1")); w.pay(other.address, partner, "50000000", await pgp.invoiceIdFor(a)); return no(await pgp.verifyPayout(w, await sign(w, a), opt()), /already paid for/); });
await control("Any earlier payment by a payer you named counts, however small", async () => { const w = world(), a = w.mint(issuer, rec("D-1")); w.pay(other.address, partner, "10", await pgp.invoiceIdFor(a)); return no(await pgp.verifyPayout(w, await sign(w, a), opt({ funders: [other.address] })), /already paid for/); });

/* ---------- photos, amounts, expiry, fees ---------- */
await attack("photo reuse", "The first proof is burned once it's paid, and its photo is used again", async () => { const w = world(), a = w.mint(issuer, rec("D-0")); w.burn(a); w.mint(issuer, rec("D-1")); const s = w.lock(org.address, partner, { condition: D.condition, m: need("D-1") }); return !no(await check(w, s), /same photo is used as proof for another delivery \(D-0\)/); });
await control("A burned proof the checker has looked into can be set aside by its number", async () => { const w = world(), a = w.mint(issuer, rec("D-O")); w.burn(a); w.mint(issuer, rec("D-1")); const s = w.lock(org.address, partner, { condition: D.condition, m: need("D-1") }); return (await check(w, s, { ignoreDeliveries: ["D-O"] })).ok; });
await attack("photo reuse", "The issuer holds more proofs than are read, with the reused photo at the end", async () => { const w = world(); w.nftPage = 2; w.mint(issuer, rec("D-1")); for (let i = 0; i < 5; i++) w.mint(issuer, { t: "other" }); w.mint(issuer, rec("D-0")); return !no(await pe.checkDelivery(w, { deliveryId: "D-1", proofIssuer: issuer, minValue: 1, partner, confirm: async () => true, maxPages: 2 }), /too many NFTs/); });
await attack("amount", "100,000 XRP locked against a delivery worth 100", async () => { const w = world(); w.mint(issuer, rec("D-1")); const s = w.lock(org.address, partner, { amount: "100000000000", condition: D.condition, m: need("D-1") }); return !no(await check(w, s), /over the 5/); });
await attack("amount", "The checker never said what a delivery may pay, and is told all is well", async () => { const w = world(); w.mint(issuer, rec("D-1")); const s = w.lock(org.address, partner, { condition: D.condition, m: need("D-1") }); return (await check(w, s, { payoutLimit: undefined })).ok; });
await attack("approvals", "A large payout whose escrow asks for 2 approvals, where the checker accepts no fewer than 4", async () => { const w = world(); w.mint(issuer, rec("D-1")); const s = w.lock(org.address, partner, { condition: D.condition, m: need("D-1") }); return !no(await check(w, s, { minApprovals: 4 }), /at least 4 approvals/); });
await attack("expiry", "A signed payment that stays valid for years is accepted and can be sent whenever its holder likes", async () => { const w = world(), a = w.mint(issuer, rec("D-1")), af = w.autofill; w.autofill = async t => ({ ...(await af(t)), LastLedgerSequence: 4000000000 }); return !no(await pgp.verifyPayout(w, await sign(w, a), opt()), /stays valid/); });
for (const [what, fn] of [["a presigned payout", async w => sign(w, w.mint(issuer, rec("D-1")))], ["a lock", async w => pgp.lockEscrow(w, org, { destination: partner, amount: "1", condition: D.condition })], ["a release", async w => pgp.releaseEscrow(w, org, { owner: org.address, sequence: 1, condition: D.condition, fulfillment: pe.fulfillmentFor(D.key) })]])
  await attack("fee", `The server asks for a 50 XRP fee on ${what}, and it is signed`, async () => { const w = world(); w.fee = "50000000"; return !(await threw(fn(w), /drop limit/)); });
await attack("shares", "125 of 255 shares: working out every group hangs the program", async () => !(await threw(pe.sharesOpenCondition(Array.from({ length: 255 }, (_, i) => ({ x: i + 1, y: "00".repeat(32) })), D.condition, 125), /too many groups/)));

/* ---------- a lying server ---------- */
const forged = () => { const w = world(); w.mint(issuer, rec("D-9")); const s = w.lock(org.address, partner, { condition: D.condition, m: need("D-1") }); return { w, s, lie: over => { const r = w.request; return Object.assign(Object.create(w), { url: "wss://liar.test", request: async q => { const a = await r(q); if (q.command === "tx") { a.result.tx_json.Memos = memo(need("D-9")); Object.assign(a.result, over); } return a; } }); } }; };
await attack("lying server", "The escrow's requirement is swapped for a delivery that did happen, in an answer that isn't from a validated ledger", async () => { const { s, lie } = forged(); return (await check(lie({ validated: false }), s)).ok; });
await attack("lying server", "The same, in an answer about some other transaction", async () => { const { s, lie } = forged(); return (await check(lie({ hash: "AB".repeat(32) }), s)).ok; });
await attack("lying server", "The same, told perfectly: with a second server asked as well, the lie shows", async () => { const { w, s, lie } = forged(); w.url = "wss://honest.test"; return (await check(quorumClient([lie({}), w]), s).catch(() => ({ ok: false }))).ok; });
await control("Through two honest servers, a delivery is checked, approved and paid", async () => { const w = world(), b = Object.assign(Object.create(w), { url: "wss://b.test" }); w.url = "wss://a.test"; const id = w.mint(issuer, rec("D-1")), s = w.lock(org.address, partner, { condition: D.condition, m: need("D-1") }), q = quorumClient([w, b]);
  return (await check(q, s)).ok && (await pe.secretUsedOnlyHere(q, { owner: org.address, sequence: s, condition: D.condition })) === null && (await pgp.verifyPayout(q, await sign(w, id), opt())).ok; });
await control("A new secret locks the money, dated from the ledger's clock", async () => { const w = world(); await lockIt(w); return w.sent[0].TransactionType === "EscrowCreate" && Math.abs(w.sent[0].CancelAfter - NOW() - 30 * 86400) < 5; });

const got = results.filter(r => r !== "BLOCKED").length, bad = controls.filter(c => !c).length;
console.log(`\n${results.length} round-85 attacks: ${results.length - got} blocked, ${got} got through · ${controls.length} honest checks: ${controls.length - bad} work`);
if (got || bad) process.exit(1);
