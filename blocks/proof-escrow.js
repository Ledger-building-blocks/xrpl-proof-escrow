// SPDX-License-Identifier: Apache-2.0
// Part of XRPL Building Blocks (open tools for transparent organizations on the XRP Ledger). Standalone: copy this one file.
// Needs: npm install xrpl   (tested with xrpl 5.4.0). Works in Node 18+ and modern browsers.
/* Proof Escrow: money that only releases when independent verifiers agree delivery happened.

   Works on today's XRP Ledger (Token Escrow, XLS-85, live on mainnet since Feb 2026), for XRP or tokens like RLUSD.

   How it works
   1. A DEALER that the paying organization doesn't control (e.g. an outside auditor) makes a random 32-byte key and
      gives the organization only its hash (the escrow Condition). The organization never sees the key, so it
      can't release the money to a friendly "partner" without proof.
   2. The key is split into N shares (Shamir secret sharing). Each share goes privately to a different independent
      verifier. Any K shares rebuild the key; K-1 shares reveal nothing about it.
   3. The organization locks the funds: EscrowCreate with that Condition, a CancelAfter refund deadline, and a memo
      stating the requirement (which delivery, whose proof NFT, which verifiers, K of N).
   4. Each verifier checks the proof on the ledger. If it passes, the verifier publishes its share in an on-ledger
      attestation. Approvals are public and permanent, so nobody can approve quietly.
   5. Once K attestations exist, ANYONE (usually the partner) rebuilds the key from the ledger and finishes the
      escrow. If K never approve before CancelAfter, the organization cancels and the money comes back.

   How many approvals: thresholdFor() gives recommended defaults: 2 of 3 for small organizations, 3 of 5 for
   larger ones, 4 of 5 for any payout of $25,000 or more. Verifiers are automated checkers run by different
   organizations (a shared network, never the paying organization's own deliveries checked by itself, and never a
   supplier checking its own deliveries). Any project can choose its own numbers.

   Trust assumptions, stated plainly: the dealer must delete the key after splitting it, and fewer than K verifiers
   may collude. With Smart Escrows (XLS-100, still a draft), the ledger could check the proof itself; see
   proposals/smart-escrow-draft.rs and proposals/proof-escrow.md. */
import * as xrpl from "xrpl";
import { ownNewestOr } from "./own-newest.js";

export const ASF_ALLOW_TRUSTLINE_LOCKING = 17;   // issuer flag a token needs before it can be escrowed
export const PROOF_TAXON = 7001;
const C = globalThis.crypto;
const toHex = b => [...b].map(x => x.toString(16).padStart(2, "0")).join("").toUpperCase();
const fromHex = h => Uint8Array.from(h.match(/../g).map(x => parseInt(x, 16)));
const memo = obj => [{ Memo: { MemoData: xrpl.convertStringToHex(JSON.stringify(obj)) } }];
const readMemo = tx => { try { return JSON.parse(xrpl.convertHexToString(tx.Memos[0].Memo.MemoData)); } catch (_) { return null; } };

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
const assetOf = a => typeof a === "string" ? "XRP" : a && typeof a === "object" && a.mpt_issuance_id ? "MPT." + a.mpt_issuance_id : a && typeof a === "object" ? String(a.currency) + "." + String(a.issuer) : "?";
const unitsOf = a => typeof a === "string" ? (/^\d{1,17}$/.test(a) ? Number(a) / 1e6 : NaN) : a && typeof a === "object" && typeof a.value === "string" && /^\d+(\.\d+)?(e-?\d+)?$/i.test(a.value) ? Number(a.value) : NaN;
/* An escrow is named by its owner and a sequence. One created with a Ticket has Sequence 0 and is named by the ticket's
   number instead: reading only Sequence let a second escrow for the same delivery hide behind a ticket (round 85). */
const seqOf = x => x.Sequence || x.TicketSequence || 0;
const peMemo = x => (x.Memos || []).map(m => { try { return JSON.parse(xrpl.convertHexToString(m.Memo.MemoData)); } catch (_) { return null; } }).find(m => m && m.t === "pe");
/** The validated transaction that created this escrow, or null if what the server shows doesn't fit the escrow itself. */
async function creationOf(client, node, owner, sequence) {
  const r = (await client.request({ command: "tx", transaction: node.PreviousTxnID })).result, c = r && (r.tx_json || r);
  if (!c || r.validated !== true || String(r.hash ?? c.hash).toUpperCase() !== String(node.PreviousTxnID).toUpperCase()) return null;
  if (!r.meta || r.meta.TransactionResult !== "tesSUCCESS") return null;
  const up = v => v == null ? null : String(v).toUpperCase(), amt = a => typeof a === "string" ? a : JSON.stringify([assetOf(a), a && a.value]);
  return c.TransactionType === "EscrowCreate" && c.Account === owner && c.Destination === node.Destination && seqOf(c) === sequence &&
    up(c.Condition) === up(node.Condition) && amt(c.Amount) === amt(node.Amount) ? c : null;
}
/** Most a transaction may pay in fees (0.5 XRP); normal fees are about 0.00001 XRP. */
export const MAX_FEE_DROPS = 500000;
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
  return { ...res.result, sequence: prepared.Sequence };
}

/* ---------- how many approvals: recommended defaults, by organization size and payout size ----------
   These are defaults, not requirements: any project can pass its own { n, k }. */
export const THRESHOLD_TIERS = {
  smallOrgBelowUSD: 1_000_000,      // annual gifts below this → a small organization
  largePayoutFromUSD: 25_000,       // a single payout at or above this → a large payout (e.g. a rebuild milestone)
  small: { n: 3, k: 2 },            // small organization, regular payout
  standard: { n: 5, k: 3 },         // mid-size and large organizations, regular payout
  largePayout: { n: 5, k: 4 },      // any organization, large payout
};
/** Pick { n, k } for one payout. A large payout always needs 4 of 5, whatever the organization's size. */
export function thresholdFor({ orgAnnualUSD, payoutUSD }, tiers = THRESHOLD_TIERS) {
  // outside review (Dec 24): a payout whose value didn't compute (NaN, missing, negative) used to fall through to the
  // easier tiers. An amount that can't be read is treated as a large one.
  if (!(typeof payoutUSD === "number" && Number.isFinite(payoutUSD) && payoutUSD >= 0)) return { ...tiers.largePayout, tier: "large payout (the payout's value couldn't be read)" };
  if (!(typeof orgAnnualUSD === "number" && Number.isFinite(orgAnnualUSD) && orgAnnualUSD >= 0)) orgAnnualUSD = Infinity;   // unknown size: not "small"
  if (payoutUSD >= tiers.largePayoutFromUSD) return { ...tiers.largePayout, tier: "large payout" };
  if (orgAnnualUSD < tiers.smallOrgBelowUSD) return { ...tiers.small, tier: "small organization" };
  return { ...tiers.standard, tier: "standard" };
}

/* ---------- Shamir secret sharing over GF(256) ---------- */
const EXP = new Uint8Array(512), LOG = new Uint8Array(256);
(() => { let x = 1; for (let i = 0; i < 255; i++) { EXP[i] = x; LOG[x] = i; x ^= (x << 1) ^ (x & 0x80 ? 0x11b : 0); x &= 0xff; } for (let i = 255; i < 512; i++) EXP[i] = EXP[i - 255]; })();
const gmul = (a, b) => (a && b) ? EXP[LOG[a] + LOG[b]] : 0;
const gdiv = (a, b) => { if (!b) throw new Error("divide by zero"); return a ? EXP[(LOG[a] + 255 - LOG[b]) % 255] : 0; };

/** Split secret bytes into n shares; any k rebuild it. Share = { x: 1..n, y: hex }. */
export function splitSecret(secret, n, k) {
  if (k < 2 || k > n || n > 255) throw new Error("need 2 <= k <= n <= 255");
  const shares = Array.from({ length: n }, (_, i) => ({ x: i + 1, y: new Uint8Array(secret.length) }));
  const cs = new Uint8Array(k);
  for (let b = 0; b < secret.length; b++) {
    cs[0] = secret[b]; C.getRandomValues(cs.subarray(1));          // random polynomial with f(0) = secret byte
    for (const s of shares) { let y = 0, xp = 1; for (let j = 0; j < k; j++) { y ^= gmul(cs[j], xp); xp = gmul(xp, s.x); } s.y[b] = y; }
  }
  return shares.map(s => ({ x: s.x, y: toHex(s.y) }));
}
/** Rebuild the secret from at least k shares (Lagrange interpolation at x = 0). */
export function combineShares(shares) {
  const ys = shares.map(s => fromHex(s.y)), len = ys[0].length, out = new Uint8Array(len);
  for (let b = 0; b < len; b++) {
    let acc = 0;
    for (let i = 0; i < shares.length; i++) {
      let num = 1, den = 1;
      for (let j = 0; j < shares.length; j++) if (i !== j) { num = gmul(num, shares[j].x); den = gmul(den, shares[i].x ^ shares[j].x); }
      acc ^= gmul(ys[i][b], gdiv(num, den));
    }
    out[b] = acc;
  }
  return out;
}

/* ---------- dealer (run by an independent party, never by the paying organization) ---------- */
/** Make the release key, its escrow condition and the verifier shares. Delete `key` afterwards. */
export async function deal(n, k) {
  const key = new Uint8Array(32); C.getRandomValues(key);
  const hash = toHex(new Uint8Array(await C.subtle.digest("SHA-256", key)));
  return { condition: "A0258020" + hash + "810120", shares: splitSecret(key, n, k), k, n, key };
}
export const fulfillmentFor = keyBytes => "A0228020" + toHex(keyBytes);
/** What the CHECKERS run together when they receive their shares, BEFORE the partner delivers: do the shares really
    open this escrow's lock? (The organization makes the shares; bad ones would block payment until it can refund.)
    everyGroup: true checks every group of k checkers, so one garbage share can't hide behind the others.
    Combining reveals the key to the checkers present, which is fine: any k of them can release the money anyway,
    and only ever to the partner. */
export async function sharesOpenCondition(shares, condition, k, { everyGroup = false } = {}) {
  const want = String(condition || "").toUpperCase(); if (!/^A0258020[0-9A-F]{64}810120$/.test(want)) return false;
  // round 85: the groups are all written out first, so an absurd list (125 of 255) could hang the program
  let count = 1; for (let i = 0; i < k; i++) count = count * (shares.length - i) / (i + 1);
  if (!Number.isInteger(k) || k < 1 || count > 20000) throw new Error("too many groups of shares to check (at most 20,000)");
  const groups = []; const g = (st, pick) => { if (pick.length === k) { groups.push(pick); return; } for (let i = st; i < shares.length; i++) g(i + 1, [...pick, shares[i]]); }; g(0, []);
  if (!groups.length) return false;
  let any = false;
  for (const grp of groups) {
    let ok = false; try { const key = combineShares(grp); ok = "A0258020" + toHex(new Uint8Array(await C.subtle.digest("SHA-256", key))).toUpperCase() + "810120" === want; } catch (_) {}
    if (ok) any = true; else if (everyGroup) return false;
  }
  return any;
}

const issuerOf = n => { if (n.Issuer) return n.Issuer; try { return xrpl.parseNFTokenID(n.NFTokenID).Issuer; } catch (_) { return null; } };
/* ---------- organization: lock the funds ---------- */
/** requirement: { deliveryId, proofIssuer, verifiers: [addresses], k } */
export async function lockForDelivery(client, orgWallet, { partner, amount, condition, requirement, refundAfterDays = 30, minApprovals = 2 }) {
  const vs = requirement.verifiers || [];
  if (new Set(vs).size !== vs.length) throw new Error("each checker can be listed only once (one person must not hold several approvals)");
  if (!(Number.isInteger(requirement.k) && requirement.k >= 2 && requirement.k <= vs.length)) throw new Error("the number of approvals needed must be a whole number from 2 to the number of checkers");
  if (!(Number.isInteger(minApprovals) && requirement.k >= minApprovals)) throw new Error(`this payout needs at least ${minApprovals} approvals (see thresholdFor), not ${requirement.k}`);
  if (!(typeof refundAfterDays === "number" && refundAfterDays > 0 && refundAfterDays <= 3650)) throw new Error("the refund date must be between 0 and 3,650 days away");
  condition = String(condition || "").toUpperCase();   // the ledger writes it in capitals: a lowercase copy used to look new
  if (!/^A0258020[0-9A-F]{64}810120$/.test(condition)) throw new Error("the escrow condition is malformed: make one with deal()");
  // one secret per escrow, ever: approvals for one would release both, and a finished escrow's secret is public. Until
  // round 85 only OPEN escrows were looked at, so a secret from a finished one could lock new money anyone could release
  const used = await secretUsedElsewhere(client, { owner: orgWallet.address, condition });
  if (used) throw new Error(`this release secret can't be used: ${used}. Make a new one with deal()`);
  const now = await ledgerNow(client);   // the refund date counts from the ledger's clock, not this computer's
  const r = await submit(client, orgWallet, {
    TransactionType: "EscrowCreate", Account: orgWallet.address, Destination: partner, Amount: amount, Condition: condition,
    CancelAfter: now.time + Math.ceil(refundAfterDays * 86400),
    Memos: memo({ t: "pe", d: requirement.deliveryId, pi: requirement.proofIssuer, v: requirement.verifiers, k: requirement.k, mv: requirement.minValue }) });
  return { hash: r.hash, owner: orgWallet.address, sequence: r.sequence };
}

/* ---------- verifier: check the proof, then attest ---------- */
/** The verifier's rule. Returns { ok, reason, proof }. Every verifier runs this independently against the ledger.
    confirm(record): REQUIRED. The verifier's own check of the outside confirmation (for example: the recipient's code
    matches the secret the verifier holds). A proof's own "confirmed" field is written by whoever minted it, so it is
    never trusted on its own. */
/* Visual photo fingerprints (64 bits, see proof-of-delivery.js photoFingerprint): copied here so this file stays
   standalone. Two photos within SAME_PHOTO_BITS of each other (or of each other's mirror image) are the same picture. */
export const SAME_PHOTO_BITS = 6;
const normFp = f => { if (typeof f !== "string") return null; const m = f.match(/^([0-9a-f]{1,8})\.([0-9a-f]{1,8})$/i);
  if (m) return (m[1].padStart(8, "0") + m[2].padStart(8, "0")).toLowerCase(); return /^[0-9a-f]{16}$/i.test(f) ? f.toLowerCase() : null; };
function fpDistance(a, b) {
  a = normFp(a); b = normFp(b); if (!a || !b) return 64;
  const x = BigInt("0x" + a), y = BigInt("0x" + b), pop = v => { let n = 0; while (v) { n += Number(v & 1n); v >>= 1n; } return n; };
  let m = 0n; for (let r = 0; r < 8; r++) { const row = (y >> BigInt(56 - 8 * r)) & 0xFFn; let rev = 0n; for (let c = 0; c < 8; c++) rev |= ((row >> BigInt(c)) & 1n) << BigInt(7 - c); m |= rev << BigInt(56 - 8 * r); }
  return Math.min(pop(x ^ y), pop(x ^ m));
}
export async function checkDelivery(client, { deliveryId, proofIssuer, minValue = 0, confirm, maxPages = 100, partner = null, requireFingerprint = true, requirePhoto = true, ignoreDeliveries = [] }) {
  if (typeof confirm !== "function") return { ok: false, reason: "no independent confirmation check configured: a proof can't vouch for itself" };
  // read EVERY page, so junk NFTs can't bury the real proof; judge EVERY proof for this delivery, not just the first
  const matches = [], photoUse = new Map(), fingerprints = [];
  const photo = rec => {
    if (ignoreDeliveries.includes(rec.id)) return;   // e.g. a proof minted under a mistyped delivery number and burned, once the checker has looked into it
    if (rec.ph) { if (!photoUse.has(rec.ph)) photoUse.set(rec.ph, new Set()); photoUse.get(rec.ph).add(rec.id); }
    if (normFp(rec.ah)) fingerprints.push({ id: rec.id, ah: rec.ah }); };
  const held = await listOf(client, { command: "account_nfts", account: proofIssuer, limit: 400, ledger_index: "validated" }, "account_nfts", maxPages);
  // round 85: a list cut off at the page limit used to be judged as if it were whole, so a reused photo could sit behind it
  if (!held.complete) return { ok: false, reason: "the proof issuer holds too many NFTs to compare every proof (fail closed): raise maxPages" };
  for (const n of held.items) {
    if (n.NFTokenTaxon !== PROOF_TAXON || !n.URI) continue;
    if (issuerOf(n) !== proofIssuer) continue;   // the account lists NFTs it OWNS; only ones it MINTED are its proofs
    let rec; try { rec = JSON.parse(xrpl.convertHexToString(n.URI)); } catch (_) { continue; }
    if (!rec || typeof rec !== "object") continue;
    photo(rec);
    if (rec.id === deliveryId) matches.push({ n, rec });
  }
  // round 85: and a proof that was burned after it was paid took its photo with it, so the photo could be used again
  if (matches.length) { let minted; try { minted = await everyProofMinted(client, proofIssuer, PROOF_TAXON, maxPages); } catch (e) { return { ok: false, reason: e.message }; }
    for (const m of minted) photo(m.rec); }
  if (!matches.length) return { ok: false, reason: "no proof-of-delivery NFT for this delivery on the ledger" };
  let last = "proof is self-reported: no outside confirmation";
  for (const { n, rec } of matches) {
    // outside review (Dec 24): the record is JSON anyone can mint, so its fields are checked for what they ARE, not only
    // compared. "s" must be absent or exactly 0 (a text "1" or true used to slip past); the value must be a real, finite
    // number (JSON 1e999 reads as Infinity and used to beat any minimum; text used to be converted quietly)
    if (!(rec.s === undefined || rec.s === null || rec.s === 0)) { last = "proof is self-reported: no outside confirmation"; continue; }
    if (!(typeof rec.v === "number" && Number.isFinite(rec.v) && typeof minValue === "number" && Number.isFinite(minValue) && rec.v >= minValue)) { last = "proof covers less than the escrowed amount"; continue; }
    if (partner && rec.pa !== partner) { last = `proof names ${rec.pa || "no partner"}, but the escrow pays ${partner}`; continue; }
    // a proof with no photo at all used to skip every photo check without a word; now it needs requirePhoto: false
    if (!rec.ph && requirePhoto) { last = "proof has no photo (a checker who accepts photo-less proofs must say so with requirePhoto: false)"; continue; }
    if (rec.ph && photoUse.get(rec.ph).size > 1) { last = `the same photo is used as proof for another delivery (${[...photoUse.get(rec.ph)].filter(x => x !== deliveryId).join(", ")})`; continue; }
    if (rec.ph && requireFingerprint && !normFp(rec.ah)) { last = "photo proof has no visual fingerprint, so a reused photo can't be ruled out"; continue; }
    const lookalike = normFp(rec.ah) && fingerprints.find(f => f.id !== deliveryId && fpDistance(f.ah, rec.ah) <= SAME_PHOTO_BITS);
    if (lookalike) { last = `this photo looks the same as the proof photo for another delivery (${lookalike.id}), even if edited, re-saved or mirrored`; continue; }
    if (!(await confirm(rec))) { last = "the outside confirmation didn't check out"; continue; }
    return { ok: true, reason: "proof found with outside confirmation", proof: n.NFTokenID, record: rec, photoChecked: !!rec.ph, duplicates: matches.length - 1 };   // >0 duplicates: flag for review
  }
  return { ok: false, reason: last, duplicates: matches.length - 1 };
}
/** What every verifier should run: reads the escrow itself (amount, partner) and the requirement written when it
    was created (delivery, proof issuer, minimum value), so nobody can tell the verifier a different story.
    payoutLimit: REQUIRED (round 85). The most this delivery may pay, as { asset: "XRP" or { currency, issuer }, max }
    or a function of the proof record that returns one. The minimum value in the escrow's memo is the organization's own
    number and says nothing about the money: 100,000 XRP could be locked against a delivery worth 1. Pass false only if
    you compare the escrow's amount yourself.
    minApprovals: the fewest approvals you accept for a payout of this size (see thresholdFor). */
export async function checkEscrowDelivery(client, { owner, sequence, confirm, maxPages = 100, requirePhoto = true, payoutLimit, minApprovals = 2, ignoreDeliveries = [] }) {
  if (payoutLimit == null) return { ok: false, reason: "no payout limit configured: nothing ties the escrow's amount to what the delivery is worth" };
  const node = (await client.request({ command: "ledger_entry", escrow: { owner, seq: sequence }, ledger_index: "validated" })).result.node;
  const c = await creationOf(client, node, owner, sequence);
  if (!c) return { ok: false, reason: "can't find the transaction that created this escrow" };
  const req = peMemo(c);
  if (!req || !req.d || !req.pi) return { ok: false, reason: "escrow has no delivery requirement" };
  if (!(typeof req.mv === "number" && Number.isFinite(req.mv) && req.mv > 0)) return { ok: false, reason: "escrow doesn't state the delivery's value" };
  if (!(Number.isInteger(req.k) && req.k >= minApprovals)) return { ok: false, reason: `this payout needs at least ${minApprovals} approvals, but the escrow asks for ${JSON.stringify(req.k)}` };
  // double-dipping: another of this organization's escrows for the SAME delivery that is still open or was released
  // (a cancelled one is fine: that's a refund and a new lock)
  const finished = new Set(), others = [];
  const note = (x, meta) => { if (meta && meta.TransactionResult && meta.TransactionResult !== "tesSUCCESS") return;
    if (x.TransactionType === "EscrowFinish" && x.Owner === owner) finished.add(x.OfferSequence);
    if (x.TransactionType === "EscrowCreate" && x.Account === owner && seqOf(x) !== sequence) { const m = peMemo(x); if (m && m.d === req.d) others.push(seqOf(x)); } };
  const h = await listOf(client, { command: "account_tx", account: owner, limit: 200 }, "transactions", maxPages);
  // outside round (Dec 22): past the read limit (strangers can fill any history), the organization's own chain gives
  // its other escrows for this delivery. Someone else may have released one of them, which only the full history
  // shows, so here a closed one that the organization didn't release itself can't be ruled out (fail closed)
  const fromChain = !h.complete;
  if (fromChain) {
    let own; try { own = await ownNewestOr(client, owner, "the organization's history is too long to rule out a second escrow for this delivery"); } catch (e) { return { ok: false, reason: e.message }; }
    for (const t of own) note(t.tx_json, t.meta);
  } else for (const t of h.items) note(t.tx_json || t.tx || {}, t.meta);
  for (const q of others) {
    if (finished.has(q)) return { ok: false, reason: `delivery ${req.d} was already paid by another escrow (sequence ${q})` };
    let open = false; try { open = !!(await client.request({ command: "ledger_entry", escrow: { owner, seq: q }, ledger_index: "validated" })).result.node; }
    // round 85: only "there is no such entry" means closed. A question that failed used to count as closed too
    catch (e) { if (!/entryNotFound|not ?found/i.test(String(e && e.data && e.data.error) + " " + String(e && e.message))) return { ok: false, reason: `couldn't tell whether another escrow (sequence ${q}) for delivery ${req.d} is still open (fail closed)` }; }
    if (open) return { ok: false, reason: `another open escrow (sequence ${q}) also pays for delivery ${req.d}` };
    if (fromChain) return { ok: false, reason: `another escrow (sequence ${q}) for delivery ${req.d} is closed, and with this history it can't be told whether it was released (fail closed)` };
  }
  const v = await checkDelivery(client, { deliveryId: req.d, proofIssuer: req.pi, minValue: req.mv, partner: node.Destination, confirm, maxPages, requirePhoto, ignoreDeliveries });
  if (!v.ok || payoutLimit === false) return v;
  let limit; try { limit = typeof payoutLimit === "function" ? await payoutLimit(v.record) : payoutLimit; } catch (e) { return { ok: false, reason: "the payout limit couldn't be worked out: " + e.message }; }
  if (!limit || typeof limit !== "object" || !(typeof limit.max === "number" && Number.isFinite(limit.max) && limit.max > 0)) return { ok: false, reason: "the payout limit must give an asset and a maximum above zero" };
  const want = typeof limit.asset === "string" ? limit.asset : assetOf(limit.asset), units = unitsOf(node.Amount);
  if (assetOf(node.Amount) !== want) return { ok: false, reason: `the escrow holds ${assetOf(node.Amount)}, but the limit for this delivery is in ${want}` };
  if (!(units > 0 && units <= limit.max)) return { ok: false, reason: `the escrow's amount is over the ${limit.max} this delivery may pay` };
  return v;
}
/** What a delivery PARTNER should run before delivering: are this escrow's terms fair? The organization chooses the
    checkers and the refund date, so it could name its own staff (who never approve) or a refund date that comes before
    the delivery can. trustedVerifiers: independent checkers the partner accepts (e.g. a vetted list). */
export async function checkEscrowTerms(client, { owner, sequence, partner, trustedVerifiers, minDaysToDeliver = 14, minAmount }) {
  const problems = [];
  const node = (await client.request({ command: "ledger_entry", escrow: { owner, seq: sequence }, ledger_index: "validated" })).result.node;
  const c = await creationOf(client, node, owner, sequence), req = c ? peMemo(c) : null;
  if (node.Destination !== partner) problems.push("the escrow doesn't pay you");
  if (!req) problems.push("the escrow doesn't state who checks the delivery");
  else {
    const trusted = new Set(trustedVerifiers || []), v = Array.isArray(req.v) ? req.v : [], uniq = new Set(v);
    if (uniq.size !== v.length) problems.push("the same checker is listed more than once (one person would hold several approvals)");
    const outside = v.filter(a => trusted.has(a));
    if (outside.length < v.length) problems.push(`${v.length - outside.length} of the ${v.length} checkers aren't on your trusted list`);
    if (!(Number.isInteger(req.k) && req.k >= 2 && req.k < uniq.size)) problems.push(`needs ${JSON.stringify(req.k)} of ${uniq.size} different checkers: it must need at least 2 and leave room for one to be absent`);
  }
  const nowR = (await ledgerNow(client)).time;   // the ledger's clock: a slow one here made a short deadline look long
  if (!node.CancelAfter || node.CancelAfter - nowR < minDaysToDeliver * 86400) problems.push(`the organization can take the money back in under ${minDaysToDeliver} days`);
  if (minAmount != null) {   // same asset, then at least the agreed amount (XRP in drops, tokens by currency + issuer)
    // an MPT matches only by its issuance id (it has no currency or issuer, so comparing those would match any MPT)
    const A = node.Amount, sameAsset = typeof A === "string" ? typeof minAmount === "string"
      : !!(A && typeof A === "object" && minAmount && typeof minAmount === "object") && (A.mpt_issuance_id != null || minAmount.mpt_issuance_id != null
        ? typeof A.mpt_issuance_id === "string" && A.mpt_issuance_id === minAmount.mpt_issuance_id
        : typeof A.currency === "string" && A.currency === minAmount.currency && A.issuer === minAmount.issuer);
    const enough = !sameAsset ? false : typeof A === "string" ? /^\d+$/.test(A) && BigInt(A) >= BigInt(minAmount) : Number(A.value) >= Number(minAmount.value);
    if (!sameAsset) problems.push("the escrow holds a different asset than the agreed price");
    else if (!enough) problems.push("the escrow holds less than the agreed price"); }
  if (node.FinishAfter && node.FinishAfter > node.CancelAfter) problems.push("it can never be released before it can be refunded");
  return { ok: problems.length === 0, problems };
}
/** Watchdog check: the same release condition used on more than one escrow means an approval could pay twice. */
export function findReusedConditions(escrows) {
  const by = Object.create(null); for (const e of escrows) if (e.condition) (by[e.condition] = by[e.condition] || []).push(e);
  return Object.values(by).filter(g => g.length > 1);
}
/** Publish approval + share on the ledger (a memo on a no-op AccountSet from the verifier's own account). */
/* A published share is public forever, and enough of them rebuild the escrow's secret for ANYONE. So before publishing,
   the checker confirms the secret guards THIS escrow only: the escrow on the ledger has the condition the checker's
   share belongs to, no other open escrow of the organization uses it, and no escrow the organization ever created with
   another sequence used it (a finished or cancelled one may already have exposed it). Otherwise one round of approvals
   would also release a second escrow, for example to an insider, with no delivery checked (an approval replay). */
export async function secretUsedOnlyHere(client, { owner, sequence, condition, pages = 50 }) {
  if (!/^A0258020[0-9A-F]{64}810120$/i.test(String(condition || ""))) return "the checker must state the escrow condition its share belongs to";
  let node = null; try { node = (await client.request({ command: "ledger_entry", escrow: { owner, seq: sequence }, ledger_index: "validated" })).result.node; } catch (_) {}
  if (!node) return "that escrow isn't open on the ledger";
  if (String(node.Condition).toUpperCase() !== condition.toUpperCase()) return "the escrow on the ledger is locked with a different secret than the one this share belongs to";
  return secretUsedElsewhere(client, { owner, condition, sequence, index: node.index, pages });
}
/** Has this organization used the secret on any other escrow, open or closed? A reason, or null. */
async function secretUsedElsewhere(client, { owner, condition, sequence = null, index = null, pages = 50 }) {
  const is = c => String(c || "").toUpperCase() === condition.toUpperCase();
  const open = await listOf(client, { command: "account_objects", account: owner, type: "escrow", limit: 400, ledger_index: "validated" }, "account_objects", pages);
  // (escrows other people made TO this account are listed here too; only its own matter)
  for (const e of open.items) if ((index == null || e.index !== index) && is(e.Condition)) return `another open escrow (to ${e.Destination}) uses the same secret: approving would release both`;
  if (!open.complete) return "too many open escrows to check (fail closed)";
  const h = await listOf(client, { command: "account_tx", account: owner, limit: 200 }, "transactions", pages);
  // outside round (Dec 22): past the read limit (strangers can fill any history), the organization's own chain is
  // read. Any other escrow that used this secret was created by the organization itself, so it's in that chain
  let list = h.items; if (!h.complete) try { list = await ownNewestOr(client, owner, "the organization's history is too long to check"); } catch (e) { return e.message; }
  for (const t of list) { const x = t.tx_json || t.tx || {}; if (!is(x.Condition)) continue;
    if (x.TransactionType === "EscrowCreate" && x.Account === owner && seqOf(x) !== sequence)
      return `the organization used this secret on another escrow before (sequence ${seqOf(x)}): it may already be exposed`;
    if ((x.TransactionType === "EscrowFinish" || x.TransactionType === "EscrowCancel") && x.Owner === owner && x.OfferSequence !== sequence)
      return `another of the organization's escrows (sequence ${x.OfferSequence}) with this secret was already ${x.TransactionType === "EscrowFinish" ? "released: the secret is public" : "closed"}`; }
  return null;
}
export async function attest(client, verifierWallet, { owner, sequence, share, proofNft, condition }) {
  const problem = await secretUsedOnlyHere(client, { owner, sequence, condition });
  if (problem) throw new Error("not approving: " + problem);
  return (await submit(client, verifierWallet, { TransactionType: "AccountSet", Account: verifierWallet.address,
    Memos: memo({ t: "pe-ok", o: owner, q: sequence, p: proofNft, x: share.x, y: share.y }) })).hash;
}

/* ---------- anyone: collect approvals from the ledger and release ---------- */
const validShare = s => Number.isInteger(s.x) && s.x >= 1 && s.x <= 255 && typeof s.y === "string" && /^[0-9A-Fa-f]{64}$/.test(s.y);
/* Outside review (Dec 24): only each checker's NEWEST approval used to be kept, so a bad share posted after a good one
   (a mistake, or a stolen key) hid the good one and blocked the release. With every: true, up to 4 different shares per
   checker are returned, newest first, and releaseIfApproved tries them as alternatives. */
export async function collectAttestations(client, { owner, sequence, verifiers, pages = 50, every = false }) {
  if (every) return collectEvery(client, { owner, sequence, verifiers, pages });
  const found = [];
  for (const v of verifiers) {
    let got = false;   // read past any spam sent to the verifier's account
    const h = await listOf(client, { command: "account_tx", account: v, limit: 200 }, "transactions", pages);
    for (const t of h.items) {
      const tx = t.tx_json || t.tx; if (!tx || tx.Account !== v || !tx.Memos) continue;
      if (t.meta && t.meta.TransactionResult && t.meta.TransactionResult !== "tesSUCCESS") continue;
      const m = readMemo(tx);
      if (m && m.t === "pe-ok" && m.o === owner && m.q === sequence && validShare(m)) { found.push({ verifier: v, x: m.x, y: m.y, hash: t.hash || tx.hash }); got = true; break; }
    }
    if (!got && !h.complete) {
      // outside round (Dec 22): past the read limit (strangers can fill any history), the checker's own chain is read
      let own = []; try { own = await ownNewestOr(client, v, "history too long"); } catch (_) { /* no approval found: fail closed */ }
      for (const t of own) { const tx = t.tx_json; if (!tx.Memos || t.meta.TransactionResult !== "tesSUCCESS") continue;
        const m = readMemo(tx);
        if (m && m.t === "pe-ok" && m.o === owner && m.q === sequence && validShare(m)) { found.push({ verifier: v, x: m.x, y: m.y, hash: t.hash }); break; } }
    }
  }
  return found;
}
const SHARES_PER_CHECKER = 4;
async function collectEvery(client, { owner, sequence, verifiers, pages }) {
  const found = [];
  for (const v of verifiers) {
    const mine = [], seen = new Set();
    const take = (tx, hash) => { const m = readMemo(tx);
      if (m && m.t === "pe-ok" && m.o === owner && m.q === sequence && validShare(m) && !seen.has(m.x + ":" + m.y) && mine.length < SHARES_PER_CHECKER) { seen.add(m.x + ":" + m.y); mine.push({ verifier: v, x: m.x, y: m.y, hash }); } };
    const { items, complete } = await listOf(client, { command: "account_tx", account: v, limit: 200 }, "transactions", pages);
    for (const t of items) {
      const tx = t.tx_json || t.tx; if (!tx || tx.Account !== v || !tx.Memos) continue;
      if (t.meta && t.meta.TransactionResult && t.meta.TransactionResult !== "tesSUCCESS") continue;
      take(tx, t.hash || tx.hash);
    }
    if (!complete && !mine.length) {
      let own = []; try { own = await ownNewestOr(client, v, "history too long"); } catch (_) { /* no approval found: fail closed */ }
      for (const t of own) { const tx = t.tx_json; if (!tx.Memos || t.meta.TransactionResult !== "tesSUCCESS") continue; take(tx, t.hash); }
    }
    found.push(...mine);
  }
  return found;
}
// every group of k approvals from k DIFFERENT checkers with k different share numbers
function* groupsOf(arr, k, start = 0, pick = []) {
  if (pick.length === k) { yield pick; return; }
  for (let i = start; i < arr.length; i++) {
    if (pick.some(p => p.verifier === arr[i].verifier || p.x === arr[i].x)) continue;
    yield* groupsOf(arr, k, i + 1, [...pick, arr[i]]);
  }
}
/** Rebuild the key from >= k attestations and finish the escrow. Tries every group of k, so one bad or
    forged share can't block release; it's reported so the bad verifier can be removed. */
export async function releaseIfApproved(client, anyWallet, { owner, sequence, condition, verifiers, k }) {
  // outside review (Dec 24): the condition is compared in one letter case (a lowercase copy used to never release, with
  // a reason that blamed the checkers), and a malformed one is refused up front
  condition = String(condition || "").toUpperCase();
  if (!/^A0258020[0-9A-F]{64}810120$/.test(condition)) return { released: false, approvals: 0, needed: k, reason: "the escrow condition is malformed" };
  if (!(Number.isInteger(k) && k >= 2)) return { released: false, approvals: 0, needed: k, reason: "the number of approvals needed must be a whole number of at least 2" };
  const att = await collectAttestations(client, { owner, sequence, verifiers: [...new Set(verifiers)], every: true });
  const approvals = new Set(att.map(a => a.verifier)).size;
  if (approvals < k) return { released: false, approvals, needed: k };
  for (const group of groupsOf(att, k)) {
    // two checkers holding the same share number used to crash the whole release with "divide by zero"
    let key; try { key = combineShares(group); } catch (_) { continue; }
    const hash = toHex(new Uint8Array(await C.subtle.digest("SHA-256", key))).toUpperCase();
    if ("A0258020" + hash + "810120" !== condition) continue;
    const r = await submit(client, anyWallet, { TransactionType: "EscrowFinish", Account: anyWallet.address, Owner: owner,
      OfferSequence: sequence, Condition: condition, Fulfillment: fulfillmentFor(key) });
    const good = new Set(group.map(g => g.verifier));
    // any attestation whose share doesn't sit on the same polynomial is suspect
    const suspect = [];
    for (const a of att) { if (good.has(a.verifier) && group.some(g => g.x === a.x && g.y === a.y)) continue;
      let same = false; try { const others = group.filter(g => g.verifier !== a.verifier && g.x !== a.x).slice(0, k - 1); same = others.length === k - 1 && toHex(combineShares([...others, a])) === toHex(key); } catch (_) {}
      if (!same && !suspect.includes(a.verifier)) suspect.push(a.verifier); }
    return { released: true, hash: r.hash, approvals, needed: k, usedVerifiers: [...good], badShares: suspect };
  }
  return { released: false, approvals, needed: k, reason: "no group of approvals rebuilds the escrow key (bad or forged shares)" };
}
/** After the refund deadline, the organization takes the money back. */
export async function refund(client, orgWallet, { owner, sequence }) {
  return (await submit(client, orgWallet, { TransactionType: "EscrowCancel", Account: orgWallet.address, Owner: owner, OfferSequence: sequence })).hash;
}
/** Token issuers must allow escrow once (XLS-85). */
export async function allowTokenEscrow(client, issuerWallet) {
  return (await submit(client, issuerWallet, { TransactionType: "AccountSet", Account: issuerWallet.address, SetFlag: ASF_ALLOW_TRUSTLINE_LOCKING })).hash;
}
