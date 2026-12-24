/* The account's own chain of transactions (own-chain.js): one test per rule. An outside review (Dec 24, 2026) switched
   off the hash check and the no-gaps check in this file and no test in the add-ons' own suites noticed, although every
   flood defence rests on them. Both ways of reading are tested: by pages (short history) and by following the chain
   (history too long to page). Each refusal must be for its own reason. "BLOCKED" is good. */
import * as xrpl from "xrpl";
import { randomBytes } from "node:crypto";
import { ownTransactions } from "../blocks/own-chain.js";
import { ownNewest, ownNewestOr, startChain } from "../blocks/own-newest.js";
const results = [], controls = [];
async function attack(a, n, fn) { let v; try { v = (await fn()) ? "GOT THROUGH" : "BLOCKED"; } catch (e) { v = "GOT THROUGH"; console.log("   crashed: " + e.message); } results.push(v); console.log(`${v === "BLOCKED" ? "✓ BLOCKED    " : "✗ GOT THROUGH"}  [${a}] ${n}`); }
async function control(n, fn) { let ok = false; try { ok = !!(await fn()); } catch (e) { console.log("   why: " + e.message); } controls.push(ok); console.log(`${ok ? "✓ WORKS      " : "✗ BROKEN     "}  [honest] ${n}`); }
const hex = n => randomBytes(n).toString("hex").toUpperCase();
// refused, and for this reason
const refused = async (re, fn) => { try { await fn(); return false; } catch (e) { if (process.env.WHY) console.log("   why: " + e.message); return re.test(e.message); } };
/* A small ledger with real signed transactions: accounts made the way the faucet does (first sequence = the ledger
   that created them), AccountTxnID as measured on Testnet, reads at a past ledger, lookup by hash, a stranger's
   flood, and account_tx newest first unless forward (pages of `limit`, with a marker). Ledger close times sit just
   before this computer's clock, so the blocks' time windows (which use it) cover them. */
function ledger() {
  let L = 1000; const BASE = Math.floor(Date.now() / 1000) - 946684800 - 400000;
  const close = l => BASE + l * 4, hist = [], acct = new Map(), snaps = [];
  const snap = a => snaps.push([L, a, { seq: acct.get(a).seq, atid: acct.get(a).atid }]);
  const err = m => Object.assign(new Error(m), { data: { error: m } });
  const c = {
    hist,
    /** Time passes: n ledgers close (4 seconds each). */
    skip(n) { L += n; },
    now: () => (close(L) + 946684800) * 1000,
    fund(address) { L++; acct.set(address, { seq: L }); hist.push({ tx_json: { TransactionType: "Payment", Account: "rHb9CJAWyB4rj91VRWn96DkukG4bwdtyTh", Destination: address, Amount: "100000000", date: close(L) },
      meta: { TransactionResult: "tesSUCCESS", TransactionIndex: 0, AffectedNodes: [{ CreatedNode: { LedgerEntryType: "AccountRoot", NewFields: { Account: address, Sequence: L } } }] }, hash: hex(32), ledger_index: L, validated: true }); snap(address); },
    /** The account sends a transaction (signed for real, so its hash checks out). link: name the prior (AccountTxnID). */
    send(w, tx, { link = false } = {}) {
      const a = acct.get(w.address); L++;
      const full = { ...tx, Account: w.address, Fee: "12", Sequence: a.seq, LastLedgerSequence: L + 20, ...(link && a.atid !== undefined ? { AccountTxnID: a.atid } : {}) };
      const { tx_blob, hash } = w.sign(full), j = xrpl.decode(tx_blob);
      hist.push({ tx_json: { ...j, date: close(L) }, meta: { TransactionResult: "tesSUCCESS", TransactionIndex: 0 }, hash, ledger_index: L, validated: true });
      a.seq++; if (a.atid !== undefined) a.atid = hash;
      if (tx.TransactionType === "AccountSet" && tx.SetFlag === 5 && a.atid === undefined) a.atid = "0".repeat(64);
      if (tx.TransactionType === "AccountSet" && tx.ClearFlag === 5) delete a.atid;
      snap(w.address); return hash;
    },
    flood(account, n) { L++; for (let i = 0; i < n; i++) hist.push({ tx_json: { TransactionType: i % 2 ? "CredentialDelete" : "CredentialCreate", Account: "rrrrrrrrrrrrrrrrrrrrBZbvji", Subject: account, CredentialType: "4A554E4B", date: close(L) },
      meta: { TransactionResult: "tesSUCCESS", TransactionIndex: i }, hash: hex(32), ledger_index: L, validated: true }); },
    lie: null, nfts: new Map(), escrows: new Map(),
    async request(q) {
      if (c.lie) { const r = await c.lie(q); if (r !== undefined) return r; }
      if (q.command === "server_info") return { result: { info: { network_id: 1, complete_ledgers: `1-${L}` } } };
      if (q.command === "ledger") return { result: { validated: true, ledger_index: L, ledger: { ledger_index: String(L), close_time: close(L) } } };
      if (q.command === "account_info") {
        const a = acct.get(q.account); if (!a) throw err("actNotFound");
        let v = { seq: a.seq, atid: a.atid };
        if (Number.isInteger(q.ledger_index) && q.ledger_index < L) { const s = snaps.filter(([l, x]) => x === q.account && l <= q.ledger_index).pop(); if (!s) throw err("actNotFound"); v = s[2]; }
        return { result: { validated: true, account_data: { Account: q.account, Sequence: v.seq, Flags: 0, ...(v.atid !== undefined ? { AccountTxnID: v.atid } : {}) } } };
      }
      if (q.command === "account_nfts") return { result: { validated: true, account_nfts: c.nfts.get(q.account) || [] } };
      if (q.command === "account_objects") return { result: { validated: true, account_objects: [] } };
      if (q.command === "ledger_entry" && q.escrow) { const n = c.escrows.get(`${q.escrow.owner}:${q.escrow.seq}`); if (!n) throw err("entryNotFound"); return { result: { validated: true, node: n } }; }
      if (q.command === "tx") { const h = hist.find(x => x.hash === q.transaction); if (!h) throw err("txnNotFound"); return { result: { ...h, tx_json: { ...h.tx_json } } }; }
      if (q.command === "account_tx") {
        let list = hist.filter(h => [h.tx_json.Account, h.tx_json.Destination, h.tx_json.Subject, h.tx_json.Owner].includes(q.account) && (!(q.ledger_index_max > 0) || h.ledger_index <= q.ledger_index_max));
        if (!q.forward) list = [...list].reverse();
        const start = q.marker ? Number(q.marker) : 0, lim = q.limit || 200;
        return { result: { transactions: list.slice(start, start + lim).map(h => ({ ...h, tx_json: { ...h.tx_json } })), ...(start + lim < list.length ? { marker: String(start + lim) } : {}) } };
      }
      throw new Error("test ledger: unsupported " + q.command);
    },
  };
  return c;
}
/** A funded account that turned the chain on first (or not, with chain: false). */
const account = (c, { chain = true } = {}) => { const w = xrpl.Wallet.generate(); c.fund(w.address); if (chain) c.send(w, { TransactionType: "AccountSet", SetFlag: 5 }); return w; };

const pay = () => ({ TransactionType: "Payment", Destination: xrpl.Wallet.generate().address, Amount: "1000000" });
/** An account with the chain on and three payments; link: its software names the prior transaction each time. */
function story({ link = false, flood = 0 } = {}) { const c = ledger(), w = account(c); for (let i = 0; i < 3; i++) c.send(w, pay(), { link }); if (flood) c.flood(w.address, flood); return { c, w, L: 5000 }; }
const mine = (c, w) => c.hist.filter(h => h.tx_json.Account === w.address);
// both ways of reading: by pages (the default) and by the chain (maxPages 0, what a flooded history falls back to)
const WAYS = [["by pages", { maxPages: 50 }], ["by the chain", { maxPages: 0 }]];

for (const [way, o] of WAYS) for (const link of [false, true]) {
  const how = `${way}${link ? ", transactions name their prior" : ""}`;
  await control(`The account's three payments are read, oldest first (${how})`, async () => { const { c, w, L } = story({ link }), r = await ownTransactions(c, w.address, L, o);
    return r.length === 3 && r.every((e, i) => e.tx_json.Sequence === r[0].tx_json.Sequence + i && e.tx_json.TransactionType === "Payment" && e.validated === true); });
  await attack("forged entry", `The server changes the amount in one of the account's transactions and keeps its hash (${how})`, async () => { const { c, w, L } = story({ link });
    mine(c, w)[2].tx_json.Amount = "999000000"; return !(await refused(/isn't the one its hash names/, () => ownTransactions(c, w.address, L, o))); });
  await attack("forged entry", `The server changes a transaction's destination and keeps its hash (${how})`, async () => { const { c, w, L } = story({ link });
    mine(c, w)[3].tx_json.Destination = xrpl.Wallet.generate().address; return !(await refused(/isn't the one its hash names/, () => ownTransactions(c, w.address, L, o))); });
  await attack("left out", `The server leaves one of the account's transactions out (${how})`, async () => { const { c, w, L } = story({ link });
    const gone = mine(c, w)[2]; c.hist.splice(c.hist.indexOf(gone), 1);
    return !(await refused(/leaves out some of its transactions|isn't on this server|has a gap/, () => ownTransactions(c, w.address, L, o))); });
  await attack("chain off", `The account never turned the chain on (${how})`, async () => { const c = ledger(), w = account(c, { chain: false }); c.send(w, pay());
    return !(await refused(/doesn't chain its transactions/, () => ownTransactions(c, w.address, 5000, o))); });
  await attack("chain off", `The chain was turned on late, after a first payment (${how})`, async () => { const c = ledger(), w = account(c, { chain: false }); c.send(w, pay()); c.send(w, { TransactionType: "AccountSet", SetFlag: 5 }); c.send(w, pay(), { link });
    return !(await refused(/didn't turn on AccountTxnID with its very first transaction/, () => ownTransactions(c, w.address, 5000, o))); });
  await attack("chain off", `The chain was turned off and on again, hiding what was sent in between (${how})`, async () => { const { c, w, L } = story({ link });
    c.send(w, { TransactionType: "AccountSet", ClearFlag: 5 }); c.send(w, pay()); c.send(w, { TransactionType: "AccountSet", SetFlag: 5 }); c.send(w, pay(), { link });
    return !(await refused(/turned it off and on again|didn't turn on AccountTxnID/, () => ownTransactions(c, w.address, L, o))); });
}
await attack("left out", "By pages: the count is right but one sequence number is skipped and another repeated", async () => { const { c, w, L } = story();
  const m = mine(c, w); m[3].tx_json = { ...m[2].tx_json }; m[3].hash = m[2].hash; return !(await refused(/leaves out some of its transactions/, () => ownTransactions(c, w.address, L))); });
await attack("left out", "By pages: one of the account's transactions used a ticket (so it could have been held back)", async () => { const { c, w, L } = story();
  const m = mine(c, w)[2], t = { ...m.tx_json, TicketSequence: 77 }; const s = w.sign(Object.fromEntries(Object.entries(t).filter(([k]) => !["date", "TxnSignature", "SigningPubKey"].includes(k)))); m.tx_json = { ...xrpl.decode(s.tx_blob), date: t.date }; m.hash = s.hash;
  return !(await refused(/leaves out some of its transactions/, () => ownTransactions(c, w.address, L))); });
await attack("stranger", "By the chain: the server answers a chain step with a stranger's (real, validly hashed) transaction", async () => { const { c, w, L } = story();
  const other = account(c); c.send(other, pay()); const theirs = c.hist.at(-1), target = mine(c, w)[3].hash;
  c.lie = async q => q.command === "tx" && q.transaction === target ? { result: { ...theirs, tx_json: { ...theirs.tx_json } } } : undefined;
  return !(await refused(/has a gap or a stranger in it/, () => ownTransactions(c, w.address, L, { maxPages: 0 }))); });
await attack("stranger", "By the chain: a step that isn't from a validated ledger", async () => { const { c, w, L } = story(); const target = mine(c, w)[3];
  c.lie = async q => q.command === "tx" && q.transaction === target.hash ? { result: { ...target, validated: false, tx_json: { ...target.tx_json } } } : undefined;
  return !(await refused(/isn't in a validated ledger/, () => ownTransactions(c, w.address, L, { maxPages: 0 }))); });
await attack("stranger", "The account answer itself isn't from a validated ledger", async () => { const { c, w, L } = story(); const real = c.request.bind(c);
  c.lie = async q => { if (q.command !== "account_info") return undefined; c.lie = null; const r = await real(q); c.lie = lie; return { result: { ...r.result, validated: false } }; }; const lie = c.lie;
  return !(await refused(/didn't come from a validated ledger/, () => ownTransactions(c, w.address, L))); });
await attack("too long", "More own transactions than the step limit allows: the read gives a partial list", async () => { const c = ledger(), w = account(c); for (let i = 0; i < 12; i++) c.send(w, pay());
  return !(await refused(/too many transactions to read/, () => ownTransactions(c, w.address, 5000, { maxPages: 0, maxSteps: 5 }))); });
await control("A stranger's flood of 600 entries changes nothing in the answer", async () => { const a = story(), b = story({ flood: 600 });
  const x = await ownTransactions(a.c, a.w.address, a.L, { maxPages: 2 }), y = await ownTransactions(b.c, b.w.address, b.L, { maxPages: 2 });
  return x.length === 3 && y.length === 3 && y.every(e => e.tx_json.Account === b.w.address); });
await control("ownNewest gives the same transactions, newest first", async () => { const { c, w } = story({ flood: 600 }), r = await ownNewest(c, w.address);
  return r.length === 3 && r[0].tx_json.Sequence > r[2].tx_json.Sequence; });
await attack("says why", "ownNewestOr on an unchained account doesn't say what couldn't be checked", async () => { const c = ledger(), w = account(c, { chain: false }); c.send(w, pay());
  return !(await refused(/^the payer's history is too long, and the account's own chain can't be read either \(.*doesn't chain its transactions.*\) \(fail closed\)$/, () => ownNewestOr(c, w.address, "the payer's history is too long"))); });

/* ---------- the rest of the reader's rules, one each ---------- */
for (const [label, upTo] of [["missing", undefined], ["zero", 0], ["text", "5000"], ["1.5", 1.5]])
  await attack("asked wrong", `A ledger number that is ${label}`, async () => { const { c, w } = story(); return !(await refused(/needs a validated ledger index/, () => ownTransactions(c, w.address, upTo))); });
await attack("asked wrong", "An account that doesn't exist: the answer must say so, not just fail", async () => { const c = ledger(); return !(await refused(/doesn't exist in ledger 5000/, () => ownTransactions(c, xrpl.Wallet.generate().address, 5000))); });
await attack("stranger", "A server that can't show how the account was created (no creation record): the first sequence number is guessed", async () => { const { c, w, L } = story(); const real = c.request.bind(c);
  c.lie = async q => { if (!(q.command === "account_tx" && q.forward && q.limit === 1)) return undefined; c.lie = null; const r = await real(q); c.lie = lie; return { result: { transactions: r.result.transactions.map(e => ({ ...e, meta: { TransactionResult: "tesSUCCESS" }, ledger_index: undefined })) } }; }; const lie = c.lie;
  return !(await refused(/can't show how .* was created/, () => ownTransactions(c, w.address, L))); });
await control("A transaction shown the newer way (DeliverMax instead of Amount) still checks out against its hash", async () => { const { c, w, L } = story();
  for (const e of mine(c, w)) if (e.tx_json.Amount !== undefined) { e.tx_json.DeliverMax = e.tx_json.Amount; delete e.tx_json.Amount; }
  return (await ownTransactions(c, w.address, L)).length === 3; });
await attack("forged entry", "A transaction shown with an Amount and a different DeliverMax", async () => { const { c, w, L } = story(); mine(c, w)[2].tx_json.DeliverMax = "999000000";
  return !(await refused(/isn't the one its hash names/, () => ownTransactions(c, w.address, L))); });
await attack("stranger", "By the chain: the server shows the account's earlier state with the wrong sequence number, to splice in another history", async () => { const { c, w, L } = story(); const real = c.request.bind(c);
  c.lie = async q => { if (!(q.command === "account_info" && Number.isInteger(q.ledger_index) && q.ledger_index < L)) return undefined; c.lie = null; const r = await real(q).catch(() => null); c.lie = lie; if (!r) return undefined; return { result: { ...r.result, account_data: { ...r.result.account_data, Sequence: r.result.account_data.Sequence + 5 } } }; }; const lie = c.lie;
  return !(await refused(/doesn't name the one before it, and this server can't show the account just before it/, () => ownTransactions(c, w.address, L, { maxPages: 0 }))); });
await attack("stranger", "By the chain: the account's earlier state names a 'prior transaction' that isn't a transaction id", async () => { const { c, w, L } = story(); const real = c.request.bind(c);
  c.lie = async q => { if (!(q.command === "account_info" && Number.isInteger(q.ledger_index) && q.ledger_index < L)) return undefined; c.lie = null; const r = await real(q).catch(() => null); c.lie = lie; if (!r) return undefined; return { result: { ...r.result, account_data: { ...r.result.account_data, AccountTxnID: "not-a-transaction-id" } } }; }; const lie = c.lie;
  return !(await refused(/names no valid prior/, () => ownTransactions(c, w.address, L, { maxPages: 0 }))); });
// (by the chain here means: a flooded history with one page allowed, so the pages run out and the chain is followed)
for (const [way, o, flood] of [["by pages", { maxPages: 50 }, 0], ["by the chain", { maxPages: 1 }, 600]]) {
  await control(`Asked for the start as well, the creation and the switch-on come first (${way})`, async () => { const { c, w, L } = story({ flood }), r = await ownTransactions(c, w.address, L, { ...o, includeStart: true });
    return r.length === 5 && r[0].tx_json.Destination === w.address && r[1].tx_json.TransactionType === "AccountSet" && r[1].tx_json.SetFlag === 5 && r[2].tx_json.TransactionType === "Payment"; });
}
await attack("forged entry", "By the chain, start included: the server swaps the account's first transaction for another of its own", async () => { const { c, w, L } = story({ flood: 600 }); const m = mine(c, w), real = c.request.bind(c);
  c.lie = async q => { if (!(q.command === "account_tx" && q.forward && q.limit === 200)) return undefined; c.lie = null; const r = await real(q); c.lie = lie; return { result: { ...r.result, transactions: r.result.transactions.filter(e => e.hash !== m[0].hash) } }; }; const lie = c.lie;
  return !(await refused(/first transaction on this server isn't the one its sequence numbers say/, () => ownTransactions(c, w.address, L, { maxPages: 1, includeStart: true }))); });
await attack("forged entry", "By the chain, start included: the first transaction is shown from a ledger that isn't validated, to slip a different 'first' past", async () => { const { c, w, L } = story({ flood: 600 }); const m = mine(c, w), real = c.request.bind(c);
  c.lie = async q => { if (!(q.command === "account_tx" && q.forward && q.limit === 200)) return undefined; c.lie = null; const r = await real(q); c.lie = lie; return { result: { ...r.result, transactions: r.result.transactions.map(e => e.hash === m[0].hash ? { ...e, validated: false } : e) } }; }; const lie = c.lie;
  return !(await refused(/first transaction on this server isn't the one|first transaction can't be found/, () => ownTransactions(c, w.address, L, { maxPages: 1, includeStart: true }))); });
await attack("says why", "ownNewest on a server that gives no validated ledger number", async () => { const { c, w } = story(); c.lie = async q => q.command === "ledger" ? { result: { validated: true } } : undefined;
  return !(await refused(/didn't return a validated ledger/, () => ownNewest(c, w.address))); });
const submitter = (c, w, result) => Object.assign(c, { autofill: async tx => ({ ...tx, Fee: "12", Sequence: 1, LastLedgerSequence: 9999 }), submitAndWait: async () => result });
await attack("turning it on", "The chain is 'turned on' for an account that already sent a payment (what it sent before stays hidden)", async () => { const c = ledger(), w = account(c, { chain: false }); c.send(w, pay());
  submitter(c, w, { result: { validated: true, meta: { TransactionResult: "tesSUCCESS" } } }); return !(await refused(/only be turned on as an account's very first transaction/, () => startChain(c, w))); });
await attack("turning it on", "Turning the chain on FAILED on the ledger and is reported as done", async () => { const c = ledger(), w = account(c, { chain: false });
  submitter(c, w, { result: { validated: true, meta: { TransactionResult: "tecINSUFFICIENT_RESERVE" } } }); return !(await refused(/turning the chain on didn't succeed/, () => startChain(c, w))); });
await attack("turning it on", "Turning the chain on is answered from a ledger that isn't validated", async () => { const c = ledger(), w = account(c, { chain: false });
  submitter(c, w, { result: { validated: false, meta: { TransactionResult: "tesSUCCESS" } } }); return !(await refused(/turning the chain on didn't succeed/, () => startChain(c, w))); });
await control("A fresh account turns the chain on; an account that already has it is left alone", async () => { const c = ledger(), w = account(c, { chain: false }), v = account(c);
  submitter(c, w, { result: { validated: true, meta: { TransactionResult: "tesSUCCESS" } } }); const a = await startChain(c, w), b = await startChain(c, v); return /^[0-9A-F]{64}$/.test(a.hash) && b.alreadyChained === true; });

const t = results.filter(v => v !== "BLOCKED").length, b = controls.filter(x => !x).length;
console.log(`\n${results.length} own-chain attacks: ${results.length - t} blocked, ${t} got through · ${controls.length} honest checks: ${controls.length - b} work`);
process.exit(t || b ? 1 : 0);
