/* Proof-of-Delivery NFT
   Mints an NFT that anchors a delivery record: a SHA-256 hash of the delivery photo, what was delivered,
   who confirmed it, and when. The photo itself stays off-ledger (e.g. IPFS); anyone holding the photo can
   re-hash it and compare. Confirmation codes are stored only as hashes so they can't be read back.

   Rule this block enforces: a proof needs at least one confirmation from someone the issuing organization
   doesn't control (recipient code, supplier signature, payee, or credentialed inspector). Self-reported
   proofs are marked as such and should not count toward any rating or review. */
// SPDX-License-Identifier: Apache-2.0
// Part of XRPL Building Blocks (open tools for transparent organizations on the XRP Ledger). Standalone: copy this one file.
// Needs: npm install xrpl   (tested with xrpl 5.4.0). Works in Node 18+ and modern browsers.
import * as xrpl from "xrpl";
import { ownNewestOr } from "./own-newest.js";

/** Most a transaction may pay in fees (0.5 XRP); normal fees are about 0.00001 XRP. */
export const MAX_FEE_DROPS = 500000;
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
/** Autofill, sign, submit and wait; throws unless the result is tesSUCCESS. */
async function submit(client, wallet, tx) {
  const prepared = await client.autofill(tx);
  // a congested network or a lying server can ask for a huge fee: refuse above the limit instead of paying it
  if (!(/^\d{1,12}$/.test(String(prepared.Fee)) && Number(prepared.Fee) <= MAX_FEE_DROPS)) throw new Error(`fee ${prepared.Fee} drops is above the ${MAX_FEE_DROPS}-drop limit: the network is congested or the server is misbehaving; try again later`);
  const signed = wallet.sign(prepared);
  let res;
  try { res = await client.submitAndWait(signed.tx_blob); }
  catch (e) { res = await afterError(client, signed.hash, prepared.LastLedgerSequence, e); }   // an error is only a claim: ask the validated ledger
  if (!res || !res.result || res.result.validated !== true || !res.result.meta) {   // not from a validated ledger: not final
    const e = new Error(`transaction ${signed.hash} has no validated result yet (it may or may not have gone through: look it up before retrying)`); e.unknownOutcome = true; e.hash = signed.hash; throw e; }
  const code = res.result.meta.TransactionResult;
  if (code !== "tesSUCCESS") throw new Error(code);
  return res.result;
}

export const TAXON_PROOF = 7001;
export const TF_TRANSFERABLE = 0x00000008;
export const CONFIRMER_TYPES = ["recipient_code", "supplier_signature", "payee_confirmation", "inspector_credential", "site_lead_code"];

/** SHA-256 of bytes (Uint8Array) or a hex string → uppercase hex. Uses Web Crypto (Node 18+ / browsers).
    A hex string must be whole bytes of real hex digits: anything else is refused, not quietly hashed as something else. */
export async function sha256Hex(data) {
  if (typeof data === "string" && !/^(?:[0-9a-fA-F]{2})*$/.test(data)) throw new Error("not a hex string (an even number of 0-9/a-f digits)");
  if (typeof data !== "string" && !(data instanceof Uint8Array)) throw new Error("photo must be bytes (Uint8Array) or a hex string");
  const bytes = typeof data === "string" ? Uint8Array.from((data.match(/../g) || []).map(h => parseInt(h, 16))) : data;
  const d = await globalThis.crypto.subtle.digest("SHA-256", bytes);
  return [...new Uint8Array(d)].map(b => b.toString(16).padStart(2, "0")).join("").toUpperCase();
}

/** Build the compact on-ledger record (must fit in 256 bytes once JSON-encoded).
    verifyConfirmation(c): YOUR check that an outside confirmation is real (the recipient's code checked by
    recipient-codes.js, the supplier's signature, the inspector's credential). Without it, or if it says no, a
    confirmation is only a label the organization typed in, so it doesn't count: the proof is marked self-reported. */
export async function buildProofRecord({ deliveryId, partner = null, profile, goods, value, photoBytes, photoFingerprint: fpr = null, ipfsCid, confirmations = [], verifyConfirmation = null }) {
  const photoHash = photoBytes ? await sha256Hex(photoBytes) : null;
  const outside = [], seen = new Set();
  for (const c of confirmations) {
    if (!c || !CONFIRMER_TYPES.includes(c.type) || seen.has(c.type)) continue;   // each kind of confirmation counts once
    let real = false; try { real = typeof verifyConfirmation === "function" && (await verifyConfirmation(c)) === true; } catch (_) {}
    if (real) { outside.push(c); seen.add(c.type); }
  }
  const rec = { t: "pod", id: deliveryId || null, pa: partner, p: profile, g: goods, v: value, ph: photoHash ? photoHash.slice(0, 32) : null, ah: normFingerprint(fpr), c: ipfsCid || null,
    k: outside.map(c => c.type.slice(0, 3)), s: outside.length ? 0 : 1, ts: Math.floor(Date.now() / 1000) };
  return rec;   // s:1 = self-reported (no outside confirmation)
}
export function recordToUri(rec) {
  const hex = xrpl.convertStringToHex(JSON.stringify(rec));
  if (hex.length > 512) throw new Error("proof record exceeds the 256-byte NFT URI limit; shorten fields or store a hash");
  return hex;
}
/** Mint the proof NFT from the organization's wallet. Returns { hash, nftId, selfReported }. */
export async function mintProof(client, orgWallet, rec, { transferable = false } = {}) {
  const r = await submit(client, orgWallet, { TransactionType: "NFTokenMint", Account: orgWallet.address,
    URI: recordToUri(rec), NFTokenTaxon: TAXON_PROOF, Flags: transferable ? TF_TRANSFERABLE : 0 });
  return { hash: r.hash, nftId: r.meta.nftoken_id || null, selfReported: rec.s === 1 };
}
/** Re-hash a photo and check it against a proof record. */
export async function verifyPhoto(rec, photoBytes) {
  return rec.ph != null && (await sha256Hex(photoBytes)).slice(0, 32) === rec.ph;
}
const decodeRec = uri => { try { return JSON.parse(xrpl.convertHexToString(uri)); } catch (_) { return null; } };
/** Read the proof NFTs an account still holds, every page of them (not just the first). Throws rather than
    return a partial list if there are more than maxPages pages. */
export async function readProofs(client, account, { maxPages = 50 } = {}) {
  const issuerOf = n => { if (n.Issuer) return n.Issuer; try { return xrpl.parseNFTokenID(n.NFTokenID).Issuer; } catch (_) { return null; } };
  const out = []; let marker;
  for (let page = 0; ; page++) {
    if (page >= maxPages) throw new Error("too many NFTs to read every proof (fail closed): raise maxPages");
    const r = await client.request({ command: "account_nfts", account, limit: 400, marker, ledger_index: "validated" });
    for (const n of r.result.account_nfts || []) if (n.NFTokenTaxon === TAXON_PROOF && issuerOf(n) === account) {   // only proofs this account minted
      const rec = decodeRec(n.URI); out.push({ nftId: n.NFTokenID, record: rec, selfReported: rec ? rec.s === 1 : true }); }
    marker = r.result.marker; if (!marker) return out;
  }
}
/** Every proof this account EVER minted, read from its transaction history, so a proof that was later burned or
    given away still counts when checking for a reused photo. gone: true marks proofs it no longer holds. */
export async function readProofHistory(client, account, { maxPages = 50 } = {}) {
  const held = new Set((await readProofs(client, account, { maxPages })).map(p => p.nftId));
  const out = []; let marker;
  for (let page = 0; ; page++) {
    if (page >= maxPages) {
      // outside round (Dec 22): past the read limit (strangers can fill any history), the account's own chain is read
      out.length = 0;
      for (const t of (await ownNewestOr(client, account, "history too long to read every proof")).reverse()) {
        const tx = t.tx_json, meta = t.meta;
        if (tx.TransactionType !== "NFTokenMint" || tx.NFTokenTaxon !== TAXON_PROOF || meta.TransactionResult !== "tesSUCCESS") continue;
        const rec = decodeRec(tx.URI), nftId = meta.nftoken_id || null;
        out.push({ nftId, record: rec, selfReported: rec ? rec.s === 1 : true, gone: !!nftId && !held.has(nftId), hash: t.hash });
      }
      return out;
    }
    let r; try { r = await client.request({ command: "account_tx", account, limit: 200, marker, forward: true, ledger_index_max: -1 }); }
    catch (e) { if (e && e.historyTooLong === true) { page = maxPages - 1; continue; } throw e; }   // several servers (ledger-quorum.js) page on their own: same way out
    for (const t of r.result.transactions || []) {
      const tx = t.tx_json || t.tx || {}, meta = t.meta || {};
      if (tx.TransactionType !== "NFTokenMint" || tx.Account !== account || tx.NFTokenTaxon !== TAXON_PROOF || meta.TransactionResult !== "tesSUCCESS") continue;
      const rec = decodeRec(tx.URI), nftId = meta.nftoken_id || null;
      out.push({ nftId, record: rec, selfReported: rec ? rec.s === 1 : true, gone: !!nftId && !held.has(nftId), hash: t.hash || tx.hash });
    }
    marker = r.result.marker; if (!marker) return out;
  }
}
/* ---------- visual photo fingerprint ----------
   Known limit: this 8x8 fingerprint catches re-saved, brightened, resized and mirrored photos, but heavy cropping,
   a 90-degree turn or a thick added border can beat it. Treat a "no match" as "not obviously reused", not proof.
   An exact file hash changes when a photo is re-saved, brightened or mirrored, so a reused photo slips past it. The
   capture app shrinks the photo to 8x8 grey pixels and passes them here; similar pictures give fingerprints a few bits
   apart, and verifiers compare them across every proof (proof-escrow.js checkDelivery). */
export function photoFingerprint(grey64) {
  if (!Array.isArray(grey64) || grey64.length !== 64 || !grey64.every(Number.isFinite)) throw new Error("need 64 grey values (an 8x8 thumbnail)");
  const avg = grey64.reduce((s, v) => s + v, 0) / 64; let bits = 0n;
  for (const v of grey64) bits = (bits << 1n) | (v > avg ? 1n : 0n);
  return bits.toString(16).padStart(16, "0");
}
/** Accepts "16 hex digits" or the delivery page's "high.low" form; returns 16 hex digits or null. */
export function normFingerprint(f) {
  if (typeof f !== "string") return null;
  const m = f.match(/^([0-9a-f]{1,8})\.([0-9a-f]{1,8})$/i); if (m) return (m[1].padStart(8, "0") + m[2].padStart(8, "0")).toLowerCase();
  return /^[0-9a-f]{16}$/i.test(f) ? f.toLowerCase() : null;
}
/** Bits that differ between two fingerprints; also tries the mirror image, so a flipped photo still matches. */
export function fingerprintDistance(a, b) {
  a = normFingerprint(a); b = normFingerprint(b); if (!a || !b) return 64;
  const x = BigInt("0x" + a), y = BigInt("0x" + b), pop = v => { let n = 0; while (v) { n += Number(v & 1n); v >>= 1n; } return n; };
  let m = 0n; for (let r = 0; r < 8; r++) { const row = (y >> BigInt(56 - 8 * r)) & 0xFFn; let rev = 0n; for (let c = 0; c < 8; c++) rev |= ((row >> BigInt(c)) & 1n) << BigInt(7 - c); m |= rev << BigInt(56 - 8 * r); }
  return Math.min(pop(x ^ y), pop(x ^ m));
}
