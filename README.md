# XRPL Proof Escrow

[![tests](https://github.com/Ledger-building-blocks/xrpl-proof-escrow/actions/workflows/test.yml/badge.svg)](https://github.com/Ledger-building-blocks/xrpl-proof-escrow/actions/workflows/test.yml)

> **Status: Testnet only. Not audited.** These blocks have been attacked on purpose, many times, and every hole found was fixed and written up in the changelog. That is not a security audit, and no outside auditor has reviewed this code yet. Don't put real money through it.

Pay when the work is proven done. Refund when it isn't.

## Why this exists

Aid, supply chains, grants and contractors all have the same gap: money is sent on trust, and proof (if any) comes later. XRPL escrow can already lock money until a date or a secret is revealed, but nothing ties the release to a delivery that someone independent has confirmed. This add-on closes that gap: the paying organization never holds the key that releases the money, independent checkers do, and they only release it when a proof of delivery is on the ledger.

## What's inside

| File | What it does |
|---|---|
| `blocks/proof-of-delivery.js` | Mints an NFT recording a delivery: photo hash and a visual fingerprint (so a re-saved, edited or mirrored photo is still recognized), goods, value and who confirmed it. An outside confirmation only counts when your own check verifies it (`verifyConfirmation`); otherwise the proof is marked self-reported. `readProofHistory` lists every proof an organization ever minted, including ones later burned or given away, for reused-photo checks. |
| `blocks/proof-escrow.js` | Locks a payout until a set number of independent checkers (2 of 3, 3 of 5, 4 of 5 for large amounts) approve on the ledger. Checkers confirm the release secret guards only this escrow before they approve, and a delivery can't be paid by two escrows. Automatic refund after a deadline. |
| `blocks/ledger-quorum.js` | Reads through two or more servers and stops if they disagree, so one lying server can't fool a checker. |
| `blocks/proof-gated-payout.js` | Pays a partner only once a proof exists, with the payment bound to that proof, and refuses if anyone already paid for the same delivery. |

## Quick start

```js
import * as pe from "./blocks/proof-escrow.js";

const dealt = await pe.deal(3, 2);   // a release secret split among 3 checkers, any 2 can release
await pe.lockForDelivery(client, orgWallet, { partner, amount: "500000000", condition: dealt.condition,
  requirement: { verifiers: [checkerA, checkerB, checkerC], k: 2 } });
// each checker, after checking the delivery proof:
await pe.attest(client, checkerWallet, { owner, sequence, share: myShare, proofNft, condition: dealt.condition });
```

## What you have to supply

**What a checker must state (since round 85).** `checkEscrowDelivery()` needs `payoutLimit` too: the most this delivery may pay, in the same form. For a large payout also pass `minApprovals`. If other payers may pay for the same deliveries, name them in `funders`.

**One server can lie.** Pass a client made of several servers run by different people: `quorumClient([a, b])` from `blocks/ledger-quorum.js`.

**Two things every caller must state (since round 84).** `verifyPayout()` and `settlePayout()` need `payoutLimit`: the most this proof may pay, as `{ asset: "XRP", max: 10 }` or a function of the proof record. Without it the payout is refused, because nothing else ties the payment's amount to what was delivered. And `checkDelivery()` refuses a proof with no photo unless the checker passes `requirePhoto: false`.

`settlePayout()` keeps a record of which proofs have a payment in flight, so one delivery isn't paid twice. Out of the box that record lives in memory, which only covers a single program that never restarts.

- **Anything real needs a lasting record.** Pass your own `claims` store whose `claim(id)` is one "insert if absent" step kept on disk or in a database, and whose `release(id)` removes it.
- **Two separate facilitators that share no record can still both pay for one proof.** The second payment shows on the ledger afterwards, but nothing here prevents it. Funders who don't share a facilitator should use the escrow path, where the money for a delivery is locked once.

## How it's been tested

`npm test` runs this add-on's own attack rounds (**197 attacks, all blocked**, 45 honest checks). The full suite in [xrpl-building-blocks](https://github.com/Ledger-building-blocks/xrpl-building-blocks) adds many more that combine it with other blocks:

- Self-confirmed and reused proofs.
- One release secret opening two escrows.
- The same delivery paid twice.
- Random-input stress tests and a mutation sweep.

## Where this can go next

- Native Smart Escrows (XLS-100), so the release rule runs on the ledger itself.
- Checker credentials (XLS-70) so anyone can see a checker is vetted.
- Sensor and GPS evidence, tamper-evident seals, satellite imagery for large builds.
- Milestone escrows for contractors and grants.

## Part of XRPL Building Blocks

This add-on is one piece of [XRPL Building Blocks](https://github.com/Ledger-building-blocks/xrpl-building-blocks), open tools for putting real-world money flows on the XRP Ledger so anyone can follow a dollar. That repository has every add-on together, the full attack suite, a live Testnet demo, a Testnet test page and the threat model. The watchdog that reads the ledger for warning signs is [Ledger Watch](https://github.com/Ledger-watch/ledger-watch).

**Status:** this is the core, not the finished building. It's tested hard but not yet audited by an outside firm. Use it on Testnet first. Ideas, issues and forks are welcome.

## How this was built

This project was built with AI assistance: the code, tests and attack rounds were written with Anthropic's Claude, directed and reviewed by the maintainer. Every claim in this README is backed by a test you can run yourself with `npm test`. That's the point: you shouldn't have to trust who wrote it, only what the tests show.

## License

Apache-2.0. See `LICENSE`.

### Durable payout claims

Import `FileClaims` from `./blocks/file-store.js` and pass `new FileClaims(absoluteDirectory)` as the claims store. Use one trusted, local POSIX directory for all workers. Each payment reserves a mode 0600 file via exclusive create. Reconcile any interrupted or uncertain payment before explicitly releasing its claim. Keep the directory and its parent private.
