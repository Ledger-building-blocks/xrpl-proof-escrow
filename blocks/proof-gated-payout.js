/* Proof-gated payouts
   Two ways to make sure a partner is only paid once proof of delivery exists:
   1) x402-style: the payer PRESIGNS a payment (proof of intent), a facilitator runs /verify against the
      on-ledger proof, then /settle submits it. InvoiceID binds the payment to one proof, so it can't be replayed.
   2) Native escrow: funds are locked with a crypto-condition and released only with the matching fulfillment,
      which the verifier reveals after checking the proof. Auto-cancels after a deadline. */
// SPDX-License-Identifier: Apache-2.0
// Part of XRPL Building Blocks (open tools for transparent organizations on the XRP Ledger). Standalone: copy this one file.
// Needs: npm install xrpl   (tested with xrpl 5.4.0). Works in Node 18+ and modern browsers.
import * as xrpl from "xrpl";
import { ownNewestOr } from "./own-newest.js";

/** Most a transaction may pay in fees (0.5 XRP); normal fees are about 0.00001 XRP. */
export const MAX_FEE_DROPS = 500000;

/* ---------- reading helpers (round 85) ---------- */
/** A whole list that comes in pages: { items, complete }. complete is false when there was more than maxPages. A client
    made of several servers (ledger-quorum.js) pages on its own and says "too long" its own way. */
async function listOf(client, query, field, maxPages) {
  const items = []; let marker;
  for (let i = 0; i < maxPages; i++) {
    let r; try { r = (await client.request(marker === undefined ? query : { ...query, marker })).result; }
    catch (e) { if (e && e.historyTooLong === true) return { items: [], complete: false }; throw e; }
    items.push(...(r[field] || [])); marker = r.marker; if (!marker) return { items, complete: true };
  }
  return { items, complete: false };
}
/** The latest validated ledger: { index, time } (time in the ledger's own seconds, never this computer's clock). */
async function ledgerNow(client) {
  const r = (await client.request({ command: "ledger", ledger_index: "validated" })).result, l = r.ledger || {};
  const index = Number(r.ledger_index ?? l.ledger_index), time = Number(l.close_time ?? r.close_time);
  if (r.validated !== true || !Number.isSafeInteger(index) || index < 1 || !Number.isSafeInteger(time) || time < 1) throw new Error("the server didn't return a validated ledger with its close time");
  return { index, time };
}
/** Every proof record an account ever minted, held or not: a burned proof still counts. Fails closed if it can't be read. */
async function everyProofMinted(client, issuer, taxon, maxPages) {
  let { items, complete } = await listOf(client, { command: "account_tx", account: issuer, limit: 200 }, "transactions", maxPages);
  if (!complete) items = await ownNewestOr(client, issuer, "the proof issuer's history is too long to read every proof it ever made");
  const out = [];
  for (const t of items) { const x = t.tx_json || t.tx;
    if (!x || x.TransactionType !== "NFTokenMint" || x.Account !== issuer || x.NFTokenTaxon !== taxon || !x.URI || !t.meta || t.meta.TransactionResult !== "tesSUCCESS") continue;
    try { const rec = JSON.parse(xrpl.convertHexToString(x.URI)); if (rec && typeof rec === "object") out.push({ nftId: t.meta.nftoken_id || null, rec }); } catch (_) { /* not a proof record */ } }
  return out;
}
const issuerOf = n => { if (n.Issuer) return n.Issuer; try { return xrpl.parseNFTokenID(n.NFTokenID).Issuer; } catch (_) { return null; } };

// round 85: a congested network or a lying server can ask for a huge fee: refuse it instead of signing it
const feeOk = p => { if (!(/^\d{1,12}$/.test(String(p.Fee)) && Number(p.Fee) <= MAX_FEE_DROPS)) throw new Error(`fee ${p.Fee} drops is above the ${MAX_FEE_DROPS}-drop limit: the network is congested or the server is misbehaving; try again later`); return p; };

/** InvoiceID tying a payout to one specific proof NFT. */
export async function invoiceIdFor(proofNftId) {
  const bytes = new TextEncoder().encode("proof-payout:" + proofNftId);
  const d = await globalThis.crypto.subtle.digest("SHA-256", bytes);
  return [...new Uint8Array(d)].map(b => b.toString(16).padStart(2, "0")).join("").toUpperCase();
}
/** Step 1 (payer): build and sign, but don't submit. */
export async function presignPayout(client, payerWallet, { destination, amount, proofNftId, memo }) {
  const tx = { TransactionType: "Payment", Account: payerWallet.address, Destination: destination, Amount: amount,
    InvoiceID: await invoiceIdFor(proofNftId) };
  if (memo) tx.Memos = [{ Memo: { MemoData: xrpl.convertStringToHex(memo) } }];
  const signed = payerWallet.sign(feeOk(await client.autofill(tx)));
  return { blob: signed.tx_blob, hash: signed.hash, proofNftId };
}
/** Step 2 (facilitator /verify): the proof NFT must exist on the issuer's account and the blob must be bound to it. */
/* The payout must go to the partner the proof names (field "pa"): otherwise an insider could bind a real delivery's
   proof to a payment to someone else. */
/* confirm(record): REQUIRED. The facilitator's own check of the outside confirmation (e.g. the recipient's code against
   a secret it holds). The proof's "confirmed" field is written by whoever minted it, so on its own it proves nothing. */
/* payoutLimit(record): REQUIRED (outside review, Dec 24). The most this proof may pay, set by the facilitator:
     { asset: "XRP" or { currency, issuer }, max: number in that asset's units }   (or a function of the proof record
   that returns one). The payment used to be tied to the proof and to the partner but never to an AMOUNT, so a payer-side
   insider could sign 1000 XRP against a proof worth 10 and a correct facilitator would settle it.
   destinationTag: the tag the partner expects, if any. A tag the facilitator didn't state is refused (at a hosted or
   exchange address a tag decides whose balance is credited).
   funders: other payers you know may pay for the same deliveries. Any earlier payment from one of them counts.
   Round 85: "already paid" used to mean ANY payment carrying the proof's public number, so a stranger could send the
   partner one drop with it and the partner could never be paid. A stranger's payment now counts only if what it really
   delivered is at least half of this payment in the same asset; smaller ones come back in otherPayments for you to see.
   And "one delivery" used to mean one proof NFT, so minting a second proof for the same delivery got it paid again. Now
   every proof ever minted for the delivery is looked for, burned ones included. A proof that names no delivery is
   refused unless you pass requireDeliveryId: false.
   maxLedgersAhead: how far ahead the signed payment may stay valid (1000 ledgers is about an hour). */
const assetOf = a => typeof a === "string" ? "XRP" : a && typeof a === "object" && a.mpt_issuance_id ? "MPT." + a.mpt_issuance_id : a && typeof a === "object" ? String(a.currency) + "." + String(a.issuer) : "?";
const unitsOf = a => typeof a === "string" ? (/^\d{1,17}$/.test(a) ? Number(a) / 1e6 : NaN) : a && typeof a === "object" && typeof a.value === "string" && /^\d+(\.\d+)?(e-?\d+)?$/i.test(a.value) ? Number(a.value) : NaN;
export async function verifyPayout(client, presigned, { proofIssuer, proofTaxon = 7001, maxPages = 100, confirm, payoutLimit, destinationTag = null, funders = [], requireDeliveryId = true, maxLedgersAhead = 1000 }) {
  if (typeof confirm !== "function") return { ok: false, reason: "no independent confirmation check configured: a proof can't vouch for itself" };
  if (payoutLimit == null) return { ok: false, reason: "no payout limit configured: nothing ties the payment's amount to what the proof is worth" };
  const heldList = await listOf(client, { command: "account_nfts", account: proofIssuer, limit: 400, ledger_index: "validated" }, "account_nfts", maxPages);
  if (!heldList.complete) return { ok: false, reason: "the proof issuer holds too many NFTs to compare every proof (fail closed): raise maxPages" };
  const proofs = heldList.items.filter(n => n.NFTokenTaxon === proofTaxon && issuerOf(n) === proofIssuer);   // minted by the issuer, not just held
  const nft = proofs.find(n => n.NFTokenID === presigned.proofNftId) || null;
  if (!nft) return { ok: false, reason: "no proof-of-delivery NFT on the ledger" };
  const tx = xrpl.decode(presigned.blob);
  if (tx.InvoiceID !== await invoiceIdFor(presigned.proofNftId)) return { ok: false, reason: "payment isn't bound to this proof" };
  let rec = null; try { rec = JSON.parse(xrpl.convertHexToString(nft.URI)); } catch (_) {}
  if (!rec || !rec.pa) return { ok: false, reason: "the proof doesn't name the partner who delivered" };
  if (requireDeliveryId !== false && !(typeof rec.id === "string" && rec.id)) return { ok: false, reason: "the proof doesn't name its delivery, so a second proof for the same one couldn't be noticed" };
  if (tx.Destination !== rec.pa) return { ok: false, reason: `payout goes to ${tx.Destination}, but the proof names ${rec.pa}` };
  // "s" must be absent or exactly 0: the record is JSON anyone can mint, and a text "1" or true used to slip past
  if (!(rec.s === undefined || rec.s === null || rec.s === 0)) return { ok: false, reason: "the proof is self-reported (no outside confirmation)" };
  if (rec.v != null && !(typeof rec.v === "number" && Number.isFinite(rec.v) && rec.v >= 0)) return { ok: false, reason: "the proof's stated value isn't a real number" };
  let limit; try { limit = typeof payoutLimit === "function" ? await payoutLimit(rec) : payoutLimit; } catch (e) { return { ok: false, reason: "the payout limit couldn't be worked out: " + e.message }; }
  const limAsset = limit && typeof limit === "object" ? (typeof limit.asset === "string" ? limit.asset : assetOf(limit.asset)) : "?";
  if (!limit || typeof limit !== "object" || !(typeof limit.max === "number" && Number.isFinite(limit.max) && limit.max > 0)) return { ok: false, reason: "the payout limit must give an asset and a maximum above zero" };
  const paid = unitsOf(tx.Amount);
  if (assetOf(tx.Amount) !== limAsset) return { ok: false, reason: `the payment is in ${assetOf(tx.Amount)}, but the limit for this proof is in ${limAsset}` };
  if (!(Number.isFinite(paid) && paid > 0 && paid <= limit.max)) return { ok: false, reason: `the payment of ${typeof tx.Amount === "string" ? paid : String(tx.Amount.value).slice(0, 30)} is over the ${limit.max} this proof may pay` };
  if ((tx.DestinationTag ?? null) !== (destinationTag ?? null)) return { ok: false, reason: tx.DestinationTag == null ? `the payment has no destination tag, but the partner expects ${destinationTag}` : `the payment carries destination tag ${tx.DestinationTag}, which the facilitator didn't expect` };
  if (!(await confirm(rec))) return { ok: false, reason: "the outside confirmation didn't check out" };
  if (!Number.isSafeInteger(tx.LastLedgerSequence)) return { ok: false, reason: "the signed payment has no expiry (LastLedgerSequence): it could be held and sent much later" };
  const now = await ledgerNow(client);
  if (tx.LastLedgerSequence > now.index + maxLedgersAhead) return { ok: false, reason: `the signed payment stays valid for ${tx.LastLedgerSequence - now.index} more ledgers: it could be held and sent much later` };
  if (tx.TransactionType !== "Payment" || (tx.Flags & 0x00020000) || tx.SendMax != null || tx.DeliverMin != null || tx.Paths != null) return { ok: false, reason: "the payout must be a plain payment (no partial payment, SendMax, DeliverMin or Paths)" };
  // every proof for this delivery, held or not, and the payment number each one would carry
  const ids = new Set([presigned.proofNftId]);
  if (typeof rec.id === "string" && rec.id) {
    for (const n of proofs) try { if (JSON.parse(xrpl.convertHexToString(n.URI)).id === rec.id) ids.add(n.NFTokenID); } catch (_) { /* not a proof record */ }
    let minted; try { minted = await everyProofMinted(client, proofIssuer, proofTaxon, maxPages); } catch (e) { return { ok: false, reason: e.message }; }
    for (const m of minted) if (m.rec.id === rec.id) { if (!m.nftId) return { ok: false, reason: "the server doesn't say which NFT an earlier proof of this delivery was (fail closed)" }; ids.add(m.nftId); }
  }
  const invoices = new Set(); for (const id of ids) invoices.add(await invoiceIdFor(id));
  const pays = x => x && x.TransactionType === "Payment" && invoices.has(String(x.InvoiceID || "").toUpperCase());
  // the ledger doesn't stop two payments carrying the same InvoiceID: look for an earlier one from this payer
  // outside round (Dec 22): past the read limit (strangers can fill any history), an account's own chain is read
  const paidBy = async account => {
    const h = await listOf(client, { command: "account_tx", account, limit: 200 }, "transactions", maxPages);
    const list = h.complete ? h.items : await ownNewestOr(client, account, "payer history too long to check for an earlier payment");
    return list.some(t => { const x = t.tx_json || t.tx; return pays(x) && x.Account === account && (!t.meta || t.meta.TransactionResult === "tesSUCCESS"); });
  };
  try { if (await paidBy(tx.Account)) return { ok: false, reason: "this proof was already paid" }; } catch (e) { return { ok: false, reason: e.message }; }
  // double-dipping: the same delivery paid by a DIFFERENT funder. The partner's incoming history shows every payment
  // carrying one of these numbers, whoever sent it.
  const known = new Set(funders), otherPayments = []; let strangers = 0;
  const h = await listOf(client, { command: "account_tx", account: tx.Destination, limit: 200 }, "transactions", maxPages);
  if (!h.complete) {
    // anyone can fill the partner's history. With a list of funders, each one's own history answers instead
    if (!known.size) return { ok: false, reason: "partner's history too long to check for an earlier payment (fail closed): pass funders, the other payers to check, to read theirs instead" };
    try { for (const f of known) if (f !== tx.Account && await paidBy(f)) return { ok: false, reason: `this delivery was already paid for (by ${f})` }; } catch (e) { return { ok: false, reason: e.message }; }
  } else for (const t of h.items) { const x = t.tx_json || t.tx;
    if (!pays(x) || x.Destination !== tx.Destination || (t.meta && t.meta.TransactionResult !== "tesSUCCESS")) continue;
    if (known.has(x.Account)) return { ok: false, reason: `this delivery was already paid for (by ${x.Account})` };
    // what arrived, not what was written: a partial payment can say 1000 and deliver a drop
    const d = t.meta && t.meta.delivered_amount, got = d != null && d !== "unavailable" ? d : (x.Flags & 0x00020000) ? null : (x.DeliverMax ?? x.Amount);
    otherPayments.push({ from: x.Account, delivered: got, hash: t.hash || x.hash || null });
    if (got != null && assetOf(got) === assetOf(tx.Amount)) strangers += unitsOf(got) || 0;
    if (strangers >= paid / 2) return { ok: false, reason: `this delivery was already paid for (by ${x.Account})` };
  }
  return { ok: true, ...(typeof rec.id === "string" && rec.id ? { delivery: proofIssuer + ":" + rec.id } : {}), ...(otherPayments.length ? { otherPayments } : {}) };
}
/* One proof, one payment in flight. Looking on the ledger for an earlier payment can't stop two payments that are
   both checked before either one lands, so settlePayout claims the proof first, in one atomic step. The default
   store lives in memory: a facilitator that restarts, or runs as several processes, passes its own store whose
   claim(id) is a single "insert if absent" kept on disk or in a database (and whose release(id) removes it).
   What this can't do: two separate facilitators that share no store can still both pay for one proof at the same
   moment. The second payment shows on the ledger afterwards, but it isn't prevented. Funders who don't share a
   facilitator should use the escrow path, where the money for one delivery is locked once. */
export class ProofClaims {
  constructor() { this.ids = new Set(); }
  claim(id) { if (this.ids.has(id)) return false; this.ids.add(id); return true; }
  release(id) { this.ids.delete(id); }
}
const defaultClaims = new ProofClaims();
const unknown = (hash, why) => { const e = new Error(`transaction ${hash} ${why} (it may or may not have gone through: look it up before retrying)`); e.unknownOutcome = true; e.hash = hash; return e; };
/** After a submit: only a validated ledger's success counts. */
function finalResult(res, hash) {
  if (!res || !res.result || res.result.validated !== true || !res.result.meta) throw unknown(hash, "has no validated result yet");
  if (res.result.meta.TransactionResult !== "tesSUCCESS") throw new Error(res.result.meta.TransactionResult);
  return hash;
}
/* An error from a submit is only a claim about what happened. Before anyone retries a payment, the validated ledger is
   asked about this exact transaction. Found there: that result is the answer, whatever the error said (the xrpl
   library reports "LastLedgerSequence passed" without looking the transaction up, and it can have landed in the very
   last ledger it was allowed in). Not found, and a validated ledger is already past its last ledger: it can never
   apply (e.notApplied). Anything else is unknown,
   and says so with the hash to look up. */
async function afterError(client, hash, lastLedger, e) {
  const look = async () => { try { const t = await client.request({ command: "tx", transaction: hash });
    if (t && t.result && t.result.validated === true && t.result.meta && typeof t.result.meta.TransactionResult === "string") return { result: { ...t.result, hash } }; } catch (x) { if (/txnNotFound/i.test(String(x && x.data && x.data.error) + " " + String(x && x.message))) return null; } return { unsure: true }; };   // a failed lookup is not "not found" (round 85)
  const found = await look(); if (found && found.result) return found;
  // "malformed" (tem) is one server's word, and it could have passed the transaction on before saying it. So the answer is
  // waited for: once the last ledger it was allowed in has gone by (about a minute), the ledger itself says (round 85)
  const refused = /(^|[^A-Za-z])tem[A-Z_]{3,}\b/.test(String(e.message)), wait = () => typeof client.pause === "function" ? client.pause(3000) : new Promise(r => setTimeout(r, 3000));
  let passed = false;
  for (let i = 0; ; i++) {
    try { const l = await client.request({ command: "ledger", ledger_index: "validated" }), idx = Number(l.result.ledger_index ?? (l.result.ledger && l.result.ledger.ledger_index));
      passed = l.result.validated === true && Number.isSafeInteger(lastLedger) && Number.isSafeInteger(idx) && idx > lastLedger; } catch (_) { /* can't tell */ }
    if (passed || !refused || i >= 60) break;
    await wait();
  }
  if (passed) { const late = await look(); if (late && late.result) return late; if (!late) { e.notApplied = true; throw e; } }
  e.unknownOutcome = true; e.hash = hash;
  e.message += ` (transaction ${hash} may or may not have gone through: look it up before retrying)`; throw e;
}
/** Step 3 (facilitator /settle). The payment is checked here, at the moment it is paid, with the same options
    verifyPayout takes ({ proofIssuer, confirm, ... }) plus an optional claims store. A payment that was never
    checked, or was swapped after an earlier check, is refused. Resolves with the hash only on a validated success. */
export async function settlePayout(client, presigned, options) {
  if (!options || typeof options !== "object" || typeof options.confirm !== "function") throw new Error("settlePayout needs the same options as verifyPayout: a payment is checked at the moment it is paid");
  const blob = presigned && presigned.blob, proofNftId = presigned && presigned.proofNftId;   // read once: what is checked is what is sent
  if (typeof blob !== "string" || typeof proofNftId !== "string") throw new Error("no signed payment (blob and proofNftId) to settle");
  const claims = options.claims || defaultClaims;
  if (typeof claims.claim !== "function" || typeof claims.release !== "function") throw new Error("the claims store must have atomic claim(id) and release(id) methods");
  const key = "proof-payout:" + proofNftId;
  if (!(await claims.claim(key))) throw new Error("a payment for this proof is already being settled or was settled");
  let keep = false, key2 = null;
  try {
    const v = await verifyPayout(client, { blob, proofNftId }, options);
    if (!v.ok) throw new Error("not settled: " + v.reason);
    // two proofs for one delivery are one payment too (round 85): the delivery is claimed as well
    if (v.delivery) { const k = "proof-delivery:" + v.delivery; if (!(await claims.claim(k))) throw new Error("a payment for this delivery is already being settled or was settled"); key2 = k; }
    const hash = xrpl.hashes.hashSignedTx(blob);
    let res;
    try { res = await client.submitAndWait(blob); }
    catch (e) {   // an error is only a claim: ask the validated ledger. Unless it can never apply, the proof stays claimed
      try { res = await afterError(client, hash, xrpl.decode(blob).LastLedgerSequence, e); } catch (x) { if (!x.notApplied) keep = true; throw x; }
    }
    try { finalResult(res, hash); } catch (e) { if (e.unknownOutcome) keep = true; throw e; }
    keep = true;   // paid: the proof stays claimed
    return hash;
  } finally { if (!keep) { if (key2) await claims.release(key2); await claims.release(key); } }
}

/** Make a PREIMAGE-SHA-256 condition/fulfillment pair (32-byte random preimage). */
export async function makeCondition() {
  const pre = new Uint8Array(32); globalThis.crypto.getRandomValues(pre);
  const hex = [...pre].map(b => b.toString(16).padStart(2, "0")).join("").toUpperCase();
  const d = await globalThis.crypto.subtle.digest("SHA-256", pre);
  const hash = [...new Uint8Array(d)].map(b => b.toString(16).padStart(2, "0")).join("").toUpperCase();
  return { condition: "A0258020" + hash + "810120", fulfillment: "A0228020" + hex };
}
/** Lock XRP (or an escrow-enabled token) until the fulfillment is revealed; cancels after cancelAfterSec. */
export async function lockEscrow(client, payerWallet, { destination, amount, condition, cancelAfterSec = 7 * 86400 }) {
  const now = await ledgerNow(client);   // the ledger's clock, not this computer's
  const prepared = feeOk(await client.autofill({ TransactionType: "EscrowCreate", Account: payerWallet.address, Destination: destination,
    Amount: amount, Condition: condition, CancelAfter: now.time + cancelAfterSec }));
  const signed = payerWallet.sign(prepared);
  return { hash: await sendSigned(client, signed, prepared), sequence: prepared.Sequence };   // the escrow is identified by owner + this sequence
}
const sendSigned = async (client, signed, prepared) => { let res;
  try { res = await client.submitAndWait(signed.tx_blob); } catch (e) { res = await afterError(client, signed.hash, prepared.LastLedgerSequence, e); }
  return finalResult(res, signed.hash); };
/** Release after the proof is verified. Anyone holding the fulfillment can finish it. */
export async function releaseEscrow(client, anyWallet, { owner, sequence, condition, fulfillment }) {
  const tx = feeOk(await client.autofill({ TransactionType: "EscrowFinish", Account: anyWallet.address, Owner: owner,
    OfferSequence: sequence, Condition: condition, Fulfillment: fulfillment }));
  return sendSigned(client, anyWallet.sign(tx), tx);
}
