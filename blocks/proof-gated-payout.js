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
export async function verifyPayout(client, presigned, { proofIssuer, proofTaxon = 7001, maxPages = 100, confirm }) {
  if (typeof confirm !== "function") return { ok: false, reason: "no independent confirmation check configured: a proof can't vouch for itself" };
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
  if (rec.s === 1) return { ok: false, reason: "the proof is self-reported (no outside confirmation)" };
  if (!(await confirm(rec))) return { ok: false, reason: "the outside confirmation didn't check out" };
  if (tx.TransactionType !== "Payment" || (tx.Flags & 0x00020000) || tx.SendMax != null || tx.DeliverMin != null || tx.Paths != null) return { ok: false, reason: "the payout must be a plain payment (no partial payment, SendMax, DeliverMin or Paths)" };
  // the ledger doesn't stop two payments carrying the same InvoiceID: look for an earlier one from this payer
  marker = undefined;
  for (let i = 0; i < maxPages; i++) {
    const h = await client.request({ command: "account_tx", account: tx.Account, limit: 200, marker });
    for (const t of h.result.transactions || []) { const x = t.tx_json || t.tx;
      if (x && x.Account === tx.Account && x.TransactionType === "Payment" && x.InvoiceID === tx.InvoiceID && (!t.meta || t.meta.TransactionResult === "tesSUCCESS"))
        return { ok: false, reason: "this proof was already paid" }; }
    marker = h.result.marker; if (!marker) break;
    if (i === maxPages - 1) return { ok: false, reason: "payer history too long to check for an earlier payment (fail closed)" };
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
/** Step 3 (facilitator /settle). */
export async function settlePayout(client, presigned) {
  const res = await client.submitAndWait(presigned.blob);
  if (res.result.meta.TransactionResult !== "tesSUCCESS") throw new Error(res.result.meta.TransactionResult);
  return res.result.hash;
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
  const res = await client.submitAndWait(payerWallet.sign(prepared).tx_blob);
  if (res.result.meta.TransactionResult !== "tesSUCCESS") throw new Error(res.result.meta.TransactionResult);
  return { hash: res.result.hash, sequence: prepared.Sequence };   // the escrow is identified by owner + this sequence
}
/** Release after the proof is verified. Anyone holding the fulfillment can finish it. */
export async function releaseEscrow(client, anyWallet, { owner, sequence, condition, fulfillment }) {
  const tx = await client.autofill({ TransactionType: "EscrowFinish", Account: anyWallet.address, Owner: owner,
    OfferSequence: sequence, Condition: condition, Fulfillment: fulfillment });
  const res = await client.submitAndWait(anyWallet.sign(tx).tx_blob);
  if (res.result.meta.TransactionResult !== "tesSUCCESS") throw new Error(res.result.meta.TransactionResult);
  return res.result.hash;
}
