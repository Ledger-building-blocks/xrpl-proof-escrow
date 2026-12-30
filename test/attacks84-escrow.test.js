/* Round 84: the first outside review by a second AI (Dec 24, 2026), proof escrow and proof-gated payouts.
   Ten of its attacks got through, all at the seams rather than in the escrow's design:
   - a signed payout was tied to its proof and its partner but never to an AMOUNT (1000 XRP settled against a proof worth 10);
   - a proof with no photo at all skipped every photo check without a word;
   - a proof value written as 1e999 reads as Infinity and beat any minimum; a "self-reported" mark written as text slipped past;
   - two checkers holding the same share number crashed the release; a lowercase condition never released;
   - the lock-time scan for a reused secret stopped at 50 pages and locked anyway; a payout value of NaN got the easy tier;
   - only each checker's newest approval was read, so a bad share posted later hid a good one;
   - a destination tag nobody expected was accepted.
   Its mutation sweep then switched 19 checks off one at a time in this add-on's own copy: 14 went unnoticed, the
   check that ties a release to the escrow's condition among them. The second half of this file is one test per check.
   Each attack must be refused FOR ITS OWN REASON (a refusal for some other reason proves nothing). "BLOCKED" is good. */
import * as xrpl from "xrpl";
import * as pe from "../blocks/proof-escrow.js";
import * as pgp from "../blocks/proof-gated-payout.js";
import * as pod from "../blocks/proof-of-delivery.js";
const results = [], controls = [];
async function attack(a, n, fn) { let v; try { v = (await fn()) ? "GOT THROUGH" : "BLOCKED"; } catch (e) { v = "GOT THROUGH"; console.log("   crashed: " + e.message); } results.push(v); console.log(`${v === "BLOCKED" ? "✓ BLOCKED    " : "✗ GOT THROUGH"}  [${a}] ${n}`); }
async function control(n, fn) { let ok = false; try { ok = !!(await fn()); } catch (e) { console.log("   why: " + e.message); } controls.push(ok); console.log(`${ok ? "✓ WORKS      " : "✗ BROKEN     "}  [honest] ${n}`); }
const W = () => xrpl.Wallet.generate(), org = W(), partner = W().address, issuer = W().address, thief = W().address;
const hex = s => xrpl.convertStringToHex(s), memo = o => [{ Memo: { MemoData: hex(JSON.stringify(o)) } }];
const nftId = (n, by = issuer) => "000B0000" + Buffer.from(xrpl.decodeAccountID(by)).toString("hex").toUpperCase() + "00001B59" + String(n).padStart(8, "0");
const nft = (rec, n = 1, by = issuer) => ({ NFTokenID: nftId(n, by), NFTokenTaxon: 7001, URI: typeof rec === "string" ? hex(rec) : hex(JSON.stringify(rec)) });
const PH = "ab".repeat(16), fp = seed => pod.photoFingerprint(Array.from({ length: 64 }, (_, i) => (Math.sin(i * 1.7 + seed) * 0.5 + 0.5) * 200 + ((i * 37 + seed * 11) % 23)));
const good = (x = {}) => ({ t: "pod", id: "D-1", pa: partner, v: 100, ph: PH, ah: fp(3), s: 0, ...x });
// a refusal counts only when it is for the reason under test
const no = (r, re) => r.ok === false && re.test(r.reason || "");

/* A pretend ledger: one issuer's NFTs, per-account histories (newest first, like the real one), open escrows. */
function world({ nfts = [], hist = {}, open = [], pageSize = 200, moreObjects = false, submitResult = null, fee = "12" } = {}) {
  const sent = []; let seq = 50;
  const c = { sent,
    autofill: async tx => ({ Fee: fee, Sequence: seq++, LastLedgerSequence: 5000, ...tx }),
    submitAndWait: async blob => { const d = xrpl.decode(blob); sent.push(d); return submitResult ? submitResult(d, blob) : { result: { hash: xrpl.hashes.hashSignedTx(blob), validated: true, meta: { TransactionResult: "tesSUCCESS" } } }; },
    async request(q) {
      if (q.command === "account_nfts") return { result: { account_nfts: q.account === issuer ? nfts : [] } };
      if (q.command === "account_tx") { const all = hist[q.account] || [], at = q.marker ? Number(q.marker) : 0;
        return { result: { transactions: all.slice(at, at + pageSize), ...(at + pageSize < all.length ? { marker: String(at + pageSize) } : {}) } }; }
      if (q.command === "account_objects") return { result: { account_objects: open, ...(moreObjects ? { marker: "more" } : {}) } };
      if (q.command === "ledger_entry") { const e = open.find(x => x.Account === q.escrow.owner && x._seq === q.escrow.seq); if (!e) throw new Error("entryNotFound"); return { result: { node: e } }; }
      if (q.command === "tx") { const t = Object.values(hist).flat().find(x => x.hash === q.transaction); if (!t) throw new Error("txnNotFound"); return { result: { ...t.tx_json, tx_json: t.tx_json, hash: t.hash, validated: true, meta: t.meta } }; }
      if (q.command === "ledger") return { result: { validated: true, ledger_index: 4990, ledger: { ledger_index: 4990, close_time: Math.floor(Date.now() / 1000) - 946684800 } } };
      if (q.command === "account_info") throw Object.assign(new Error("actNotFound"), { data: { error: "actNotFound" } });
      throw new Error("not mocked: " + q.command);
    } };
  return c;
}
const ok = { meta: { TransactionResult: "tesSUCCESS" }, validated: true };

/* =========================== part 1: the ten attacks that got through =========================== */

/* ---------- the payout's amount ---------- */
const payer = W();
async function payout({ rec = good(), amount = "1000000", limit = { asset: "XRP", max: 1 }, more = {}, opts = {}, hist = {} } = {}) {
  const c = world({ nfts: [nft(rec)], hist });
  const tx = { TransactionType: "Payment", Account: payer.address, Destination: partner, Amount: amount, InvoiceID: await pgp.invoiceIdFor(nftId(1)), Fee: "12", Sequence: 7, LastLedgerSequence: 5000, ...more };
  return pgp.verifyPayout(c, { blob: payer.sign(tx).tx_blob, proofNftId: nftId(1) }, { proofIssuer: issuer, confirm: async () => true, ...(limit === null ? {} : { payoutLimit: limit }), ...opts });
}
const USD = { currency: "USD", issuer: W().address };
await attack("payout amount", "1000 XRP signed against a proof that may pay 10", async () => !no(await payout({ amount: "1000000000", limit: { asset: "XRP", max: 10 } }), /over the 10 this proof may pay/));
await attack("payout amount", "No limit configured at all (the old behaviour): any amount is settled", async () => !no(await payout({ limit: null }), /no payout limit configured/));
await attack("payout amount", "One drop over the limit", async () => !no(await payout({ amount: "10000001", limit: { asset: "XRP", max: 10 } }), /over the 10/));
await attack("payout amount", "The limit is in a dollar token; the payment is the same number of XRP", async () => !no(await payout({ amount: "10000000", limit: { asset: USD, max: 10 } }), /but the limit for this proof is in USD\./));
await attack("payout amount", "The limit is in XRP; the payment is in a look-alike token with the same code from another issuer", async () =>
  !no(await payout({ amount: { currency: "USD", issuer: thief, value: "5" }, limit: { asset: USD, max: 10 } }), /but the limit for this proof is in/));
for (const [label, lim] of [["zero", { asset: "XRP", max: 0 }], ["negative", { asset: "XRP", max: -5 }], ["NaN", { asset: "XRP", max: NaN }], ["Infinity", { asset: "XRP", max: Infinity }], ["text", { asset: "XRP", max: "1000000" }], ["just a number", 1e9], ["true", true]])
  await attack("payout amount", `A limit given as ${label}`, async () => !no(await payout({ limit: lim }), /payout limit must give an asset and a maximum above zero/));
await attack("payout amount", "A limit function that throws", async () => !no(await payout({ limit: () => { throw new Error("price feed down"); } }), /couldn't be worked out: price feed down/));
await attack("payout amount", "A token amount written as 1e3 (a thousand, in a form a careless check reads as 1)", async () => !no(await payout({ amount: { ...USD, value: "1e3" }, limit: { asset: USD, max: 10 } }), /over the 10/));
await attack("payout amount", "The limit follows the proof's own value, and the proof says 1e999", async () => !no(await payout({ rec: '{"t":"pod","id":"D-1","pa":"' + partner + '","v":1e999,"s":0}', limit: r => ({ asset: "XRP", max: r.v }) }), /stated value isn't a real number/));
await attack("payout amount", "The proof's value is text", async () => !no(await payout({ rec: good({ v: "100" }) }), /stated value isn't a real number/));
await control("A payment at exactly the limit is accepted", async () => (await payout({ amount: "10000000", limit: { asset: "XRP", max: 10 } })).ok === true);
await control("A limit worked out from the proof record (value x price) is accepted", async () => (await payout({ amount: "50000000", limit: r => ({ asset: "XRP", max: r.v * 0.5 }) })).ok === true);
await control("A token payment within a token limit is accepted", async () => (await payout({ amount: { ...USD, value: "9.5" }, limit: { asset: USD, max: 10 } })).ok === true);

/* ---------- the destination tag ---------- */
await attack("destination tag", "A tag the facilitator never stated (at a hosted address it picks whose balance is credited)", async () => !no(await payout({ more: { DestinationTag: 4242 } }), /destination tag 4242, which the facilitator didn't expect/));
await attack("destination tag", "The partner's tag swapped for another", async () => !no(await payout({ more: { DestinationTag: 7 }, opts: { destinationTag: 8 } }), /didn't expect/));
await attack("destination tag", "The partner needs a tag and the payment has none", async () => !no(await payout({ opts: { destinationTag: 8 } }), /has no destination tag, but the partner expects 8/));
await attack("destination tag", "Tag 0 passed off as no tag", async () => !no(await payout({ more: { DestinationTag: 0 } }), /didn't expect/));
await control("The tag the facilitator stated is accepted", async () => (await payout({ more: { DestinationTag: 8 }, opts: { destinationTag: 8 } })).ok === true);

/* ---------- what the proof record says about itself ---------- */
const deliv = (recs, o = {}) => pe.checkDelivery(world({ nfts: recs.map((r, i) => nft(r, i + 1)) }), { deliveryId: "D-1", proofIssuer: issuer, minValue: 100, partner, confirm: async () => true, ...o });
await attack("no photo", "A proof with no photo and no fingerprint at all", async () => !no(await deliv([good({ ph: null, ah: null })]), /proof has no photo/));
await attack("no photo", "A proof with the photo fields left out entirely", async () => { const r = good(); delete r.ph; delete r.ah; return !no(await deliv([r]), /proof has no photo/); });
await attack("no photo", "An empty photo hash", async () => !no(await deliv([good({ ph: "" })]), /proof has no photo/));
await control("A checker who accepts photo-less proofs says so, and the answer says no photo was compared", async () => { const r = await deliv([good({ ph: null, ah: null })], { requirePhoto: false }); return r.ok === true && r.photoChecked === false; });
await control("An ordinary proof with a photo is accepted, and the answer says the photo was checked", async () => { const r = await deliv([good()]); return r.ok === true && r.photoChecked === true; });
await attack("value", "Proof value written as 1e999 (reads as Infinity, beats any minimum)", async () => !no(await deliv(['{"t":"pod","id":"D-1","pa":"' + partner + '","v":1e999,"ph":"' + PH + '","ah":"' + fp(3) + '","s":0}'], { minValue: 1e15 }), /covers less than the escrowed amount/));
for (const [label, v] of [["text", "5000"], ["true", true], ["a list", [5000]], ["missing", undefined], ["null", null]])
  await attack("value", `Proof value given as ${label}`, async () => !no(await deliv([good({ v })]), /covers less than the escrowed amount/));
await attack("value", "The checker's own minimum is NaN", async () => !no(await deliv([good()], { minValue: NaN }), /covers less than the escrowed amount/));
for (const [label, s] of [['the text "1"', "1"], ["true", true], ["2", 2], ['the text "0"', "0"], ["an empty list", []]])
  await attack("self-reported", `Self-reported mark written as ${label} (escrow path)`, async () => !no(await deliv([good({ s })]), /self-reported/));
for (const [label, s] of [['the text "1"', "1"], ["true", true]])
  await attack("self-reported", `Self-reported mark written as ${label} (payout path)`, async () => !no(await payout({ rec: good({ s }) }), /self-reported/));
await control("A proof with no self-reported mark at all still passes", async () => { const r = good(); delete r.s; return (await deliv([r])).ok === true; });

/* ---------- releasing ---------- */
const d = await pe.deal(5, 3), V = [W(), W(), W(), W(), W()], VA = V.map(v => v.address);
const okMemo = (i, share = d.shares[i], q = 9) => ({ tx_json: { TransactionType: "AccountSet", Account: VA[i], Memos: memo({ t: "pe-ok", o: org.address, q, p: "00".repeat(32), x: share.x, y: share.y }) }, hash: "H" + i + share.x + String(share.y).slice(0, 6), ...ok });
const rel = (hist, o = {}) => { const c = world({ hist }); return pe.releaseIfApproved(c, W(), { owner: org.address, sequence: 9, condition: d.condition, verifiers: VA, k: 3, ...o }).then(r => ({ ...r, sent: c.sent })); };
const finished = r => r.released === true && r.sent.length === 1 && r.sent[0].TransactionType === "EscrowFinish" && r.sent[0].Fulfillment === pe.fulfillmentFor(d.key);
const junk = x => ({ x, y: "CD".repeat(32) });
await attack("release", "Two checkers publish shares with the same share number: the release crashes with 'divide by zero'", async () => {
  const r = await rel({ [VA[0]]: [okMemo(0)], [VA[1]]: [okMemo(1, { x: d.shares[0].x, y: d.shares[0].y })], [VA[2]]: [okMemo(2)] }); return r.released !== false; });
await attack("release", "The same, with two more honest checkers: the copied share must not block the good group", async () => {
  const r = await rel({ [VA[0]]: [okMemo(0)], [VA[1]]: [okMemo(1, { x: d.shares[0].x, y: d.shares[0].y })], [VA[2]]: [okMemo(2)], [VA[3]]: [okMemo(3)] }); return !finished(r); });
await attack("release", "The condition handed over in lowercase never releases, and the checkers get the blame", async () =>
  !finished(await rel({ [VA[0]]: [okMemo(0)], [VA[1]]: [okMemo(1)], [VA[2]]: [okMemo(2)] }, { condition: d.condition.toLowerCase() })));
await attack("release", "A checker's newer, bad share hides the good one it posted before", async () =>
  !finished(await rel({ [VA[0]]: [okMemo(0, junk(d.shares[0].x)), okMemo(0)], [VA[1]]: [okMemo(1)], [VA[2]]: [okMemo(2)] })));
await attack("release", "…and that checker is not named as having posted a bad share", async () => {
  const r = await rel({ [VA[0]]: [okMemo(0, junk(d.shares[0].x)), okMemo(0)], [VA[1]]: [okMemo(1)], [VA[2]]: [okMemo(2)] }); return !(r.badShares || []).includes(VA[0]); });
await attack("release", "One checker posts three different shares and is counted as three approvals", async () => {
  const r = await rel({ [VA[0]]: [okMemo(0, d.shares[0]), okMemo(0, d.shares[1]), okMemo(0, d.shares[2])] }); return !(r.released === false && r.approvals === 1); });
await attack("release", "One checker posts three real shares it collected; alone they rebuild the key", async () =>
  (await rel({ [VA[0]]: [okMemo(0, d.shares[0]), okMemo(0, d.shares[1]), okMemo(0, d.shares[2])], [VA[1]]: [okMemo(1, junk(9))], [VA[2]]: [okMemo(2, junk(8))] })).released !== false);
await attack("release", "The same checker listed three times in the checker list", async () => {
  const r = await rel({ [VA[0]]: [okMemo(0)] }, { verifiers: [VA[0], VA[0], VA[0]] }); return !(r.released === false && r.approvals === 1); });
await attack("release", "A checker floods 500 junk shares to make the release try every combination", async () => {
  const many = Array.from({ length: 500 }, (_, i) => okMemo(0, junk((i % 250) + 1 === d.shares[0].x ? 251 : (i % 250) + 1)));
  const t0 = Date.now(), r = await rel({ [VA[0]]: [...many.map((m, i) => ({ ...m, tx_json: { ...m.tx_json, Memos: memo({ t: "pe-ok", o: org.address, q: 9, p: "", x: (i % 250) + 1, y: i.toString(16).padStart(64, "0") }) } })), okMemo(0)], [VA[1]]: [okMemo(1)], [VA[2]]: [okMemo(2)], [VA[3]]: [okMemo(3)] });
  return !(finished(r) && Date.now() - t0 < 5000); });
for (const [label, cond] of [["missing", undefined], ["too short", "A0258020ABCD810120"], ["not a condition", "hello"]])
  await attack("release", `A condition that is ${label}`, async () => { const r = await rel({ [VA[0]]: [okMemo(0)], [VA[1]]: [okMemo(1)], [VA[2]]: [okMemo(2)] }, { condition: cond }); return !(r.released === false && /malformed/.test(r.reason || "") && r.sent.length === 0); });
await control("Three honest approvals release the escrow with the real key", async () => finished(await rel({ [VA[0]]: [okMemo(0)], [VA[1]]: [okMemo(1)], [VA[2]]: [okMemo(2)] })));
await control("One forged share among four approvals doesn't block release, and its checker is named", async () => {
  const r = await rel({ [VA[0]]: [okMemo(0, junk(d.shares[0].x))], [VA[1]]: [okMemo(1)], [VA[2]]: [okMemo(2)], [VA[3]]: [okMemo(3)] }); return finished(r) && r.badShares.includes(VA[0]) && r.badShares.length === 1; });
await control("Two approvals of the three needed: nothing is sent", async () => { const r = await rel({ [VA[0]]: [okMemo(0)], [VA[1]]: [okMemo(1)] }); return r.released === false && r.approvals === 2 && r.sent.length === 0; });

/* ---------- locking, and the advice on how many checkers ---------- */
const lock = (w, o = {}) => pe.lockForDelivery(w, org, { partner, amount: "5000000", condition: d.condition, requirement: { deliveryId: "D-1", proofIssuer: issuer, verifiers: VA.slice(0, 3), k: 2, minValue: 100 }, ...o });
await attack("lock", "More open escrows than the scan reads (50 pages): the reused-secret check stops, and the lock goes ahead", async () => {
  const c = world({ moreObjects: true }); try { await lock(c); return true; } catch (e) { return !/too many open escrows/.test(e.message) || c.sent.length !== 0; } });
for (const [label, v] of [["NaN", NaN], ["missing", undefined], ["negative", -1], ["text", "30000"], ["Infinity", Infinity]])
  await attack("advice", `A payout value of ${label} gets an easier tier than a large payout`, async () => pe.thresholdFor({ orgAnnualUSD: 5e5, payoutUSD: v }).k !== 4);
await attack("advice", "An organization size of NaN is treated as a small organization", async () => pe.thresholdFor({ orgAnnualUSD: NaN, payoutUSD: 100 }).k !== 3);
await control("Advice for ordinary figures is unchanged (2 of 3, 3 of 5, 4 of 5)", async () =>
  pe.thresholdFor({ orgAnnualUSD: 5e5, payoutUSD: 100 }).k === 2 && pe.thresholdFor({ orgAnnualUSD: 5e6, payoutUSD: 100 }).k === 3 && pe.thresholdFor({ orgAnnualUSD: 5e5, payoutUSD: 25000 }).k === 4);

/* =========================== part 2: one test for each check nobody was watching =========================== */

/* ---------- checkDelivery's rules, one at a time ---------- */
await attack("delivery rules", "The checker's own confirmation says no", async () => !no(await deliv([good()], { confirm: async () => false }), /outside confirmation didn't check out/));
await attack("delivery rules", "No confirmation check configured", async () => !no(await deliv([good()], { confirm: undefined }), /no independent confirmation check configured/));
await attack("delivery rules", "The proof sits in the issuer's account but was minted by someone else", async () => !no(await pe.checkDelivery(world({ nfts: [nft(good(), 1, thief)] }), { deliveryId: "D-1", proofIssuer: issuer, minValue: 100, partner, confirm: async () => true }), /no proof-of-delivery NFT for this delivery/));
await attack("delivery rules", "A self-reported proof (mark 1)", async () => !no(await deliv([good({ s: 1 })]), /self-reported/));
await attack("delivery rules", "The proof is worth less than the escrow asks", async () => !no(await deliv([good({ v: 99 })]), /covers less than the escrowed amount/));
await attack("delivery rules", "The proof names a different partner than the escrow pays", async () => !no(await deliv([good({ pa: thief })]), /but the escrow pays/));
await attack("delivery rules", "The same photo is the proof for another delivery", async () => !no(await deliv([good(), good({ id: "D-2", ah: fp(50) })]), /same photo is used as proof for another delivery \(D-2\)/));
await attack("delivery rules", "A photo with no visual fingerprint", async () => !no(await deliv([good({ ah: null })]), /no visual fingerprint/));
await attack("delivery rules", "A different file of the same picture (same fingerprint) used for another delivery", async () => !no(await deliv([good(), good({ id: "D-2", ph: "cd".repeat(16) })]), /looks the same as the proof photo for another delivery \(D-2\)/));
await attack("delivery rules", "A proof for a different delivery", async () => !no(await deliv([good({ id: "D-9" })]), /no proof-of-delivery NFT for this delivery/));

/* ---------- one delivery, two escrows ---------- */
const escNode = (seq, cond = d.condition) => ({ LedgerEntryType: "Escrow", Account: org.address, Destination: partner, Amount: "5000000", Condition: cond, PreviousTxnID: "C" + seq, _seq: seq });
const created = (seq, dlv = "D-1") => ({ tx_json: { TransactionType: "EscrowCreate", Account: org.address, Destination: partner, Sequence: seq, Amount: "5000000", Condition: d.condition, Memos: memo({ t: "pe", d: dlv, pi: issuer, v: VA.slice(0, 3), k: 2, mv: 100 }) }, hash: "C" + seq, ...ok });
const escrowDeliv = (hist, open) => pe.checkEscrowDelivery(world({ nfts: [nft(good())], hist: { [org.address]: hist }, open }), { owner: org.address, sequence: 2, confirm: async () => true, payoutLimit: false });
await attack("double dip", "A second escrow for the same delivery, after the first was already released", async () =>
  !no(await escrowDeliv([created(2), { tx_json: { TransactionType: "EscrowFinish", Account: thief, Owner: org.address, OfferSequence: 1 }, ...ok }, created(1)], [escNode(2)]), /already paid by another escrow \(sequence 1\)/));
await attack("double dip", "Two open escrows for the same delivery", async () => !no(await escrowDeliv([created(2), created(1)], [escNode(2), escNode(1)]), /another open escrow \(sequence 1\) also pays for delivery D-1/));
await attack("double dip", "The escrow's memo states its value as text", async () => { const c2 = created(2); c2.tx_json.Memos = memo({ t: "pe", d: "D-1", pi: issuer, v: VA.slice(0, 3), k: 2, mv: "100" }); return !no(await escrowDeliv([c2], [escNode(2)]), /doesn't state the delivery's value/); });
await control("One escrow for the delivery (an earlier one was cancelled) is approved", async () => (await escrowDeliv([created(2), created(1)], [escNode(2)])).ok === true);

/* ---------- already paid, by this payer or by another funder ---------- */
const inv = await pgp.invoiceIdFor(nftId(1)), other = W().address;
const paidBy = from => ({ tx_json: { TransactionType: "Payment", Account: from, Destination: partner, Amount: "1000000", InvoiceID: inv }, ...ok });
await attack("paid before", "The same payer already paid for this proof", async () => !no(await payout({ hist: { [payer.address]: [paidBy(payer.address)] } }), /this proof was already paid/));
await attack("paid before", "Another funder already paid the partner for this proof", async () => !no(await payout({ hist: { [partner]: [paidBy(other)] } }), /already paid for \(by /));
await control("An earlier payment that FAILED doesn't count as paid", async () => (await payout({ hist: { [payer.address]: [{ ...paidBy(payer.address), meta: { TransactionResult: "tecUNFUNDED_PAYMENT" } }] } })).ok === true);

/* ---------- a result that isn't final, and the fee ---------- */
const three = { [VA[0]]: [okMemo(0)], [VA[1]]: [okMemo(1)], [VA[2]]: [okMemo(2)] };
await attack("not final", "The server answers before the release is in a validated ledger: reported as released", async () => {
  const c = world({ hist: three, submitResult: (d2, blob) => ({ result: { hash: xrpl.hashes.hashSignedTx(blob), validated: false, meta: { TransactionResult: "tesSUCCESS" } } }) });
  try { await pe.releaseIfApproved(c, W(), { owner: org.address, sequence: 9, condition: d.condition, verifiers: VA, k: 3 }); return true; } catch (e) { return !(e.unknownOutcome === true && /no validated result yet/.test(e.message)); } });
await attack("not final", "The release FAILED on the ledger but is reported as released", async () => {
  const c = world({ hist: three, submitResult: (d2, blob) => ({ result: { hash: xrpl.hashes.hashSignedTx(blob), validated: true, meta: { TransactionResult: "tecNO_PERMISSION" } } }) });
  try { await pe.releaseIfApproved(c, W(), { owner: org.address, sequence: 9, condition: d.condition, verifiers: VA, k: 3 }); return true; } catch (e) { return !/tecNO_PERMISSION/.test(e.message); } });
for (const [label, f] of [["1 XRP (twice the cap)", "1000000"], ["500 XRP", "500000000"], ["-100", "-100"], ["1e3", "1e3"], ["NaN", "NaN"], ["an empty string", ""]])
  await attack("fee", `The server asks for a fee of ${label}`, async () => { const c = world({ hist: three, fee: f });
    try { await pe.releaseIfApproved(c, W(), { owner: org.address, sequence: 9, condition: d.condition, verifiers: VA, k: 3 }); return true; } catch (e) { return !/above the 500000-drop limit/.test(e.message) || c.sent.length !== 0; } });
await attack("fee", "The cap itself was quietly raised", async () => pe.MAX_FEE_DROPS !== 500000);
await control("The cap's own value (0.5 XRP) is still accepted", async () => { const c = world({ hist: three, fee: "500000" }); return (await pe.releaseIfApproved(c, W(), { owner: org.address, sequence: 9, condition: d.condition, verifiers: VA, k: 3 })).released === true; });

/* ---------- the release must rebuild THIS escrow's key ---------- */
const d2 = await pe.deal(5, 3);
await attack("wrong key", "Three approvals carry shares of a DIFFERENT secret: the escrow is finished with whatever they rebuild", async () => {
  const r = await rel({ [VA[0]]: [okMemo(0, d2.shares[0])], [VA[1]]: [okMemo(1, d2.shares[1])], [VA[2]]: [okMemo(2, d2.shares[2])] }); return !(r.released === false && r.sent.length === 0 && /no group of approvals rebuilds the escrow key/.test(r.reason || "")); });
await attack("wrong key", "Two real shares and one from another secret", async () => {
  const r = await rel({ [VA[0]]: [okMemo(0)], [VA[1]]: [okMemo(1)], [VA[2]]: [okMemo(2, d2.shares[2])] }); return !(r.released === false && r.sent.length === 0); });
await attack("wrong key", "Approvals written for another escrow of the same organization (sequence 8) are counted for this one", async () => {
  const r = await rel({ [VA[0]]: [okMemo(0, d.shares[0], 8)], [VA[1]]: [okMemo(1, d.shares[1], 8)], [VA[2]]: [okMemo(2, d.shares[2], 8)] }); return !(r.released === false && r.approvals === 0); });
await attack("wrong key", "An approval that failed on the ledger is counted", async () => {
  const r = await rel({ [VA[0]]: [{ ...okMemo(0), meta: { TransactionResult: "tecINSUFFICIENT_RESERVE" } }], [VA[1]]: [okMemo(1)], [VA[2]]: [okMemo(2)] }); return !(r.released === false && r.approvals === 2); });
await attack("wrong key", "An approval sent by someone else and merely addressed to a checker's account", async () => {
  const m = okMemo(0); m.tx_json.Account = thief; const r = await rel({ [VA[0]]: [m], [VA[1]]: [okMemo(1)], [VA[2]]: [okMemo(2)] }); return !(r.released === false && r.approvals === 2); });

/* ---------- one secret per escrow, at lock time ---------- */
await attack("lock", "The release secret is already used on another open escrow", async () => {
  const c = world({ open: [escNode(4)] }); try { await lock(c); return true; } catch (e) { return !/another open escrow .* uses the same secret/.test(e.message) || c.sent.length !== 0; } });
await attack("lock", "One checker listed twice", async () => { const c = world(); try { await lock(c, { requirement: { deliveryId: "D-1", proofIssuer: issuer, verifiers: [VA[0], VA[0], VA[1]], k: 2, minValue: 100 } }); return true; } catch (e) { return !/listed only once/.test(e.message); } });
await control("A fresh secret locks, and the escrow carries the requirement", async () => { const c = world({ open: [escNode(4, d2.condition)] }); await lock(c);
  const t = c.sent[0], m = JSON.parse(xrpl.convertHexToString(t.Memos[0].Memo.MemoData)); return t.TransactionType === "EscrowCreate" && t.Condition === d.condition && t.Destination === partner && m.d === "D-1" && m.k === 2 && m.mv === 100; });

const t = results.filter(v => v !== "BLOCKED").length, b = controls.filter(x => !x).length;
console.log(`\n${results.length} round-84 escrow attacks: ${results.length - t} blocked, ${t} got through · ${controls.length} honest checks: ${controls.length - b} work`);
process.exit(t || b ? 1 : 0);
