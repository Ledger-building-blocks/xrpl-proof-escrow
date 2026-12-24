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


const RIPPLE_EPOCH = 946684800;
const issuerOf = n => { if (n.Issuer) return n.Issuer; try { return xrpl.parseNFTokenID(n.NFTokenID).Issuer; } catch (_) { return null; } };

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
  const signed = payerWallet.sign(await client.autofill(tx));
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
   exchange address a tag decides whose balance is credited). */
const assetOf = a => typeof a === "string" ? "XRP" : a && typeof a === "object" && a.mpt_issuance_id ? "MPT." + a.mpt_issuance_id : a && typeof a === "object" ? String(a.currency) + "." + String(a.issuer) : "?";
const unitsOf = a => typeof a === "string" ? (/^\d{1,17}$/.test(a) ? Number(a) / 1e6 : NaN) : a && typeof a === "object" && typeof a.value === "string" && /^\d+(\.\d+)?(e-?\d+)?$/i.test(a.value) ? Number(a.value) : NaN;
export async function verifyPayout(client, presigned, { proofIssuer, proofTaxon = 7001, maxPages = 100, confirm, payoutLimit, destinationTag = null }) {
  if (typeof confirm !== "function") return { ok: false, reason: "no independent confirmation check configured: a proof can't vouch for itself" };
  if (payoutLimit == null) return { ok: false, reason: "no payout limit configured: nothing ties the payment's amount to what the proof is worth" };
  let nft = null, marker;
  for (let i = 0; i < maxPages && !nft; i++) {
    const r = await client.request({ command: "account_nfts", account: proofIssuer, limit: 400, marker, ledger_index: "validated" });
    nft = (r.result.account_nfts || []).find(n => n.NFTokenID === presigned.proofNftId && n.NFTokenTaxon === proofTaxon && issuerOf(n) === proofIssuer) || null;   // minted by the issuer, not just held
    marker = r.result.marker; if (!marker) break;
  }
  if (!nft) return { ok: false, reason: "no proof-of-delivery NFT on the ledger" };
  const tx = xrpl.decode(presigned.blob);
  if (tx.InvoiceID !== await invoiceIdFor(presigned.proofNftId)) return { ok: false, reason: "payment isn't bound to this proof" };
  let rec = null; try { rec = JSON.parse(xrpl.convertHexToString(nft.URI)); } catch (_) {}
  if (!rec || !rec.pa) return { ok: false, reason: "the proof doesn't name the partner who delivered" };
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
  if (tx.TransactionType !== "Payment" || (tx.Flags & 0x00020000) || tx.SendMax != null || tx.DeliverMin != null || tx.Paths != null) return { ok: false, reason: "the payout must be a plain payment (no partial payment, SendMax, DeliverMin or Paths)" };
  // the ledger doesn't stop two payments carrying the same InvoiceID: look for an earlier one from this payer
  marker = undefined;
  for (let i = 0; i < maxPages; i++) {
    const h = await client.request({ command: "account_tx", account: tx.Account, limit: 200, marker });
    for (const t of h.result.transactions || []) { const x = t.tx_json || t.tx;
      if (x && x.Account === tx.Account && x.TransactionType === "Payment" && x.InvoiceID === tx.InvoiceID && (!t.meta || t.meta.TransactionResult === "tesSUCCESS"))
        return { ok: false, reason: "this proof was already paid" }; }
    marker = h.result.marker; if (!marker) break;
    if (i === maxPages - 1) {
      // outside round (Dec 22): past the read limit (strangers can fill any history), the payer's own chain is read
      let own; try { own = await ownNewestOr(client, tx.Account, "payer history too long to check for an earlier payment"); } catch (e) { return { ok: false, reason: e.message }; }
      for (const t of own) { const x = t.tx_json;
        if (x.TransactionType === "Payment" && x.InvoiceID === tx.InvoiceID && t.meta.TransactionResult === "tesSUCCESS") return { ok: false, reason: "this proof was already paid" }; }
    }
  }
  // double-dipping: the same delivery paid by a DIFFERENT funder. The partner's incoming history shows every payment
  // carrying this proof's InvoiceID, whoever sent it.
  marker = undefined;
  for (let i = 0; i < maxPages; i++) {
    const h = await client.request({ command: "account_tx", account: tx.Destination, limit: 200, marker });
    for (const t of h.result.transactions || []) { const x = t.tx_json || t.tx;
      if (x && x.Destination === tx.Destination && x.TransactionType === "Payment" && x.InvoiceID === tx.InvoiceID && (!t.meta || t.meta.TransactionResult === "tesSUCCESS"))
        return { ok: false, reason: `this delivery was already paid for (by ${x.Account})` }; }
    marker = h.result.marker; if (!marker) return { ok: true };
  }
  return { ok: false, reason: "partner's history too long to check for an earlier payment (fail closed)" };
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
   apply (e.notApplied). A "tem" refusal is malformed and no server will ever apply it. Anything else is unknown,
   and says so with the hash to look up. */
async function afterError(client, hash, lastLedger, e) {
  const look = async () => { try { const t = await client.request({ command: "tx", transaction: hash });
    if (t && t.result && t.result.validated === true && t.result.meta && typeof t.result.meta.TransactionResult === "string") return { result: { ...t.result, hash } }; } catch (_) {} return null; };
  const found = await look(); if (found) return found;
  let passed = false;
  try { const l = await client.request({ command: "ledger", ledger_index: "validated" }), idx = Number(l.result.ledger_index ?? (l.result.ledger && l.result.ledger.ledger_index));
    passed = l.result.validated === true && Number.isSafeInteger(lastLedger) && Number.isSafeInteger(idx) && idx > lastLedger; } catch (_) {}
  if (passed) { const late = await look(); if (late) return late; e.notApplied = true; throw e; }
  if (/(^|[^A-Za-z])tem[A-Z_]{3,}\b/.test(String(e.message))) { e.notApplied = true; throw e; }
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
  let keep = false;
  try {
    const v = await verifyPayout(client, { blob, proofNftId }, options);
    if (!v.ok) throw new Error("not settled: " + v.reason);
    const hash = xrpl.hashes.hashSignedTx(blob);
    let res;
    try { res = await client.submitAndWait(blob); }
    catch (e) {   // an error is only a claim: ask the validated ledger. Unless it can never apply, the proof stays claimed
      try { res = await afterError(client, hash, xrpl.decode(blob).LastLedgerSequence, e); } catch (x) { if (!x.notApplied) keep = true; throw x; }
    }
    try { finalResult(res, hash); } catch (e) { if (e.unknownOutcome) keep = true; throw e; }
    keep = true;   // paid: the proof stays claimed
    return hash;
  } finally { if (!keep) await claims.release(key); }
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
  const prepared = await client.autofill({ TransactionType: "EscrowCreate", Account: payerWallet.address, Destination: destination,
    Amount: amount, Condition: condition, CancelAfter: Math.floor(Date.now() / 1000) - RIPPLE_EPOCH + cancelAfterSec });
  const signed = payerWallet.sign(prepared);
  finalResult(await client.submitAndWait(signed.tx_blob), signed.hash);
  return { hash: signed.hash, sequence: prepared.Sequence };   // the escrow is identified by owner + this sequence
}
/** Release after the proof is verified. Anyone holding the fulfillment can finish it. */
export async function releaseEscrow(client, anyWallet, { owner, sequence, condition, fulfillment }) {
  const tx = await client.autofill({ TransactionType: "EscrowFinish", Account: anyWallet.address, Owner: owner,
    OfferSequence: sequence, Condition: condition, Fulfillment: fulfillment });
  const signed = anyWallet.sign(tx);
  return finalResult(await client.submitAndWait(signed.tx_blob), signed.hash);
}
