# What-ifs: how these building blocks are meant to hold up

> This threat model covers the whole [XRPL Building Blocks](https://github.com/Ledger-building-blocks/xrpl-building-blocks) collection, because many attacks cross more than one add-on. The blocks in this repository are: proof-of-delivery, proof-escrow, proof-gated-payout. Test files named here that aren't in this repository are in the full collection.


Each row is a way someone could try to beat the system, or a way things could go wrong, and the planned defense. "Code" points to a tested building block; "Policy" means it's a rule for the organization to follow.

| What if… | Defense | Where |
|---|---|---|
| Most of the board is bribed or threatened | Propose → vote → wait → sign; a gatekeeper key (split 2 of 3 among independent services) must co-sign everything; holdings in a time-locked monthly ladder; public alerts on risky activity | Code: `governance-gate.js`, `treasury-vault.js` |
| Board members are lost at once (disaster, illness) | Weighted signer list with sealed recovery custodians; no more than two keyholders per region; 30-day heartbeats | Code: `board-multisig.js` |
| **The gatekeeper's code is changed** to approve bad payments | Gatekeeper updates are proposals like any other (vote + wait); each service runs a published, reproducible build so anyone can confirm what's running; services are run by different organizations | Policy |
| **The gatekeeper goes offline** when it's needed | Three services, only two needed; each service's share is also sealed with a recovery custodian so a replacement service can be stood up; funds wait safely rather than move without checks | Policy |
| **The donation website is hacked or faked** to swap in a thief's address | Official addresses must appear in both the site's `xrp-ledger.toml` and the account's Domain field on the ledger; the donation page refuses anything else | Code: `official-addresses.js` |
| **Someone rigs a price feed** to make a bad trade or payout look fair | Several independent oracle providers, median price, agreement within 2%, and a cross-check against the ledger's own market | Code: `price-oracle.js` (`medianPrice`, `protectedValue`) |
| **Votes are bought, or cards opened with stolen identities**, to swing a vote | One salted ID per verified person; flag bursts of new cards that all vote the same way for human review; stolen-identity victims get notified by mail at their address on record | Code: `donor-card.js` (`flagVoteClusters`) |
| **The identity-check provider leaks its data** | Keep the minimum: the provider stores only what the law requires; the organization and the ledger only ever see the salted ID, never names | Code: `donor-card.js` (`saltedDonorId`); Policy |
| **An automated flag hurts an honest group** | Flags never count against an organization by themselves. One warning sign is only a note; a group is marked "needs review" only when several signs stack up, and only a finding a person has confirmed can affect any rating. In a simulation, 0 of 500 honest charities were marked for review | Ledger Watch scoring |
| A delivery is faked | Nothing self-reported counts; proof escrow releases only on independent checkers' approval; random visits, recipient calls, pattern flags | Code: `proof-of-delivery.js`, `proof-escrow.js`; Ledger Watch |

Nothing here makes fraud impossible. The goal is to make it expensive, slow, visible and quick to catch, and to keep any one person from being a single point of failure.

## Attacks we ran, and what we fixed

Eighty-four rounds of attacks, each run after the previous round's fixes, aimed at different layers (rounds 4–6 focus on draining the treasury):

| Round | File | Attacks | Got through before fixes | Now |
|---|---|---|---|---|
| 1 | `test/attacks.test.js` | 26 | 12 | all blocked, 9 honest checks work |
| 2 | `test/attacks2.test.js` | 23 | 21 | all blocked |
| 3 | `test/attacks3.test.js` | 6 | fixed before running | all blocked, 5 honest checks work |
| 4 | `test/attacks4.test.js` | 39 | 38 | all blocked, 9 honest checks work |
| 5 | `test/attacks5.test.js` | 21 | 19 | all blocked, 7 honest checks work |
| 6 | `test/attacks6.test.js` | 11 | 9 | all blocked, 2 honest checks work |
| 7 | `test/attacks7.test.js` | 17 | 13 | all blocked, 7 honest checks work |
| 8 | `test/attacks8.test.js` | 14 | 11 | all blocked, 5 honest checks work |
| 9 | `test/attacks9.test.js` | 10 | 9 (by inspection) | all blocked, 4 honest checks work |
| 10 | `test/attacks10.test.js` | 5 | 5 (by inspection) | all blocked, 2 honest checks work |
| 11 | `test/attacks11.test.js` | 4 | 4 | all blocked, 3 honest checks work |
| 12 | `test/attacks12.test.js` | 5 | 5 | all blocked, 2 honest checks work |
| 13 | `test/attacks13.test.js` | 7 | 7 | all blocked, 2 honest checks work |
| 14–15 | (the separate web pages) | 9 | 9 | all fixed in the pages |
| 16 | `test/attacks16.test.js` | 5 | 5 | all blocked, 2 honest checks work |
| 17 | `test/attacks17.test.js` | 4 | 4 | all blocked, 2 honest checks work |
| 18 | `test/attacks18.test.js` | 4 | 4 | all blocked, 3 honest checks work |
| 19 | `test/attacks19.test.js` | 6 | 6 | all blocked, 2 honest checks work |
| 20 | `test/attacks20.test.js` | 5 | 5 | all blocked, 4 honest checks work |
| 21 | `test/attacks21.test.js` | 4 | 3 | all blocked, 3 honest checks work |
| 22 | `test/attacks22.test.js` + `attacks22-fuzz.test.js` | 2 + 20,000 random transactions | 2 (fuzzing found none) | all blocked, 2 honest checks work |
| 23 | `test/attacks23-fuzz.test.js` | random pallets, ID spellings, vote piles | 3 kinds | none left |
| 24 | `test/attacks24-fuzz.test.js` | random address files and escrows | 3 kinds | none left |
| 25 | `test/attacks25-fuzz.test.js` | garbled signing sessions, X-addresses | 0 | clean round |
| 26 | `test/attacks26.test.js` | 2 (race conditions) | 2 | all blocked |
| 27 | `test/attacks27.test.js` | 2 (silent recipient changes) | 2 | all blocked |
| 28 | `test/attacks28.test.js` | 2 (sabotaged release shares) | 1 | all blocked |
| 29 | `test/attacks29.test.js` | 3 (hidden characters in the summary) | 3 | all blocked |
| 30 | `test/attacks30.test.js` | 2 (address poisoning) | 2 | all blocked |
| 31 | (probe) | hidden extra fields | 0 | clean round |
| 32 | `test/attacks32-fuzz.test.js` | 900 rewrites × 3 seeds: gate vs ledger bytes | 0 | clean round |
| 33 | `test/attacks33-rules.test.js` | every treasury rule removed one at a time | 26 rules untested alone, 1 bug | all 52 rules now proven on their own |
| 34 | `test/attacks34.test.js` | 5 (copies of Bybit, Nomad, Parity, Curve incidents) | 4 | all blocked |
| 35 | `test/attacks35.test.js` | 4 (Ronin: hidden control of several seats) | 4 | all blocked |
| 36 | `test/attacks36.test.js` | predictable randomness (Wintermute/Profanity) | recipient & pallet codes in the pages | none left |
| 37 | `test/attacks37.test.js` | 4 (XRPL Batch bug, Coreum bridge, xrpl.js package backdoor) | 3 | all blocked |
| 38 | `test/attacks38.test.js` | 10 on the gatekeeper's key setup (Multichain) | 1 (one machine saw every key share) | distributed key generation; all blocked |
| 39 | `test/attacks39.test.js` | 15 (Ronin 2024 config, XRPL NFT sell-offer scams, Balancer rounding, partial payments) | 11 | all blocked |
| 40 | `test/attacks40.test.js` | 8 (Beanstalk borrowed votes, sleepminting, Infini former insider) | 4 | all blocked |
| 41 | `test/attacks41.test.js` | 6 (Radiant/Bybit check-then-use races) | 0 | clean round |
| 42 | `test/attacks42.test.js` | 12 delivery attacks (Ethiopia 2023 aid diversion, code brute force, clock spoofing, QR stickers) | 10 | all blocked |
| 43 | Ledger Watch page | 6 evasion tricks (peel chains, dust floods, asset hopping, flag spoofing, structuring) | 5 | all blocked |
| 44 | `test/attacks44.test.js` | 7 price attacks (LUNA/Venus clamped feeds, stale prices, Moonwell bad feed, thin-pool push) | 2 | all blocked |
| 45 | `test/attacks45.test.js` | 5 vote-buying schemes (LobbyFi-style: shared control keys, signer lists, on-ledger bribes) | 5 | all flagged |
| 46 | `test/attacks46.test.js` | 6 address swaps (Squarespace DNS hijacks, look-alike domains) | 5 | all blocked |
| 47 | `test/attacks47.test.js` | 6 reused-photo tricks (re-saved, brightened, edited, mirrored, fingerprint left out) | 6 | all blocked |
| 48 | `test/attacks48.test.js` | 6 ways to grind the "random" buy trigger and audit picks (RANDAO last-revealer problem) | 6 | all blocked |
| 49 | `test/attacks49.test.js` | 10 Multi-Purpose Token and look-alike-token tricks | 5 | all blocked |
| 50 | `test/attacks50.test.js`, `attacks50-gate.test.js` | mutation sweep: every check in every block switched off one at a time; 204 single-rule tests written | 0 (about 170 checks had no test of their own) | clean round; every check now has its own test except 5 that are redundant or unreachable by design and 1 backed up by a duplicate check |
| 51 | `test/attacks51.test.js` | 12 (Nov 2026 whale multisig taken over at setup; Zodiac Roles module key) | 8 | all blocked |
| 52 | `test/attacks52.test.js` | 7 setup-time account settings (outside NFT minter, wrong Domain, unexpected pre-authorized senders) | 7 | all blocked |
| 53 | `test/attacks53.test.js` | 5 fabricated-roster tricks (Feeding Our Future) | 5 | all flagged |
| 54 | `test/attacks54.test.js` | 12 receipt frauds (inflated receipts, double receipts, card testing) | 12 | all blocked |
| 55 | `test/attacks55-fuzz.test.js` | random-input stress test of rounds 38-54 (9 seeds, 6,000 inputs per area) | 0 | clean round |
| 56 | `test/attacks56.test.js` | 5 ways one release secret could open two escrows (approval replay) | 5 | all blocked |
| 57 | `test/attacks57.test.js` | 4 double-dipping tricks (one delivery paid twice, one gift counted twice) | 4 | all blocked |
| 58 | `test/attacks58-fuzz.test.js` | random-input stress test of rounds 54-57 (5 seeds) | 0 | clean round |
| 59 | `test/attacks59.test.js` (+ Ledger Watch page tests) | 26 "magic name" tricks (`__proto__`, `constructor`, …) as device ids, sites, vote choices, regions, transaction fields and token codes | 24 | all blocked |
| 60 | `test/attacks60-fuzz.test.js` | magic names fed into every text input of every public function (6 seeds) | 0 | clean round |
| 61 | `test/attacks61.test.js` (+ Ledger Watch page tests) | 11 attempts to make a check hang on a huge crafted input (complexity attacks) | 3 (vote clusters, same-person-many-sites, Ledger Watch) | all finish in a single pass; same answers as before, checked on 800 + 400 random inputs |
| 62 | `test/attacks62.test.js` | 7 ways to get a thief's address accepted against an old, multisig "root": whole-script and full-width look-alike domains, an app with no root built in, a root with a hidden regular key or one signer heavy enough to sign alone | 6 | all blocked |
| 63 | `test/attacks63.test.js` | 7 ways to fake or hide a delivery: a blank or missing site, invisible characters in site names and pallet codes, a non-delivery scan counted as the drop-off, a seal already cut at pickup | 7 | all blocked |
| 64 | `test/attacks64.test.js` | 5 ways to hide a fabricated roster: one site split into many spellings, a brand-new site with a huge first day, a fresh device id for every confirmation, one contact written several ways, blank sites and contacts | 5 | all blocked |
| 65 | `test/attacks65.test.js` | 7 ways to vote with money that shouldn't count: one gift counted twice through look-alike references, a refund hidden behind an imported total, a gift made after the snapshot, a count with no snapshot time, a count run with a clock in the future | 7 | all blocked |
| 66 | `test/attacks66.test.js` | 3 ways to make the gift and its shares be paid twice: a vague network error after the Batch applied ('temporarily unavailable', 'reconnect disabled'), and a partly applied Batch | 3 | all blocked |
| 67 | `test/attacks67.test.js` | 4 attacks on code that read any error as 'nothing happened': a flaky server hiding a payment delegation from the treasury lockdown check (two variants), a delegation the lookup couldn't see, and a donor card minted twice after a timeout | 4 | all blocked |
| 68 | `test/attacks68.test.js` | 8 attacks found by reading the least-tested blocks: proofs hidden past the first page or burned, self-labelled and repeated confirmations, broken photo input, and loose price caps on XRP-to-stablecoin conversions | 8 | all blocked |
| 69 | `test/attacks69.test.js` | 4 attacks from a hacked or malicious XRPL server: a fake official address, a failed payout reported as a success, a hidden payment delegation, and a proof that only existed in the not-yet-final ledger | 4 | all blocked |
| 70 | `test/attacks70.test.js` | 5 attacks on the privacy of recipients and donors: phone numbers kept as given, plain hashes reversed by trying every number, the key saved next to the data, and weak patterned secrets and salts | 5 | all blocked |
| 71 | `test/attacks71.test.js` | 4 ways a stranger could make an honest organization look suspicious in Ledger Watch by sending it money: tiny payments timed before its payouts, one large gift to a new wallet, odd amounts that break Benford's law, and all three together | 4 | all blocked |
| 72 | `test/attacks72.test.js` | 4 attempts to slip web code into Ledger Watch's report: HTML or a javascript: link returned as a transaction hash, a quote that breaks out of a link, and a token named like a script tag | 3 | all blocked |
| 73 | `test/attacks73.test.js` | 4 ways to stall a release without stealing anything: a gatekeeper service that never answers (signing or committing), one offline plus one sabotaging, and a 'queued' result read as failure and retried | 2 | all blocked |
| 74 | `test/attacks74.test.js` | 3 governance tricks: approvals cast at the last second and executed at once, votes arranged before the proposal was public, and a board member's votes buried under hundreds of tiny payments | 3 | all blocked |
| 75 | `test/attacks75.test.js` | 4 attacks: a congested or lying server filling in a 1.9 XRP fee (paid without question), and a connection dropping right after sending, leaving an error that looks like a plain failure (so the app retries and pays or locks twice) | 4 | all blocked |
| 76 | `test/attacks76.test.js` | 7 ways to poison the code on its way to users: a loose version range, an install script, a missing or redirected lockfile entry, a write-access or pull_request_target workflow, install scripts and leftover tokens in CI, a third-party action | 7 | all blocked (new check) |
| 77 | `test/attacks77.test.js` | 5 attacks from new ledger features: a treasury that owns a Vault or a Loan (XLS-65/66) or an object type from a future amendment, an NFT buy offer, and a new transaction type | 4 | all blocked |
| 78 | `test/attacks78.test.js` | The lying-server guard after wider use: the same server given twice, two connections to one address, honest servers on different software versions, plus every earlier lie (hidden, invented and changed records, a server that is down or behind, a different network, a payment one server denies) | 20 | 2 (and 1 honest case wrongly refused) |
| 79 | `test/attacks79.test.js` | After an outside review: two payments for one delivery both checked before either lands, an unchecked or swapped payment handed to settle, a treasury release reported as done on the server's first answer, a "try again later" answer that goes through after being reported as refused, and any submit answer that isn't from a validated ledger | 22 | 20 |
| 80 | `test/attacks80.test.js` | After a second outside review: retry decisions that lean on the wording of an error. The xrpl library reports "past its LastLedgerSequence" without looking the transaction up, so a payment that landed in the very last ledger it was allowed in was read as never applied and could be sent again; refusal-looking wording freed a proof or allowed the gift-split fallback while the first payment was still unaccounted for | 15 | 13 |
| 81 | `test/attacks81.test.js` | Flood the history a check reads. Checked on Testnet: even with DepositAuth and every DisallowIncoming flag on, a stranger's EscrowCreate and CredentialCreate/CredentialDelete still land in an account's history for only the fee, so any check that pages the whole history and gives up past a page limit could be stopped for everyone, and a few treated a history they couldn't finish as empty | 16 | 12 |
| 82 | `test/attacks82.test.js` | Garbage in: every exported function of every block called with hostile arguments and hostile servers (missing values, huge strings, NaN, huge numbers, objects built to poison Object.prototype; servers that throw, hang, loop or answer junk). One thing fell out: the board layout audit looped over whatever counts it was given, so one huge number ran the program out of memory | 11 | 10 |
| 83 | `test/attacks83.test.js` | The lying-server guard, compared line by line with a newer copy of itself. The copy here compared a paged list page by page and followed the first server's paging cursor, trusted any ledger a server called its latest, and identified a sent transaction by the hash the first server reported | 20 | 13 |
| 84 | `test/attacks84-gate`, `-board`, `-escrow`, `-split`, `-codes`, `-cards`, `-official`, `test/own-chain` | An outside AI reviewer read the add-ons cold and wrote its own attacks, and some got through in every one. Treasury gate: votes with no ledger time skipped the stay-public period; a yes taken back in the same ledger still counted; a trust line's token was never checked; a signer listed twice passed the head count; a negative fee passed the cap; a flood of requests pushed out a waiting signing round. Proof escrow: a payout was never tied to an amount; photo-less proofs passed silently; a value of 1e999 beat any minimum; two equal share numbers crashed a release; a lowercase condition never released. Gift split: a gift that isn't a number, or is negative, satisfied the minimum Delivery codes: times given as text defeated the 72-hour expiry; a broken seal was flagged and forgotten. Donor cards: a back-dated gift cleared at once; a fraud revocation could be walked around. Official addresses: a revoked address came back when the newest list sat in a second memo or the server answered oldest-first | About 550 new attacks (roughly 200 got through on the old code), plus one test for each check the reviewer found nobody was watching |

Round 1 fixes:

| Trick | What was wrong | Fix |
|---|---|---|
| Add a destination tag, SendMax, or the partial-payment flag to a payout after the board approved it | The gatekeeper only compared payee and amount | The whole transaction is approved; any changed field is refused |
| Use one approved payout twice | Nothing marked an approval as used | Each payout carries a memo naming its proposal; the gatekeeper refuses a proposal already carried out on the ledger |
| Claim a fake disaster to get the 24-hour wait | The short wait applied unless told otherwise | Fail closed: the short wait needs a verified declaration |
| Hide a payment to a thief inside a "gift" bundle the program wallet co-signs | The co-signer signed whatever it was given | The program wallet checks every payment it's asked to co-sign: only to its own reserve and operations wallets, only the split amounts |
| Hacked website lists the thief's address, and the thief sets his account's Domain to the charity's | Anyone can claim any Domain | Official addresses must also be in a list published on the ledger by the organization's own board-signed account |
| The paying organization mints its own proof marked "confirmed by an outsider" | The proof's confirmation field was trusted | Checkers must verify the confirmation themselves (for example, the recipient's code against a secret only they hold) |
| Same person registers twice with "Ann" and "Anne" | Donor ID depended on the spelling of the name | Donor ID is keyed to the verified ID document number and birth date |
| Feed a price from weeks ago | Price age wasn't checked | Prices older than an hour are refused |
| One rigged price feed | The median could be taken from a single provider | Median needs at least three independent providers |
| Pick whichever ledger gives a better buy trigger | The check accepted any ledger hash given to it | The check reads the committed ledger's hash from the ledger itself |

Round 2 and 3 fixes:

| Trick | Fix |
|---|---|
| Use the Batch "independent" mode so the payout runs even if the gift fails | The co-signer requires all-or-nothing, the incoming gift, the same asset and the exact expected payouts |
| Vote twice, or vote YES then hide a later NO | Only each member's latest vote counts |
| Edit a proposal after the vote, or relabel a payout as a smaller kind | The proposal id and kind are recomputed from the transaction itself |
| Backdate a proposal to skip the waiting period | The wait starts from when the proposal was posted on the ledger |
| Fake board members or fake votes in the inputs | Board and votes are read from the ledger (signer list and members' own accounts) |
| Hand the gatekeeper one bad share to stall it | It tries every group of shares and names the bad ones |
| Reuse one proof for a payout to a different wallet | The proof names the partner; payouts must go to that partner |
| Reuse one escrow secret across several escrows | Reused conditions are detected and flagged |
| Zero, negative or duplicate-provider prices | Bad prices are dropped; one provider counts once; providers must be on an approved list |
| Pick the treasury round after seeing the inflow | The 30-day inflow is committed with the round |
| Drain the treasury slowly, or through checks, channels, offers or account deletion | The watcher alerts on all of these and on a 24-hour running total |
| Hide a duplicate delivery match on a later page of history | History is read across all pages; every match is judged |

Round 4–6 fixes (the treasury):

| Trick | Fix |
|---|---|
| Set a regular key, re-enable the master key, delegate permissions, or replace or remove the gatekeeper in the signer list | Forbidden by the treasury policy; a new signer list must keep the approved gatekeeper and the same weights |
| Delete the account, Batch, checks, payment channels, NFT buys, AMM moves, any new transaction type | Only listed transaction types may ever leave the treasury |
| Pay everything at once, or 4.9% at a time | At most 5% of holdings per payout and 15% per 30 days, per asset (a verified disaster with 5 votes: 10% and 25%) |
| Pay an account that isn't a partner, or add one and pay it the same day | Recipients come from treasury-signed memos on the ledger and count only 7 days after being added |
| Trade at a rigged price, leave a stale offer standing, or swap everything at once | Trades must match the oracle within 2%, fill immediately, and move at most 25% of an asset |
| Burn funds through a huge fee, or sign without an expiry and fire it later | Fee cap; every signed transaction must expire within about 200 ledgers |
| Clear NoRipple or turn on DefaultRipple, then pull funds out through someone else's payment | Forbidden; the lockdown check and the alarms both watch for it, including balance drops in other people's transactions |
| Lock everything behind a secret only the attacker knows (ransom), or for 50 years | Escrows need a cancel date, at most 2 years, and only published custodian secrets |
| The coordinator keeps the gatekeeper key after one honest payout | The gatekeeper is a 2-of-3 threshold key (FROST): the full key never exists, and signature pieces only work for one transaction |
| Reuse a signing nonce, sign one approval twice, race two payouts, or restart a service to wipe its memory | One-time nonces; each service logs what it signed and counts pending signatures against the caps; a restarted service without its log waits until anything it signed has expired |
| The coordinator lies to the services about votes, the clock, lockdown or recipients | Each service has its own ledger connection and reads every fact itself |
| Flood the history with tiny payments to hide past payouts or a used approval | History is read in full or the check refuses (fail closed); approvals expire after 30 days |

Round 7 fixes (delivery escrow, donor cards, prices, treasury clock and network):

| Trick | Fix |
|---|---|
| Tell a delivery verifier the wrong amount, partner or delivery | `checkEscrowDelivery` reads the escrow and the requirement written when it was created |
| Reuse one release secret on two escrows | `lockForDelivery` refuses a secret already used on an open escrow |
| Bury verifier approvals under spam | Approvals are read across all pages |
| Register twice by writing the birth date or ID number differently (or with look-alike letters) | One birth-date format; ID numbers limited to plain letters and digits |
| A negative "refund" that raises a donor's total | Refunds must be positive |
| Re-register right after a card is revoked for fraud | A new card needs an approved appeal |
| Price feeds stamped in the future, quoted in another currency, or stale inside the ledger's aggregate | Each feed is read and checked individually; the median is computed from fresh, same-currency prices only |
| Push a gatekeeper service's machine clock ahead | Services use the ledger's close time and refuse if their clock is off by more than an hour |
| Replay a Testnet signature on mainnet | Each service is bound to one network and checks it before signing |

Round 8–12 fixes:

| Trick | Fix |
|---|---|
| Invent pallets, scan pickup and drop at the same spot, backdate a drop, respell a used code | Supplier signature required; drop must be elsewhere, after pickup, after a real trip time; one spelling per code |
| Reuse one photo for two deliveries; pay against a self-reported proof; pay one proof twice; partial-payment payouts | All refused by the proof checks |
| Forged proof NFT slipped into the organization's wallet | Only NFTs the organization itself minted count |
| Pay an exchange address with the attacker's own deposit tag | Recipients can be approved as address + tag; the tag must match |
| Future-dated proposals; swapping 2 board seats or all custodians at once; one seat a week | Proposals can't be dated after posting; one board seat and one custodian per change, one change per 90 days (unless refilling a seat whose heartbeats provably lapsed) |
| Flood the treasury's history so services refuse every payout during a disaster | Lockdown requires Deposit Authorization and blocking incoming trust lines, checks, NFT offers and channels; these can't be turned off |
| Let an outside account mint NFTs as the treasury; change its Domain to a look-alike | Refused |
| Vote rings staying under the 48-hour alarm | Also checked over 7 and 30 days |
| Fake a member's absence (forged list, or spam burying his heartbeat) | Heartbeats read from his own account; silence must be proven, spam counts as present |
| Edit, delete or roll back a gatekeeper service's saved log | The log is sealed; every restart waits out the expiry window |
| Cite a real disaster for a partner elsewhere | The disaster check sees the transaction it's used for |
| Bury a real alarm in thousands of small ones | Alarms are sorted, serious first |
| Hide a proposal under old spam so payouts stall | Proposals are found newest-first back to their creation date |
| Swap the XRPL library on the CDN | Every page pins the library with an integrity hash |
| Trust line that doesn't report NoRipple; spelling an asset two ways to dodge its monthly cap | Unreported counts as rippling; one spelling per asset |
| Bleed the treasury through many slightly-bad trades | Trades must be within 1% of the oracle, and at most 50% of an asset can be traded away in 30 days |
| Buy-round insiders claim a luckier target ledger, or publish the commitment after the target closed | The target ledger is sealed into the commitment, which must be on the ledger well before the target |
| One member hands in a bad share to block a buy round | Every group of shares is tried; the bad one is named |
| Missing oracle price or a garbage buy total | Refused instead of turning into "any price" |
| An organization writes "confirmed by an outsider" into its own proof | Proof-gated payouts, like the escrow, require the facilitator's own confirmation check |
| A board member, custodian or the gatekeeper is put on the recipient list and paid | Payouts can't go to anyone who controls the treasury |
| The installed xrpl library could silently update | The version is pinned and locked |
| Ask the gatekeeper to sign for a different account it also guards | Each service signs only for its own treasury |
| Move someone else's donor card (and vote) to the attacker's wallet | A replacement wallet must hold a KYC credential naming that same donor |
| Two of four price feeds collude to drag the median | Enough feeds must agree within 2% of the median, or no price is used |
| Set a plain multisig list's quorum to 1 | Plain lists must need a majority of at least 2 |
| Remove two honest board members (or all custodians) in one change | At most one board seat and one custodian seat can change per signer change, added or removed |
| An organization rigs an escrow (its own staff as checkers, refund tomorrow, too little money, needs every checker) | `checkEscrowTerms` lets the partner check before delivering |
| Gift-split shares over 100% or negative; a Testnet address in the official list; votes for options not on the ballot; garbage ladder totals | All refused |
| A look-alike "RLUSD" valued at $1; forged proofs in the proof list; a missing average turning the protected value into NaN | Stablecoins count only by exact issuer; only self-minted proofs are listed; unknown values are refused |
| Starve the treasury: lock nearly everything away for two years so no disaster can be paid | One slice locks at most 20% of holdings for at most 400 days, and at most 25% can be newly locked in 30 days |
| Full-width digits in an ID number give the same person a second donor ID | ID numbers are normalized before hashing |
| Donate, get on the voter list, then take a refund and still vote | The tally re-checks the voting minimum at count time |
| A pickup stamped at time zero counts as no pickup | Pallet checks test for a missing time, not a falsy one |
| An escrow lists the same checker twice, writes the threshold as text, or holds a different asset than the agreed price | The terms check and lockForDelivery refuse all three |
| Two signing requests at the same instant both pass the monthly limit | Each gatekeeper service handles one request at a time |
| Add or remove an approved recipient without any alarm | Recipient changes raise a high alarm at once |
| The organization hands checkers release shares that don't open the escrow | Checkers run sharesOpenCondition (every group) before the partner delivers |
| Hidden text-direction or line-break characters in a memo or domain spoof the summary | Text is shown made-safe, with hidden characters marked |
| A look-alike of a partner's address (same first and last characters) | Alarms and the summary call it out |
| No price feed configured: the trade check found JavaScript's built-in valueOf instead | Only a price function actually supplied counts |
| Bybit-style blind signing: the screen shows one transaction, the wallet signs another | reviewAndSign builds the summary and a fingerprint from the exact bytes it signs, confirmed on a second device |
| A vote written as "no" (any truthy value) counted as yes | Only an explicit yes counts |
| A 1-of-3 or 3-of-3 gatekeeper | The gatekeeper must need at least 2 services and work with one down |
| One party behind several seats (new member funded by a current signer, or by the same private wallet) | Refused; shared exchange wallets are exempt |
| Recipient and pallet codes made with Math.random (predictable) | Secure randomness everywhere; a test fails if Math.random reappears |
| Whoever ran the gatekeeper's setup saw all three key shares | `DkgParticipant`: each service makes its own secret; proofs block rogue keys; a cheating share or a split view aborts setup |
| A deployment's limits config left blank, mistyped or loosened (Ronin 2024) | Config can only tighten limits; anything else is refused |
| "Accept your donor card" is really a priced sell offer or a look-alike NFT | `checkCardOffer`: free, from the official issuer, its own NFT, addressed to you, the right category |
| Tiny gifts round the 7% operations cut up | Cuts round down, so rounding only ever favours the program share |
| Card gifts made just before the vote snapshot, charged back after the payout (Beanstalk) | Card money counts for voting only after 120 days; ledger gifts count at once |
| The transaction is edited while a service is checking it | Each service works on its own private copy from the moment the request arrives |
| A pallet delivered to the wrong place (Ethiopia 2023 diversion) or under a swapped label | Destination is part of what the supplier signs; any other drop-off is flagged |
| Guessing the recipient's 6-digit code; reusing, sharing or replaying it | `recipient-codes.js`: 5 tries then locked, one use, one delivery, 72-hour expiry, repeated lockouts flagged, keyed proof tag |
| A driver's phone clock set ahead to fake a long trip | The server's own clock is used; a phone clock off by over 5 minutes is flagged |
| Ledger Watch evaded by peel chains, dust floods, currency-swapping loops or a shell posing as an exchange | Payments that create their payee are tracked, dust doesn't use the reading budget and cut-off history is reported, currency-swap loops count, only exchanges you tag are exempt |
| Every price feed agrees on a wrong (clamped) price, or a price read once is reused after the market moved | `liveValuer`: prices re-read after 2 minutes and cross-checked against the ledger's own market (5% gap, never over 10%); no market, no value |
| Donors sell their vote: buyer controls their wallets or pays them on the ledger | `flagVoteSelling`: shared control keys, shared signers, and common payers (or payers with a common funder) around the vote are flagged for review |
| A hijacked website names its own "root" account | The root must be pinned in the app, and is checked on the ledger: multisig, master key off, at least 90 days old; mixed-alphabet domains are refused |
| The same delivery photo re-saved, brightened, lightly edited or mirrored for a second delivery | Proofs carry a 64-bit visual fingerprint; checkDelivery refuses one within 6 bits of another delivery's (mirror included) or a photo proof without one |
| Someone grinds the random buy trigger or audit pick by committing many times or skipping unlucky rounds | Commitments must come from the pinned publisher, one open round at a time, and every earlier round revealed |
| A worthless MPT or a look-alike "ETH" counted as the real asset | MPTs match only by issuance id; prices apply only to the configured issuer; the alarm sees MPT balance changes made by others |
| Setup leaves a time bomb (payment channel with another key, check, escrow to someone else, standing offer, NFT sell offer, ticket) | The lockdown check reads every open ledger object; any of these stops everything except its own cleanup. Run it before funding |
| A gatekeeper service left in test mode believes forged board votes | Test mode must be named explicitly and can't be combined with a ledger connection |
| Fake recipients: one phone for many families, impossible confirmation speed, one person at many sites, sudden volume jumps | recipient-codes `flags`: each pattern flagged for review; every code records a hashed contact and site |
| A receipt for more than was given, two receipts for one gift, receipts for stolen-card test charges | `mintReceipt` reads the gift from the ledger (or needs a settled card charge), $5 minimum, one receipt per gift |
| Checker approvals for one escrow also open another escrow locked with the same secret | Checkers confirm the secret guards only this escrow (open, past and finished) before publishing a share |
| One delivery paid by two funders or two escrows; one gift counted for two donors | The partner's history is checked for any earlier payment for the proof; a second open or released escrow for the delivery is refused; every gift carries its own reference, counted once |
| A device, site, vote choice, region or token called `constructor` or `__proto__` crashes or corrupts a check (prototype pollution) | Every lookup table keyed by outside text has no built-in names; the gate refuses such transaction fields; Ledger Watch can't be blinded by a token's name |
| A flood of cards, confirmations or padded payments makes a fraud check take minutes, so it never flags anything | Every check runs in one pass over sorted data; each has a time budget test on a huge input |
| A domain written entirely in Cyrillic or full-width letters that looks Latin, so nothing is "mixed" | Any character outside plain ASCII letters, digits, hyphens and dots is refused as a possible look-alike |
| An app that never built the real root in, so a hijacked site can name its own old, multisig root | Fail closed: without a root built into the app (pinnedRoots), no address is accepted |
| A "board" root that one key still controls: a regular key left on the account, or one signer whose weight alone meets the quorum | The root is refused if it has a regular key, or if fewer than the required number of people can sign anything |
| A pickup or drop-off with no site (or only spaces), so a 'delivery' back at the depot can't be caught | Both scans need a real site |
| Invisible characters (zero-width spaces, direction marks, soft hyphens) make the same site or the same printed code look different to the check | They're removed before anything is compared, so two codes that print the same can't both be registered |
| Any scan that isn't a pickup (an 'inspect' scan) counted as the drop-off | Only pickup and drop-off scans count; anything else is flagged |
| A seal already cut at pickup | The pallet is tracked but held for a person to look at |
| One site written several ways ('Eastside Pantry', 'eastside  pantry', with invisible characters) so no spelling spikes; one contact written in upper and lower case | Sites and contacts are compared in one form: invisible characters removed, case and extra spaces ignored |
| A brand-new site claims hundreds of handovers a day, with no 'usual day' to compare | A site with under 3 days of history is held to a fixed cap |
| A fresh device id for every confirmation, so no device looks too fast | The hourly rate is also checked per site, whatever devices it uses |
| Codes issued with a blank site or contact | Refused |
| One gift counted twice: its reference written with an invisible character, with '0x' in front, or with spaces | References are compared in one form; a ledger gift's reference must be its 64-character transaction hash; card charge ids keep their case |
| A refund hidden behind a lump total imported when the card was made | Refunds and chargebacks are tracked on their own and always come off |
| Voting power bought during the vote (a gift made after the snapshot) | The count needs the snapshot time and only counts gifts made by then |
| A count run with its clock set ahead, so recent card gifts look cleared | The count's clock can't be in the future |
| A vague network error after the Batch applied ('Temporarily unavailable') was read as 'never applied', so the split was sent again as plain payments | Only an exact tem/tef result code or notSupported allows the fallback; anything vague stops with an error |
| A partly applied Batch (some inner payments landed) triggered the fallback, paying the landed ones twice | The fallback runs only if no inner payment applied; a partly applied Batch stops and asks for a person |
| The treasury lockdown check read almost any error from the delegation lookup (anything mentioning 'type') as 'this network has no delegations', so a payment delegation could hide | Only the server's exact 'unknown type' answer counts; any other error stops the check. Delegations are also looked for among the treasury's own objects |
| The donor-card mint retried after any error, including a timeout after the first card had landed, making two cards | It retries only when the ledger definitely refused the first mint (a tem code) |
| A proof past the first page of an account's NFTs, or one burned or given away, was invisible to a reused-photo check | Every page is read; readProofHistory lists every proof ever minted, including burned and transferred ones |
| An organization typed 'recipient_code' into a proof's confirmations with no recipient involved, or listed one confirmation three times | A confirmation only counts when the caller's own check verifies it, and each kind counts once |
| A photo given as broken hex was quietly hashed as something else | Refused |
| A conversion's price cap set far above the market (or with no quote at all), so someone trading just ahead of the donor could take the difference | The cap must sit within a small margin of a live quote (costFor), unless the caller explicitly accepts any price |
| One hacked or malicious server lies about the ledger (a fake official address, a failed payment reported as a success, a hidden delegation) | New ledger-quorum.js: reads go to two or more independent servers pinned to the same validated ledger and must agree; a submitted transaction's result is confirmed on every server |
| A proof or escrow read from the not-yet-final 'current' ledger, where it could still fail | Those reads now ask for the validated ledger |
| A recipient's phone kept as given, or as a plain hash that can be reversed by trying every number | The store only ever keeps a tag keyed with its secret (HMAC); contactTag() finds a flagged contact |
| Saving the store as JSON also saved the secret that protects it | The secret is hidden from JSON.stringify and passed back with createStore({ secret }) |
| A weak, patterned store secret or donor-ID salt ('aaaa…') | Refused: secrets must be long and varied |
| A stranger sends money to an honest wallet so Ledger Watch's quick-exit, new-wallet or Benford checks fire | Incoming money only counts when it comes from checked wallets, is large enough to have funded what left, or arrives as repeated near-identical payments; outside one-offs are shown as notes; Benford looks only at outgoing amounts |
| A server returns web code or a javascript: link as a transaction hash, and the report shows it | Only a real 64-character hash becomes a link; anything else is shown as escaped text, and quotes and backticks are escaped too |
| A gatekeeper service that goes silent hangs the whole release | Every call to a service has a time limit; the next group of services is tried |
| When services fail, the error named only the last failure | Each failure is recorded against the service that caused it, both when the release fails and (via onServiceProblem) when it succeeds anyway |
| Approvals cast at the last second and executed in the same breath | Once the deciding vote is in, the approved proposal must stay public for a while (a third of its wait, up to 24 h) before it can run |
| Votes cast before the proposal was posted publicly | They don't count |
| Hundreds of tiny payments sent to a board member push their votes off the first page read | Every page is read (fail closed if a history is too long) |
| A server fills in a huge fee and it's paid | Every block refuses a fee above 0.5 XRP (MAX_FEE_DROPS) |
| A dropped connection after sending looks like a failure, so the app retries and pays twice | The error is marked unknownOutcome and carries the transaction hash to look up before retrying |
| A hijacked dependency release, an install script, a tampered lockfile or a risky CI workflow slips into the repository unnoticed | A setup check runs with every test in every repository: exact versions, integrity hashes from the npm registry only, no install scripts, read-only CI without secrets or third-party actions |
| The lockdown check silently ignored ledger object types it didn't know (a Vault, a Loan, anything a future amendment adds) | Only a short list of harmless types passes; any other object is flagged until someone checks what it can do |
| An NFT buy offer from the treasury (anyone holding that NFT can take the money behind it) wasn't flagged | Flagged |
| Pass one server off as two (the same connection twice, or two connections to one address) so a lone liar "agrees with itself" | `quorumClient()` refuses repeated servers and repeated addresses |
| Honest servers on different software versions treated as disagreeing, so people switch the guard off | Questions about a server itself (`server_info`, `fee`) are no longer compared field by field: every server must answer and be on the same network |
| Get one delivery paid twice by having two payments checked before either one lands, or settle a payment that was never checked (or was swapped after the check) | `settlePayout()` now runs the full check itself at the moment of payment, claims the proof in one atomic step first, and sends exactly the payment it checked |
| Have a treasury release reported as done when the server only accepted it (it then fails or expires), or reported as refused when it was only queued (it then goes through, and gets paid again) | `submitGated()` and `multisignAndSubmit()` wait for the validated ledger's answer; only a refusal that can never turn into success is reported straight away |
| Pass off an answer that isn't from a validated ledger as final | Every submit helper refuses it as an unknown outcome and gives the hash to look up; a gift-split batch in that state is never marked safe to re-send |
| Get a payment sent twice when it landed in its last allowed ledger and the library reported it as expired, or when an error was merely worded like a refusal | Before saying what happened, every submit asks the validated ledger about the exact transaction: found there, that result is the answer; not found and past its last ledger, it can never apply; anything else is an unknown outcome with the hash to look up |
| Fill an account's history with a stranger's escrows or credentials so a check that reads the whole history gives up (or, worse, reads what it got as everything) | When the history is too long, the account's own transactions are read a second way: back from the account's live AccountTxnID, one transaction at a time, each one's hash recomputed and its sequence one below the last, down to the transaction that started the chain. Strangers can't add to that chain. If it can't be walked all the way, the check fails closed |
| Crash a program by giving the board layout audit a huge, endless or broken count (a typo, a bad config file) | The audit takes only whole counts from 0 to 32 (32 signers in all, the ledger's own limit), whole weights and a quorum of at least 1; anything else is refused with an ordinary error |
| With two servers in agreement required, be the first server and end an account's history or its list of escrows after the first page, hiding the rest | `quorumClient()` pages every server to the end on its own and compares the complete lists; the caller gets the whole list in one answer |
| Name an old ledger as your latest so every read is pinned to the past, or answer for a different transaction than the one that was sent | Each server's latest validated ledger must be within 2 minutes of this computer's clock and within 10 ledgers of the others; a sent transaction is identified by the hash of the signed bytes, worked out locally, and every server must show that exact transaction, in the same ledger, from the same account |
| Hand the gate votes with no time on them, so the stay-public period and the cast-before-public rule are skipped | A vote without its ledger time doesn't count (`gateCheck`) |
| Vote yes then no inside one ledger and have the yes counted | Votes carry their sequence number; a tie that can't be ordered is not a yes |
| Get the gate to sign an unlimited trust line to a look-alike token | Trust lines only to tokens on the treasury's approved list (`allowedTrustLines`) |
| Sign a payout for far more than its proof is worth | A payout needs a stated limit, in a stated asset (`payoutLimit`) |
| Pass a proof with no photo, a value of 1e999, or a self-reported mark written as text | Photo required unless the checker opts out; values and marks are checked for what they are |
| Give the co-signer a gift that isn't a number, or a negative one | Amounts are plain positive numbers or the co-signer refuses |
| Fool board members with the plain-words summary (hidden tag, whose token, partial payment, who joins the signer list, a dangerous setting called "account settings") | The summary names all of these, and marks dangerous changes |

Operating notes from these rounds: board members' and the treasury's accounts should also use Deposit Authorization, so spam can't slow the services down; a ladder slice unlocks into the treasury only when the treasury (through the gate) or a preauthorized account finishes it.

Known limits that code can't fix: a donor who hands a buyer their whole secret key leaves no trace on the ledger; wallets funded through big exchanges can't be linked on the ledger (that needs identity checks off the ledger), and people who all collude, above every threshold, can still fake things; a tampered app, a spoofed GPS or a pressured recipient needs device checks and policy, not ledger code. The aim is to make that expensive, slow and visible.
