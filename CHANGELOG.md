# Changelog

Every fix here was found by a round of deliberate attacks against the code, run after the previous round's fixes. Holes are listed only after they're fixed, and each fix comes with a test that proves it.

## Round 85 (December 30, 2026): five AIs read it side by side

Every finding was tried on the code as it was before anything was changed. Several were wrong or already covered, and nothing was changed for those.

**Proof escrow and proof-gated payouts** (28 attacks, 27 got through before; 9 honest checks)

Changes for callers:

- **`checkEscrowDelivery` needs `payoutLimit`**, the most this delivery may pay. The minimum value in the escrow's memo is the organization's own number: 100,000 XRP could be locked against a delivery worth 100. Pass `false` only if you compare the amount yourself.
- **A proof must name its delivery** for `verifyPayout` and `settlePayout` (or pass `requireDeliveryId: false`).
- **A signed payment may stay valid for about an hour** (`maxLedgersAhead`), not for years.
- A pretend or custom client must answer `ledger` with the validated ledger and its close time.

What was fixed:

- **A spent secret could lock new money.** Only open escrows were checked for a reused secret. One from a finished escrow is public, so anyone could have taken the new money. The whole history is checked now, in any letter case.
- **One delivery could be paid twice:** by minting a second proof for it (burning the first one or not), or with an escrow made with a ticket, whose number the check read as 0.
- **A stranger could stop a partner from ever being paid** by sending one drop with the proof's public number: "already paid". What counts now is what really arrived: at least half of the payment, or anything from a payer you name in `funders`.
- **A photo could be used again** once the first proof was burned, or when the issuer held more proofs than were read.
- The refund date and the partner's "is there time to deliver?" used this computer's clock. They use the ledger's.
- A server could ask for a huge fee on presigned payouts, locks and releases. Above 0.5 XRP is refused.
- Asking for a check of thousands of share groups hung the program. It is refused.
- `minApprovals` lets a checker, and the organization, insist on more approvals for a large payout.
- The transaction that created an escrow must be validated, be the right one, and match the escrow.

**Sending**

- **"Refused" is one server's word.** A server could pass a payment on and then answer that it was malformed. That was read as "never sent", so it could be sent again. And when the look-up afterwards failed, that counted as "not there". Now the ledger itself is waited for (about a minute) until the transaction is found or can no longer land.

**One server can still lie about everything at once.** `ledger-quorum.js` is included now: pass `quorumClient([a, b])`, made of servers run by different people, wherever a client goes. Tested with one honest and one lying server.

## Shared helpers brought up to date (December 30, 2026)

Five AIs reviewed other add-ons that use the same helper files. What they found there is fixed here too, before this add-on gets a review of its own. The attacks are in the tests of the add-on each was found in; this add-on's own tests all pass with the new files.

- **Several servers and a flooded history.** Read through two or more servers, an account whose history strangers had filled could not be read through its own chain. It can now (`own-chain.js`).

## Round 84 (December 2026): the first outside review by a second AI

A second AI (not the one that wrote this code) was given the add-ons cold and asked to break them. It read the code, wrote its own attacks, ran them, and then switched checks off one at a time to see whether the tests noticed. **Its attacks got through in every add-on it tried** (21 in the first three, with full reports; more in the next three, from its summaries). None moved money on its own (the ledger refused the malformed ones, and other layers stood behind the rest), but each was a place where a check said yes without the facts. All are fixed, and each is now a test that fails on the old code.

**Treasury gate (6 holes)**

- **Votes with no ledger time.** A vote handed to `gateCheck` without the time it was cast skipped both the "cast before the proposal was public" rule and the stay-public period, silently. A vote without its time no longer counts. (The real services always read votes, with their times, from the ledger themselves.)
- **A yes taken back in the same ledger still counted.** Two votes from one member in one ledger share a timestamp and were read in the wrong order. Votes now carry their sequence number, and a tie that can't be ordered is not a yes.
- **The trust line's token was never looked at.** The gate would sign an unlimited line to any token. A line may now only be opened to a token on the treasury's approved list (`allowedTrustLines`); closing a line is always allowed.
- **One account, two seats.** A signer list naming the same account twice passed the "5 to 7 board members" count.
- **A negative fee passed the fee cap.** The fee must now be a plain whole number of drops. The same fix went into every block's sending code.
- **A flood of requests pushed out a waiting signing round.** A full pool now refuses new requests instead of dropping the oldest.

**Proof escrow and proof-gated payouts (10 holes)**

- **A payout was tied to its proof and its partner, but never to an amount.** 1000 XRP could be settled against a proof worth 10. `verifyPayout` and `settlePayout` now need `payoutLimit`: the most this proof may pay, in a stated asset. **This changes how the block is called.**
- **A proof with no photo skipped every photo check without a word.** `checkDelivery` now refuses one unless the checker passes `requirePhoto: false`, and its answer says whether a photo was compared. **This changes the default.**
- **A value of 1e999, and a self-reported mark written as text.** The proof record is JSON anyone can mint; its value must be a real number and its mark exactly 0 or absent.
- **Release:** two checkers with the same share number crashed it; a lowercase condition never released (and blamed the checkers); a bad share posted later hid a good one. All three fixed.
- **The lock-time scan for a reused secret stopped at 50 pages and locked anyway.** It now refuses.
- **A payout value of NaN got the easier checker tier.** An amount that can't be read is treated as large.
- **An unexpected destination tag was accepted.** A tag the facilitator didn't state is refused.

**Gift split (5 holes)**

- **A gift that isn't a number.** The co-signer compared amounts with "<", and text, a missing value or 1e999 compares false with everything, so "the gift is too small" never fired and the program wallet agreed to pay out against no valid gift.
- **A negative "gift" cancelled a real one.**
- **A total of 1e999 split into NaN and Infinity.**
- **A minimum of NaN in the rules switched the gift requirement off.**
- Amounts are now plain positive numbers or the co-signer refuses, and the last comparison is written so that anything that isn't a real "enough" is a no.

**Delivery codes (recipient codes and pallet codes)**

- **Times given as text.** A code's lifetime or issue time passed as text got through the range checks ("1000" > 0 is true) and was then joined to the time instead of added, so the expiry landed thousands of years out and the 72-hour limit stopped applying. Times must now be real numbers, and "expired" is written so that anything that isn't a real time is expired.
- **Delivery 123 and delivery "123" were two keys**, so one delivery could hold two live codes. The id is now one text key.
- **A broken seal was flagged and then forgotten.** After a broken-seal pickup the drop went through as delivered, and a broken-seal drop was recorded as the pallet's one drop-off. A broken seal now puts the pallet on hold until a person decides (`resolveHold`). **This changes behaviour.**

**Donor cards**

- **A back-dated card gift cleared at once.** The 120-day clearing clock ran from whatever date the caller gave. It now also counts from when the gift was recorded, unless the caller states that the processor confirmed the date (`CHARGE_DATE_VERIFIED`). **This changes behaviour.**
- **A donor revoked for fraud could come back through the lost-wallet path**, which never read why the old card was revoked. The appeal rule now applies there too. A revoked card no longer takes gifts.
- **A registry rebuilt by hand from saved data forgot which gifts were already counted.** It now rebuilds that memory itself.
- One of the reviewer's findings was checked and **not accepted**: it said the donor-side offer check tests the wrong flag for a sell offer. The ledger's own definitions give that flag the value the check uses. The check had no tests, though, and now has one for each rule.

**Official addresses**

- **A revoked address could come back to life.** The finder of the newest official list read only the first memo of each transaction, took the first list in whatever order the server sent the history, and accepted entries that weren't validated or carried no result. Now every memo and every page is read, the newest list is chosen by its place on the ledger, and only a validated success counts.
- An empty expected domain used to "match" an account with no Domain at all.
- The two headline checks (listed in the organization's file; the account's Domain matches) each have their own tests now; before, every test passed both at once, so either could have been deleted unnoticed.

**The checks nobody was watching**

The reviewer's sweep found that an add-on's own tests often didn't notice when a single check was switched off: 14 of 19 in proof escrow (the check that ties a release to the escrow's condition among them), 12 of 17 in gift split, 1 of 12 in the treasury gate. The full suite in the main repository covered more, but each add-on is published on its own, and that is how people will run it. Each of those checks now has its own test in the add-on that carries it, and the flood-proof history reader (`own-chain.js`) has a test file of its own. Re-running the sweep: every one of the reviewer's cases is now noticed; in gift split, 47 of 48 checks are noticed and the last gives the same answer either way.

About 670 new attacks across the add-ons, counting the second part from the full reports. On the code as it was, nearly 300 of them got through.

## Packaging: the README's test counts now check themselves

- `npm test` now runs `scripts/run-tests.mjs`, which runs every test file, counts the attacks blocked and the honest-use checks that ran, and fails if the README states different numbers. An outside reviewer found several READMEs had fallen behind the tests; with this, a README that is off fails the build.
- README counts corrected to what the tests run. `package.json` has a description and homepage.

## Round 81 (December 2026): a stranger can fill your history

Measured on Testnet: DepositAuth and the DisallowIncoming flags block a stranger's checks, trust lines and payment channels, but not their escrows or credentials, which still land in your account's history for only the fee. A check that reads the whole history and stops at a page limit could be stopped for everyone that way. 16 attacks; 12 got through before the fix.

The fix is a second way to read an account's own transactions (`blocks/own-chain.js`, `blocks/own-newest.js`). An account that turns on AccountTxnID tracking (SetFlag 5) as its first transaction links every later transaction of its own to the one before it. When a history is too long to page, the blocks walk that chain backwards from the live account, recompute every hash, require each sequence to be one below the last, and stop only at the transaction that started the chain. A stranger's transactions are not on it, so a flood no longer matters. An account that never started the chain still fails closed, as before.

Now read this way when the history is long: whether a proposal ran and when it was posted, votes, recipients, trades and outflows in the governance gate; lapsed board members (a walked chain proves silence; an unreadable one still counts the member as present); the official address list; a publisher's history in the treasury triggers; proof history, a reused escrow secret and earlier attestations in proof escrow; and a payer's earlier payment for the same proof.

Two checks depend on transactions that other people sent, which aren't on the account's own chain. When the history is too long to search, they refuse rather than guess: a second escrow for the same delivery once another escrow has closed, and the partner's side of the payout check.

Mutation checks: each new fallback and the chain's hash and start checks were switched off one at a time; a test failed every time.

## Round 80 (December 2026): an error is only a claim

A second outside review said that retry decisions leaned on the wording of error messages. Followed up, that turned into a way to pay twice with an honest server. 15 attacks; 13 got through before the fix.

| What was tried | Got through before the fix | What blocks it now |
|---|---|---|
| A payment lands in the very last ledger it was allowed in; the xrpl library, which doesn't look the transaction up at that point, reports it as expired; read as never applied, it is sent again | Yes | After any error, the validated ledger is asked about the exact transaction. Found there, that result is the answer |
| An error worded like a refusal (`tefPAST_SEQ`, `tefALREADY`, a local `tel` code) while the transaction is validated or can still be relayed | Yes | Wording alone no longer decides anything: only "not on the ledger and past its last ledger" or a malformed (`tem`) transaction counts as never applied |
| A vague message containing "temporarily" read as a `tem` refusal (the old check ignored upper and lower case) | Yes | The code must be the exact upper-case result code |
| A payout's proof freed for a second payment, or a gift-split batch marked safe to re-send one by one, on wording alone | Yes | The proof stays claimed, and the fallback stays off, unless the ledger shows the first transaction can never apply |

Also in this round, from the same review: the READMEs of Proof Escrow, Delivery Codes and Donor Cards now say plainly which records live in memory and have to be saved by the application.

## Round 79 (December 2026): "paid" and "done" must mean final

An outside review of the public code pointed at three weaknesses. Each was reproduced first, then fixed. 22 attacks; 20 got through before the fixes.

| What was tried | Got through before the fix | What blocks it now |
|---|---|---|
| Two payments for the same delivery (one payer or two funders) both checked before either lands, then both paid | Yes | `settlePayout()` claims the proof in one atomic step before paying, so only one payment for a proof can be in flight |
| A payment handed to settle without ever being checked, or swapped for another after the check | Yes | `settlePayout()` runs the whole check itself, at the moment of payment, on the exact payment it then sends |
| A signed payment with no expiry, held back and sent much later | Yes | The check refuses a payment without `LastLedgerSequence` |
| The connection drops after sending, and a fresh payment for the same proof is settled | Yes | The proof stays claimed until someone looks the first payment up |
| A treasury release the server accepted, which then fails or never reaches a ledger: reported as released | Yes | `submitGated()` reports success only once a validated ledger shows it |
| A release or board transaction the server answered with "queued" or "already have it", which then goes through: reported as refused | Yes | Only a refusal that can never turn into success is reported straight away; anything else waits for the validated answer |
| A submit answer that isn't from a validated ledger, read as final (payouts, escrow lock and release, signer-list changes, gift-split batches) | Yes | Refused as an unknown outcome, with the transaction hash to look up |

**Changed for callers:** `settlePayout(client, presigned, options)` now needs the same options as `verifyPayout()` (`proofIssuer`, `confirm`), plus an optional `claims` store. A facilitator that restarts, or runs as more than one process, should pass its own store whose `claim(id)` is a single "insert if absent" kept on disk or in a database. `submitGated()` and `multisignAndSubmit()` now return only after the validated ledger has answered.

**Limit, stated plainly:** two separate facilitators that share no store can still both pay for one proof at the same moment. The second payment shows on the ledger afterwards, but it isn't prevented. Funders who don't share a facilitator should use the escrow path, where the money for a delivery is locked once.

## Round 76 (December 2026): the build and publish setup

The code can be perfect and still be poisoned on its way to users (the April 2025 xrpl.js package backdoor is exactly this). The setup was already right, but nothing checked it, so 7 kinds of tampering would have gone unnoticed. A new check (`test/attacks76.test.js`, also in every add-on repository) now runs with every test and fails on any of them:

- a dependency not pinned to one exact version, or an install script in package.json;
- a lockfile entry without an integrity hash, or downloaded from anywhere but the npm registry;
- a test workflow that isn't read-only, uses secrets, runs on `pull_request_target`, installs with scripts on, keeps the checkout token, or uses a third-party action.

Also this round: every repository now runs its full test suite automatically on each push (read-only), and GitHub's dependency alerts, secret scanning with push protection and private vulnerability reporting are on.

## Round 75 (December 2026): fee spikes and unknown outcomes

4 attacks on how transactions are sent; all 4 got through before the fix and are blocked now (`test/attacks75.test.js`).

- **Fee spikes.** Every block let the server fill in the fee and paid it, however high, so a congested network or a lying server could charge 1.9 XRP for a transaction that normally costs 0.00001 XRP. Every block now refuses a fee above 0.5 XRP (`MAX_FEE_DROPS`).
- **Unknown outcomes.** If the connection dropped right after a transaction was sent, the error looked like an ordinary failure, so an app could retry and pay or lock money twice. The error is now marked `unknownOutcome: true` and carries the transaction's `hash`, so the app can look it up before trying again. Definite refusals (tem/tef/tel codes, an expired transaction) are not marked.

## Round 69 (December 2026): a lying server

Until now every block believed whatever one XRPL server told it. 4 attacks from a hacked or malicious server; all 4 got through before the fix and are blocked now (`test/attacks69.test.js`).

- **New block: `ledger-quorum.js`.** A drop-in replacement for a client that asks two or more independent servers (run by different operators) the same question, pinned to the same validated ledger, and stops if their answers differ. A submitted transaction's final result is confirmed on every server, so a server can't report a failed payout as a success.
- **Not-yet-final reads.** A few reads (proof NFTs, open escrows) used the server's default "current" ledger, where a transaction can still fail. They now ask for the validated ledger.

Recommended: use `quorumClient([...])` wherever a decision moves money.

## Round 68 (December 2026): a review of the least-attacked blocks

This round started from a read-through of the blocks with the fewest attack rounds so far. It found 8 ways in; all 8 got through before the fix and are blocked now (`test/attacks68.test.js`).

- **Proofs that drop out of sight.** Reading an organization's proofs only got the first page (about 100), and a proof that was burned or given away disappeared entirely, so an old photo could be reused without matching. Every page is read now, and `readProofHistory` lists every proof ever minted, including burned and transferred ones.
- **"Independently confirmed" was only a label.** The organization could type a confirmation type into the proof, or list one confirmation several times. A confirmation now counts only when the caller's own check verifies it, and each kind counts once. Payouts were already safe (they always required a separate real check), but ratings and reviews that trusted the label weren't.
- **Broken photo input** given as bad hex was quietly hashed as something else. It's refused now.
- **Loose price caps on conversions.** The most a donor could pay was whatever number the page passed in, so anyone trading just ahead of them (a "sandwich" trade) could take the difference. The cap must now sit within 2% (adjustable) of a live order-book quote from the new `costFor`.

**Upgrading:** `buildProofRecord` takes `verifyConfirmation`, and `payXrpReceiveToken` needs `quotedXrp` (or `acceptAnyPrice: true`).

## 0.1.0 — first release (December 2026)

The core of this add-on (proof-of-delivery, proof-escrow, proof-gated-payout), after 61 rounds of attacks on the whole collection.

- Every round (what was tried, how much got through before the fix, and what now blocks it) is in [`docs/threat-model.md`](docs/threat-model.md), under "Attacks we ran, and what we fixed".
- This repository's own tests (`npm test`) are the rounds that target these blocks; the full suite (613 attacks, all blocked, plus 137 honest-use checks) is in [xrpl-building-blocks](https://github.com/Ledger-building-blocks/xrpl-building-blocks).

Future rounds are added at the top of this file.
