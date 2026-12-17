# SAYOD 111 Contract Guard

Contract Guard compares synthetic webhook deliveries with the access decisions recorded by your subscription handler. It detects a second grant after a retry, premature revocation when a customer turns off renewal, and other mismatches that a final balance check can miss.

Version 1.0.0 runs offline using Node.js 20 or later, or as a browser ES module. It requires no account, dependencies, environment variables or network. It runs no payment or fulfillment operations. No provider certification, hosted evidence retention, paid support or live integration is included.

Open **contract-guard.html** directly for the offline editor and evidence export. Start with the duplicate grant example, change the second observed grant count from 2 to 1 and run it again. The same synthetic input works in the CLI.

## First check

Run these commands in the extracted directory. They use built-in examples and do not contact a service.

```sh
node cli.mjs --example 1 | node cli.mjs --ci -
node cli.mjs --example 2 | node cli.mjs --ci -
```

The first command passes. The customer cancelled renewal but still has access to the paid period. The second command deliberately exits with code 1. The handler granted twice, even though both notifications refer to one payment. Look for `SEMANTIC_REPLAY` and `OBSERVED_GRANTS_MISMATCH` at event 2. The final expectation still passes, which is why checking the trace matters.

Use `node cli.mjs --example 3` for a reversal received before its payment and `node cli.mjs --example 4` for an uncertain renewal. These are exploratory examples. They intentionally omit some assertions required by strict CI.

## Use in a release pipeline

Run your own handler in a test build with external effects disabled. Give it the same synthetic deliveries in arrival order and record its state after each delivery. Capture only the three fields shown below. Supply the expected end state independently from your release requirements. Run the same fixture on two versions by replacing only the observed snapshots with those from each build.

```json
{
  "version": 1,
  "asOf": 31,
  "price": 2500,
  "currency": "GBP",
  "events": [
    { "id": 1, "payment": 1, "type": "captured", "at": 1, "until": 31, "amount": 2500, "currency": "GBP" },
    { "id": 2, "payment": 1, "type": "cancel_pending", "at": 10 }
  ],
  "observed": [
    { "access": "ACTIVE", "grants": 1, "renewal": "UNSPECIFIED" },
    { "access": "ACTIVE", "grants": 1, "renewal": "OFF" }
  ],
  "expected": { "access": "EXPIRED", "grants": 1, "renewal": "OFF" }
}
```

Save the JSON as `fixture.json`. The following writes redacted evidence to standard output. Preserve the command exit status in CI. Compare each release's `checks`, `findings` and `trace`, keyed by the version of your fixture and build.

```sh
node cli.mjs --ci fixture.json > evidence.json
```

| Exit | Status | Interpretation |
|---|---|---|
| 0 | PASS | The supplied trace agrees with this policy and all supplied assertions. Check which assertions were present. |
| 1 | FAIL | An assertion or contract failed. Strict CI also fails if observations or the final expectation are absent. |
| 1 | HOLD | A missing, conflicting or uncertain transaction needs reconciliation. Block release pending review. |
| 2 | INVALID | Input is malformed, unsupported, too large or unreadable. Invalid command usage prints help to standard error. |

Failure takes precedence over a hold. The trace describes the reference policy. It never repeats observed input values verbatim to explain a mismatch. A pass cannot establish that a fixture came from a real implementation. The tool does not execute customer code, verify evidence provenance, verify a provider signature or determine whether money changed hands.

## JavaScript SDK

```js
import { analyze, examples, parseFixture } from './guard.mjs'

const raw = JSON.stringify(examples[0].input)
const result = analyze(raw, { ci: true })
console.log(result.status, result.checks.observed, result.checks.expected)

// Use the strict parser for reusable, validated fixture objects.
const prepared = parseFixture(raw)
console.log(analyze(prepared).trace)
```

Use raw JSON text for external input so duplicate keys, rounded numbers and size limits are checked. The object overload is for trusted, plain in-process JavaScript data only. Do not pass accessor objects, proxies, parsed production payloads or dynamic code. The parser throws a TypeError with a fixed code. The analyzer returns an INVALID report for malformed JSON. The browser module uses only standard JavaScript and TextEncoder.

## Input and policy

Use one synthetic account, product, currency, subscription and price per fixture. Never include real webhook identifiers, raw provider events, contact details, credentials, URLs or payment card data. Generate numeric aliases independently for each fixture. Keep one unit of time throughout. Input is UTF-8 JSON, up to 65,536 bytes and 1–128 events. Additional fields and repeated JSON keys are rejected. Numbers use nonnegative decimal integer notation up to 9,007,199,254,740,991. No decimals, signs or exponents.

| Field | Contract |
|---|---|
| version | Integer 1 |
| price, currency | Positive minor-unit amount and three uppercase letters. Validate currency codes and any tax or discount adjustments upstream. |
| asOf | Evaluation tick at least as late as every event's occurrence tick. No wall clock is used. |
| events | Deliveries in arrival order. Every entry has positive integer event alias `id`, positive transaction alias `payment`, occurrence tick `at`, and `type`. |
| observed | One handler snapshot per delivery, including retries. Required for strict CI. |
| expected | Reference policy assertion at `asOf`. Required for strict CI. |

| Event type | Additional fields | Policy |
|---|---|---|
| captured | amount, currency, until | Exact price. Opens the half-open period from `at` up to but excluding `until`. A renewal is a new payment with a non-overlapping period. |
| cancel_pending | None | References the current paid period and disables renewal through that period. Access expires at its end. A later paid period after cancellation requires review. |
| refunded | amount, currency | Full refund reverses the affected paid period. Partial refunds require review. A late reversal of an older payment cannot take away a newer paid period. |
| disputed | None | Requires reconciliation, including when it arrives before the capture. No automatic restoration. |
| failed | None | Never creates access. A failure for a different payment does not cancel a paid period. Conflicting outcomes for the same payment require review. |
| unknown | None | Requires independent reconciliation. Replaying the fixture does not resolve uncertainty. |

The occurrence tick is the original effective tick, shared across retries. A reused event alias with different content fails. Identical semantic events with a different alias are counted as duplicates. Conflicting facts about the same type and payment fail. The handler clock after each delivery is the greatest occurrence tick seen so far. A late event cannot roll that clock backward. A late capture for an already elapsed period does not issue a grant. An early refund or cancellation holds processing until its payment can be correlated. A grant skipped during an unrelated hold is never silently backfilled.

Every snapshot has three fields. `access` is ACTIVE, NONE, EXPIRED, REVOKED or HOLD. `grants` is the cumulative count of positive grants in this run, even if later reversed. `renewal` is OFF for a current or most recent cancelled period, otherwise UNSPECIFIED. UNSPECIFIED does not predict a future charge. The final access assertion runs after advancing to `asOf`; no additional simulated webhook is needed. The evidence contains one-based delivery positions. Event 0 denotes a document-level check. Counts and categorical states may still reveal operational patterns. Keep evidence private under your retention policy.

This policy excludes trials, prorations, overlapping subscriptions, reactivation, prepayment for a future period, multiple partial refunds and disputed-payment resolution. Use a separate model for those cases. Signature, identity, provider and settlement checks always remain NOT_CHECKED. For incident response, preserve and reconcile uncertain effects directly using the original authorized system. Do not trigger a payment, resend or customer access change based on this result.

## Verify the local bundle

```sh
node --test test.mjs
```

The tests run synthetic traces through the SDK and CLI. They require no network and create no paid transactions. This developer edition is distributed directly. See LICENSE for internal use. No registry token, paid plan or external account is needed for the checks.

## Request a team workflow

If a release repeatedly needs regression comparisons, [request a workflow](https://github.com/sayod111/contract-guard/issues/new/choose) with the synthetic scenario, check frequency and acceptance condition. This is a public, nonbinding product request. Never include customer information, raw requests, account details, credentials or incident logs. There is no checkout, paid support or automatic subscription.

## GitHub integration

[Try the browser edition](https://sayod111-contract-guard.netlify.app/) without an install. The v1.0.0 ZIP contains the CLI, SDK and HTML. The GitHub Action is an additional integration on the main branch. Pin the reviewed integration commit from its release notes, not v1.0.0, when using it in your own workflow.

After checking out a trusted, stationary workspace, add a step to an existing Linux job with Bash and Node 20+. Replace FULL_REVIEWED_ACTION_SHA with the full integration commit before use. Only use runners and minutes your organization permits.

```yaml
- name: Verify subscription access decisions
  uses: sayod111/contract-guard@FULL_REVIEWED_ACTION_SHA
  with:
    fixture: fixtures/subscription.json
```

Use the example fixture above. The input must be a regular unlinked JSON file inside the workspace, with simple relative path components starting with a letter, digit or underscore. No paths through symlinks. The action checks in strict mode. It reports a verdict and up to 12 finding codes in the job summary and blocks on every non-PASS result. No write permission or product account required. For a real regression check, supply observed decisions from your own isolated test handler. Never use this tool to grant or deny real access.

Public workflow requests can be automatically grouped by the selections in the form. Only the current open issue is authoritative. This creates no order, subscription or sales response. Do not share private details.
