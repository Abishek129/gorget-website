# Gorget: the plan in plain words

**Goal:** a firewall that decides in **under 200 ms**, *before* money moves, whether a payment is safe. It protects:
1. **Safe{Wallet} treasuries** (multisig wallets owned by a team), and
2. **AI agents** that pay for services on their own via **x402**.

Everything runs on **Base Sepolia**, the free test network. **No real money is used anywhere.** The detailed technical spec is `GORGET_PROJECT_SPEC.md` (section 16 has the latest decisions). Every action is logged in `STEPS.md` before it happens.

---

## Two protection paths

### Path 1: Treasury (Safe + Guard)
The team's money sits in a **Safe** that needs 2 of 3 owners to sign. We add a **Guard**, a small contract that makes the Safe refuse any transaction Gorget hasn't approved, even if all owners signed it.

```
Owners sign → Gorget simulates it on a copy of the chain → rules pass?
   yes → Gorget writes "approved" to the Guard → the Safe executes
   no  → no approval → the Safe refuses (even with valid signatures)
```
This stops "fooled signers": the Bybit hack, where signers saw a normal transfer but actually signed a takeover.

### Path 2: AI agent (x402 + co-signed wallet)
x402 payments **don't go through a Safe**, so the Guard can't see them. Instead, the agent pays from its own small **agent wallet** that needs **two signatures: the agent's and Gorget's**.

```
Service says "pay $1" (HTTP 402) → agent signs the payment → asks Gorget
Gorget checks: right merchant? right price? under limits? → co-signs or refuses
Agent sends both signatures → the service collects the USDC
```
A tricked agent can sign whatever it wants, but without Gorget's signature the payment is impossible.

The agent wallet is topped up **from the Safe**, so those top-ups are protected by path 1.

---

## The phases

| # | Phase | What you'll have at the end | Time |
| --- | --- | --- | --- |
| 0 | **Setup** | Tools ready; a private copy of Base Sepolia running on your PC; proof the real Safe contracts are there | ~1.5 h |
| 1 | **Safe** | A 2-of-3 test treasury with 1,000,000 fake USDC. 2 signatures work, 1 doesn't | ~2 h |
| 2 | **Guard** | The lock contract, with tests proving it blocks unapproved transactions and that the emergency exit works | ~3.5 h |
| 3 | **Attach** | The lock on the Safe: a valid-but-unapproved payment fails, an approved one succeeds | ~2 h |
| 4 | **Treasury brain** | The Gorget backend: simulate → rules → approve. Every treasury attack (including the Bybit replay) is blocked. ✅ Done 28 Nov 2026 (TypeScript reference version) | ~6 h |
| 4R | **Rust backend** (decided 28 Nov 2026) | The backend rewritten in Rust with the EVM running *inside* Gorget (revm): no round trips to a separate chain program. It must pass the same acceptance tests as the TypeScript version, then replaces it. ✅ Done 28 Nov 2026: Rust is now the default; TypeScript is kept as a reference for comparison tests | ~18–28 h |
| 5 | **Agent wallet** | The 2-signature agent wallet, tested with real test USDC: agent alone can't pay, both together can. ✅ Done 29 Nov 2026 | ~3 h |
| 6 | **Agent brain + x402** | Gorget's co-signing service, plus a local paid web service to test against. Every agent attack (fake merchant, overcharge, burst of payments, sneaky permit) is refused. ✅ Done 29 Nov 2026, with the official x402 v2 packages | ~6 h |
| 7 | **Go public** | Everything deployed to the public Base Sepolia testnet (free faucet ETH and USDC). ✅ Done 29 Nov 2026: control, Bybit replay, agent payment and hacked agent all behave correctly on the public network (explorer links in STEPS.md). Note: decisions take about 6.5 s there, to be improved in Phase 9 | ~3 h |
| 8 | **Website** | A demo page: pick a scenario, press Run, see ALLOW/BLOCK, the reasons, the real speed and an explorer link | ~6 h |
| 9 | **Speed + demo** | Measured speed for both paths, a 2-minute video, a README | ~2 h |

**Total:** about 35 hours of work, plus ~18–28 h for the Rust backend (4R). Phase 6's co-signer will be written directly in Rust. The founder's answers are needed **before Phase 7** (what the website is for, how limits behave on the shared demo Safe, deadline).

---

## Rules Gorget checks

**Treasury (R0–R11), short version:**
- Only normal payments, with no hidden "refund" tricks.
- The simulation must succeed.
- No takeover tricks (delegatecall only to the approved batch tool).
- No change to owners, signature count, guard, modules or slot 0.
- Money only goes to approved recipients, and no token "permissions" go to strangers.
- Per-payment, per-day and per-hour limits.
- Hands off the Guard.

**Agent (AR1–AR10), short version:**
- Only plain USDC payments get co-signed, never other kinds of signatures.
- The merchant must be approved.
- The price must match what the service really charges. Gorget checks this itself.
- The payment must expire within 5 minutes and be fresh (never used before).
- Daily and hourly limits, counting payments that are signed but not collected yet.
- The wallet must have enough balance, and a test run must succeed.

**Fail closed:** if Gorget is unsure, slow, broken or offline, the answer is **block**.

---

## Honest limits (we'll say these in the demo)
- Gorget's rules run on its server. On-chain, the Guard and the agent wallet only enforce "Gorget said yes".
- For agents, the only hard on-chain limit is the **wallet balance**, so it's kept small.
- There's a short gap between checking and executing, which approvals limit by expiring in 5 minutes.
- Safe modules bypass the Guard in Safe v1.4.1, so Gorget blocks adding modules.
