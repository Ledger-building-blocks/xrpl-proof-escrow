// SPDX-License-Identifier: Apache-2.0
/* An account's own transactions, read so that strangers can't stop the read (outside round, Dec 22).
   Checked on Testnet (Dec 22): with Deposit Authorization and every "disallow incoming" setting on, other people can
   still add EscrowCreate and CredentialCreate/CredentialDelete to an account's history for a few drops each, so a
   history can be made too long to page through. An account that turns on AccountTxnID as its very first transaction
   leaves a chain the ledger keeps for it: its account root always names its last transaction, a transaction that names
   its prior is checked by the ledger itself (tefWRONG_PRIOR otherwise), and for one that doesn't, the account root just
   before its ledger names the one before it. Following that chain reads only the account's own transactions.
   ownTransactions() pages through the history the quick way when it can, and follows the chain only when the history is
   too long; both ways apply the same rules, so they give the same answer:
     - every own transaction's hash is checked against its fields,
     - the sequence numbers run from the account's first + 1 to its live next one with no gap and no ticket,
     - the first one turned AccountTxnID on, and it was never turned off.
   The transaction that turned it on is left out of the answer. Fails closed (throws) on anything else.
   Shared, unchanged, by the add-ons that use it. */
import { hashes } from "xrpl";

const ZERO = "0".repeat(64), HASH = /^[0-9A-F]{64}$/;
const NOT_TX_FIELDS = new Set(["date", "hash", "ledger_index", "inLedger", "ctid", "validated", "meta", "close_time_iso", "ledger_hash"]);
/** The signed fields of a transaction as a server shows it (API 1 or 2). */
export function txFields(tx) {
  const o = Object.fromEntries(Object.entries(tx).filter(([k]) => !NOT_TX_FIELDS.has(k)));
  if (o.DeliverMax !== undefined) { if (o.Amount === undefined) o.Amount = o.DeliverMax; else if (JSON.stringify(o.Amount) !== JSON.stringify(o.DeliverMax)) throw new Error("DeliverMax and Amount differ"); delete o.DeliverMax; }
  return o;
}
const hashOk = (tx, hash) => { try { return hashes.hashSignedTx(txFields(tx)) === String(hash).toUpperCase(); } catch { return false; } };
// the start of a paged read: a quorum client reads whole lists on its own, so it has its own way to give only the start
const startOf = (client, q) => typeof client.firstPage === "function" ? client.firstPage(q) : client.request(q);
const errText = e => String(e && e.data && e.data.error) + " " + String(e && e.message);

/** The account's own validated transactions up to ledger `upTo` (failed ones too), oldest first, as account_tx-style
 *  entries { tx_json, meta, hash, ledger_index, validated: true, close_time_iso? }. */
export async function ownTransactions(client, account, upTo, { maxPages = 50, maxSteps = 10000, includeStart = false } = {}) {
  if (!Number.isSafeInteger(upTo) || upTo < 1) throw new Error("ownTransactions needs a validated ledger index");
  let info;
  try { info = await client.request({ command: "account_info", account, ledger_index: upTo }); }
  catch (e) { if (/actNotFound/i.test(errText(e))) throw new Error(`${account} doesn't exist in ledger ${upTo}`, { cause: e }); throw e; }
  const d = info.result.account_data;
  if (info.result.validated !== true || !d || d.Account !== account || !Number.isSafeInteger(d.Sequence)) throw new Error("the account answer didn't come from a validated ledger");
  if (typeof d.AccountTxnID !== "string" || !HASH.test(d.AccountTxnID)) throw new Error(`${account} doesn't chain its transactions (AccountTxnID as its first transaction): its history can't be read past a flood (fail closed)`);
  // the account's first sequence number, from the transaction that created it (the first entry in its history)
  const first = await startOf(client, { command: "account_tx", account, ledger_index_min: -1, ledger_index_max: upTo, forward: true, limit: 1 });
  const c = first.result.transactions && first.result.transactions[0];
  const made = c && c.meta && Array.isArray(c.meta.AffectedNodes) && c.meta.AffectedNodes.map(n => n && n.CreatedNode).find(n => n && n.LedgerEntryType === "AccountRoot" && n.NewFields && n.NewFields.Account === account);
  const start = made && (made.NewFields.Sequence ?? (Number.isSafeInteger(c.ledger_index) ? c.ledger_index : undefined));
  if (!Number.isSafeInteger(start)) throw new Error(`this server can't show how ${account} was created (fail closed): use a full-history server`);
  const quick = await byPages(client, account, upTo, start, d.Sequence, maxPages, includeStart);
  const rest = quick ?? await byChain(client, account, upTo, start, d, maxSteps);
  if (!includeStart || quick) return quick ? (includeStart ? [c, ...quick] : quick) : rest;
  // includeStart: the creation entry and the transaction that turned the chain on (the account's first), found from
  // the start of the history: strangers can only fill it before the account's first transaction
  const flag = await firstOwn(client, account, upTo, start, maxPages);
  return [c, flag, ...rest];
}
async function firstOwn(client, account, upTo, start, maxPages) {
  let marker;
  for (let i = 0; i < maxPages; i++) {
    const q = { command: "account_tx", account, ledger_index_min: -1, ledger_index_max: upTo, forward: true, limit: 200, marker };
    if (marker === undefined) delete q.marker;
    const r = i === 0 ? await startOf(client, q) : await client.request(q);
    for (const e of r.result.transactions || []) {
      const tx = e.tx_json || e.tx, hash = String(e.hash || (tx && tx.hash) || "").toUpperCase();
      if (e.validated !== true || !tx || tx.Account !== account) continue;
      if (tx.Sequence !== start || !hashOk(tx, hash)) throw new Error(`${account}'s first transaction on this server isn't the one its sequence numbers say (fail closed)`);
      checkStart(account, tx, false);
      return { ...e, tx_json: tx, hash, ledger_index: Number(e.ledger_index ?? tx.ledger_index), validated: true };
    }
    marker = r.result.marker; if (!marker && !(i === 0 && r.result.more)) break;
  }
  throw new Error(`${account}'s first transaction can't be found near the start of its history (fail closed)`);
}
async function byPages(client, account, upTo, start, next, maxPages, includeStart = false) {
  const own = []; let marker;
  for (let i = 0; ; i++) {
    if (i >= maxPages) return null;
    let r;
    try { r = await client.request({ command: "account_tx", account, ledger_index_min: -1, ledger_index_max: upTo, forward: true, limit: 200, marker }); }
    catch (e) { if (e && e.historyTooLong === true) return null; throw e; }   // several servers page on their own (round 9)
    for (const e of r.result.transactions || []) {
      const tx = e.tx_json || e.tx, li = Number(e.ledger_index ?? (tx && tx.ledger_index)), hash = String(e.hash || (tx && tx.hash) || "").toUpperCase();
      if (e.validated !== true || !tx || !e.meta || tx.Account !== account || !(li <= upTo)) continue;
      if (!hashOk(tx, hash)) throw new Error(`a transaction in ${account}'s history isn't the one its hash names (fail closed)`);
      own.push({ ...e, tx_json: tx, hash, ledger_index: li, validated: true });
    }
    marker = r.result.marker; if (!marker) break;
  }
  own.sort((a, b) => a.tx_json.Sequence - b.tx_json.Sequence);
  if (own.length !== next - start || own.some((o, k) => o.tx_json.Sequence !== start + k || o.tx_json.TicketSequence !== undefined)) throw new Error(`${account}'s history on this server leaves out some of its transactions (fail closed)`);
  checkStart(account, own[0] && own[0].tx_json, own.some(o => o.tx_json.TransactionType === "AccountSet" && o.tx_json.ClearFlag === 5));
  return includeStart ? own : own.slice(1);
}
function checkStart(account, firstTx, clearedLater) {
  if (!firstTx || !(firstTx.TransactionType === "AccountSet" && firstTx.SetFlag === 5) || clearedLater)
    throw new Error(`${account} didn't turn on AccountTxnID with its very first transaction, or turned it off and on again (fail closed)`);
}
async function byChain(client, account, upTo, start, d, maxSteps) {
  const out = [];
  let hash = d.AccountTxnID, seq = d.Sequence - 1;
  for (let steps = 0; hash !== ZERO; steps++) {
    if (steps >= maxSteps) throw new Error(`${account} has sent too many transactions to read (fail closed): raise maxSteps`);
    let r;
    try { r = (await client.request({ command: "tx", transaction: hash })).result; }
    catch (e) { if (/txnNotFound|not found/i.test(errText(e))) throw new Error(`a transaction in ${account}'s chain isn't on this server (fail closed)`, { cause: e }); throw e; }
    const tx = r && (r.tx_json || r), li = Number(r && (r.ledger_index ?? tx.ledger_index));
    if (!r || r.validated !== true || !r.meta || !tx) throw new Error(`a transaction in ${account}'s chain isn't in a validated ledger on this server (fail closed)`);
    if (tx.Account !== account || tx.Sequence !== seq || tx.TicketSequence !== undefined || !(li <= upTo)) throw new Error(`${account}'s chain of transactions has a gap or a stranger in it (fail closed)`);
    if (!hashOk(tx, hash)) throw new Error(`a transaction in ${account}'s chain isn't the one its hash names (fail closed)`);
    out.push({ tx_json: tx, meta: r.meta, hash, ledger_index: li, validated: true, ...(r.close_time_iso ? { close_time_iso: r.close_time_iso } : {}) });
    if (tx.TransactionType === "AccountSet" && tx.ClearFlag === 5) checkStart(account, null, true);
    let prior = tx.AccountTxnID;
    if (prior === undefined) {
      // sent by software that doesn't name the prior: the account's own state just before that ledger names it
      const b = await client.request({ command: "account_info", account, ledger_index: li - 1 }).catch(() => null);
      const bd = b && b.result.validated === true && b.result.account_data;
      if (!bd || bd.Account !== account || bd.Sequence !== seq || typeof bd.AccountTxnID !== "string") throw new Error(`a transaction in ${account}'s chain doesn't name the one before it, and this server can't show the account just before it (fail closed): use a full-history server`);
      prior = bd.AccountTxnID;
    }
    if (typeof prior !== "string" || !HASH.test(prior)) throw new Error(`a transaction in ${account}'s chain names no valid prior (fail closed)`);
    hash = prior; seq--;
  }
  if (seq !== start) throw new Error(`${account} didn't turn on AccountTxnID with its very first transaction, or turned it off and on again (fail closed)`);
  return out.reverse();
}
/** Turns the chain on for a fresh account: AccountTxnID must be the first transaction it ever sends. `submit` is the
 *  add-on's own safe submit (client, wallet, tx). Refuses an account that has already sent something. */
export async function startChain(client, wallet, submit) {
  const info = await client.request({ command: "account_info", account: wallet.address, ledger_index: "validated" });
  const d = info.result.account_data;
  if (typeof d.AccountTxnID === "string") return { alreadyChained: true };
  const first = await client.request({ command: "account_tx", account: wallet.address, ledger_index_min: -1, ledger_index_max: -1, forward: true, limit: 1 });
  const c = first.result.transactions && first.result.transactions[0];
  const made = c && c.meta && Array.isArray(c.meta.AffectedNodes) && c.meta.AffectedNodes.map(n => n && n.CreatedNode).find(n => n && n.LedgerEntryType === "AccountRoot" && n.NewFields && n.NewFields.Account === wallet.address);
  const start = made && (made.NewFields.Sequence ?? c.ledger_index);
  if (start !== d.Sequence) throw new Error("the chain can only be turned on as an account's very first transaction: use a fresh account");
  return submit(client, wallet, { TransactionType: "AccountSet", Account: wallet.address, SetFlag: 5 });
}
