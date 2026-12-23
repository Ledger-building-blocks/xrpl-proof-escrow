/* An account's own transactions, newest first, read so that strangers can't stop the read (outside round, Dec 22).
   Checked on Testnet (Dec 22): with Deposit Authorization and every "disallow incoming" setting on, other people can
   still add EscrowCreate and CredentialCreate/CredentialDelete to an account's history for a few drops each, so any
   history can be made too long to page through. The blocks here page through a history first, as before; when that
   runs out of pages, they read the account's own chain of transactions instead (own-chain.js) and apply the same rule
   to it. That works for an account that turned AccountTxnID on as its very first transaction (startChain below): a
   treasury, a board member, a checker, an organization, a root account. Any other account still fails closed. */
import { ownTransactions, startChain as startOwnChain } from "./own-chain.js";

/** Every validated transaction the account itself sent (failed ones too), newest first, as account_tx entries
 *  { tx_json, meta, hash, ledger_index, validated: true }. Throws (fail closed) if its chain can't be read. */
export async function ownNewest(client, account, { maxSteps = 10000 } = {}) {
  const r = await client.request({ command: "ledger", ledger_index: "validated" });
  const L = Number(r.result.ledger_index ?? (r.result.ledger && r.result.ledger.ledger_index));
  if (!Number.isSafeInteger(L) || L < 1) throw new Error("the server didn't return a validated ledger");
  // the history was already found too long to page through, so the chain is followed straight away (maxPages 0)
  return (await ownTransactions(client, account, L, { maxPages: 0, maxSteps })).reverse();
}
/** ownNewest, or an error that says what couldn't be checked (fail closed). */
export async function ownNewestOr(client, account, what) {
  try { return await ownNewest(client, account); }
  catch (e) { throw new Error(`${what}, and the account's own chain can't be read either (${e.message}) (fail closed)`, { cause: e }); }
}
/** Turns the chain on for a fresh account: it must be the very first transaction the account sends. */
export async function startChain(client, wallet) {
  return startOwnChain(client, wallet, async (c, w, tx) => {
    const prepared = await c.autofill(tx), signed = w.sign(prepared), r = await c.submitAndWait(signed.tx_blob);
    if (!r || !r.result || r.result.validated !== true || !r.result.meta || r.result.meta.TransactionResult !== "tesSUCCESS") throw new Error("turning the chain on didn't succeed");
    return { hash: signed.hash };
  });
}
