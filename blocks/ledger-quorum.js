// SPDX-License-Identifier: Apache-2.0
import * as xrpl from "xrpl";
/* Ledger quorum: don't trust one server
   Every block reads the ledger through a "client". If that one server lies (it was hacked, or someone points your app
   at their own server), it can say a payment went through when it didn't, hide a setting, or invent a record.
   quorumClient() wraps two or more independent servers and is a drop-in replacement for a client:
   - every read is pinned to the same VALIDATED ledger on all servers (never the not-yet-final "current" one),
     and the answers must match, or the read stops with an error;
   - a transaction is submitted through the first server, then its final result is read back from the others,
     which must agree it was validated with the same result.
   - questions about a server itself (server_info, fee) can't be compared, so every server is asked, each must
     answer, all must be on the same network, and the first server's answer is used.
   - a read that comes in pages (account history, account objects, trust lines, offers) is paged on every server on
     its own to the end, and the complete lists must match; the caller gets the whole list in one answer with no
     paging cursor (paging cursors differ between honest servers, so comparing page by page would have to trust the
     first server's cursor, and a lying first server could end a read early or skip ahead).
   Honest servers that keep different amounts of history can disagree on old account history; the read then stops
   (fail closed). Use servers that hold the history you need.
   Use servers run by different operators (e.g. xrplf.org, ripple.com, your own node). */
// Part of XRPL Building Blocks (open tools for transparent organizations on the XRP Ledger). Standalone: one file, shared by the add-ons.
// Needs: npm install xrpl   (tested with xrpl 5.4.0). Works in Node 18+ and modern browsers.

// commands that read ledger state at one ledger: pinned with ledger_index
const STATE = new Set(["account_info", "account_objects", "account_lines", "account_nfts", "account_currencies", "account_channels",
  "ledger_entry", "book_offers", "amm_info", "gateway_balances", "nft_sell_offers", "nft_buy_offers", "noripple_check", "deposit_authorized"]);
// fields that legitimately differ between honest servers (paging cursors, notices, connection details)
const VOLATILE = new Set(["warnings", "warning", "status", "id", "type", "api_version", "ledger_current_index", "marker", "limit",
  "ledger_hash", "_nodepref", "forwarded", "inLedger"]);
// questions about the server itself: answers differ between honest servers, so they are not compared field by field
const PER_SERVER = new Set(["server_info", "server_state", "fee", "ping", "ledger_current", "ledger_closed", "server_definitions", "feature", "manifest"]);
// round 30 review: a result code a server sent is shown only when it looks like one, never as the server's free text
const shownCode = v => typeof v === "string" && /^[a-z]{3}[A-Z_]{2,40}$/.test(v) ? v : "an unreadable result";
const networkOf = r => { const i = (r && r.result && (r.result.info || r.result.state)) || {}; return i.network_id == null ? null : Number(i.network_id); };
// reads that come in pages, and the list each page holds
const PAGED = { account_tx: "transactions", account_objects: "account_objects", account_lines: "lines", account_nfts: "account_nfts",
  account_channels: "channels", account_offers: "offers", book_offers: "offers", nft_sell_offers: "offers", nft_buy_offers: "offers" };
export const MAX_QUORUM_PAGES = 50;   // the readers' own default page limit (maxPages), so the quorum reads no further
// only the answer's top-level notices and cursors are left out of the comparison: everything inside the data is compared
// (a field name like "status" or "type" deep in a record is data, not a notice)
const canonInner = v => Array.isArray(v) ? v.map(canonInner)
  : v && typeof v === "object" ? Object.fromEntries(Object.keys(v).sort().map(k => [k, canonInner(v[k])])) : v;
const canon = v => v && typeof v === "object" && !Array.isArray(v)
  ? Object.fromEntries(Object.keys(v).filter(k => !VOLATILE.has(k)).sort().map(k => [k, canonInner(v[k])])) : canonInner(v);
const same = (a, b) => JSON.stringify(canon(a)) === JSON.stringify(canon(b));
/** Every page of one paged read from one server, as one answer with the whole list and no cursor. */
async function allPages(c, query, field, maxPages) {
  let out = null;
  for (let page = 0, marker; page < maxPages; page++) {
    const r = await c.request(marker === undefined ? query : { ...query, marker });
    const list = r && r.result && r.result[field];
    if (!Array.isArray(list)) throw new Error(`a server's ${query.command} answer has no ${field} list`);
    if (!out) out = { ...r, result: { ...r.result, [field]: [...list] } }; else out.result[field].push(...list);
    marker = r.result.marker;
    if (marker === undefined || marker === null) { delete out.result.marker; return out; }
  }
  // round 9: marked, so a reader that has another way to read a flooded history (own-chain.js) can take it
  throw Object.assign(new Error(`more than ${maxPages} pages of ${query.command}: the history is too long to read (fail closed)`), { historyTooLong: true });
}

// round 17 review: one server written two ways (a trailing slash, upper-case host, the default port) is still one server
const sameServer = u => { try { const x = new URL(u); return `${x.protocol}//${x.hostname.toLowerCase().replace(/\.+$/, "")}:${x.port || ({ "wss:": "443", "https:": "443", "ws:": "80", "http:": "80" })[x.protocol] || ""}${x.pathname.replace(/\/+$/, "")}`; } catch (_) { return String(u).toLowerCase(); } };
/** How far apart (in ledgers) the servers' latest validated ledgers may be, and how far (in seconds) from this
 *  computer's clock each may have closed (round 20 review). */
export const MAX_QUORUM_SPREAD = 10, MAX_LAG = 120;
const RIPPLE_EPOCH = 946684800;
// this computer's clock, unless the client object (local code, never the server) brings one, as the tests' ledger does
const clockOf = c => typeof c.wallClock === "function" ? c.wallClock() : Math.floor(Date.now() / 1000) - RIPPLE_EPOCH;
export function quorumClient(clients, { label = i => "server " + (i + 1), maxPages = MAX_QUORUM_PAGES } = {}) {
  if (!Number.isInteger(maxPages) || maxPages < 1 || maxPages > 500) throw new Error("maxPages must be a whole number from 1 to 500");
  if (!Array.isArray(clients) || clients.length < 2) throw new Error("quorumClient needs at least two independent servers");
  if (clients.length > 8) throw new Error("quorumClient takes at most 8 servers");
  if (new Set(clients).size !== clients.length) throw new Error("quorumClient was given the same server twice: use independent servers");
  const urls = clients.map(c => c && c.url).filter(Boolean).map(sameServer);
  if (new Set(urls).size !== urls.length) throw new Error("quorumClient was given the same server address twice: use independent servers");
  const [primary] = clients;
  /* round 20 review: every read is pinned to the newest ledger every server has validated, so one lying server could
     name a very old ledger and have every honest server answer about it (a role removal would then read as already
     done). So each server's answer must be validated and must have closed within two minutes of this computer's clock,
     and the servers may be at most MAX_QUORUM_SPREAD ledgers apart. */
  async function validatedIndex() {
    const idx = await Promise.all(clients.map(async (c, i) => {
      const r = await c.request({ command: "ledger", ledger_index: "validated" });
      const res = r && r.result, led = (res && res.ledger) || {};
      const n = Number(res && (res.ledger_index ?? led.ledger_index)), t = Number(led.close_time);
      if (!res || res.validated !== true || !Number.isInteger(n) || n <= 0) throw new Error(`${label(i)} didn't report a validated ledger`);
      if (!Number.isInteger(t) || Math.abs(clockOf(c) - t) > MAX_LAG) throw new Error(`${label(i)}'s latest validated ledger isn't within 2 minutes of this computer's clock (fail closed): check the server and the clock`);
      return n; }));
    if (Math.max(...idx) - Math.min(...idx) > MAX_QUORUM_SPREAD) throw new Error(`the servers' latest validated ledgers are more than ${MAX_QUORUM_SPREAD} ledgers apart: one is behind or lying`);
    return Math.min(...idx);   // the newest ledger every server has validated
  }
  async function request(q) {
    // round 27 review: a transaction goes out only through submitAndWait, which checks the result on every server
    if (["submit", "submit_multisigned", "sign", "sign_for"].includes(q.command)) throw new Error("quorum client: send a signed transaction with submitAndWait, so its result is checked on every server");
    if (PER_SERVER.has(q.command)) {
      const all = await Promise.all(clients.map((c, i) => c.request(q).catch(() => { throw new Error(`${label(i)} didn't answer ${q.command}`); })));
      if (q.command === "server_info" || q.command === "server_state") {
        const nets = all.map(networkOf);
        for (let i = 1; i < nets.length; i++) if (nets[i] !== nets[0]) throw new Error(`servers disagree on which network they are on (${label(0)}: ${nets[0]}, ${label(i)}: ${nets[i]})`);
      }
      return all[0];
    }
    const query = { ...q };
    if (STATE.has(q.command) && (query.ledger_index == null || query.ledger_index === "current" || query.ledger_index === "validated" || query.ledger_index === "closed") && query.ledger_hash == null)
      query.ledger_index = await validatedIndex();
    if (q.command === "account_tx" && (query.ledger_index_max == null || query.ledger_index_max === -1)) {
      query.ledger_index_max = await validatedIndex(); delete query.ledger_index; }
    if (q.command === "ledger" && (query.ledger_index == null || ["current", "closed", "validated"].includes(query.ledger_index))) query.ledger_index = await validatedIndex();
    const field = Object.hasOwn(PAGED, q.command) ? PAGED[q.command] : null;
    // the quorum hands out no paging cursors, so a cursor in a request didn't come from it (fail closed)
    if (field && query.marker !== undefined) throw new Error(`the quorum reads every page of ${q.command} itself: ask without a marker`);
    const ask = c => field ? allPages(c, query, field, maxPages) : c.request(query);
    const answers = await Promise.all(clients.map(c => ask(c).then(r => ({ ok: true, r }), e => ({ ok: false, e }))));
    const first = answers[0];
    for (let i = 1; i < answers.length; i++) {
      const a = answers[i];
      if (first.ok !== a.ok) throw new Error(`servers disagree on ${q.command}: ${label(0)} ${first.ok ? "answered" : "failed"}, ${label(i)} ${a.ok ? "answered" : "failed"}`);
      if (first.ok && !same(first.r.result, a.r.result)) throw new Error(`servers disagree on ${q.command} (${label(0)} vs ${label(i)}): stop and find out which one is wrong`);
    }
    if (q.command === "tx" && first.ok) for (const a of answers) if (a.r.result.validated !== true) throw new Error("transaction not validated on every server yet");
    // round 19 review: when every server fails, the error is passed on only if every server gave the same error code
    // (a real "not found", say), so one lying server can't turn another's passing failure into "not found"
    if (!first.ok) {
      if (answers.every(a => a.e && a.e.historyTooLong === true)) throw first.e;
      const code = e => { try { return (e && e.data && (e.data.error || e.data.error_code)) || null; } catch (_) { return null; } };
      const c0 = code(first.e);
      if (c0 === null || answers.some(a => code(a.e) !== c0)) throw new Error(`every server failed ${q.command}, and not with the same error: try again`);
      throw first.e;
    }
    return first.r;
  }
  /** Only the first page of a paged read, which every server must give the same (round 9). It says nothing about what
   *  comes after it: the answer has no cursor, and `more` is true when any server has more. */
  async function firstPage(q) {
    const field = Object.hasOwn(PAGED, q.command) ? PAGED[q.command] : null;
    if (!field || q.marker !== undefined) throw new Error("firstPage is for the start of a read that comes in pages");
    if (!Number.isSafeInteger(q.ledger_index_max ?? q.ledger_index) || (q.ledger_index_max ?? q.ledger_index) < 1) throw new Error("firstPage needs a fixed validated ledger");
    const answers = await Promise.all(clients.map(c => c.request(q)));
    const bare = answers.map((r, i) => { if (!r || !r.result || !Array.isArray(r.result[field])) throw new Error(`${label(i)}'s ${q.command} answer has no ${field} list`);
      const { marker, ...rest } = r.result; return { rest, more: marker !== undefined && marker !== null }; });
    for (let i = 1; i < bare.length; i++) if (!same(bare[0].rest, bare[i].rest)) throw new Error(`servers disagree on ${q.command} (${label(0)} vs ${label(i)}): stop and find out which one is wrong`);
    return { ...answers[0], result: { ...bare[0].rest, more: bare.some(b => b.more) } };
  }
  async function confirmEverywhere(hash, expect, signed, ledgerIndex) {
    for (let i = 1; i < clients.length; i++) {
      let t = null;
      for (let k = 0; k < 10 && !t; k++) { try { const r = await clients[i].request({ command: "tx", transaction: hash }); if (r.result.validated === true) t = r.result; } catch { /* not there yet: try again */ }
        if (!t) await new Promise(res => setTimeout(res, k < 2 ? 50 : 1000)); }
      if (!t) throw new Error(`${label(i)} can't confirm transaction ${hash}: check before trusting the result`);
      // round 18 review: the confirmed transaction must be the one that was signed (same hash, account and sequence)
      const body = t.tx_json || t, got = String(t.hash || body.hash || "").toUpperCase();
      if (got !== hash || body.Account !== signed.Account || body.Sequence !== signed.Sequence) throw new Error(`${label(i)} answered with a different transaction than the one signed: a server is lying`);
      const code = (t.meta || {}).TransactionResult;
      if (code !== expect) throw new Error(`${label(i)} reports ${shownCode(code)} for ${hash}, but ${label(0)} said ${shownCode(expect)}: a server is lying`);
      // round 29 review: and in the same ledger
      if (Number(t.ledger_index ?? body.ledger_index) !== ledgerIndex) throw new Error(`${label(i)} puts ${hash} in a different ledger than ${label(0)} said: a server is lying`);
    }
  }
  /* round 18 review: a lying first server could drop the transaction and answer with the hash of an old one that did
     succeed, which every server would then confirm. So only a signed transaction (its blob) is taken here, its hash
     is worked out locally from that blob, and the first server's answer and every other server's must be for exactly
     that transaction. */
  async function submitAndWait(tx, opts) {
    if (typeof tx !== "string" || !/^[0-9A-Fa-f]+$/.test(tx)) throw new Error("quorum client: submit a signed transaction blob (sign it first), so its hash can be checked on every server");
    const hash = xrpl.hashes.hashSignedTx(tx).toUpperCase(), signed = xrpl.decode(tx);
    let res;
    try { res = await primary.submitAndWait(tx, opts); }
    catch (e) {
      // round 27 review: a lying first server could send the transaction and then say it was refused. Its word alone
      // can't show that nothing was sent, so the outcome is treated as unknown (the caller waits out the expiry and
      // reads the ledger before trying again)
      throw Object.assign(new Error(`quorum client: ${label(0)} said the send failed; one server's word can't show nothing was sent, so the outcome is unknown`), { unknownOutcome: true, hash });
    }
    const said = String(res.result.hash || (res.result.tx_json || {}).hash || "").toUpperCase();
    if (said !== hash) throw new Error(`${label(0)} answered for a different transaction than the one signed: a server is lying`);
    const expect = (res.result.meta || {}).TransactionResult;
    if (typeof expect !== "string") throw new Error("the first server gave no final result to confirm on the other servers");
    const at = Number(res.result.ledger_index ?? (res.result.tx_json || {}).ledger_index);
    if (!Number.isSafeInteger(at) || at < 1) throw new Error(`${label(0)} gave no ledger for the transaction to confirm on the other servers`);
    await confirmEverywhere(hash, expect, signed, at);
    return res;
  }
  return {
    request, firstPage, submitAndWait,
    // round 17 review: a write must expire within 20 ledgers of the newest ledger EVERY server has validated (what
    // getLedgerIndex answers here), so the first server's later expiry is brought in when the servers are apart
    autofill: async (tx, n) => {
      const t = await primary.autofill(tx, n), low = await validatedIndex();
      if (Number.isInteger(t.LastLedgerSequence) && t.LastLedgerSequence > low + 20) t.LastLedgerSequence = low + 20;
      return t;
    },
    submit: async () => { throw new Error("quorum client: send a signed transaction with submitAndWait, so its result is checked on every server"); },
    getLedgerIndex: () => validatedIndex(),
    connect: async () => { for (const c of clients) if (typeof c.connect === "function" && !(typeof c.isConnected === "function" && c.isConnected())) await c.connect(); },
    disconnect: async () => { for (const c of clients) if (typeof c.disconnect === "function") await c.disconnect(); },
    isConnected: () => clients.every(c => typeof c.isConnected !== "function" || c.isConnected()),
    wallClock: () => clockOf(primary),
    clients,
  };
}
