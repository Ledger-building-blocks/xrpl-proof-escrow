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

/** Autofill, sign, submit and wait; throws unless the result is tesSUCCESS. */
async function submit(client, wallet, tx) {
  const prepared = await client.autofill(tx);
  const signed = wallet.sign(prepared);
  const res = await client.submitAndWait(signed.tx_blob);
  const code = res.result.meta.TransactionResult;
  if (code !== "tesSUCCESS") throw new Error(code);
  return res.result;
}

export const TAXON_PROOF = 7001;
export const TF_TRANSFERABLE = 0x00000008;
export const CONFIRMER_TYPES = ["recipient_code", "supplier_signature", "payee_confirmation", "inspector_credential", "site_lead_code"];

/** SHA-256 of bytes (Uint8Array) or a hex string → uppercase hex. Uses Web Crypto (Node 18+ / browsers). */
export async function sha256Hex(data) {
  const bytes = typeof data === "string" ? Uint8Array.from(data.match(/../g).map(h => parseInt(h, 16))) : data;
  const d = await globalThis.crypto.subtle.digest("SHA-256", bytes);
  return [...new Uint8Array(d)].map(b => b.toString(16).padStart(2, "0")).join("").toUpperCase();
}

/** Build the compact on-ledger record (must fit in 256 bytes once JSON-encoded). */
export async function buildProofRecord({ deliveryId, partner = null, profile, goods, value, photoBytes, photoFingerprint: fpr = null, ipfsCid, confirmations = [] }) {
  const photoHash = photoBytes ? await sha256Hex(photoBytes) : null;
  const outside = confirmations.filter(c => CONFIRMER_TYPES.includes(c.type));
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
/** Read proof NFTs back from an account and decode them. */
export async function readProofs(client, account) {
  const r = await client.request({ command: "account_nfts", account });
  const issuerOf = n => { if (n.Issuer) return n.Issuer; try { return xrpl.parseNFTokenID(n.NFTokenID).Issuer; } catch (_) { return null; } };
  return (r.result.account_nfts || []).filter(n => n.NFTokenTaxon === TAXON_PROOF && issuerOf(n) === account).map(n => {   // only proofs this account minted
    let rec = null; try { rec = JSON.parse(xrpl.convertHexToString(n.URI)); } catch (_) {}
    return { nftId: n.NFTokenID, record: rec, selfReported: rec ? rec.s === 1 : true };
  });
}
/* ---------- visual photo fingerprint ----------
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
