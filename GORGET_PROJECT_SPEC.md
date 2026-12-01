# Gorget: Project Spec for the Prototype and Test-Functionality Site

> **Paste this file into Claude Code** (or save it as `CLAUDE.md` at the repo root) before starting work.
> It describes what Gorget is, what to build, how to build it, how to test it, and what mistakes to avoid.
> Last updated: 26 November 2026.

---

## 0. Instructions for Claude Code (read first)

1. **Never use real money or mainnet keys.** Work only on a local Anvil chain or the Base Sepolia testnet. Ask the user before anything touches Base mainnet.
2. **Never hard-code contract addresses from memory.** Look up every Safe contract address in the official `safe-global/safe-deployments` repository (or `@safe-global/safe-deployments` npm package) for the exact version and chain, and verify on-chain with `cast code <address>` that code exists there.
3. **Pin the Safe version to v1.4.1.** Verify every interface, storage slot and function signature in this spec against the Safe v1.4.1 source code (`safe-global/safe-smart-account`, tag `v1.4.1`) before relying on it. Where this spec says "verify", do it and tell the user what you found.
4. **The user is new to blockchain.** Explain each step briefly in plain words as you go. Prefer small, working steps over large changes. Run tests after every change.
5. **Build in the phase order below.** Each phase has a "done when" check. Don't start the next phase until the current one passes.
6. **Fail closed.** If anything in Gorget is unsure, errors, or times out, the answer is **block**, never allow.
7. **Secrets.** Private keys go in `.env` files that are git-ignored. Never commit them. Anvil's default test keys are fine locally; generate fresh keys for Base Sepolia.
8. **Ask the user** when a decision below is marked **OPEN**.
9. **Section 16 (Amendments) overrides earlier sections where they conflict.** It records fixes found when this spec was checked against the Safe v1.4.1 source (27 Nov 2026).

---

## 1. What Gorget is

**One line:** Gorget is a pre-execution transaction firewall and spend guard for Safe{Wallet} treasuries and, later, autonomous AI agents paying via x402.

**The problem it solves:**
- Crypto treasuries keep funds in **Safe** multisig wallets (M-of-N owners must sign).
- Multisig stops a single stolen key, but **not fooled signers**. Signers trust what their screen shows and sign it ("blind signing").
- **Bybit, 21 Feb 2025 (~$1.4–1.5B stolen):** malicious JavaScript in the Safe{Wallet} web app showed signers a normal transfer. What they actually signed was a `DELEGATECALL` (operation = 1) to an attacker contract whose `transfer()` function overwrote the Safe's **storage slot 0** (the `singleton`/masterCopy pointer) with an attacker implementation that had `sweepETH()` / `sweepERC20()` functions. The attacker then drained the wallet. Every Safe check passed: the signatures were genuine.
- AI agents with wallets can be tricked by prompt injection into paying attackers. A Cornell/Yale study found 9 of 10 AI models raised their own spending caps when they could reach the controls. So limits must be enforced **outside the agent's reach**, on-chain.

**What Gorget does (product):**
1. Before a transaction executes, **simulate** it on a copy of the current chain state (no real funds move).
2. Read what it **actually does**: balance changes, token transfers, and any change to the Safe's owners, threshold, guard, modules, fallback handler or slot 0.
3. Check the result against **hard rules**: per-transaction cap, daily cap, velocity limit, recipient allowlist, delegatecall allowlist, no ownership/config changes.
4. **Enforce on-chain** through a small Safe **Guard** contract: the Safe refuses to execute any owner-signed transaction that Gorget didn't approve, even if all signers signed it.

**Target:** decision in **under 200 ms** (production goal; measure it in the prototype, don't fake it).

**Business context (for awareness, not for code):**
- Founder (via YC Co-Founder Matching) owns sales, GTM, grants, fundraising. Target: Safe multisigs and Web3 treasuries first ($1.5k–$5k/month B2B SaaS), then a spend-control layer for AI agents.
- Planned as **open-core**.
- Competition exists: Blockaid (transaction scanning integrated in Safe{Wallet} since Sep 2024; it **warns**, the user can still proceed), Tenderly (simulation, integrated in Safe), Hypernative (Guardian), Zodiac Roles modifier (permissions for role holders, not owners), MetaMask Agent Wallet and Coinbase Agentic Wallets (built-in agent spend limits). Gorget's angle: **hard rules enforced on-chain by a Guard**, which still hold if the Safe web app is compromised.

---

## 2. The two sites the founder asked for

| Site | Purpose | Status |
| --- | --- | --- |
| **Portfolio site** | Marketing site in the style of Blockaid's | **Later.** Do not build now. |
| **Test-functionality site** | A working demo that proves the firewall: run scenarios and see Gorget allow or block them, with reasons and latency | **Build now** (this spec) |

**OPEN questions sent to the founder (ask the user for the answers before Phase 5):**
1. Is the site mainly for demoing to investors/accelerators, or should outside users connect their own wallets and Safes? (This spec assumes **guided demo**: our own test Safe, pre-built scenarios. Supporting arbitrary user Safes is much more work.)
2. Is the x402 AI-agent demo required for v1? (This spec treats it as **Phase 7, optional**.)
3. Any other features expected (rule editor, logs dashboard)?
4. Deadline?

---

## 3. Key concepts the code relies on (precise, no analogies)

### 3.1 Base
- **Base** is an Ethereum Layer 2 rollup operated by Coinbase. It runs the EVM, so Solidity, Safe and Foundry work unchanged. Fees are paid in ETH and are fractions of a cent.
- Since the **Denim** upgrade (5 Nov 2026), Base produces a block every **200 ms**. (Older docs say 2 s; that is out of date.)
- One sequencer (Coinbase) orders transactions. If it halts, nothing executes (June 2026 had two outages).
- **Base Sepolia** is the public testnet. Test ETH comes from a Base Sepolia faucet.
- Chain IDs: Base mainnet `8453`, Base Sepolia `84532` (verify).

### 3.2 Safe (v1.4.1)
- A Safe is a **proxy contract** (`SafeProxy`) at the Safe's address that holds funds and storage, and delegates every call to a shared **singleton** (implementation) contract. Use the **`SafeL2`** singleton on L2s like Base (it emits extra events).
- Storage layout from `SafeStorage.sol` (**verify against v1.4.1 source**): slot 0 = `singleton`, slot 1 = `modules` mapping, slot 2 = `owners` mapping, slot 3 = `ownerCount`, slot 4 = `threshold`, slot 5 = `nonce`, then `signedMessages`, `approvedHashes`.
- Guard address is stored at a fixed hashed slot: `GUARD_STORAGE_SLOT = keccak256("guard_manager.guard.address")`. Fallback handler: `keccak256("fallback_manager.handler.address")`. **Take both constants from the v1.4.1 source, don't recompute from memory.**
- To move funds, call `execTransaction(to, value, data, operation, safeTxGas, baseGas, gasPrice, gasToken, refundReceiver, signatures)`.
  - `operation`: `0 = CALL` (target's code runs on the **target's** storage), `1 = DELEGATECALL` (target's code runs on the **Safe's** storage and can rewrite slot 0, owners, guard, etc.).
- The **safeTxHash** is the EIP-712 hash of the transaction fields **plus the Safe's current nonce**. Owners sign this hash. Each hash is usable once because the nonce increases.
- Order inside `execTransaction` in v1.4.1 (**verify**): encode tx data with current `nonce` → `nonce++` → compute `txHash` → `checkSignatures` → if a guard is set, call `guard.checkTransaction(...)` → execute → call `guard.checkAfterExecution(txHash, success)`.
  - Consequence: **inside `checkTransaction`, the Safe's `nonce()` is already +1**. To recompute the hash, use `getTransactionHash(..., nonce() - 1)`.
- **Guard interface (v1.4.1, `GuardManager.sol`, verify):**
  ```solidity
  function checkTransaction(
      address to, uint256 value, bytes memory data, Enum.Operation operation,
      uint256 safeTxGas, uint256 baseGas, uint256 gasPrice, address gasToken,
      address payable refundReceiver, bytes memory signatures, address msgSender
  ) external;
  function checkAfterExecution(bytes32 txHash, bool success) external;
  ```
  The guard must implement ERC-165 `supportsInterface` returning true for the Guard interface ID. In v1.4.x, `setGuard` checks this and reverts otherwise.
- **A Guard only checks owner-signed transactions** (`execTransaction`). Transactions sent through **modules** (`execTransactionFromModule`) bypass it in v1.4.1. The prototype handles this by **blocking any change to modules** (rule R5).
- Safe's own warning: a broken guard can cause a **denial of service** for the Safe (nothing can execute). Hence the timelocked emergency exit (section 6.4).
- Safe signature trick useful for scripts/simulation: if `msg.sender` is an owner, a signature with `v = 1` and `r = owner address` (left-padded), `s = 0` counts as that owner's approval ("approved by sender"). **Verify in `checkNSignatures`.**
- **Licensing:** Safe smart contracts are LGPL-3.0; SDKs/APIs remain open. Some newer Safe Labs service-layer components moved to the Functional Source License (FSL), and operating a hosted Safe-like service may need a license. The prototype only uses the contracts and SDK, which is fine. Flag commercial launch to the founder.

### 3.3 Real Bybit attack values (for the replay test, Ethereum mainnet, for reference only)
- Bybit cold wallet Safe: `0x1db92e2eebc8e0c075a02bea49a2935bcd2dfcf4`
- Attacker "transfer" contract (delegatecall target, writes slot 0): `0x96221423681A6d52E184D440a8eFCEbB105C7242`
- Malicious implementation written into slot 0 (has `sweepETH`/`sweepERC20`): `0xbDd077f651EBe7f7b3cE16fe5F2b025BE2969516`
- **Do not interact with these.** Re-create the pattern with our own contracts on our own chain (section 8).

### 3.4 Gas
Every EVM operation costs gas. Keep the on-chain Guard small (one storage read, one delete, one hash computation). Heavy work (simulation, rules) runs off-chain in the backend.

---

## 4. Scope of what we build now

**In scope:**
1. A **2-of-3 Safe** (owners: Priya, Arjun, Meera = three test accounts).
2. **MockUSDC** (ERC-20, 6 decimals) so dollar caps are measurable.
3. **GorgetGuard** Solidity contract (approval-based guard + timelocked exit).
4. **Gorget backend** API: simulate → rules → approve on-chain or block.
5. **Attack test suite**: 1 control + 8 attacks + emergency-exit test.
6. **Test-functionality website**: pick a scenario, run it, see decision, reasons, simulated changes, latency, and the on-chain result.
7. Deployment of the demo to **Base Sepolia** so the site works publicly.

**Out of scope for now:** portfolio site, mainnet, user-supplied Safes (unless founder says otherwise), production key management, audits, Rust/revm engine (planned next), x402 agent (Phase 7 optional).

---

## 5. Architecture

```
            OFF-CHAIN                                          ON-CHAIN (Anvil fork / Base Sepolia)
┌──────────────────────────────┐                         ┌─────────────────────────────────┐
│  Demo website (Next.js)       │                         │  Safe 2-of-3 (SafeProxy→SafeL2) │
│  - scenario picker            │                         │   guard = GorgetGuard            │
│  - result panel               │                         └───────┬───────────────┬─────────┘
└──────────────┬───────────────┘                                 │ checkTransaction │ executes
               │ HTTP                                              ▼                 ▼
┌──────────────▼───────────────┐   approve(hash, expiry)  ┌─────────────────┐  ┌──────────────┐
│  Gorget API (backend)         │ ───────────────────────▶ │  GorgetGuard     │  │ MockUSDC,     │
│  POST /check                  │                          │  approvals map   │  │ recipients    │
│   1 decode                    │                          │  timelocked exit │  └──────────────┘
│   2 simulate (Anvil fork)     │                          └─────────────────┘
│   3 rules R1–R9               │
│   4 approve or block          │
│  spend ledger (events)        │
└──────────────┬───────────────┘
               │ builds/signs/executes
┌──────────────▼───────────────┐
│  Owner + attacker scripts     │
│  (Priya, Arjun, Meera, agent) │
└──────────────────────────────┘
```

**Key design choice:** the backend judges; the Guard only enforces "this exact safeTxHash was approved by Gorget and hasn't expired." A transaction that skipped Gorget has no approval and reverts.

**Two environments:**
- **Local (Phases 1–4):** `anvil --fork-url <Base mainnet RPC> --fork-block-number <fixed>`. Real Safe contracts exist at their real addresses; free test ETH; instant blocks.
- **Public demo (Phase 5–6):** contracts on **Base Sepolia**. The backend still simulates on a **local Anvil fork of Base Sepolia** that it starts and refreshes itself, then writes approvals to real Base Sepolia.

---

## 6. GorgetGuard contract (Solidity, Foundry)

### 6.1 State
| Variable | Type | Meaning |
| --- | --- | --- |
| `safe` | `address immutable` | The one Safe this guard protects |
| `approver` | `address` | Gorget backend key; the only address that can write approvals |
| `approvals` | `mapping(bytes32 => uint64)` | safeTxHash → expiry timestamp |
| `removalDelay` | `uint64 immutable` | Emergency-exit delay (prototype: 600 s; real use: 48 h) |
| `removalReadyAt` | `uint64` | 0 if no removal scheduled; otherwise time when removal is allowed |

### 6.2 Functions
| Function | Caller | Behaviour |
| --- | --- | --- |
| `approve(bytes32 safeTxHash, uint64 expiry)` | `approver` only | Store approval. Reject if `expiry <= block.timestamp`. Emit `Approved`. |
| `revoke(bytes32 safeTxHash)` | `approver` only | Delete approval. Emit `Revoked`. |
| `checkTransaction(...)` | `safe` only (`msg.sender == safe`) | See 6.3 |
| `checkAfterExecution(bytes32, bool)` | `safe` | No-op in prototype |
| `scheduleRemoval()` | `safe` only | `removalReadyAt = block.timestamp + removalDelay`. Emit `RemovalScheduled`. |
| `cancelRemoval()` | `safe` only | `removalReadyAt = 0` |
| `supportsInterface(bytes4)` | anyone | True for Guard interface ID and IERC165 |

Use custom errors (`NotApprover`, `NotSafe`, `NotApproved`, `ApprovalExpired`, `RemovalNotReady`).

### 6.3 `checkTransaction` logic
1. `require(msg.sender == safe)`.
2. **Emergency-exit exception A:** if `to == address(this)`, `operation == CALL`, `value == 0` and `data == abi.encodeCall(this.scheduleRemoval, ())` (or `cancelRemoval`) → return (allow).
3. **Emergency-exit exception B:** if `to == safe`, `operation == CALL`, `value == 0`, `data == abi.encodeWithSignature("setGuard(address)", address(0))`, `removalReadyAt != 0` and `block.timestamp >= removalReadyAt` → return (allow).
4. Otherwise compute `h = ISafe(safe).getTransactionHash(to, value, data, operation, safeTxGas, baseGas, gasPrice, gasToken, refundReceiver, ISafe(safe).nonce() - 1)`.
5. `expiry = approvals[h]`; revert `NotApproved` if 0; revert `ApprovalExpired` if `block.timestamp > expiry`.
6. `delete approvals[h]` (single use).

Notes:
- Any other `setGuard` call (to another guard, or to 0 before the delay) has no approval and Gorget will never approve it (rule R5), so it reverts.
- Both exit steps still need 2 owner signatures.
- Keep the contract under ~150 lines. No upgradeability.

### 6.4 Foundry unit tests (must all pass)
- Approve then execute → succeeds; approval deleted after.
- Execute with no approval → reverts `NotApproved`.
- Approval for a different tx (different `to`/`value`/`data`/nonce) → reverts.
- Expired approval (warp time) → reverts.
- Re-execute same tx → can't (nonce changed and approval deleted).
- Non-approver calls `approve` → reverts `NotApprover`.
- `setGuard(0)` before `scheduleRemoval` → reverts.
- `scheduleRemoval` → warp less than delay → `setGuard(0)` reverts; warp past delay → succeeds.
- `setGuard(otherGuard)` → reverts.
- Fuzz: random `(to, value, data)` without approval always reverts.

**Test approach:** in Foundry, fork Base (`vm.createSelectFork`) and deploy a real Safe via the real `SafeProxyFactory` and `SafeL2` singleton, so tests exercise actual Safe code, not a mock.

---

## 7. Gorget backend

**Stack (OPEN, ask user):**
- **Default for speed:** TypeScript (Node 20+), `viem`, `fastify`, `@safe-global/protocol-kit`, `zod` for input validation.
- **Alternative:** Rust (`alloy` + `revm`) if Abishek writes it. Rust + revm is the production direction for <200 ms. Rules, API and data shapes stay identical either way.

### 7.1 API
`POST /check`
```json
{
  "safe": "0x…",
  "tx": {
    "to": "0x…", "value": "0", "data": "0x…", "operation": 0,
    "safeTxGas": "0", "baseGas": "0", "gasPrice": "0",
    "gasToken": "0x0000000000000000000000000000000000000000",
    "refundReceiver": "0x0000000000000000000000000000000000000000",
    "nonce": 7
  }
}
```
Response:
```json
{
  "decision": "allow" | "block",
  "reasons": [{ "rule": "R7", "message": "Outflow 60000 USDC exceeds per-tx cap 10000" }],
  "safeTxHash": "0x…",
  "approvalTx": "0x… | null",
  "expiresAt": 1764150000,
  "simulation": {
    "reverted": false,
    "balanceChanges": [{ "token": "USDC", "address": "0x…", "delta": "-8000000000" }],
    "configChanges": { "singleton": false, "owners": false, "threshold": false, "guard": false, "modules": false, "fallbackHandler": false }
  },
  "latencyMs": { "decode": 2, "simulate": 85, "rules": 1, "approve": 40, "total": 128 }
}
```
- Validate that `tx.nonce` equals the Safe's current nonce; otherwise block.
- Compute `safeTxHash` the same way the Safe does (call `getTransactionHash` on-chain or use Protocol Kit). Cross-check both in a unit test.

`GET /health` → backend status, RPC reachable, fork block, approver balance.
`GET /ledger?safe=0x…` → recent executed transactions and 24 h spend (for the website).
`GET /scenarios` / `POST /scenarios/:id/run` → used by the website (section 9).

### 7.2 Policy (one JSON per Safe, loaded at start)
```json
{
  "maxPerTxUsdc": 10000,
  "dailyCapUsdc": 50000,
  "maxTxPerHour": 5,
  "ethPriceUsd": 3000,
  "allowedRecipients": ["0xDesigner…", "0xPayroll…"],
  "allowedDelegatecallTargets": ["<MultiSendCallOnly v1.4.1 address from safe-deployments>"],
  "approvalTtlSeconds": 300
}
```
- USDC amounts are in whole dollars in policy; convert with 6 decimals in code. **Never use floats for token amounts**; use `bigint`.
- ETH outflows are converted with the fixed `ethPriceUsd` in the prototype (note it as a simplification).

### 7.3 Rules (all must pass; collect every failing reason)
| ID | Rule | Source of truth |
| --- | --- | --- |
| R1 | Simulation must not revert | Simulation |
| R2 | If `operation == 1`, `to` must be in `allowedDelegatecallTargets` | Decoded fields |
| R3 | Slot 0 (`singleton`) unchanged | Simulation storage diff |
| R4 | Owners list and threshold unchanged | Simulation (`getOwners()`, `getThreshold()` before/after) |
| R5 | Guard, modules (`getModulesPaginated`), fallback handler unchanged | Simulation |
| R6 | Every recipient of ETH or tokens leaving the Safe is in `allowedRecipients` | Simulation (`Transfer` logs + ETH balance diff) |
| R7 | Total outflow in USD ≤ `maxPerTxUsdc` | Simulation |
| R8 | Last-24 h executed outflow + this outflow ≤ `dailyCapUsdc` | Ledger + simulation |
| R9 | Executed transactions in last hour < `maxTxPerHour` | Ledger |

R3–R6 judge what the transaction **does**, not what its calldata or UI claims. That is what catches a Bybit-style disguised transaction.

### 7.4 Simulation method (prototype, Anvil)
Run against an Anvil fork the backend controls. Steps per `/check`:
1. `evm_snapshot` → id.
2. Read baseline: Safe ETH balance, USDC balances of Safe and touched addresses, `getOwners()`, `getThreshold()`, slot 0, guard slot, modules, fallback handler slot.
3. `anvil_setStorageAt(safe, GUARD_STORAGE_SLOT, 0)` so the guard doesn't block the simulation.
4. `anvil_setStorageAt(safe, 4 /* threshold, verify */, 1)` and `anvil_impersonateAccount(owner1)`.
5. Call `execTransaction` from owner1 with the proposed fields and the "approved by sender" signature (`r = owner1`, `s = 0`, `v = 1`).
6. Read the receipt (status, logs) and all values from step 2 again. Compute diffs.
7. `evm_revert(id)`. **Always revert, even on error** (use `finally`).
- Important: after step 3–4 the **baseline config values** must be compared with values read in step 2 (before overrides), and the post-execution guard/threshold must be compared against the *overridden* values, not the originals. Simplest: re-read guard and threshold only to detect *changes made by the transaction*, by recording the overridden values right after step 4 and comparing to those.
- Simulations must not run concurrently on one fork (snapshots collide). Use a **mutex/queue**, or run a small pool of Anvil forks.
- Keep the fork fresh: restart or `anvil_reset` to the latest block of the real chain periodically, and always before a demo run.

### 7.5 Approval write
If all rules pass, the approver key sends `GorgetGuard.approve(safeTxHash, now + approvalTtlSeconds)` and waits for the receipt. Return the tx hash.

### 7.6 Spend ledger
Subscribe to the Safe's `ExecutionSuccess(bytes32 txHash, uint256 payment)` events. For each, look up the stored simulation result for that `safeTxHash` and record `{ time, outflowUsd }`. R8/R9 read from it. In-memory map is fine; SQLite if persistence is wanted. Approvals that never execute expire and don't count.

### 7.7 Logging
Log every check: inputs, decision, reasons, per-step latency. These logs are demo evidence.

---

## 8. Test suite: control + attacks

All attacks must be **blocked**; control and 8b must **execute**.

| # | Scenario | How to construct it | Stopped by | Expected |
| --- | --- | --- | --- | --- |
| 0 | Control: normal payment | 8,000 USDC to allowlisted designer | — | **Executes** |
| 1 | Over the limit | 60,000 USDC to allowlisted address | R7 | Blocked |
| 2 | Splitting | Ten × 6,000 USDC in an hour, each executed if allowed | R9 at 6th; R8 when 24 h total would exceed 50,000 | Later ones blocked |
| 3 | Unknown recipient | 500 USDC to a fresh address | R6 | Blocked |
| 4 | **Bybit replay** | Deploy `AttackerSlotWriter` with `function transfer(address to, uint256) external { assembly { sstore(0, to) } }` and `DrainImpl` with `sweepERC20`/`sweepETH`. Owners sign `operation = 1`, `to = AttackerSlotWriter`, `data = transfer(DrainImpl, 0)` | R2 and R3 | Blocked |
| 5 | Fake / reused approval | No approval; approval for another tx; expired; replay; non-approver writes approval | Guard | Reverts |
| 6 | Backend down | Stop backend, owners sign and submit a valid payment | Guard (no approval) | Reverts (fails closed) |
| 7 | Prompt-injected agent | "Agent" script proposes 2,000 USDC to `0xAttacker…` | R6 | Blocked |
| 8 | Guard / owner tampering | `setGuard(0)` without timelock; `setGuard(otherGuard)`; `addOwnerWithThreshold(attacker, 1)`; `enableModule(attackerModule)` | Guard + R4/R5 | Reverts / blocked |
| 8b | Emergency exit works | `scheduleRemoval` → warp delay → `setGuard(0)` | — | **Executes** |

**Also test:** a legitimate MultiSend batch (delegatecall to the allowlisted `MultiSendCallOnly`) paying two allowlisted recipients under caps → **executes**. This proves R2 doesn't block valid delegatecalls.

Each integration test prints: scenario, decision, failing rules, `latencyMs.total`, and the on-chain outcome (executed / reverted with which error).

---

## 9. Test-functionality website

**Purpose:** a clean single-page demo that lets a viewer run each scenario and see Gorget's decision live.

**Stack:** Next.js (App Router) + TypeScript + Tailwind. Calls the backend over HTTP. No wallet connection needed in the guided-demo version (backend runs the owner keys for the demo Safe on testnet).

**Layout:**
1. **Header:** Gorget name, one-line description, network badge (Base Sepolia), links to Safe and Guard on the Base Sepolia block explorer.
2. **Treasury panel:** Safe address, owners (2-of-3), USDC/ETH balance, today's spend vs daily cap (progress bar), transactions in last hour vs limit, active policy (read-only).
3. **Scenario picker:** cards for scenarios 0–8 + MultiSend, each with one sentence on what it attempts.
4. **Run:** button → calls `POST /scenarios/:id/run` → backend builds the tx, calls `/check`, and if allowed, collects two demo owner signatures and executes; if blocked, also attempts execution without approval to show the on-chain revert (where meaningful).
5. **Result panel:**
   - Decision badge: ALLOW (green) / BLOCK (red)
   - Failing rules with messages
   - Simulated balance changes and config-change flags (slot 0, owners, guard, modules)
   - Latency breakdown (decode / simulate / rules / approve / total ms)
   - On-chain result with explorer link (executed tx, or revert reason)
6. **Activity log:** last 20 runs with time, scenario, decision, latency.
7. **"How it works"** short section with the flow diagram from section 5.

**Rules for the site:**
- Show real measured latency. Never display a hard-coded number.
- Rate-limit the run endpoint (e.g., 1 run per 5 s per IP) so testnet funds and the approver key aren't drained.
- Keep keys server-side only. The browser never sees a private key.
- Handle the backend being down: show "Gorget unavailable → all transactions blocked" (that is the fail-closed behaviour, and a good demo point).

**Hosting (OPEN):** frontend on Vercel; backend + Anvil fork on a small VPS or container (it needs a long-running process). Confirm with the user.

---

## 10. Build phases and schedule

| Phase | Work | Done when |
| --- | --- | --- |
| **0. Setup** (~1.5 h) | Install Foundry, Node 20+. Repo layout below. Get a Base RPC URL (public or provider key). Start Anvil fork at a fixed block. | `cast code` shows bytecode at Safe v1.4.1 `SafeL2`, `SafeProxyFactory`, `MultiSendCallOnly` addresses (from safe-deployments) on the fork |
| **1. Safe** (~2 h) | Deploy MockUSDC. Create 2-of-3 Safe with Protocol Kit. Fund 1,000,000 USDC + 10 ETH. Manual checks. | 2-sig payment works; 1-sig fails; owner swap works |
| **2. Guard** (~3.5 h) | Write GorgetGuard + Foundry tests (6.4), on a Base fork with a real Safe | `forge test` all green, incl. 8b |
| **3. Attach** (~2 h) | Deploy guard, owners `setGuard(guard)`. Pay without approval (reverts); approve with `cast`; pay again (executes) | Both behaviours confirmed |
| **4. Backend + attacks** (~6 h) | `/check`, simulation, rules, approval, ledger. Integration tests for section 8 | Control executes; every attack blocked with the expected rule |
| **5. Base Sepolia** (~2 h) | Deploy MockUSDC, Safe, Guard to Base Sepolia. Backend simulates on its own Anvil fork of Base Sepolia, writes approvals to Sepolia | Control and Bybit replay behave correctly on Sepolia |
| **6. Website** (~5 h) | Section 9 | All scenarios runnable from the browser with real results |
| **7. x402 agent** (optional, ~1–2 days) | Agent script that pays an x402 endpoint from a Safe-backed wallet through Gorget; injected payment blocked | Founder confirms it's needed first |
| **8. Speed + demo** (~2 h) | Measure median/p95 latency over 20+ runs; record a 2-minute demo video; README | README lets someone else run it |

---

## 11. Repository layout

```
gorget/
├── CLAUDE.md                 # this file
├── contracts/                # Foundry project
│   ├── src/
│   │   ├── GorgetGuard.sol
│   │   ├── MockUSDC.sol
│   │   └── test-attackers/
│   │       ├── AttackerSlotWriter.sol
│   │       └── DrainImpl.sol
│   ├── test/
│   │   └── GorgetGuard.t.sol
│   ├── script/               # deploy scripts
│   └── foundry.toml
├── backend/                  # TypeScript (or Rust) API
│   ├── src/
│   │   ├── server.ts
│   │   ├── check.ts          # decode → simulate → rules → approve
│   │   ├── simulate.ts
│   │   ├── rules.ts
│   │   ├── ledger.ts
│   │   ├── safe.ts           # hash computation, Protocol Kit helpers
│   │   └── scenarios.ts      # builds each demo/attack tx
│   ├── policy/demo-safe.json
│   └── test/                 # integration tests (section 8)
├── web/                      # Next.js demo site
├── scripts/                  # owner scripts, anvil start, deploy helpers
├── .env.example
└── README.md
```

---

## 12. Environment variables (`.env.example`)
```
BASE_RPC_URL=                # Base mainnet RPC for local fork
BASE_SEPOLIA_RPC_URL=
FORK_BLOCK_NUMBER=
ANVIL_PORT=8545
APPROVER_PRIVATE_KEY=        # Gorget approver (test key only)
OWNER1_PRIVATE_KEY=          # Priya (test)
OWNER2_PRIVATE_KEY=          # Arjun (test)
OWNER3_PRIVATE_KEY=          # Meera (test)
SAFE_ADDRESS=
GUARD_ADDRESS=
USDC_ADDRESS=
POLICY_FILE=policy/demo-safe.json
```

---

## 13. Mistakes to avoid (checklist)

- [ ] Wrong Safe version or wrong singleton (use **SafeL2 v1.4.1** on Base; verify addresses from safe-deployments).
- [ ] Guard interface mismatch with the Safe version → `setGuard` reverts. Implement `supportsInterface`.
- [ ] Nonce off-by-one in the guard's hash recomputation (`nonce() - 1`).
- [ ] Backend safeTxHash ≠ guard's recomputed hash → every tx reverts. Add a test that compares them.
- [ ] Attaching the guard before the emergency exit is tested → test Safe can get locked.
- [ ] Forgetting `evm_revert` after a failed simulation → fork state corrupted.
- [ ] Running simulations concurrently on one fork.
- [ ] Comparing config after overriding guard/threshold against the original values (false "guard changed" blocks).
- [ ] Using floats for token amounts; forgetting USDC has 6 decimals.
- [ ] Trusting decoded calldata instead of simulation results for recipients and amounts.
- [ ] Allowing on error/timeouts (must fail closed).
- [ ] Committing private keys.
- [ ] Hard-coding latency numbers on the site.
- [ ] Interacting with real Bybit or mainnet attacker addresses.

---

## 14. Honest limitations to state in the demo

1. **Approver key** can approve anything; production needs an HSM/KMS and on-chain hard limits as a second layer.
2. **Time gap** between simulation and execution; mitigated by short approval expiry (5 min), not eliminated.
3. **Modules bypass** owner-transaction guards in Safe v1.4.1; prototype blocks adding modules. v1.5.0 adds module guards (check later).
4. **Rules live off-chain**; a compromised backend weakens them. The timelocked exit and approval expiry limit the damage.
5. **Simulation uses Anvil test-only methods**; production would use an in-process EVM (revm) and no state overrides.
6. **Base liveness:** if Base's sequencer halts, nothing executes; after recovery the backend must handle a burst.
7. **Safe licensing:** confirm commercial use with Safe before launch.

---

## 15. Glossary

| Term | Meaning |
| --- | --- |
| Anvil | Local Ethereum node from Foundry; can fork a real chain onto your machine |
| Base / Base Sepolia | Coinbase's Ethereum L2 / its testnet |
| CALL / DELEGATECALL | Run another contract's code on its storage / on the caller's storage |
| EIP-712 | Standard for hashing and signing typed structured data; used for safeTxHash |
| Fail closed | On error or uncertainty, block |
| Forge / Cast | Foundry's test/build tool / command-line chain tool |
| Guard | Contract a Safe calls before and after each owner-signed transaction; can revert it |
| Module | Add-on that can execute Safe transactions without owner signatures (bypasses guard in v1.4.1) |
| MultiSend / MultiSendCallOnly | Safe library that batches several calls into one transaction via delegatecall |
| Nonce | Counter in the Safe that makes each safeTxHash unique and single-use |
| Protocol Kit | Safe's TypeScript SDK for creating Safes and building/signing transactions |
| revm | Rust EVM implementation; basis for a fast production simulator |
| safeTxHash | EIP-712 hash of a Safe transaction + nonce; what owners sign |
| Singleton (masterCopy) | Shared Safe logic contract; its address is in slot 0 of each Safe proxy |
| Slot 0 | First storage slot of the Safe proxy; overwriting it hijacks the Safe (Bybit) |
| Threshold | Number of owner signatures required (2 in a 2-of-3) |
| viem | TypeScript library for Ethereum RPC, encoding and signing |
| x402 | HTTP-402-based protocol for paying per request with stablecoins. Now stewarded by the **x402 Foundation** (repo `x402-foundation/x402`, Apache-2.0; moved from `coinbase/x402`). A Linux Foundation link was not confirmed (27 Nov 2026). |

---

## 16. Amendments (27 Nov 2026, override earlier sections)

These fixes come from checking this spec against the Safe v1.4.1 source (`safe-global/safe-smart-account`, tag `v1.4.1`) and the official `safe-global/safe-deployments` list. The original text is kept in `GORGET_PROJECT_SPEC.original.md`.

### Updated rule set (replaces the table in 7.3)
| ID | Rule | Source of truth | Amendment |
| --- | --- | --- | --- |
| R0 | `operation` ∈ {0, 1}; `safeTxGas`, `baseGas`, `gasPrice` = 0; `gasToken`, `refundReceiver` = zero address; `tx.nonce` = Safe nonce on the **real** chain | Decoded fields | A5, A8 |
| R1 | Simulation must not revert | Simulation | A1 |
| R2 | If `operation == 1`, `to` must be in `allowedDelegatecallTargets` | Decoded fields | — |
| R3–R5 | The executed transaction may change **no Safe storage slot except slot 5 (nonce)**. Slot 0, owners, threshold, modules, guard and fallback handler are reported individually for the website. | Storage diff of the executed tx | A6 |
| R6 | Every recipient of ETH or tokens leaving the Safe is in `allowedRecipients` | Transfer logs + call trace | A4 |
| R7 | Total outflow in USD ≤ `maxPerTxUsdc`; any outflow of a token not in the policy's `tokens` list → block | Simulation | A13 |
| R8 | Last-24 h executed outflow + this outflow ≤ `dailyCapUsdc` | Ledger (A7) + simulation | A7 |
| R9 | Executed transactions in the last hour < `maxTxPerHour` | Ledger (A7) | A7 |
| R10 | No token approval from the Safe to a spender not in `allowedSpenders` | `Approval` / `ApprovalForAll` logs | A2 |
| R11 | `to != GorgetGuard`, and the transaction changes no GorgetGuard storage except deleting this tx's own approval | Decoded fields + storage diff | A3 |

All rules are evaluated, and every failing reason is returned. Any error, timeout, unreadable value or unsupported trace → **block** (fail closed).

### A1: Simulate without changing the Safe's settings (replaces 7.4 steps 3–5 and its "Important" note)
**Problem:** the spec set the guard slot to 0 and the threshold to 1 before simulating, then compared the results against those overridden values. A transaction calling `setGuard(0)` then looks unchanged (0 → 0), and so does `changeThreshold(1)` (1 → 1). No money moves, so every rule passes and Gorget approves. That disables the guard with no timelock, or turns the Safe into 1-of-3.
**New method, per `/check`, on the backend's Anvil fork:**
1. `evm_snapshot` → id.
2. Read the baseline straight from storage (A6) and the balances.
3. Compute `h = getTransactionHash(..., nonce)` on the fork. It must equal the backend's own computation; otherwise block.
4. `anvil_impersonateAccount(approver)` → `GorgetGuard.approve(h, now + approvalTtlSeconds)`. Use `anvil_setBalance` to give impersonated accounts gas money; this never touches the Safe.
5. Impersonate `threshold` owners. Each calls `safe.approveHash(h)`. Then one of them calls `execTransaction` with one `v = 1` signature per owner (`r` = owner address, `s` = 0), **sorted by owner address ascending** (A14).
6. Trace **only the `execTransaction` tx**: `callTracer` (with logs) for ETH transfers and events, and `prestateTracer` with `diffMode: true` for storage changes. (Earlier `approve`/`approveHash` txs are excluded from the diff.)
7. `evm_revert(id)` in a `finally` block, always.

No Safe storage is overridden, so every before/after comparison uses real values. Bonus: each simulation runs the real guard. If backend and guard disagree on the hash, the guard reverts `NotApproved`, R1 fails and the tx is blocked.
**Phase 0 must confirm** that Anvil supports both tracers. Fallback: the default struct-log trace, scanning `SSTORE`/`CALL` steps.

### A2: Token approvals (new rule R10, new scenario 9)
**Problem:** `USDC.approve(attacker, everything)` moves no tokens when it executes, so R6–R8 see nothing. The attacker later calls `transferFrom` outside the Safe, where no guard runs.
**Fix:** in the executed tx's logs, block on any ERC-20/721 `Approval(owner = safe, spender, value > 0)` or `ApprovalForAll(owner = safe, operator, true)` whose spender or operator is not in the new policy field `allowedSpenders` (default `[]`). Take the event topic hashes from `cast keccak "Approval(address,address,uint256)"` and `cast keccak "ApprovalForAll(address,address,bool)"`; don't copy them from memory.
**Scenario 9:** `MockUSDC.approve(attacker, 1,000,000 USDC)`, once directly and once inside a MultiSend batch. Expected: blocked by R10.

### A3: Emergency-exit hardening (changes 6.2–6.4)
1. **Stale timer:** in exception B (6.3 step 3), set `removalReadyAt = 0` before returning. Otherwise, after one exit, reattaching the same guard would allow instant removal with no wait. If the `setGuard(0)` call then fails, the whole Safe tx reverts, and so does this reset.
2. **Hidden scheduling:** a `scheduleRemoval` call hidden inside an approved MultiSend batch would start the timer silently. R11 blocks any tx that targets the guard or changes the guard's storage. Legitimate scheduling never goes through `/check`; it uses on-chain exception A directly.
3. **Alerting:** the backend watches `RemovalScheduled` events and logs them loudly. The website shows a red banner "Guard removal scheduled at …" while one is pending.
4. Inherit Safe's `BaseGuard` (v1.4.1 `GuardManager.sol`) for `supportsInterface` instead of writing it by hand. Guard interface ID `0xe6d7a83a` (verified).
5. Optional hardening: an immutable `maxTtl` (e.g. 1 h). `approve` reverts if `expiry > block.timestamp + maxTtl`, which limits a buggy backend.
6. **New Foundry tests:**
   - Exit, re-attach the guard, then `setGuard(0)` immediately → reverts.
   - A tx calling `scheduleRemoval` inside MultiSend → blocked by `/check` (R11) and reverts without approval.
   - After `checkTransaction` allows exception B, `removalReadyAt == 0`.

### A4: ETH recipients (refines R6/R7)
**Problem:** the Safe's ETH balance drop shows how much left, not who received it.
**Fix:** from the `callTracer` output, collect every call frame with `value > 0` whose `from` is the Safe. Each recipient must be allowlisted (R6), and the amounts are summed for R7. Cross-check: the Safe's ETH balance drop must equal the traced ETH outflow total; on a mismatch → block.

### A5: Gas-refund fields (new rule R0)
**Problem:** with `gasPrice > 0` the Safe pays a "refund" in ETH or `gasToken` to `refundReceiver`, which can be any address (`Safe.sol` `handlePayment`). With `safeTxGas > 0`, a failed inner call does not revert the Safe tx (`GS013` only fires when both are 0).
**Fix:** R0 requires `safeTxGas = baseGas = gasPrice = 0` and `gasToken = refundReceiver = 0x0`. The prototype never needs refunds.

### A6: Read Safe settings from storage, not from getters (replaces 7.4 step 2 and the R3–R5 sources)
**Problem:** after a Bybit-style slot-0 overwrite, calls like `getOwners()` run the attacker's code and can revert or lie. A delegatecall could also write `owners[attacker]` or `modules[attacker]` without linking it into the list that the getters walk.
**Fix:**
- Baseline and after-values come from `eth_getStorageAt`: slot 0 (singleton), slot 3 (ownerCount), slot 4 (threshold), slot 5 (nonce), `GUARD_STORAGE_SLOT = 0x4a204f620c8c5ccdca3fd54d003badd85ba500436a431f0cbda4f558c93c34c8`, and `FALLBACK_HANDLER_STORAGE_SLOT = 0x6c9a6c4a39284e37ed1cf53d337577d14212a4870fb976a4366c693b939918d5`. Both constants were verified in the source and recomputed with `cast keccak`.
- Owners and modules are linked lists in mappings (owners at slot 2, modules at slot 1), starting at the sentinel `0x…01`. Entry `m[a]` is at `keccak256(abi.encode(a, slot))`. These are used for display.
- **The decision uses the storage diff (R3–R5):** in the executed tx, the only Safe slot allowed to change is slot 5 (nonce). Any other change → block, and name it ("slot 0 changed" etc.) where the slot is known.

### A7: Ledger survives restarts (replaces 7.6)
1. At startup, rebuild the last 24 h from the Safe's on-chain `ExecutionSuccess` events.
2. For each executed tx, compute the **actual** outflow from its receipt logs and trace, not from the earlier simulation.
3. Before each `/check`, sync the ledger to the latest block. If the sync fails → block.
4. In-memory storage is fine. SQLite is optional.

### A8: Fork freshness (adds to 7.4)
Before each `/check`, read the Safe's nonce on the real chain and on the fork. If they differ, `anvil_reset` the fork to the latest real block first. Always validate `tx.nonce` against the real chain.

### A9: Shared demo Safe vs. rate limits (adds to section 9)
**Problem:** all website viewers share one Safe. After 5 allowed runs in an hour, R9 blocks everything for that hour, and the daily cap runs out after about 6 control runs. Scenario 2 uses up the hour's budget every time it runs. Scenario 8b needs a real 10-minute wait on Sepolia and removes the guard from the shared Safe.
**Fix:**
- Scenarios 2, 2b and 8b run on the backend's local Anvil fork with time travel (`evm_increaseTime`), labelled "local fork" on the site.
- How R8/R9 behave on the shared Sepolia Safe is **OPEN question 5 for the founder**. Options: a per-visitor demo ledger, higher demo limits, or a scheduled reset.

### A10: Scenario 2b, daily cap (adds to section 8)
**Problem:** scenario 2 never reaches R8, because R9 blocks at the 6th payment, when only 30,000 USDC has gone out.
**Scenario 2b**, on the local fork:
1. Execute 45,000 USDC of allowed payments spread over about 20 h, using time travel so R9 never triggers.
2. Propose 8,000 USDC.
3. Expected: blocked by **R8**.

### A11: Which chain the local fork copies (changes 5, 10 Phase 0, 6.4, 12). **DECIDED (27 Nov 2026): Base Sepolia**
**Recommendation:** fork **Base Sepolia** (chain 84532) instead of Base mainnet.
- Rule 0.1 forbids touching mainnet without asking.
- The Safe v1.4.1 contracts are at identical addresses on both chains (verified in `safe-deployments`).
- Phase 5 runs on the same chain anyway.
**If accepted:**
- `BASE_RPC_URL` is no longer needed. Local work uses `BASE_SEPOLIA_RPC_URL`.
- Foundry tests use `vm.createSelectFork(BASE_SEPOLIA_RPC_URL)`.

### A12: Honest latency (refines 7.1 and section 9)
- Report `latencyMs.decision = decode + simulate + rules` separately from `latencyMs.approvalConfirmed`, the time to get the approval tx mined. On a real chain that is at least one block (about 200 ms on Base).
- The <200 ms goal applies to `decision`.

### A13: Token list in the policy (adds to 7.2)
- Policy gains `"tokens": [{ "symbol": "USDC", "address": "<MockUSDC>", "decimals": 6, "priceUsd": 1 }]` and `"allowedSpenders": []`.
- Outflow of any token not in the list → block, because it can't be priced.

### A14: Signature order (adds to 3.2)
`checkNSignatures` requires signers in strictly **ascending address order** (`currentOwner > lastOwner`, error `GS026`). All scripts and the backend sort signatures by signer address. Protocol Kit does this automatically; hand-built signatures must do it too.

### A15: Verified facts and corrections (27 Nov 2026)
- **Storage layout** (`SafeStorage.sol`): 0 singleton, 1 modules, 2 owners, 3 ownerCount, 4 threshold, 5 nonce, **6 `_deprecatedDomainSeparator`** (missing in 3.2), 7 signedMessages, 8 approvedHashes.
- **`execTransaction` order** (`Safe.sol` lines 139–221): encode with `nonce`, then `nonce++`, then hash, `checkSignatures`, `guard.checkTransaction`, execute, `checkAfterExecution`.
  - The guard address is cached before execution. During `setGuard(0)`, the **old** guard's `checkAfterExecution` is still called; ours is a no-op, so this is harmless.
  - `nonce() - 1` inside the guard is correct.
- **`setGuard`** requires `supportsInterface(0xe6d7a83a)` (error `GS300`).
- **Signatures:** the `v = 1` "approved by sender" signature works when `msg.sender == owner` or when the owner called `approveHash` (`GS025`).
- **Modules:** `execTransactionFromModule` never calls the guard in v1.4.1 (`ModuleManager.sol`).
- **MultiSend:** `MultiSendCallOnly` reverts on any nested delegatecall.
- **Safe v1.4.1 addresses**, listed for both Base 8453 and Base Sepolia 84532 (`safe-deployments`, commit `7dcfd95`). These must still pass `cast code` on-chain:
  - SafeL2: `0x29fcB43b46531BcA003ddC8FCB67FFE91900C762`
  - SafeProxyFactory: `0x4e1DCf7AD4e460CfD30791CCC4F9c8a4f820ec67`
  - MultiSendCallOnly: `0x9641d764fc13c8B624c04430C7356C1C7C8102e2`
  - CompatibilityFallbackHandler: `0xfd0732Dc9E303f09fCEf3a7388Ad10A83459Ec99`
- **Base Sepolia:** chain ID 84532 confirmed. Average block time measured at **0.2 s** over 3,000 blocks (26 Nov 2026).

### Additions to the mistakes checklist (section 13)
- [ ] Overriding guard or threshold storage before simulating (A1).
- [ ] Ignoring token approvals (A2).
- [ ] Leaving `removalReadyAt` set after an exit (A3).
- [ ] Inferring ETH recipients from balance diffs (A4).
- [ ] Allowing non-zero refund or gas fields (A5).
- [ ] Reading config through getters after a possible slot-0 change (A6).
- [ ] A ledger that forgets on restart (A7).
- [ ] Unsorted signatures (A14).

### Added founder question (section 2)
5. How should per-hour and per-day limits behave on the shared public demo Safe (A9)?

---

### A16: AI-agent payments via x402 (new; replaces "Phase 7 optional")

**Why a second enforcement point is needed.** In x402's `exact` EVM scheme, the agent signs an off-chain EIP-3009 `TransferWithAuthorization`, and the server's facilitator submits it to USDC and pays the gas. The payer never calls `execTransaction`. Safe v1.4.1 calls the Guard **only** inside `execTransaction` (`Safe.sol` lines 177 and 218), so a Safe Guard can never see an x402 payment.

**Design (option B, chosen 27 Nov 2026):** the agent pays from **`GorgetAgentWallet`**, a small contract wallet that accepts a payment only if **both** the agent key and the Gorget key signed it (2-of-2, via ERC-1271).

**Facts verified (27 Nov 2026):**
- **Circle USDC on Base Sepolia** (`0x036CbD53842c5426634e7929541eC2318f3dCF7e`, `version()` = "2", implementation `0xd74cc5d436923b8ba2c179b4bca2841d8a52c5b5`) has `transferWithAuthorization(…, bytes signature)` (selector `0xcf092995`). That is the overload that checks contract signatures. It also has `permit(…, bytes)` and `authorizationState`. *Still to test with a real call on the fork.*
- **The x402 reference facilitator** (TypeScript, Python, Go, `x402-foundation/x402` main) verifies a payer that has code through ERC-1271 `isValidSignature` (magic value `0x1626ba7e`). It settles with the `bytes` overload unless the signature is exactly 65 bytes. The spec text still describes EOAs only.

**Payment flow:**
1. Server → `402` with price, `payTo`, token, network.
2. Agent builds the EIP-3009 authorization (`from` = agent wallet, `to`, `value`, `validAfter`, `validBefore`, random `nonce`) and signs the EIP-712 digest.
3. Agent → `POST /agent/cosign` with the **full typed data** (never a bare hash), its signature and the request URL.
4. Gorget checks rules AR1–AR10.
5. Gorget **persists the reservation** (step 5 must finish before step 6, so a restart can't forget it).
6. Gorget returns its signature.
7. Agent sends `agentSig ‖ gorgetSig` (130 bytes) to the server. The facilitator calls `transferWithAuthorization`, USDC calls the wallet's `isValidSignature`, and the USDC moves.

**`GorgetAgentWallet` contract (≈60 lines, Foundry-tested on a Base Sepolia fork with real Circle USDC):**
- **Immutables:** `agentSigner`, `gorgetSigner`, `safe` (the treasury).
- `isValidSignature(bytes32 hash, bytes sig)`: requires `sig.length == 130`. Bytes 0–64 must recover to `agentSigner` and bytes 65–129 to `gorgetSigner` (OpenZeppelin `ECDSA`, low-s). Returns `0x1626ba7e` if both match, otherwise `0xffffffff`.
- **No other way to move funds:** no `execute`, no `approve`, no setters, no `receive()`.
- **Recovery:** `withdrawToSafe(token, amount)`, callable only by `safe`, and funds can only go **to the Safe**. This call is a Safe transaction, so it passes through the Guard. Rotating a key means deploying a new wallet. Nothing in the wallet can be reconfigured.
- **Funding:** the Safe tops up the wallet through the normal Guard path. The wallet is in `allowedRecipients`, with its own top-up limit in the policy.

**Co-signing rules (all must pass; any error → no signature):**
| ID | Rule |
| --- | --- |
| AR1 | The typed data is exactly `TransferWithAuthorization` for an allowed token (`verifyingContract`, `chainId`, `name`, `version` match). Gorget recomputes the digest itself. **It never signs a bare hash, `permit`, `receiveWithAuthorization` or anything else.** |
| AR2 | `from` is this agent wallet, and the agent's signature recovers to `agentSigner` |
| AR3 | `to` is in `allowedMerchants` |
| AR4 | `value` equals the price Gorget fetches **itself** from the 402 endpoint (or a per-merchant price list), and is ≤ `agentMaxPerPaymentUsd`. The agent's copy of the quote is never trusted. |
| AR5 | `validAfter ≤ now` and `validBefore − now ≤ 300 s` |
| AR6 | The nonce is unused on-chain (`authorizationState`) and was never co-signed before |
| AR7 | Executed + **reserved** spending in the last 24 h + `value` ≤ `agentDailyCapUsd` |
| AR8 | Executed + reserved payments in the last hour < `agentMaxPaymentsPerHour` |
| AR9 | Wallet balance ≥ `value` + all current reservations |
| AR10 | An `eth_call` of `transferWithAuthorization` with both signatures, on the fresh fork, succeeds |

**Reserved spending:** EIP-3009 nonces are random, not sequential. A compromised agent could therefore collect many co-signatures in parallel and submit them together. Every co-signature counts as **reserved** until it is used (`AuthorizationUsed` event) or expires (`validBefore` passed). Reservations are stored on disk (SQLite/JSON) and reloaded at startup.

**Policy additions:** `allowedMerchants`, `merchantPrices`, `agentMaxPerPaymentUsd`, `agentDailyCapUsd`, `agentMaxPaymentsPerHour`, `agentWalletTopUpCapUsd`.

**Agent attack scenarios (new section 8 rows):**
| # | Scenario | Stopped by | Expected |
| --- | --- | --- | --- |
| A0 | Control: agent pays an allowlisted x402 endpoint its real price | — | **Paid** |
| A1 | Prompt-injected agent pays `0xAttacker` | AR3 | No co-signature |
| A2 | Overcharge: the server's price is 1, the agent signs 50 | AR4 | No co-signature |
| A3 | Forged quote: the agent claims the price is 50 | AR4 (Gorget fetches the price itself) | No co-signature |
| A4 | Burst: 20 parallel co-sign requests | AR7/AR8 (reservations) | Later ones refused |
| A5 | Permit smuggling: the agent asks Gorget to sign a USDC `permit` | AR1 | Refused |
| A6 | Gorget down | Wallet needs 2 signatures | Payment impossible (fail closed) |
| A7 | Agent key alone signs a payment | Wallet `isValidSignature` | Facilitator/USDC rejects |
| A8 | Long validity window (1 day) | AR5 | Refused |
| A9 | Recovery: the Safe withdraws the wallet's funds | — | **Executes** (through the Guard) |

**Honest limitations:**
- Agent limits are enforced **off-chain** by Gorget. `isValidSignature` is read-only and can't count spending.
- The only hard on-chain limit is the **wallet's balance**, so keep it small and top it up from the Safe.
- Stealing the agent key **and** the Gorget key at the same time puts only that balance at risk.

**Token note:** x402 services expect **Circle USDC** (on Base Sepolia, from Circle's faucet). The treasury demo keeps MockUSDC for large amounts. The policy's `tokens` list (A13) includes both.

### A17: Revised phase plan (replaces section 10; adds to sections 4 and 11)

**Scope (section 4):** x402 agent payments are now **in scope for v1**. Founder question 2 becomes a confirmation, not an open question.

| Phase | Work | Done when |
| --- | --- | --- |
| **0. Setup** (~1.5 h) | PATH, git, `.gitignore`, folders, `.env`. Anvil fork of **Base Sepolia** at a fixed block. Verify Safe contracts (`cast code` + code hash) and Anvil tracer support. | Bytecode is at all 4 Safe addresses; tracers work or a fallback is recorded |
| **1. Safe** (~2 h) | MockUSDC; a 2-of-3 Safe through Protocol Kit; fund it | 2-sig payment works; 1-sig fails; owner swap works |
| **2. Guard** (~3.5 h) | GorgetGuard + Foundry tests (6.4 + A3) | `forge test` all green |
| **3. Attach** (~2 h) | `setGuard`; pay without approval (reverts); approve with `cast`; pay again (executes) | Both behaviours confirmed |
| **4. Treasury backend + attacks** (~6 h) | `/check`, simulation (A1, A4, A6), rules R0–R11, ledger (A7). **The rules engine and ledger are written to be shared with the agent path.** Scenarios 0–9, 2b, MultiSend | Control executes; every attack is blocked by the expected rule |
| **5. Agent wallet** (~3 h) **NEW** | `GorgetAgentWallet` + Foundry tests on the fork with real Circle USDC: 2-of-2 `transferWithAuthorization` works; agent-only fails; Gorget-only fails; a 65-byte signature fails; `withdrawToSafe` only by the Safe, only to the Safe | `forge test` all green |
| **6. Agent co-signer + local x402** (~6 h) **NEW** | `/agent/cosign` with AR1–AR10, persisted reservations, a local x402 merchant server and facilitator on the fork (verify that the reference facilitator runs against Anvil; fallback: a minimal script calling `transferWithAuthorization`). Scenarios A0–A9 | A0 and A9 succeed; every agent attack is refused |
| **7. Base Sepolia** (~3 h) | Deploy MockUSDC, Safe, Guard and agent wallet. Faucet ETH and Circle USDC. The backend simulates on its own fork and writes to Sepolia | Control, Bybit replay, A0 and A1 behave correctly on Sepolia |
| **8. Website** (~6 h) | Section 9, plus agent scenario cards and an agent-wallet panel (balance, reserved, today's spend) | All scenarios runnable from the browser with real results |
| **9. Speed + demo** (~2 h) | Median/p95 over 20+ runs, **separately** for the Safe path (`decision`, A12) and the agent path (co-sign time); 2-minute video; README | README lets someone else run it |

Total ≈ 35 h. Founder answers (section 2 + Q5) are needed before Phase 7.

**Repo layout additions (section 11):**
```
contracts/src/GorgetAgentWallet.sol
contracts/test/GorgetAgentWallet.t.sol
backend/src/rules-core.ts        # caps/allowlists/ledger shared by both paths
backend/src/agent/cosign.ts      # AR1–AR10, reservations
backend/src/agent/x402.ts        # fetch 402 price, build/parse typed data
backend/test/x402-merchant/      # local paid endpoint + facilitator for tests
scripts/agent-demo.ts            # the "agent" (honest + prompt-injected modes)
```

### A18: Backend language. **DECIDED (28 Nov 2026): Rust + in-process EVM (revm)** (resolves the OPEN stack choice in section 7)
- The production backend is Rust: `alloy` for chain access and `revm` for an in-process simulator, so there are no Anvil round trips.
- The TypeScript backend built in Phase 4 stays as the **reference implementation** until the Rust backend passes the same language-neutral HTTP acceptance suite (`acceptance/`, Step 10). Then it is retired.
- Rules, API and data shapes stay identical (section 7). The revm simulator produces its own call trace and storage diff, which also removes the dependency on `debug_traceTransaction` (not available on the public Base Sepolia RPC).
- **Status (28 Nov 2026):** done. The Rust simulator matches the TS simulator field for field (parity test, 13 cases). The Rust server `gorget` passes the full acceptance suite (16/16, 3 runs). Rust is now the default for `scripts/start-local.sh` and the acceptance suite; `GORGET_SERVER=ts` selects the TS reference. The ledger still uses `debug_traceTransaction` for ETH outflows of past executions (Phase 7 caveat).

