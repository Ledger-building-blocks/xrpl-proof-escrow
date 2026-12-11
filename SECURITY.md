# Security policy

## Reporting a problem

If you find a way around any check in this project, **please report it privately first**, so it can be fixed before it's public:

- On GitHub, open the **Security** tab of this repository and choose **Report a vulnerability**. Only the maintainers can see the report.

Please include what you tried, what you expected and what happened. A test file that shows the problem is the most helpful thing you can send.

## What happens next

1. We confirm we can reproduce it.
2. We fix it and add a test that proves the fix, so it can't come back unnoticed.
3. Only after the fix is published do we describe the problem in `CHANGELOG.md`, with credit to you if you'd like it.

We never publish a problem before it's fixed.

## Scope

Everything in this repository. Problems in the XRP Ledger itself or in the `xrpl` library should be reported to those projects (the XRPL Foundation and Ripple run their own bug bounty programs).

## Status

These tools are tested hard (see `CHANGELOG.md`) but haven't had an outside security audit yet. Try them on Testnet before you trust them with real money.
