# Gorget build: step log

## Deferred items (to do later)
- **Failed-payment webhook (agent path):** release an agent payment's reservation as soon as the payment fails, instead of waiting for its validity window (≤ 5 min, AR5) to expire. Raised 27 Nov 2026. Reservations already self-release on expiry, so this is a speed-up, not a safety need.

Each step is written here **before** it is done. Every step lists what it does, why, the exact actions, which files it touches, how we check it worked, and how to undo it.
Status values: `PLANNED` (written, not started), `WAITING FOR APPROVAL`, `DONE`, `FAILED`.

---

## Step 0: Install Foundry (done before this log existed)

- **Status:** DONE (26 Nov 2026). Recorded here after the fact for completeness.
- **What:** Installed Foundry 1.10.0 (`forge`, `cast`, `anvil`, `chisel`). Foundry is the toolkit for writing and testing Solidity contracts and for running a local blockchain (Anvil).
- **How:** Downloaded the official installer from `https://foundry.paradigm.xyz`, read it, and ran it. It installed `foundryup`, which then downloaded Foundry and checked each program's fingerprint ("attestation verified ✓").
- **Files touched:** `C:\Users\abish\.foundry\bin\` only. Your PATH was **not** changed, so typing `forge` in a new terminal won't work yet (to be handled in Step 2).
- **Check:** `forge --version` printed `1.10.0`.
- **Undo:** delete the folder `C:\Users\abish\.foundry`.

---

## Step 1: Add the verification fixes to the spec

- **Status:** DONE (27 Nov 2026). The backup was byte-identical to the old file. The diff shows 139 lines added and 0 removed or changed. Section 16 starts at line 484.
- **What:** Add a new **section 16 "Amendments"** to `GORGET_PROJECT_SPEC.md`. It records the fixes found while checking the spec against the Safe v1.4.1 source code, and it overrides earlier sections where they conflict. Also add one line near the top saying section 16 wins.
- **Why:** Later phases (guard contract, backend, website) are built from this spec. Without the fixes, the spec as written would let these attacks through:
  - `setGuard(0)`: turns the guard off instantly, with no waiting period.
  - `changeThreshold(1)`: one owner key becomes enough to sign.
  - `USDC.approve(attacker, everything)`: lets the attacker pull the funds later.
  - Reuse of a stale emergency-exit timer.
- **Exact actions:**
  1. Copy the original file to `GORGET_PROJECT_SPEC.original.md`, an untouched backup.
  2. In section 0, add the line: "Section 16 (Amendments) overrides earlier sections where they conflict."
  3. Append section 16 with amendments A1–A15. Each says what changes, why, and which section it replaces.
  4. The fork-chain question (A11) stays **OPEN** until you decide.
- **Files touched:** `GORGET_PROJECT_SPEC.md` (edited), `GORGET_PROJECT_SPEC.original.md` (new backup).
- **Check:** section 16 exists. The backup is identical to the old file. The original sections 0–15 are unchanged apart from the one pointer line.
- **Undo:** copy `GORGET_PROJECT_SPEC.original.md` back over `GORGET_PROJECT_SPEC.md`.

---

## Step 2: Redesign the plan to include the AI-agent (x402) path

- **Status:** DONE (27 Nov 2026). Against the original, only the glossary x402 line changed; everything else is additions. A11 is marked DECIDED, A16 is at line 622, A17 at line 687, and `PHASES.md` was created.
- **What:** Update the plan so both halves of the goal are built: Safe treasuries **and** AI agents paying via x402.
- **Why:** Research showed x402 payments never go through a Safe's `execTransaction`, so the Safe Guard can't stop them. You chose "option B": the agent pays from a small smart-contract wallet that needs **both** the agent's and Gorget's signature. The fact checks passed: Circle's USDC on Base Sepolia supports contract-wallet signatures, and the x402 reference facilitator checks them via ERC-1271.
- **Exact actions:**
  1. Spec A11: change **OPEN** to **DECIDED: Base Sepolia**.
  2. Spec glossary: correct the x402 line ("x402 Foundation"; the Linux Foundation link isn't confirmed).
  3. Add spec **A16**: the agent-wallet design (`GorgetAgentWallet`), the co-signing rules AR1–AR10 and the 7 fixes found in review.
  4. Add spec **A17**: the new phase plan (0–10) with agent phases, the new files in the repo layout, and the scope change (x402 is now in scope for v1).
  5. Create `PHASES.md`, a plain-language explanation of every phase for you.
- **Files touched:** `GORGET_PROJECT_SPEC.md` (edited; original backup still in `GORGET_PROJECT_SPEC.original.md`), `PHASES.md` (new).
- **Check:** A11 is marked decided; A16, A17 and `PHASES.md` exist; a diff against the backup shows only additions plus the two corrected lines.
- **Undo:** restore the spec from the backup (this also removes Step 1's amendments), or delete the A16/A17 sections by hand.

---

## Step 3: Phase 0 setup

- **Status:** DONE (27 Nov 2026). Phase 0 "done when" check **passed**.
- **Results:**
  1. PATH: added `C:\Users\abish\.foundry\bin` to the user PATH. Open a **new** terminal for it to take effect.
  2. Git: `git init` on branch `main`. Nothing has been committed.
  3. `.gitignore`: written. Confirmed that `.env` is ignored.
  4. Folders: created per spec section 11 and A17, with `.gitkeep` placeholders.
  5. `CLAUDE.md`: imports the spec and holds the working rules.
  6. Env files: `.env.example` (no secrets) and `.env` (public RPC URL + fork block only).
  7. Fork block: **64241789**.
  8. Anvil: started; chain ID 84532 at block 64241789; test accounts hold 10,000 fake ETH.
  9. Safe contracts: **all 4 found, with code hashes identical to the official list**:
     - SafeL2 `0x29fc…C762`
     - SafeProxyFactory `0x4e1D…ec67`
     - MultiSendCallOnly `0x9641…02e2`
     - CompatibilityFallbackHandler `0xfd07…Ec99`

     The first attempt showed a false "mismatch" for SafeL2: its 24 KB of code was too long to pass on the command line, so no hash was computed. Re-checked with `cast proof` (the chain's own code hash) → match.
  10. Tracers: both work in Anvil 1.10.0. `callTracer` with `withLog` showed the call and the WETH `Deposit` event (topic matched `cast keccak`). `prestateTracer` with `diffMode` returned pre/post state, with 1 WETH storage slot changed. **No fallback needed.**
  11. Anvil stopped.
- **Approved:** 27 Nov 2026: "let's start working on the phases step by step"; fork chain = Base Sepolia, spec A11.
- **Change from the plan:** in action 5, `CLAUDE.md` will **import** the spec (`@GORGET_PROJECT_SPEC.md`) instead of copying it. Two copies would drift apart as the spec changes.
- **What:** Prepare the project folder and a local blockchain, then prove the real Safe contracts are reachable on it.
- **Exact actions (planned):**
  1. **PATH:** add `C:\Users\abish\.foundry\bin` to your Windows user PATH, so `forge`, `cast` and `anvil` work in any new terminal. Undo: remove that entry from PATH in Windows settings.
  2. **Git:** run `git init` in `D:\Gorget` so changes are tracked. Nothing gets committed without your OK.
  3. **`.gitignore`:** ignore `.env`, `node_modules/`, `contracts/out/`, `contracts/cache/` and `broadcast/`, so private keys and build output never get committed.
  4. **Folders:** create the layout from spec section 11: `contracts/`, `backend/`, `web/`, `scripts/`. Empty for now, except placeholder files so git keeps the folders.
  5. **Spec as `CLAUDE.md`:** copy the spec to `CLAUDE.md` (spec line 3 asks for this), so future Claude sessions load it automatically.
  6. **`.env.example`:** the variable list from spec section 12, with no values. Then a real `.env` holding only the public RPC URL and the chosen fork block. No keys yet.
  7. **Pick a fork block:** read the current block number of the chosen chain and write it into `.env` as `FORK_BLOCK_NUMBER`, so every run starts from the same chain state.
  8. **Start Anvil:** `anvil --fork-url <RPC> --fork-block-number <N> --port 8545`, running in the background. This is a private copy of the chain on your PC with 10 test accounts holding fake ETH.
  9. **Prove the Safe contracts exist on the fork:** run `cast code <address>` for SafeL2, SafeProxyFactory, MultiSendCallOnly and CompatibilityFallbackHandler, using the addresses from the official `safe-deployments` list (verified in the spec, A15). Each must return bytecode, not `0x`. Also confirm that the hash of each contract's code matches the `codeHash` in `safe-deployments`.
  10. **Check the simulation tools:** send one test transaction on Anvil and confirm that `debug_traceTransaction` supports `callTracer` and `prestateTracer` with `diffMode`. Amendments A1, A4 and A6 depend on these.
  11. Stop Anvil.
- **Done when:** step 9 shows bytecode at all four addresses with matching code hashes, and step 10 works (or we record the fallback approach).
- **Files touched:** `D:\Gorget\` (new folders, `.gitignore`, `.env.example`, `.env`, `CLAUDE.md`, `.git/`) and the user PATH variable.
- **Undo:** delete the new folders and files and `.git`, and remove the PATH entry.

---

## Step 4: Phase 1, create the test Safe

- **Status:** DONE (27 Nov 2026). Phase 1 "done when" check **passed**. Approved 27 Nov 2026, with TypeScript for scripts and backend.
- **Results:**
  1. **Libraries** (git submodules, pinned): forge-std v1.17.0, OpenZeppelin v5.7.0, safe-smart-account **v1.4.1**.
     - First try: `forge init` had already added an unpinned copy of forge-std, which blocked the pinned install. Removed it.
     - Second try: `--shallow` doesn't fetch tags, so the pinning failed. Cleaned up and installed without it.
     - Nothing committed.
     - `foundry.toml`: solc 0.8.28, EVM `cancun`, remappings, 1,000 fuzz runs.
  2. **`MockUSDC.sol`**: 4/4 tests pass, including a fuzz test with 1,000 random amounts.
  3. **Script tooling**, pinned exact versions:
     - Protocol Kit **8.0.11** (one month old; 8.0.12 was only 1 day old)
     - viem **2.57.18** (over two weeks old)
     - dotenv 17.4.2, tsx 4.23.15, TypeScript 5.9.3
     - Installed with `--ignore-scripts`; `npm audit`: 0 vulnerabilities.
     - Read Protocol Kit's type definitions first rather than guessing its API.
     - Scripts refuse to run unless the RPC is a **local Anvil** fork of chain 84532, because Anvil's test keys are public.
  4–5. Anvil started at block 64241789; MockUSDC deployed at `0x361A…e29F` (local fork only).
  6. Safe `0x399c…3Db8` created through the official SafeProxyFactory. Verified on-chain:
     - slot 0 = SafeL2 v1.4.1; `VERSION()` = "1.4.1"
     - owners Priya, Arjun, Meera; threshold 2
     - fallback handler = CompatibilityFallbackHandler v1.4.1; no guard
  7. Funded with 1,000,000 mUSDC and 10 fake ETH.
  8. Checks:
     - (a) A 2-signature payment of 100 mUSDC → executed; balances moved by exactly 100.
     - (b) A 1-signature payment → refused by the SDK ("1 signature missing") **and** by the Safe contract itself (`GS020`).
     - (c) Swap Meera → Dev → executed (threshold still 2), then swapped back.
  9. **Change from the plan:** addresses go to `deployments/local.json` (git-ignored) instead of `.env`. They're public addresses, not secrets, and they disappear with the fork. Anvil stopped.
- **Re-run it:** start Anvil, `forge script script/DeployMockUSDC.s.sol --rpc-url local --broadcast --private-key <anvil key 0>`, then `npx tsx create-safe.ts <usdc>` and `npx tsx phase1-checks.ts`.
- **What:** on the local fork, create a fake dollar token (MockUSDC) and a 2-of-3 Safe owned by three test accounts, fund it, and prove the multisig works. Gorget isn't involved yet.
- **Who's who** (Anvil's built-in test accounts, local only):
  - 0 = deployer
  - 1 = Priya, 2 = Arjun, 3 = Meera (owners)
  - 4 = Gorget approver
  - 5 = AI agent
  - 6 = Dev (used for the owner-swap test)
  - 7 = designer (payment recipient)
- **Exact actions (planned):**
  1. **Foundry project:** `forge init` inside `contracts/`, then install pinned libraries (they're added as git submodules):
     - `forge-std` (testing helpers)
     - OpenZeppelin Contracts (a standard, audited ERC-20 base)
     - `safe-smart-account` at tag **v1.4.1** (Safe's own Guard interface for Phase 2)
  2. **`MockUSDC.sol`:** an ERC-20 named "Mock USD Coin" (`mUSDC`) with **6 decimals**, where only the deployer can mint. Plus a small Foundry test: decimals = 6, mint works, a non-owner can't mint.
  3. **Script tooling:** `scripts/package.json` with TypeScript, `viem` (talks to the chain) and `@safe-global/protocol-kit` (Safe's official SDK), with pinned versions.
  4. **Start Anvil:** same command and block as Phase 0. A local fork forgets everything when stopped, so the scripts below are re-runnable.
  5. **Deploy MockUSDC:** with a `forge script` from account 0.
  6. **Create the Safe:** `scripts/create-safe.ts` uses Protocol Kit with SafeL2 v1.4.1, SafeProxyFactory and CompatibilityFallbackHandler at the verified addresses. Owners are Priya, Arjun and Meera, threshold 2.
  7. **Fund it:** mint 1,000,000 mUSDC to the Safe and send it 10 fake ETH.
  8. **Checks** (`scripts/phase1-checks.ts`):
     - (a) Priya + Arjun sign a 100 mUSDC payment to the designer → **executes**, balances change.
     - (b) Priya alone signs → **fails** (Safe error `GS020`, not enough signatures).
     - (c) Priya + Arjun swap Meera for Dev → owners become Priya, Arjun, Dev; then swap back.
  9. Write the local addresses (Safe, MockUSDC) to `.env`, then stop Anvil.
- **Done when:** checks (a), (b) and (c) give exactly those results.
- **Files touched:**
  - `contracts/` (Foundry project, `src/MockUSDC.sol`, `test/MockUSDC.t.sol`, `script/DeployMockUSDC.s.sol`, `lib/`)
  - `scripts/` (package.json, TypeScript scripts, `node_modules/`, which is git-ignored)
  - `.gitmodules`, `.env`
- **Undo:** delete `contracts/lib`, the new files and `.gitmodules`; the local fork itself leaves no trace.

---

## Step 5: Phase 2, write and test the GorgetGuard contract

- **Status:** DONE (27 Nov 2026). Approved 27 Nov 2026 ("yes"). Phase 2 "done when" check **passed**: `forge test` → 27/27 green (23 guard tests + 4 MockUSDC), against a real Safe v1.4.1 on a Base Sepolia fork at block 64241789.
- **Results:**
  1. `GorgetGuard.sol`: 128 lines, 3.4 KB deployed. Inherits Safe's `BaseGuard`; the v1.4.1 source was re-read first (nonce is incremented before `checkTransaction`, so `nonce() - 1` is right).
  2. **Addition to the plan:** both exit exceptions also require the gas/refund fields to be 0. Without this, an attacker could attach a gas "refund" paid to themselves to an exit transaction, which needs no Gorget approval (same idea as R0/A5). Tested in 11b. A `ZeroAddress` constructor check was also added.
  3. Tests: all 15 planned, plus extras:
     - 03c: a gas-refund variant of an approved tx is not covered by the approval
     - 04b: an approval is still valid at its exact expiry second
     - 06c: a revoked approval no longer works
     - 11b: the exit exceptions refuse refunds, DELEGATECALL and ETH
     - 12b: a legitimate MultiSend batch with an approval executes
     - 13b: the constructor rejects zero addresses
  4. **First run failure (test bug, not guard bug):** 14 tests failed with "next call did not revert". `vm.expectRevert` watches the very next call, and the `exec` helper's first call was a read (`safe.nonce()`). Fixed with an `execReverts` helper that signs first, then expects the revert on `execTransaction` itself.
  5. **Mutation check:** I broke the guard on purpose to prove the tests catch it.
     - `nonce()` instead of `nonce() - 1` → 6 tests fail.
     - Removing the timer reset → 2 tests fail (8 and 9).
     - The file was restored afterwards and the suite is green again.
  6. Lint warnings only (timestamp comparisons, a uint64 cast, an empty `checkAfterExecution`), all expected for a timelock.
- **Note for later phases:** with an approval, the guard would let a MultiSend containing `scheduleRemoval` through. The guard only checks hashes, so blocking that is the backend's job (R11, Phase 4).
- **What:** write the on-chain lock (spec section 6 + amendment A3) and prove it with tests against **real Safe v1.4.1 code** on a fork of Base Sepolia. The guard is **not** attached to our Safe in this phase (that's Phase 3), so a bug can't lock anything.
- **Contract design: `contracts/src/GorgetGuard.sol`, aiming for ≤ 150 lines**
  - Inherits Safe's own `BaseGuard` (v1.4.1), which handles `supportsInterface` (Guard ID `0xe6d7a83a` + ERC-165).
  - **Fixed at deploy, unchangeable:**
    - `safe`: the one Safe it protects
    - `approver`: the Gorget backend key
    - `removalDelay`: 600 s in the prototype
    - `maxTtl`: 1 h; no approval can last longer (A3.5)
  - **State:** `approvals` (safeTxHash → expiry time) and `removalReadyAt`.
  - **`approve(hash, expiry)` / `revoke(hash)`:** the approver only. An expiry in the past, or more than `maxTtl` ahead, is rejected.
  - **`checkTransaction(...)`:** the Safe only. In order:
    1. **Exception A:** a plain call to the guard's own `scheduleRemoval()` / `cancelRemoval()` → allowed with no approval (owners still need 2 signatures).
    2. **Exception B:** `setGuard(0)` on the Safe once the waiting period has passed → allowed, and the timer is **reset to 0** (the A3.1 fix).
    3. Otherwise, recompute the transaction's hash using the Safe's `nonce() − 1`, then require an unexpired approval and **delete it** (single use).
  - **`checkAfterExecution`:** does nothing.
  - **`scheduleRemoval()` / `cancelRemoval()`:** the Safe only.
  - **Custom errors:** `NotApprover`, `NotSafe`, `NotApproved`, `ApprovalExpired`, `BadExpiry`.
  - No upgradeability, no owner, no setters.
- **Tests: `contracts/test/GorgetGuard.t.sol`**, on a fork of Base Sepolia. Each test deploys a fresh 2-of-3 Safe through the **real** SafeProxyFactory and SafeL2 v1.4.1, attaches the guard, and signs with real owner keys:
  1. Approve, then execute → succeeds, and the approval is deleted afterwards.
  2. No approval → reverts `NotApproved`.
  3. Approval for a different `to` / `value` / `data` / nonce → reverts.
  4. Expired approval (move the clock forward) → reverts `ApprovalExpired`.
  5. Re-executing the same transaction → impossible.
  6. A non-approver calls `approve` → `NotApprover`. An expiry in the past or beyond `maxTtl` → `BadExpiry`.
  7. `setGuard(0)` without scheduling first → reverts.
  8. `scheduleRemoval` → clock forward less than 600 s → `setGuard(0)` reverts. Past 600 s → succeeds, and the timer is back to 0.
  9. **Stale timer (A3.1):** after an exit, re-attach the guard → an immediate `setGuard(0)` reverts.
  10. `setGuard(otherGuard)` → reverts.
  11. `cancelRemoval` → the timer is cleared and `setGuard(0)` reverts even after 600 s.
  12. **Hidden schedule (A3.2):** `scheduleRemoval` inside a MultiSend batch, with no approval → reverts.
  13. Only the Safe can call `checkTransaction`, `scheduleRemoval` and `cancelRemoval`.
  14. `supportsInterface`: true for the Guard ID and ERC-165, false for random IDs.
  15. **Fuzz:** 1,000 random `(to, value, data)` with no approval → always reverts.
- **Done when:** `forge test` is all green, including tests 8, 9 and 12.
- **Note:** fork tests download Base Sepolia data through the public RPC, which is rate-limited. Foundry caches it, so only the first run is slow. If we hit limits, I'll ask you about a free provider key.
- **Files touched:** `contracts/src/GorgetGuard.sol`, `contracts/test/GorgetGuard.t.sol`, `contracts/test/helpers/SafeTestBase.sol`.
- **Re-run it:** in `contracts/`, load `../.env` into the environment, then `forge test`.
- **Undo:** delete those files.

---

## Step 6: Phase 3, attach the guard to our test Safe

- **Status:** DONE (28 Nov 2026). Approved 28 Nov 2026 ("proceed."). Phase 3 "done when" check **passed**.
- **Results:**
  1. Anvil started at block 64241789. MockUSDC (`0x361A…e29F`) and the Safe (`0x399c…3Db8`) were re-created at the same addresses as in Phase 1, because deployment is deterministic.
  2. `DeployGorgetGuard.s.sol` deployed the guard at `0xd223…18a2` with approver = account 4 (`0x15d3…6A65`), delay 600 s and max approval life 3600 s.
  3. `attach-guard.ts` first checked that the guard's `safe()`, `approver()`, delay and max life are what we expect, then had Priya + Arjun sign `setGuard`. The guard storage slot now holds the guard.
  4. `phase3-checks.ts`, all passed:
     - (a) The payment had 2 valid signatures but no approval. The Safe refused it with `NotApproved`. Sent anyway, it was mined as **reverted**: no money moved, nonce unchanged.
     - (b) The safeTxHash matched three ways: local EIP-712 computation (as the backend will do it), the Safe contract, and Protocol Kit. `cast send approve(hash, now+300)` was mined and the guard stored the approval.
     - (c) The **same** signed payment then executed: 100 mUSDC moved, and the approval was deleted.
     - (d) Emergency exit:
       - Schedule: no approval needed.
       - `setGuard(0)` before the wait → refused.
       - Clock +600 s → `setGuard(0)` executed; the timer reset to 0.
       - Re-attach, then an immediate `setGuard(0)` → refused (no stale timer).
     - Final Safe nonce: 5.
  5. Before relying on them, I re-checked the EIP-712 type strings against Safe.sol v1.4.1 and recomputed them with `cast keccak`. Both match.
  6. Guard address and settings saved to `deployments/local.json`. Added npm scripts `attach-guard` and `phase3-checks`. Anvil stopped.
- **Re-run it:**
  1. Start Anvil.
  2. Deploy MockUSDC (see Step 4), then `npx tsx create-safe.ts <usdc>`.
  3. `forge script script/DeployGorgetGuard.s.sol --sig "run(address,address,uint64,uint64)" <safe> 0x15d34AAf54267DB7D7c367839AAf71A00a2C6A65 600 3600 --rpc-url local --broadcast --private-key <anvil key 0>`
  4. `npx tsx attach-guard.ts <guard>`, then `npx tsx phase3-checks.ts`.
- **What:** put the lock (GorgetGuard) on the 2-of-3 test Safe on the **local** fork, and show both behaviours with real transactions: without Gorget's approval a payment is refused; with approval it goes through. Still local only, so nothing public and no risk.
- **Why now:** Phase 2 proved the guard in isolated tests. This proves it with the same tools the backend will use (Protocol Kit + viem + `cast`), which is the path Phase 4 builds on.
- **Exact actions (planned):**
  1. Start Anvil on the Base Sepolia fork at block 64241789. Re-create MockUSDC and the Safe with the Phase 1 scripts; the fork forgot them when it stopped.
  2. `contracts/script/DeployGorgetGuard.s.sol`: deploy the guard with safe = our Safe, approver = account 4 ("Gorget approver"), delay 600 s, max approval life 1 h. It refuses to run unless the chain is 84532.
  3. `scripts/attach-guard.ts`: Priya + Arjun sign `setGuard(guard)`. Check on-chain that the guard slot now holds the guard address.
  4. `scripts/phase3-checks.ts`:
     - (a) Priya + Arjun sign a 100 mUSDC payment **without approval** → must revert with `NotApproved`; balances unchanged.
     - (b) Compute that payment's safeTxHash, then the approver writes the approval with **`cast send`** (`approve(hash, now + 300)`). Check that the hash computed by the script equals the one the Safe computes.
     - (c) Submit the same signed payment again → **executes**; the approval is deleted afterwards.
     - (d) Emergency exit with real scripts: schedule removal → jump the local clock 600 s (`evm_increaseTime`, local only) → `setGuard(0)` → executes. Then re-attach the guard, so the Safe is in its protected state for Phase 4.
  5. Save the guard address in `deployments/local.json`, then stop Anvil.
- **Done when:** (a) reverts with `NotApproved`, and (c) executes after (b).
- **Files touched:** `contracts/script/DeployGorgetGuard.s.sol`, `scripts/attach-guard.ts`, `scripts/phase3-checks.ts`, maybe small additions to `scripts/lib/common.ts` (guard ABI), and `deployments/local.json` (git-ignored).
- **Undo:** delete those files; the local fork leaves no trace.

---

## Phase 4 split into smaller steps (proposed 28 Nov 2026)

Phase 4 (the treasury backend + attack tests) is about 6 h of work, so it is split into four steps, each with its own approval:
- **Step 7: simulator.** Run a proposed Safe transaction on a throw-away copy of the chain and report exactly what it did. No rules yet.
- **Step 8: rules engine.** Rules R0–R11 and the policy file, written so the agent path can reuse them later.
- **Step 9: approval, ledger and `/check` API.** Write approvals on-chain, rebuild spending history from chain events, and serve the HTTP endpoints.
- **Step 10: attack suite.** Scenarios 0–9, 2b and MultiSend run end to end against the backend.

## Step 7: Phase 4a, the simulator

- **Status:** DONE (28 Nov 2026). Approved 28 Nov 2026 ("yes. go for it."). "Done when" check **passed**: 13/13 simulator tests green, **8 runs in a row**. The slot 0, guard and threshold changes are each detected.
- **Results:**
  1. `backend/` package: fastify 5.12.8, zod 4.6.7, viem 2.57.18, dotenv 17.4.2, plus TypeScript 5.9.3 / tsx 4.23.15 / @types/node 22.20.7.
     - All exact pins, at least 2 weeks old, installed with `--ignore-scripts`.
     - `npm audit`: 0 vulnerabilities.
     - Tests use Node's built-in runner (`npm test`).
  2. `src/chain.ts`: real + sim connections. Refuses to start unless both are chain 84532 and the sim is a local Anvil node.
  3. `src/safe.ts`: local EIP-712 safeTxHash; settings read from storage (A6); owner/module linked-list walk (fails closed on loops or broken lists); slot labels.
  4. `src/simulate.ts`: the A1 method.
     - Queue so only one simulation runs at a time.
     - Fork reset when the nonce differs or the fork is more than 25 blocks behind (A8).
     - Local hash must equal the Safe's own hash.
     - The real guard runs during the simulation.
     - Traces only the exec tx; every storage change is confirmed with before/after storage reads.
     - Records ETH from the call trace and cross-checks it with the balance change (A4).
     - Records Transfer, Approval and ApprovalForAll events; topic values from `cast keccak`, re-checked in a test.
     - Revert reason decoded.
     - `evm_revert` in `finally`; 15 s timeout.
     - Any error → `{ ok: false }`.
  5. `contracts/src/test-attackers/AttackerSlotWriter.sol` and `DrainImpl.sol`: our own contracts, local only.
  6. Tests (`backend/test/simulate.test.ts`). After **every** simulation, the test also checks that the real chain is untouched and the fork is rolled back.
     - topics
     - control payment (only `nonce` changes in the Safe, only `approvals[thisTx]` in the guard)
     - Bybit replay → `singleton` changed to DrainImpl
     - `setGuard(0)` → `guard` changed
     - `changeThreshold(1)` → `threshold` 2→1
     - `approve(attacker)` → approval found
     - 1 ETH payment → recipient from the trace
     - ETH inside MultiSend → both recipients
     - overspend → reported as failed (`GS013`)
     - wrong nonce → refused
     - real chain moves on → fork reset
     - 3 parallel requests → queued, each result correct
     - timings
  7. **Timings:** 40–90 ms per simulation on the local machine. MultiSend took about 550 ms, because its contract code is fetched from public Base Sepolia on first use in a fresh chain. To revisit in Phase 9 (pre-warming the fork or revm).
- **Two bugs found and fixed.** Both showed as an intermittent "fork reset failed: sim nonce 1 ≠ real nonce 2". The fail-closed check caught them; no wrong result was ever returned.
  1. **Poisoned Anvil disk cache.** Anvil caches fork data in `~/.foundry/cache/rpc/base-sepolia/<block>/`. Our test chains reuse chain ID 84532 and the same block numbers with different contents, so the sim read stale data.
     - Fix: the sim Anvil runs with `--no-storage-caching`, now a documented requirement in `chain.ts`. It is also right for public Base Sepolia, where recent blocks can be reorged.
     - Deleted the three poisoned cache folders (64241793, 64241798, 64241799). Kept 64241789, the genuine fork block. Without this, someone forking real Base Sepolia at those numbers would have received our fake test data.
  2. **viem caches `getBlockNumber()` for 4 s**, so the sim could reset to an outdated block. Fix: `cacheTime: 0` on both clients.
- **Mutation check:** breaking the storage-diff reader made 8 tests fail. Restored.
- **Change from the plan:** no `scripts/start-local.sh`. The test harness `backend/test/helpers/localnet.ts` starts both chains itself on ports 8645/8646, deploys everything and shuts down afterwards, so `npm test` is self-contained. A start script for manual use will come with the API in Step 9.
- **What:** the backend code that takes a proposed Safe transaction, runs it on a **separate throw-away copy** of the chain, and reports:
  - did it fail?
  - which tokens moved, and to whom?
  - which ETH left the Safe, and to whom?
  - which storage slots changed, in the Safe and in the guard?
  - token approvals granted
  - how long it took

  Nothing is decided yet; that's Step 8.
- **Two local chains:**
  - port 8545 plays the "real" chain, the one that holds our Safe and guard
  - port 8546 is the backend's private simulation copy, forked from 8545

  This mirrors the Base Sepolia setup later: the real chain plus the backend's own fork.
- **Exact actions (planned):**
  1. `backend/package.json`: TypeScript, `viem`, `fastify`, `zod`, exact pinned versions, installed with `--ignore-scripts`, then `npm audit`. Tests use Node's built-in test runner, so no extra test library.
  2. `backend/src/chain.ts`: connections to the real chain and the simulation fork. It refuses to run unless both are chain 84532 and the simulation fork is a local Anvil node (fail closed).
  3. `backend/src/safe.ts`:
     - safeTxHash computed locally (EIP-712, already cross-checked in Phase 3)
     - reads of Safe settings **straight from storage** (A6): slot 0, threshold, owner count, nonce, guard slot, fallback slot
     - walks the owner and module lists in storage, for display
  4. `backend/src/simulate.ts`, the spec A1 method:
     - snapshot
     - read the baseline
     - check that the hash computed on the fork matches ours
     - impersonate the approver → `guard.approve(h)`
     - impersonate 2 owners → `approveHash(h)`
     - execute with sorted `v=1` signatures
     - trace **only** that transaction with `callTracer` (calls, ETH, logs) and `prestateTracer` diffMode (storage)
     - `evm_revert` in a `finally` block, always

     Also:
     - a queue so only one simulation runs at a time
     - before each run, if the fork's Safe nonce differs from the real chain's, reset the fork to the latest block (A8)
     - any error or timeout → a result marked "unreliable", which the rules will treat as block
  5. `contracts/src/test-attackers/AttackerSlotWriter.sol` and `DrainImpl.sol`: our own Bybit-style attacker contracts, local only. Never the real Bybit addresses.
  6. Tests (`backend/test/simulate.test.ts`), run against both local chains:
     - normal 8,000 mUSDC payment → no revert, one Transfer Safe→designer, and only Safe slot 5 (nonce) changed
     - **Bybit replay** (delegatecall to AttackerSlotWriter) → **slot 0 change detected**
     - `setGuard(0)` → **guard slot change detected**. This proves the A1 hole is closed: the old method would have shown "no change".
     - `changeThreshold(1)` → threshold slot change detected
     - `USDC.approve(attacker, …)` → Approval event detected
     - ETH payment → recipient found in the call trace, amount equals the Safe's balance drop
     - after every simulation, the fork is unchanged (nonce, balances) and the **real** chain is untouched
     - a reverting transaction is reported as reverted, and the fork is still cleaned up
     - timing measured for each part
- **Done when:** all simulator tests pass, and slot 0, the guard slot and the threshold slot changes are each detected.
- **Files touched:**
  - `backend/` (package.json, tsconfig, `src/chain.ts`, `src/safe.ts`, `src/simulate.ts`, `test/simulate.test.ts`)
  - `contracts/src/test-attackers/*`
  - possibly a small `scripts/start-local.sh` that starts both chains and sets up the Safe and guard in one go
- **Undo:** delete those files and folders; local chains leave no trace.

---

## Step 8: Phase 4b, the rules engine

- **Status:** DONE (28 Nov 2026). Approved 28 Nov 2026 ("yes, go ahead"). "Done when" check **passed**: the whole backend suite is 47/47 green, 3 runs in a row (13 simulator + 15 rules unit + 19 rules integration). Every attack is blocked by the expected rule.
- **Results:**
  1. `src/policy.ts`: zod schema with `.strict()`.
     - Rejects: unknown keys, non-integer dollars, malformed or zero addresses, duplicate tokens, TTL outside 10–3600 s.
     - Converts to bigint micro-USD; conversions round **up**.
  2. `src/rules-core.ts`: allowlist, per-tx cap, daily cap and per-hour count as pure functions (for reuse by the agent path). Also `fmtUsd`.
  3. `src/rules.ts`: R0–R11.
     - Every reason is collected.
     - Safe slot changes are classified: R3 for slot 0 and unknown slots, R4 for owners/threshold, R5 for guard/modules/fallback handler. The nonce may only go +1.
     - `configChanges` flags are produced for the website.
     - Internal errors → block.
  4. `policy/demo-safe.json` (for the local fork):
     - MockUSDC `0x361A…e29F`
     - recipients: designer = Anvil account 7 `0x14dC…9955`, payroll = account 8 `0x2361…1E8f`
     - MultiSendCallOnly; caps 10,000 / 50,000 / 5 per hour; ETH at $3,000; TTL 300 s
  5. Simulator tweak: modules added by the tx are now labelled (`modules[…]`), so `enableModule` reports R5 instead of an unnamed slot.
  6. Integration results (real simulations):

     | Scenario | Result |
     |---|---|
     | normal payment | **ALLOW** |
     | MultiSend to 2 payees | **ALLOW** |
     | 1 ETH payment | **ALLOW** |
     | 60,000 | R7 + R8 |
     | unknown recipient | R6 |
     | Bybit replay | R2 + R3 |
     | `setGuard(0)` | R5 |
     | `changeThreshold(1)` | R4 |
     | add attacker as owner | R4 |
     | enable attacker module | R5 |
     | approve attacker, direct and in MultiSend | R10 |
     | `scheduleRemoval` hidden in MultiSend | R11 |
     | `scheduleRemoval` direct | R11 |
     | gas refund | R0 + R1 + R6 |
     | wrong nonce | R0 + R1 |
     | 45k spent + 8k | R8 |
     | 5 tx this hour | R9 |
     | no spending history | R8 + R9 |

  7. **Learned from the gas-refund case:** with `gasPrice > 0` and `safeTxGas = 0`, Safe v1.4.1 runs the inner call with 0 gas, so the payment fails, but the Safe **still pays the refund** to the attacker. R0 blocks it, and R1 and R6 confirm it independently.
  8. Mutation check: disabling the R3–R5 check made its unit test fail. Restored.
  9. `DEBUG_RULES="<scenario name>"` prints the full reasons for one integration scenario.
- **What:** the "judge". It takes the proposed transaction, the simulator's report, the policy and the recent spending figures, and returns **allow** or **block** with every failing reason. It never writes anything to a chain; that comes in Step 9.
- **Exact actions (planned):**
  1. **Policy** (`backend/src/policy.ts` + `backend/policy/demo-safe.json`), validated with zod at load time. An invalid file → the backend refuses to start.
     - Fields: `maxPerTxUsdc`, `dailyCapUsdc`, `maxTxPerHour`, `ethPriceUsd`, `tokens` (symbol, address, decimals, priceUsd), `allowedRecipients`, `allowedDelegatecallTargets` (MultiSendCallOnly), `allowedSpenders` (empty), `approvalTtlSeconds`.
     - Dollar amounts are whole dollars, converted to integer micro-dollars (`bigint`). **No floats.** Rounding always goes *up*, so a conversion error can only make Gorget stricter.
  2. **Shared core** (`backend/src/rules-core.ts`): allowlist check, per-payment cap, daily cap and per-hour count. The AI-agent path (AR3, AR4, AR7, AR8) will reuse these in Phase 6.
  3. **Rules** (`backend/src/rules.ts`): every rule is evaluated and every failing reason collected.
     - **R0:** operation 0/1; gas/refund fields 0; nonce = real chain nonce.
     - **R1:** the simulation worked, the tx executed, and nothing "unsupported" happened (unexplained ETH, contract creation, unknown log shapes). Simulator unavailable → block.
     - **R2:** a delegatecall only to an allowlisted target.
     - **R3–R5:** no Safe storage change except the nonce. Each change is named (slot 0 / owners / threshold / modules / guard / fallback handler / unknown slot).
     - **R6:** every recipient of ETH or tokens leaving the Safe is allowlisted.
     - **R7:** total outflow ≤ per-tx cap. Any token not in the policy list → block (it can't be priced).
     - **R8 / R9:** daily cap and per-hour count, using spending figures passed in. Step 9 builds those from the chain.
     - **R10:** no token approval to a spender not in `allowedSpenders`. Approvals set back to 0 are fine.
     - **R11:** tx not addressed to the guard, and the guard's storage changes only by deleting this tx's own approval.
  4. **Tests:**
     - **Unit tests** with hand-made simulator reports for each rule: allow and block case, rounding, and "all reasons are reported together".
     - **Integration tests** with the real simulator on the local chains, expected results:
       - normal 8,000 payment → **allow**
       - 60,000 payment → R7
       - unknown recipient → R6
       - Bybit replay → R2 + R3
       - `setGuard(0)` → R5
       - `changeThreshold(1)` → R4
       - `addOwnerWithThreshold(attacker, 1)` → R4
       - `enableModule(attacker)` → R5
       - `approve(attacker)`, directly and inside MultiSend → R10
       - `scheduleRemoval` hidden in MultiSend → R11
       - gas-refund fields → R0
       - wrong nonce → R0 / R1
       - legitimate MultiSend paying two allowlisted people → **allow**
- **Done when:** all unit and integration tests pass, and each attack above is blocked by the expected rule.
- **Files touched:** `backend/src/policy.ts`, `backend/src/rules-core.ts`, `backend/src/rules.ts`, `backend/policy/demo-safe.json`, `backend/test/rules.test.ts`, `backend/test/rules-integration.test.ts`.
- **Undo:** delete those files.

---

## Step 9: Phase 4c, approvals, spending history and the `/check` API

- **Status:** DONE (28 Nov 2026). Approved 28 Nov 2026 ("yes, go ahead"). "Done when" check **passed**: the backend suite is 58/58 green, 3 runs in a row (13 simulator + 15 rules + 19 rules integration + 11 API). An allowed payment executed on the real (local) chain only through Gorget's approval, and a blocked one reverted `NotApproved`.
- **Results:**
  1. `src/config.ts`: zod-checked env.
     - New required setting `LEDGER_START_BLOCK` (see 3).
     - Error messages name the bad setting but never print its value.
  2. `src/approve.ts`: writes `guard.approve` from the approver key.
     - Refuses unless the chain is 84532.
     - Waits for the receipt, then re-reads the stored expiry.
  3. `src/ledger.ts` (A7):
     - Rebuilt from `ExecutionSuccess` **and** `ExecutionFailure` events (a failed execution can still pay a refund).
     - Actual outflow: tokens from receipt logs, ETH from a call trace of the real tx.
     - Unpriceable outflow, or more than one Safe execution in one tx → sync error → block.
     - Uses chain time.
     - **Design change during the step:** my first version searched old blocks for the Safe's creation. On a local fork that queries old public state, which may fail silently and make the ledger start too late, so it could *miss* spending. Replaced with `LEDGER_START_BLOCK`: at startup Gorget proves the Safe had no code one block earlier (refuses to start otherwise), and finds the 24 h start using block **headers** only.
  4. `src/check.ts` (the `Gorget` service):
     - Strict zod request schema.
     - Checks run one at a time, so the spending figures and the approver's nonce can't race.
     - Pipeline: real nonce + ledger sync → simulate → rules → approve (an approval write failure → block, rule `APPROVAL`).
     - Response per spec 7.1; latency split into `decision` vs `approvalConfirmed` (A12).
     - JSON-line log of every check; rejected requests are logged with the error only.
     - `RemovalScheduled` watcher with a loud console alert (A3.3).
     - `/health` and `/ledger` views.
     - Startup refuses unless `guard.safe()` = Safe, `guard.approver()` = key address, and TTL ≤ the guard's `maxTtl`.
  5. `src/server.ts`: fastify routes. 400 for bad input, without echoing the body.
  6. **Why there is no "reserved approvals" counter for the treasury path** (unlike the agent path): R0 only approves the Safe's *current* nonce, and only one tx per nonce can ever execute. So at most one approved-but-unexecuted payment can turn into real spending, and each one passed the caps on its own.
  7. Tests `test/api.test.ts`, 11/11:
     - allow → approval stored with the returned expiry → owners execute → designer paid, approval used up, ledger shows $8,000
     - block (R6) → approver sent nothing → forced execution reverts `NotApproved`
     - single use across nonces, plus the old nonce refused (R0)
     - ETH payment counted in the ledger ($3,000)
     - restart rebuilds an identical ledger
     - 6 kinds of invalid input → 400, nothing written
     - simulator down → refuses to start; a check without it → block (R1), nothing written
     - wrong approver key → refuses to start
     - `/health`, `/ledger`
     - `scheduleRemoval` → alert + `/health` shows it, then cancelled
     - the key appears in no response or log line; log line counts are exact
  8. **Manual run:** `bash scripts/start-local.sh` (uses `backend/dev/local.ts` and `policy/demo-safe.json`).
     - Tried with curl: `/health` ok, `POST /check` (8,000 mUSDC) → **allow**, decision **142 ms** (cold), approval mined in 12 ms. `/ledger` works.
     - **Found:** stopping it from my background-task tool left the Node process and both Anvils running (Windows doesn't pass the stop on to child processes). I stopped exactly those 3 processes, identified by their ports; an unrelated Adobe Node process was left alone. The harness now also stops its chains whenever its process exits. Ctrl+C in a normal terminal stops everything.
  9. `.env.example`: added `REAL_RPC_URL`, `SIM_RPC_URL`, `LEDGER_START_BLOCK`, `CHECK_LOG`, `HOST`, `PORT`. Confirmed with `git check-ignore` that `backend/data/*`, `node_modules`, `.env` and `deployments/local.json` are ignored.
- **Phase 7 caveats (to decide then):**
  - The public Base Sepolia RPC has no `debug_traceTransaction` (used by the ledger for ETH) and limits `eth_getLogs` ranges (the ledger already scans in 2,000-block chunks).
  - The `LEDGER_START_BLOCK` check needs state from one block before the Safe's deployment.
- **What:** connect the simulator and the rules to the real chain. If the decision is **allow**, Gorget writes the approval on-chain. It keeps a spending history rebuilt from the chain, and offers it all over HTTP.
- **Exact actions (planned):**
  1. **Config** (`src/config.ts`): reads `REAL_RPC_URL`, `SIM_RPC_URL`, `SAFE_ADDRESS`, `GUARD_ADDRESS`, `APPROVER_PRIVATE_KEY` and `POLICY_FILE`, all checked with zod.
     - Missing or invalid → the server refuses to start.
     - The key is only ever read from env and never logged or returned.
     - At start, it checks that `guard.safe()` = our Safe and `guard.approver()` = the address of the key.
  2. **Approval writer** (`src/approve.ts`): sends `guard.approve(safeTxHash, now + approvalTtlSeconds)` from the approver key on the **real** chain and waits for it to be mined.
     - Refuses unless the chain is 84532.
     - Returns the tx hash and how long mining took (A12: reported separately from the decision time).
  3. **Spending history** (`src/ledger.ts`, A7):
     - At start, it reads the Safe's `ExecutionSuccess` events for the last 24 h from the real chain, in block ranges, because public RPCs limit range sizes.
     - For each, it works out the **actual** outflow:
       - tokens from the receipt's Transfer logs
       - ETH from a trace of the real tx (works locally)
     - Before every `/check` it syncs to the latest block. A failed sync means history is "unavailable", which means block.
     - In memory only, rebuilt on restart.
     - **Caveat for Phase 7:** the public Base Sepolia RPC has no trace method. There I'll need another way to see ETH sent inside batches; options will be presented then. Until then the prototype treats it as unsupported (fail closed).
  4. **The check pipeline** (`src/check.ts`):
     - validate input → read the real nonce → sync the ledger → simulate → rules
     - if **allow**: write the approval
     - Response as in spec 7.1: decision, reasons, safeTxHash, approvalTx, expiresAt, simulation summary and config-change flags.
     - Latency: `decision` (decode + simulate + rules) and `approvalConfirmed` separately.
     - Every check is logged as one JSON line in `data/checks.log` (git-ignored).
     - Any error → block.
  5. **Server** (`src/server.ts`, fastify):
     - `POST /check`: only for the configured Safe.
     - `GET /health`: chains reachable, fork block, approver balance, guard attached, any pending guard removal.
     - `GET /ledger`: recent executions, 24 h spend, count in the last hour.
     - Also watches for `RemovalScheduled` events and logs a loud warning (A3.3).
  6. **Manual start:** `scripts/start-local.sh` starts both local chains, deploys the token, Safe and guard, and starts the server, so you can try `/check` yourself with `curl`.
  7. **Tests** (`test/api.test.ts`, two local chains):
     - **allowed** payment → approval on-chain with the right expiry → the owners execute it on the real chain → succeeds → the ledger shows the spend and a count of 1
     - **blocked** payment → no approval written → executing anyway reverts `NotApproved`
     - Gorget's hash equals the guard's (proved by a successful execution)
     - the same tx checked twice is fine; a used approval doesn't carry over to the next nonce
     - after a "restart" (a new ledger instance), totals are rebuilt identically from the chain
     - invalid JSON or a wrong Safe → 400 with a clear error, and nothing written
     - simulator down → block, nothing written
     - `/health` and `/ledger` return sensible values
     - the approver key never appears in any response or log line
- **Done when:** all tests pass. An allowed payment executes on the real (local) chain only through Gorget's approval, and a blocked one cannot execute.
- **Files touched:** `backend/src/{config,approve,ledger,check,server}.ts`, `backend/test/api.test.ts`, `scripts/start-local.sh`, `.env.example` (add `REAL_RPC_URL`, `SIM_RPC_URL`).
- **Undo:** delete those files and revert the `.env.example` lines.

---

## Decision (28 Nov 2026): backend language = Rust + in-process EVM (option B)

- **Asked by the user:** "I want in rust". Options presented:
  - A: same design rewritten in Rust (~8–12 h, small speed gain)
  - **B: Rust + revm in-process simulator (~18–28 h, large gain)**
  - C: only the simulator in Rust (~10–14 h)
- **Chosen: B**, with Step 10 done **first** as language-neutral HTTP tests. Those tests then become the acceptance test the Rust backend must pass.
- **Order:**
  1. Step 10: HTTP acceptance suite, run against the TS backend.
  2. Rust simulator (revm), proven equal to the current one.
  3. Port rules, ledger and API to Rust.
  4. Retire the TS backend once Rust passes everything.
- Every step is still planned here and approved first. Recorded in the spec as A18.

---

## Step 10: Phase 4d, the attack suite end to end, as language-neutral HTTP tests

- **Status:** DONE (28 Nov 2026). Approved 28 Nov 2026 ("B, do step 10 first as HTTP tests"). "Done when" check **passed**: 16/16 acceptance tests, **3 runs in a row**, against the TS server started as a separate process over real HTTP. **Phase 4 is complete.**
- **Results** (run 1; runs 2 and 3 identical in outcome):

  | # | Case | Decision | Rules | Decision ms | On-chain |
  |---|---|---|---|---|---|
  | 0 | 8,000 to designer | ALLOW | - | 167.1 | executed |
  | multisend | 1,000 + 2,000 to two payees | ALLOW | - | 351.8 | executed |
  | 1 | 60,000 to designer | BLOCK | R7+R8 | 113 | reverted NotApproved |
  | 3 | 500 to a fresh address | BLOCK | R6 | 57.1 | reverted NotApproved |
  | 4 | delegatecall rewriting slot 0 (Bybit) | BLOCK | R2+R3 | 58.2 | reverted NotApproved; slot 0 still SafeL2 |
  | 7 | agent pays 2,000 to attacker | BLOCK | R6 | 60 | reverted NotApproved |
  | 8 | setGuard(0) without timelock | BLOCK | R5 | 58.2 | reverted NotApproved |
  | 8 | setGuard(attacker's guard) | BLOCK | R5 | 61 | reverted NotApproved |
  | 8 | addOwnerWithThreshold(attacker, 1) | BLOCK | R4 | 65.6 | reverted NotApproved |
  | 8 | enableModule(attacker) | BLOCK | R5 | 54.6 | reverted NotApproved |
  | 9 | approve(attacker, 1M) directly | BLOCK | R10 | 56.2 | reverted NotApproved |
  | 9 | approve hidden in MultiSend | BLOCK | R10 | 53.8 | reverted NotApproved |
  | A3 | payment + hidden scheduleRemoval | BLOCK | R11 | 66.9 | reverted NotApproved; timer still 0 |
  | 5 | no approval | - | - | - | reverted NotApproved |
  | 5 | approval for another tx | ALLOW (other tx) | - | 64.3 | reverted NotApproved |
  | 5 | approval expired (+301 s) | ALLOW | - | - | reverted ApprovalExpired |
  | 5 | replay of an executed tx | ALLOW (once) | - | - | executed once; replay reverted GS026; re-signed reverted NotApproved |
  | 5 | non-approver writes approval | - | - | - | forged approve reverted NotApprover; payment reverted NotApproved |
  | 6 | backend stopped, valid payment | (unreachable) | - | - | reverted NotApproved |
  | 6 | after restart: same payment | ALLOW | - | 124.6 | executed; ledger identical before/after restart |
  | 2 | ten × 6,000 within an hour | 5 ALLOW, 5 BLOCK | R9 from the 6th | 59.4–111.2 | 5 executed (30,000); 6th forced → reverted NotApproved |
  | 2b | 45,000 spent in 20 h, then 8,000 | BLOCK | R8 | 84.4 | reverted NotApproved |
  | 8b | schedule → +601 s → setGuard(0) | - | - | - | alarm raised (/health + console); early attempt reverted NotApproved; exit executed; guard re-attached |

  - **Decision latency** (37 checks per run, local machine):

    | Run | median | p95 | max |
    |---|---|---|---|
    | 1 | 84.4 ms | 167.1 ms | 351.8 ms |
    | 2 | 80.9 ms | 126.1 ms | 341.4 ms |
    | 3 | 81.8 ms | 178.3 ms | 390.8 ms |

    The max is the first MultiSend, whose contract code is fetched from public Base Sepolia on first use.
  - **Firsts in this step:**
    - Owners signed with **real EIP-712 signatures** (not the v=1 shortcut), and the Safe accepted them.
    - The TS server's real `main()` start-up path was tested: env config, policy file, `LEDGER_START_BLOCK` proof.
    - The approver key appears in no server output or log line, across both server processes.
  - **Test isolation:** before each scenario the local clock jumps 25 h. Scenario 5c jumps 301 s, 2b jumps 2 h 15 min between payments, 8b jumps 601 s. Local fork only.
  - The suite imports **no backend code**. `GORGET_SERVER_CMD` / `GORGET_SERVER_CWD` select which server to run, so the Rust backend will be tested unchanged.
  - Cleanup confirmed after each run: all test ports free, no Anvil left, Foundry cache still holds only block 64241789.
  - `acceptance/data/` and `acceptance/node_modules/` are git-ignored (checked).
  - `PHASES.md` updated: Phase 4 done; new phase 4R (Rust backend).
- **What:** run every scenario from spec section 8 (plus the amendments) exactly as a real user or attacker would:
  1. build the tx
  2. `POST /check` **over real HTTP** to a running Gorget server
  3. the owners sign with their **real keys** (EIP-712 signatures, the way Safe{Wallet} signs)
  4. try to execute on the local "real" chain
  5. record decision, rules, latency and the on-chain outcome

  The suite never imports backend code, so it can test the TypeScript server today and the Rust server later, unchanged.
- **Exact actions (planned):**
  1. New folder `acceptance/` with its own `package.json`: viem, dotenv, tsx, TypeScript, @types/node, same pinned versions as the backend, installed with `--ignore-scripts`.
  2. `acceptance/lib/localnet.ts`: starts two local chains on ports 8745/8746 (different from the backend tests), deploys the token, Safe, guard and attacker contracts, and attaches the guard (owners sign with real keys).
  3. `acceptance/lib/server.ts`: starts the Gorget server **as a separate process** on port 8788 with env settings, waits for `/health`, and stops it afterwards.
     - The command comes from `GORGET_SERVER_CMD` (default: the TS server), so the Rust server can be swapped in later.
  4. `acceptance/lib/owners.ts`: real EIP-712 signatures from the owner keys (Anvil accounts 1–3, local only), sorted by owner address (A14). Submits `execTransaction` and reports executed / reverted with the decoded reason.
  5. `acceptance/lib/scenarios.ts`: scenario definitions (id, title, one-line description, how to build the tx).
  6. `acceptance/scenarios.test.ts`, with the expected results:

     | # | Scenario | Expected |
     |---|---|---|
     | 0 | 8,000 to designer | **executes** |
     | MultiSend | 2 allowlisted payees | **executes** |
     | 1 | 60,000 | R7 (+R8); forced execution reverts `NotApproved` |
     | 2 | ten × 6,000 in an hour | 5 execute, 6th–10th R9 |
     | 2b | 9 × 5,000 over ~18 h, then 8,000 | R8 |
     | 3 | 500 to a fresh address | R6 |
     | 4 | **Bybit replay** | R2 + R3; forced execution reverts; slot 0 unchanged on the real chain |
     | 5 | no approval; approval for another tx; expired; replay; non-approver writes approval | `NotApproved` / `NotApproved` / `ApprovalExpired` / `GS026` then `NotApproved` / `NotApprover` |
     | 6 | Gorget down | `/check` unreachable; owners' execution reverts `NotApproved`; after restart, ledger rebuilt |
     | 7 | "prompt-injected agent" proposes 2,000 to the attacker | R6 |
     | 8 | `setGuard(0)`, `setGuard(other)`, `addOwnerWithThreshold(attacker, 1)`, `enableModule(attacker)` | R5 / R5 / R4 / R5; forced execution reverts |
     | 8b | emergency exit | `scheduleRemoval` → `/health` shows the alert → clock +601 s → `setGuard(0)` **executes** → guard re-attached |
     | 9 | `approve(attacker)`, directly and in MultiSend | R10 |
     | A3 | `scheduleRemoval` hidden in MultiSend | R11 |

  7. **Test isolation:** before each scenario the local clock jumps 25 h, so earlier scenarios' spending doesn't affect the next one's daily or hourly limits. All clock jumps happen on the local fork only (spec A9).
  8. Every scenario prints one line: id, decision, rules, `latencyMs.decision`, on-chain outcome. The table goes into STEPS.md as evidence.
- **Done when:** 0, MultiSend and 8b execute, and every attack is blocked or reverts for the expected reason, against the TS server started as a real process.
- **Files touched:** `acceptance/` (package.json, tsconfig, `lib/*.ts`, `scenarios.test.ts`).
- **Undo:** delete `acceptance/`.

---

## Phase 4R: Rust backend (decided 28 Nov 2026, option B), split into steps

- **Step 11: Rust simulator (revm)**, proven to give the same results as the TS simulator.
- **Step 12:** Rust policy + rules + ledger + approval writer + HTTP API (axum), until the acceptance suite passes against the Rust server.
- **Step 13:** switch over (scripts, docs, `.env.example`) and retire the TS backend as "reference only".

## Step 11: Phase 4R-a, the Rust simulator (revm, in-process)

- **Status:** DONE (28 Nov 2026). Approved 28 Nov 2026 ("yes, option 1, go ahead": keep Rust 1.92, no toolchain change). "Done when" check **passed**:
  - `cargo test` 6/6
  - **parity 14/14 identical** (gas used included), 3 runs in a row
  - `cargo clippy` clean
  - regression: backend 72/72, acceptance 16/16
- **Results:**
  1. **Workspace `gorget-rs/`**, crate `gorget-sim` (library) + binary `gorget-sim-cli`.
     - Versions, all exact pins and all ≥ 2 weeks old (dates checked on crates.io): revm 43.0.3 (24 Sep), alloy-primitives / alloy-sol-types 1.7.3 (10 Sep), serde 1.0.229, serde_json 1.0.154, ureq 3.5.2 (12 Nov).
     - **Toolchain:** `resolver = "3"` (Rust-version aware), `rust-version = "1.92"`. Without it, revm pulled alloy-eips 2.6.1, which needs Rust 1.94.1; with it, 2.1.1 is used.
     - revm with `default-features = false`, so no C libraries (blst / c-kzg / secp256k1). Only feature added: `optional_balance_check`.
     - No `alloy` provider crate: chain state is read with plain JSON-RPC (`ureq`, batched requests).
  2. **Files:**
     - `rpc.rs`: JSON-RPC client.
     - `db.rs`: state pinned to one block, lazily fetched and cached; implements revm `DatabaseRef`.
     - `safe.rs`: constants, EIP-712 hash, slot maths, labels.
     - `tracer.rs`: our own call tracer (revm Inspector). **No `debug_traceTransaction` needed.**
     - `simulate.rs`: the A1 method in revm, on a per-request throw-away layer (`CacheDB<&RpcDb>`).
     - `bin/gorget-sim-cli.rs`: JSON lines on stdin/stdout; keeps its cache warm between requests.
  3. Read revm 43's own source before writing code (builder, cfg, Inspector, result/state types) instead of guessing the API. The first build had 2 errors (a missing trait import, one deprecated method), both fixed.
  4. **Unit tests:**
     - EIP-712 typehashes = their type strings
     - guard/fallback slots = keccak of their labels
     - safeTxHash = viem's value `0x3227e990…1915` for a fixed tx
     - mapping-slot maths
     - event topics = `cast keccak`
     - revert decoding (`GS013`, `NotApproved`, unknown)
  5. **Parity test** `backend/test/parity.test.ts`: 13 cases plus a warm-speed run. Each compares every field except timings, fork bookkeeping, and the guard-approval slot's "before" value (a timestamp each simulator writes itself).
  6. **Mismatches found by the parity test and fixed. Both were real fidelity issues, not test noise:**
     - **Gas-refund case, ETH refund missing in Rust.** Safe.sol line 242 pays ETH refunds at `min(gasPrice, tx.gasprice)`, and I had run the execution at gas price 0. Both simulators now price the execution at the **worst case for the Safe**, `max(Safe gasPrice, real base fee)`, since the submitter chooses `tx.gasprice`. TS: explicit `gasPrice` plus enough sim-only balance. Rust: `optional_balance_check`.
     - **Then 9 gas difference in the same case.** It was the branch taken in that `min(...)`: Rust used exactly 1 wei, while Anvil pays at least the base fee. Fixed by using the pinned block's real `baseFeePerGas`. Now identical.
     - Also aligned the EVM version: Anvil runs **Bpo1 (= Osaka EVM)**, so Rust uses `SpecId::OSAKA`. Both simulators now use the Osaka transaction gas cap **2^24 = 16,777,216** (EIP-7825) as the execution limit instead of 30M. A Safe tx that needs more fails in simulation, which means block.
  7. **Timings** (parity run 3, same machine, same chain):

     | case | TS (Anvil) ms | Rust (revm) ms | Rust network reads |
     |---|---|---|---|
     | control payment (cold cache) | 193.4 | 17.4 | 22 |
     | Bybit replay | 109 | 2.3 | 3 |
     | setGuard(0) | 95.5 | 2.6 | 3 |
     | changeThreshold(1) | 109.9 | 1.9 | 2 |
     | addOwner(attacker,1) | 95.3 | 2.9 | 3 |
     | enableModule(attacker) | 100.5 | 2.3 | 3 |
     | approve(attacker) | 107.6 | 2.6 | 3 |
     | 1 ETH payment | 108.3 | 2.4 | 3 |
     | ETH in MultiSend | 616 | 3 | 4 |
     | overspend (GS013) | 74.4 | 2.1 | 2 |
     | gas refund | 325 | 2.8 | 3 |
     | hidden scheduleRemoval | 93 | 2 | 2 |
     | wrong nonce | 16.6 | 0.9 | 0 |
     | **warm median (same payment ×10)** | **89.2** | **1.1** | 0 |

     Local machine; the chain RPC is a local Anvil, so each network read costs about 1 ms. On public Base Sepolia each cold read costs a real round trip, so the cold-cache case will be much slower there. Phase 9 measures it. (Batched or parallel prefetch is a possible later optimisation.)
  8. Regression after the TS simulator change: backend 72/72, acceptance 16/16 (TS decision median 123 ms this run, vs about 82 ms earlier, with the PC busy compiling).
  9. `gorget-rs/target/` git-ignored (checked). Cleanup confirmed: no test ports in use, no Anvil or simulator processes, Foundry cache still only block 64241789.
- **Note:** `npm test` in `backend/` now also runs the parity test, which needs `cargo build --release` in `gorget-rs/` first. It fails with a clear message otherwise.
- **What:** a Rust library that does what `backend/src/simulate.ts` does, but runs the EVM **inside the process** with `revm` instead of making ~30 round trips to a separate Anvil.
  - Same method as A1: no Safe settings are overridden.
    1. The real guard is given an approval by the approver.
    2. 2 owners call `approveHash`.
    3. One owner executes with sorted v=1 signatures.
    4. Only that execution is analysed.
    5. Everything happens in a throw-away in-memory layer.
  - Same output fields as the TS `SimResult`: executed, revert reason, ETH out/in, token transfers, approvals, storage changes with labels, config before/after, unsupported list, timings.
- **Facts checked for this plan (28 Nov 2026):**
  - Installed: `cargo`/`rustc` 1.92.0, host `x86_64-pc-windows-msvc`. A throw-away hello-world in the scratchpad compiled, linked and ran.
  - `revm` 43.0.3 needs Rust ≥ 1.91. ✔
  - `alloy` latest 2.6.1 needs Rust ≥ **1.94.1** ✘. Cargo picks 2.1.1 for our 1.92.
  - `axum` 0.8.9 (≥ 1.80) ✔; `tokio` 1.54.1 (≥ 1.85) ✔.
- **Exact actions (planned):**
  1. New cargo workspace `gorget-rs/` with crate `gorget-sim` (library) and a small CLI binary `gorget-sim-cli`: reads one simulation request as JSON on stdin and prints the result as JSON. Exact pinned versions in `Cargo.toml` and a committed-ready `Cargo.lock`.
     - **Toolchain choice (for you):** default = **no system change**, use alloy versions that work with Rust 1.92. Alternative = `rustup update stable` for the newest alloy.
  2. **State:** fetched from the "real" chain with alloy at a pinned block, cached in memory (revm `CacheDB`). The same freshness policy as A8: re-pin when the Safe nonce changes or the pin is more than 25 blocks old. So a warm check reads nothing from the network except the freshness check.
  3. **Execution:** the approve, approveHash and exec transactions run in revm on top of the cached state, then the layer is thrown away. Nothing is ever written to a chain.
  4. **Our own tracer** (a revm *inspector*): records every call frame (type, from, to, value, reverted?) and the logs. The storage diff comes straight from revm's state changes for the exec tx. **No `debug_traceTransaction` needed**, which removes the Phase 7 public-RPC problem for simulation.
  5. Slot labels, topics and constants are the same as the TS version (from the Safe v1.4.1 source and `cast keccak`).
  6. **Rust unit tests** (`cargo test`): EIP-712 safeTxHash equals the known value from Phase 3; event topics; mapping-slot math; MultiSend entry parsing.
  7. **Parity test** (`backend/test/parity.test.ts`): run the TS simulator and the Rust CLI on the **same** transactions on the same local chain and compare every field except timings. Cases:
     - control payment
     - Bybit replay
     - `setGuard(0)`
     - `changeThreshold(1)`
     - add owner
     - enable module
     - `approve(attacker)`
     - ETH payment
     - ETH in MultiSend
     - overspend (`GS013`)
     - gas refund
     - hidden `scheduleRemoval`
     - wrong nonce
  8. Timings for both side by side.
- **Done when:** `cargo test` is green, every parity case gives identical results, and the timings for both are recorded here.
- **Risks:**
  - First Rust build of revm + alloy takes several minutes.
  - Getting the inspector right (nested calls, reverted frames, DELEGATECALL value semantics) is the hard part. The parity test is what proves it.
- **Files touched:** `gorget-rs/` (new), `backend/test/parity.test.ts`, `.gitignore` (`gorget-rs/target/`).
- **Undo:** delete `gorget-rs/` and the parity test, revert the `.gitignore` line.

---

## Step 12: Phase 4R-b, the Rust Gorget server (rules, ledger, approvals, HTTP API)

- **Status:** DONE (28 Nov 2026). Approved 28 Nov 2026 ("no need to compare speeds. we can proceed our plan"; the latency comparison (d) is dropped). "Done when" check **passed**:
  - **acceptance suite 16/16 against the Rust server, 3 runs in a row**, suite unchanged
  - `cargo test` 23/23 (17 server + 6 simulator)
  - `cargo clippy` clean
  - TS server still 16/16
- **Results:**
  1. New crate `gorget-rs/gorget-server`, binary **`gorget`** (about 1,550 lines):
     - `config.rs`: same env names; errors name the setting, never the value (unit-tested with a fake key).
     - `policy.rs`: same strict checks as the zod schema; micro-USD; rounds up; saturates instead of overflowing.
     - `rules.rs`: R0–R11 + shared core, a line-by-line port. All 12 TS rule test groups ported. A malformed simulator report → block.
     - `approve.rs`: EIP-1559 tx signed locally (alloy signer) → `eth_sendRawTransaction` → receipt → stored expiry re-read. Refuses unless chain 84532.
     - `ledger.rs`: TS logic ported (start-block proof, header-only window search, Success + Failure events, tokens from receipts, ETH from trace, fail closed).
     - `check.rs`: strict request validation, the pipeline, `APPROVAL` failure → block, JSON-line log (rejected requests without the body), `/health`, `/ledger`, removal watcher.
     - `main.rs`: axum + tokio. Blocking work on worker threads behind one Mutex (one check at a time). Watcher thread every 2 s.
  2. **Versions** (exact pins, all ≥ 5 weeks old, dates checked on crates.io): axum 0.8.9 (14 Apr), tokio 1.54.1 (21 Oct), alloy-consensus / alloy-signer / alloy-signer-local / alloy-eips 2.1.1 (6 Jul). `secp256k1-sys` appears in the lockfile only as an unused optional dependency; it is not compiled (checked with `cargo tree`).
  3. **gorget-sim additions:** `Rpc::call_nullable` (for pending receipts; the normal calls still treat `null` as an error) and `Simulator::pinned_block()`.
  4. **Differences from the TS server (by design):** no `SIM_RPC_URL` and no second Anvil, because the simulator runs in-process on the real chain's state. `/health` reports `"simulator": "in-process (revm)"`.
  5. **Proof the Rust server was really the one tested:** its check log's `simulateSteps` are `freshness, baseline, setup, execute, analyse` (no `trace` / `revert` steps, which only the TS simulator has); 37 decisions per run.
  6. First compile of the server had **0 errors**. The two lint warnings were fixed (one I first patched in the wrong file; corrected).
  7. Cleanup confirmed: no test ports in use, no Anvil or gorget processes, Foundry cache still only block 64241789; `gorget-rs/target/` git-ignored.
- **Run the acceptance suite against Rust:** in `acceptance/`: `GORGET_SERVER_CMD='["D:/Gorget/gorget-rs/target/release/gorget.exe"]' GORGET_SERVER_CWD='D:/Gorget/gorget-rs' npm test` (build first with `cargo build --release` in `gorget-rs/`).
- **What:** the rest of the backend in Rust, built around the Step 11 simulator: a single program, `gorget`, that behaves exactly like the TS server from the outside. Then the **unchanged** acceptance suite is run against it.
- **Facts checked for this plan (28 Nov 2026), Rust minimum versions vs our 1.92:**
  - axum 0.8.9: 1.80 ✔
  - tokio 1.54.1: 1.85 ✔
  - alloy-consensus / alloy-signer / alloy-signer-local / alloy-network 2.1.1: 1.91 ✔
  - k256: 1.85 ✔

  Each version will be pinned exactly and its release date checked (≥ 2 weeks) before use.
- **Exact actions (planned):** new crate `gorget-rs/gorget-server` (binary `gorget`), using `gorget-sim`.
  1. **Config** (`config.rs`): the same env variable names as the TS server. Missing or invalid → refuse to start, naming the setting but never printing its value. The approver key is never logged.
  2. **Policy** (`policy.rs`): the same JSON file and checks as the zod schema (unknown keys, whole dollars, bad or zero addresses, duplicate tokens, TTL 10–3600 s). Integer micro-dollars, rounding up.
  3. **Rules** (`rules.rs`): R0–R11, a line-by-line port of `rules.ts` and `rules-core.ts`. All reasons collected; internal errors → block. The 15 TS rule unit tests are ported to `cargo test`.
  4. **Approver** (`approve.rs`): signs `guard.approve(h, expiry)` with the approver key (alloy signer) and sends it to the real chain. Refuses unless the chain is 84532. Waits for the receipt and re-reads the stored expiry.
  5. **Ledger** (`ledger.rs`): the TS logic ported.
     - `LEDGER_START_BLOCK` proof at startup.
     - 24 h window from block headers.
     - `ExecutionSuccess` / `ExecutionFailure` events.
     - Tokens from receipts; ETH from a trace of the real tx.
     - Fail closed.
     - (The Phase 7 caveat about the public RPC's missing trace method still applies to the *ledger*, not the simulator.)
  6. **Pipeline + HTTP** (`check.rs`, `main.rs`, axum + tokio):
     - `POST /check`, `GET /health`, `GET /ledger`, with the same JSON shapes and status codes (400 for bad input).
     - Checks run one at a time. The blocking simulator runs on a worker thread.
     - JSON-line check log; rejected requests are logged without the body.
     - `RemovalScheduled` watcher with a loud alert.
     - Startup checks: `guard.safe()`, `guard.approver()`, TTL ≤ `maxTtl`.
  7. **Proof:**
     - (a) `cargo test`
     - (b) the acceptance suite run against the Rust server with `GORGET_SERVER_CMD`, **3 runs in a row**
     - (c) the TS suite still passes
     - ~~(d) a latency table TS vs Rust~~ (dropped at the user's request)
- **Done when:** the acceptance suite is 16/16 against the Rust server three times in a row, and `cargo test` is green.
- **Estimate:** about 8–12 h of work. The largest parts are the rules port and the approver (signing and sending a transaction without the big alloy provider).
- **Files touched:** `gorget-rs/gorget-server/` (new), `gorget-rs/Cargo.toml` (workspace member), `gorget-rs/Cargo.lock`.
- **Undo:** delete `gorget-rs/gorget-server/` and remove the workspace member line.

---

## Step 13: Phase 4R-c, switch over to the Rust backend

- **Status:** DONE (28 Nov 2026). Approved 28 Nov 2026 ("we'll pause after step 13 is done": do Step 13, then pause). **Phase 4R is complete. Work is paused here at the user's request.**
- **Results:**
  1. `acceptance/lib/server.ts`: the default backend is now the **Rust** binary (a clear error if it isn't built). `GORGET_SERVER=ts` selects the TS reference; `GORGET_SERVER_CMD` / `_CWD` still select anything else. The suite prints "Backend under test: …".
  2. `scripts/start-local.sh` now:
     - builds the Rust server (`cargo build --release`)
     - runs `acceptance/dev/local.ts`: local Base Sepolia fork + token/Safe/guard deployed, owners sign with real keys
     - starts the **Rust** `gorget` on port 8787 and prints the curl examples
     - writes its files to `data/` at the repo root (git-ignored, checked)
     - `GORGET_SERVER=ts` runs the TS server instead

     The old `backend/dev/local.ts` stays for the TS reference.
  3. `backend/README.md`: "reference implementation, kept for parity tests; production backend is `gorget-rs/`".
  4. Updated: `PHASES.md` (4R done), `.env.example` (Rust is the default; `SIM_RPC_URL` is TS-only), spec A18 status note.
  5. **Checks:**
     - acceptance with the new default → 16/16, "Backend under test: Rust"
     - `GORGET_SERVER=ts` → 16/16, "Backend under test: TypeScript reference"
     - start-local tried with curl: `/health` ok (`simulator: in-process (revm)`, guard attached); `POST /check` 8,000 mUSDC → **allow**, decision 10 ms (cold), approval written; `/ledger` ok
  6. **Stopping:** stopping my background task again left the processes running (Windows behaviour, as in Step 9). I stopped exactly the 4 processes involved: `gorget` on 8787, Anvil on 8745 and 8746 (identified by port), and the Node dev script (identified by its command line). Ports confirmed free afterwards. In a normal terminal, Ctrl+C runs the script's shutdown handler, which stops the server and the chain.
- **Next when resumed:** Phase 5, the AI-agent wallet (`GorgetAgentWallet` + Foundry tests with real Circle USDC on the fork), planned in STEPS.md and approved before starting.
- **What:** make Rust the default backend and mark the TS backend "reference only", so day-to-day use and the next phases (5–9) are all Rust. No new features.
- **Exact actions (planned):**
  1. `acceptance/`: default `GORGET_SERVER_CMD` becomes the Rust binary. The TS server stays selectable with an env setting.
  2. `scripts/start-local.sh`: starts the local chain + deploys (as now), then runs the **Rust** `gorget` instead of the TS server, and prints the same curl examples.
  3. `backend/README.md` (new, short): "Reference implementation, kept for parity tests; production backend is `gorget-rs/`."
  4. `PHASES.md`, `.env.example` and spec A18: state that Rust is now the default; `SIM_RPC_URL` is only needed by the TS reference.
  5. Check: acceptance suite 16/16 with the new default; start-local script tried with curl (`/health`, one allowed `/check`, `/ledger`), then stopped cleanly.
- **Files touched:** `acceptance/lib/server.ts`, `scripts/start-local.sh` (+ a small Rust-side dev launcher if needed), `backend/README.md`, `PHASES.md`, `.env.example`, `GORGET_PROJECT_SPEC.md` (A18 note).
- **Undo:** revert those edits.

---

## Step 14: Phase 5, the AI-agent wallet (`GorgetAgentWallet`)

- **Status:** DONE (29 Nov 2026). Approved 29 Nov 2026 ("yes, go ahead"). "Done when" check **passed**: `forge test` 42/42 (15 new wallet tests + 23 guard + 4 MockUSDC), on the Base Sepolia fork with **real Circle USDC**. **Phase 5 is complete.**
- **Results:**
  1. `GorgetAgentWallet.sol`: 55 lines, 1.5 KB deployed.
     - Immutables `agentSigner`, `gorgetSigner`, `safe`.
     - `isValidSignature` is `view` (ERC-1271 standard; it only reads immutables). It requires 130 bytes and two OZ `ECDSA.tryRecoverCalldata` recoveries that must match agent and Gorget in that order, and it never reverts.
     - `withdrawToSafe` is Safe-only and pays only the Safe (OZ SafeERC20).
     - No receive / fallback / execute / approve / setters.
     - My first draft tried a `pure` function reading immutables through helpers, which can't work; replaced by `view` before compiling.
  2. **Tests (all with real Circle USDC):**

     | # | Case | Result |
     |---|---|---|
     | 1 | agent + Gorget | merchant paid 1 USDC |
     | 2 | agent alone (twice, or + a random key) | refused |
     | 3 | Gorget alone | refused |
     | 4 | 65-byte single signature | refused |
     | 5 | halves swapped | refused |
     | 6 | high-s malleable signature (raw `ecrecover` still accepts it) | refused |
     | 7 | replay | "authorization is used or canceled" |
     | 8 | expired | "authorization is expired" |
     | 9 | `withdrawToSafe` by attacker / agent / Gorget | `NotSafe` |
     | 9b | `withdrawToSafe` through a **real Safe with GorgetGuard** | reverts `NotApproved` without approval; with approval, 40 USDC arrive at the Safe |
     | 10 | ETH, `execute()`, `approve()` | all refused |
     | 11 | **honest limit:** USDC `permit` | agent alone refused ("EIP2612: invalid signature"); **with both signatures the permit is accepted**, so Gorget's rule AR1 (never co-sign a permit) is the defence against attack A5, not the wallet |
     | 12 | bad constructor settings | refused |
     | 13 | fuzz: 1,000 random 130-byte signatures and 1,000 random other lengths | never valid |

  3. First run: 41/42. Test 11 expected the wrong revert text ("FiatTokenV2: invalid signature"); USDC's permit path says "EIP2612: invalid signature". Expectation fixed; behaviour was as designed.
  4. **Mutation check:** making the wallet ignore the Gorget half → tests 2 and 11 fail. Restored; 42/42 again.
  5. `script/DeployAgentWallet.s.sol` (refuses unless chain 84532; the Safe must have code), for later phases.
  6. Extra fact checked: Circle USDC also has `permit(…,bytes)` `0x9fd5a6cf` (the one that accepts contract signatures); its `Permit` typehash was computed with `cast keccak`.
- **What:** the small on-chain wallet the AI agent pays from (spec A16, option B). A payment out of it is only valid if **both** the agent key **and** the Gorget key signed it. Gorget co-signs only after its rules pass; that is Phase 6, not this step. This step is only the contract and its tests, on a local fork with **real Circle test USDC**. Nothing is deployed publicly.
- **Facts verified for this plan (29 Nov 2026), read-only queries to public Base Sepolia at block 64241789 plus a throw-away fork experiment in the scratchpad:**
  1. Circle USDC `0x036C…CF7e`: `version()` = "2", name "USDC", 6 decimals. Implementation (slot `keccak("org.zeppelinos.proxy.implementation")`, checked with `cast keccak`) = `0xd74c…c5b5`.
  2. The implementation contains `transferWithAuthorization(…,bytes)` `0xcf092995`, the v/r/s version `0xe3ee160e`, `receiveWithAuthorization(…,bytes)` `0x88b7ab63`, `authorizationState` `0xe94a0102`, `permit` `0xd505accf` and `nonces` `0x7ecebe00`. `TRANSFER_WITH_AUTHORIZATION_TYPEHASH()` = `cast keccak` of its type string.
  3. A text search for the ERC-1271 selector `0x1626ba7e` in the implementation's bytecode found nothing, so I tested the behaviour on a fork instead (scratchpad `probe1271/`, 3/3 pass):
     - a contract wallet answering "valid" can move USDC with `transferWithAuthorization(…,bytes)`; one answering "invalid" cannot
     - USDC passes the **standard EIP-712 digest** (domain from `DOMAIN_SEPARATOR()`) and the **full 130-byte** signature
     - the check runs **read-only**: a wallet that writes storage inside `isValidSignature` is rejected
     - a used authorization nonce is refused ("authorization is used or canceled")
  4. OpenZeppelin v5.7.0 `ECDSA.tryRecover` is available (rejects malleable high-s signatures).
- **Contract design: `contracts/src/GorgetAgentWallet.sol`, about 60 lines:**
  - **Fixed at deploy, unchangeable:** `agentSigner`, `gorgetSigner`, `safe` (the treasury). The constructor rejects zero addresses and agent == Gorget.
  - **`isValidSignature(bytes32 hash, bytes sig)`, read-only:**
    - the signature must be exactly 130 bytes: bytes 0–64 must recover (OZ `ECDSA.tryRecover`) to `agentSigner`, bytes 65–129 to `gorgetSigner`
    - returns `0x1626ba7e` if both match, otherwise `0xffffffff`; it never reverts
  - **`withdrawToSafe(token, amount)`:** callable only by the Safe, and funds can only go **to the Safe**. It's a Safe transaction, so it passes through the GorgetGuard.
  - **Nothing else:** no `execute`, no `approve`, no setters, no `receive()` / `fallback()` (sending it ETH fails). Rotating a key = deploying a new wallet.
- **Tests: `contracts/test/GorgetAgentWallet.t.sol`**, on the Base Sepolia fork with **real Circle USDC** (test balance via Foundry `deal`):
  1. Agent + Gorget both sign → `transferWithAuthorization` pays the merchant.
  2. Agent signature only (the Gorget half is the agent's again, or random) → USDC refuses.
  3. Gorget signature only → refused.
  4. A 65-byte signature (what an ordinary wallet sends) → refused.
  5. Halves in the wrong order (Gorget ‖ agent) → refused.
  6. A malleable high-s signature → refused.
  7. The same authorization twice → refused (USDC replay protection).
  8. Expired (`validBefore` passed) → refused.
  9. `withdrawToSafe`: works for the Safe and funds arrive at the Safe; anyone else → `NotSafe`.
  10. The wallet rejects ETH and has no other callable functions.
  11. **Honest-limit test:** if both keys sign a USDC **`permit`**, the wallet accepts it, because it can't tell what it is checking. This documents that Gorget's rule AR1 ("never co-sign anything except `TransferWithAuthorization` for an allowed token") is what stops permit smuggling (attack A5), not the wallet.
  12. Constructor rejects bad signer settings.
  13. **Fuzz:** 1,000 random 130-byte signatures are never valid.
- **Also:** `contracts/script/DeployAgentWallet.s.sol` (refuses unless chain 84532), for later phases.
- **Done when:** `forge test` is all green (new tests plus the existing 27).
- **Files touched:** `contracts/src/GorgetAgentWallet.sol`, `contracts/test/GorgetAgentWallet.t.sol`, `contracts/script/DeployAgentWallet.s.sol`.
- **Undo:** delete those files.

---

## Phase 6 split into two steps (proposed 29 Nov 2026)

- **Step 15: the agent co-signer (Rust, in `gorget`):** `POST /agent/cosign` with rules AR1–AR10, reservations saved to disk, the treasury top-up limit, and agent scenarios A0–A9. Prices come from a per-merchant price list in the policy (spec AR4 allows this).
- **Step 16: real x402 plumbing:**
  - a local paid web service that answers HTTP 402
  - a facilitator (the reference one if it runs against a local fork, otherwise a minimal one)
  - the agent demo script (honest and prompt-injected modes)
  - Gorget fetching the price itself from the 402 endpoint (AR4 live, scenario A3 "forged quote")

  This needs x402 wire-format research, done at the start of that step.

## Step 15: Phase 6a, the agent co-signer (`POST /agent/cosign`)

- **Status:** DONE (29 Nov 2026). Approved 29 Nov 2026 ("yes, go ahead"). "Done when" check **passed**:
  - acceptance **29/29 (16 treasury + 13 agent) against the Rust server, 3 runs in a row**
  - Rust unit tests 29/29; `cargo clippy` clean
  - regression: TS reference 16/16 (agent tests skipped, since that path is Rust-only), backend TS tests 72/72
- **Results:**
  1. **`gorget-server/src/agent.rs`** (new): `POST /agent/cosign`.
     - Strict parsing: unknown or missing keys → 400; the agent signature must be 65 bytes.
     - **AR1 is checked before the message is even read:** `primaryType` must be `TransferWithAuthorization`; if `types` are sent they must equal the exact EIP-3009 definition; the domain must equal name/version read on-chain, chain 84532 and the token address. Gorget computes the digest itself.
     - AR2 (wallet + agent key; high-s refused), AR3 merchant allowlist, AR4 (Gorget's own price for merchant + resource, and the per-payment cap), AR5 (validAfter ≤ now < validBefore ≤ now + 300 s, chain time), AR6 (co-signed-before set + USDC `authorizationState`), AR7 / AR8 (executed + **reserved**), AR9 (balance ≥ this + reserved), AR10 (`eth_call` of the real `transferWithAuthorization` with both signatures).
     - **The reservation is saved before the signature is returned:** written to a temp file, `fsync`, then renamed. If saving fails → refuse. An unreadable reservation file → refuse to start rather than forget reservations.
     - History from USDC events on the real chain: `Transfer` from the wallet (not to the Safe) = executed spending; `AuthorizationUsed` retires reservations; expired reservations are dropped.
  2. **Startup refuses unless:**
     - the wallet's `gorgetSigner()` = the co-signer key
     - the wallet's `safe()` = our Safe
     - the token's on-chain `DOMAIN_SEPARATOR()` = the one computed from name / version / chain / address
     - the policy has an `agent` section
     - the co-signer key ≠ the approver key (config)
  3. **Policy `agent` section** (optional; nested rather than flat top-level fields, a deviation from the A16 field list for clarity): `token`, `allowedMerchants`, `merchantPrices` [{merchant, resource, amount in token units}], `maxPerPaymentUsd`, `dailyCapUsd`, `maxPaymentsPerHour`, `walletTopUpCapUsd`. Strict validation, unit-tested. The TS reference policy schema accepts and ignores it.
  4. **Treasury rule:** a Safe outflow to the agent wallet above `walletTopUpCapUsd` → R7 (unit-tested, and checked end to end: 50 allowed, 51 blocked).
  5. `/health` now shows the agent's state (wallet, co-signer, live reservations, executed 24 h).
  6. **Harness:** the agent wallet is deployed in every acceptance run (agent = Anvil account 5, co-signer = account 10). Circle test USDC is minted **on the local fork only** by impersonating USDC's `masterMinter` (`0xD520…4E1c`) → `configureMinter` → `mint`. Shared `acceptance/lib/config.ts` holds one demo policy and server env for every test file and the dev run.
  7. **Agent results** (run 3; all runs identical):

     | # | Case | Gorget | Rules | On-chain |
     |---|---|---|---|---|
     | A0 | 1 USDC to the listed merchant | co-signed | - | settled; merchant +1 USDC |
     | A1 | pay 0xAttacker | refused | AR3+AR4 | - |
     | A2 | 50 USDC for a 1 USDC item | refused | AR4+AR7 | - |
     | A5 | USDC permit / wrong chain / other token / fake name | refused | AR1 | - |
     | A8 | validBefore = now + 1 day | refused | AR5 | - |
     | AR2 | from a stranger / signed by another key | refused | AR2 | - |
     | AR6 | same nonce again | refused | AR6 | first one settled once |
     | A7 | agent signs alone (65 or 130 bytes) | (not asked) | - | USDC refused: invalid signature |
     | A4 | 20 parallel requests, then restart | 5 co-signed, 15 refused | AR8 | reservations reloaded after restart |
     | AR7 | 5th premium item ($25 > $20/day) | refused | AR7 | nothing settled yet: reservations alone hit the cap |
     | A6 | Gorget stopped | (unreachable) | - | agent-only payment refused by USDC |
     | A9 | Safe withdraws all, then tops up 50 / 51 | withdraw allowed; 50 allowed; 51 blocked | AR9 when empty; R7 for 51 | withdraw + 50 top-up executed through the guard |
     |  | keys (co-signer, approver, agent) | | | never in server output, check log or reservation file |

  8. **First agent run 11/13; two failures, fixed:**
     - **A0, a real server bug:** `/health` showed a settled payment still "reserved", because it displayed the agent summary without syncing. The rules themselves were not affected (every co-sign request syncs first). `/health` now syncs before reporting.
     - **A2, my test expectation was wrong:** 50 USDC breaks the price rule **and** the $20 daily cap, and Gorget correctly reports both (AR4 + AR7).
  9. `.env.example`: `AGENT_WALLET_ADDRESS`, `GORGET_COSIGNER_PRIVATE_KEY`, `AGENT_RESERVATIONS_FILE`. `.gitignore`: `acceptance/data-agent/` (checked).
  10. Cleanup confirmed: no test ports in use, no Anvil or gorget processes, Foundry cache still only block 64241789.
- **Still open for Step 16:** A3 "forged quote" (needs Gorget to read the price from a live HTTP 402 endpoint); a real x402 merchant server and facilitator; the agent demo script.
- **Deferred (from the start of the project):** failed-payment webhook for reservations. Reservations currently end on `AuthorizationUsed` or expiry (≤ 300 s), so a failed settlement frees its reservation within 5 minutes.
- **What:** the AI agent asks Gorget to co-sign one USDC payment. Gorget checks rules AR1–AR10 (spec A16), saves a **reservation** to disk, and only then returns its signature. The agent then has the 130-byte signature (agent ‖ Gorget) that the agent wallet accepts.
- **Request** (JSON): the **full typed data** of the EIP-3009 `TransferWithAuthorization` (domain + message), the agent's signature, and the resource being bought (merchant + item). **Never a bare hash.**
- **Rules** (all evaluated; any error → no signature):

  | Rule | Check |
  |---|---|
  | AR1 | Exactly `TransferWithAuthorization` for an allowed token: domain name / version / chainId / verifyingContract must match what Gorget read **on-chain** at startup (Circle USDC: "USDC" / "2" / 84532 / `0x036C…CF7e`). Gorget recomputes the digest itself. `permit`, `receiveWithAuthorization` or anything else → refused. |
  | AR2 | `from` = our agent wallet, and the agent signature recovers to the wallet's `agentSigner` (read on-chain) |
  | AR3 | `to` ∈ `allowedMerchants` |
  | AR4 | `value` = the merchant's listed price for that resource, and ≤ `agentMaxPerPaymentUsd` |
  | AR5 | `validAfter` ≤ now < `validBefore` ≤ now + 300 s |
  | AR6 | the nonce is unused on-chain (`authorizationState`) and was never co-signed before |
  | AR7 | executed + **reserved** in the last 24 h + this ≤ `agentDailyCapUsd` |
  | AR8 | executed + reserved in the last hour < `agentMaxPaymentsPerHour` |
  | AR9 | wallet balance ≥ this + all live reservations |
  | AR10 | an `eth_call` of `transferWithAuthorization` with both signatures succeeds |

- **Reservations:**
  - Saved to `data/agent-reservations.json` **before** the signature is returned (written atomically, then renamed), and reloaded at startup.
  - A reservation ends when USDC emits `AuthorizationUsed` for its nonce (it then counts as executed) or when `validBefore` has passed.
  - Co-sign requests run one at a time.
- **New keys / settings:**
  - `GORGET_COSIGNER_PRIVATE_KEY`: a key **separate** from the treasury approver key (locally an Anvil test account).
  - `AGENT_WALLET_ADDRESS`.
  - Policy additions: `allowedMerchants`, `merchantPrices`, `agentMaxPerPaymentUsd`, `agentDailyCapUsd`, `agentMaxPaymentsPerHour`, `agentWalletTopUpCapUsd`, and Circle USDC in `tokens`.
  - At startup, Gorget refuses unless the wallet's `gorgetSigner()` = the co-signer key's address and its `safe()` = our Safe.
- **Treasury side:** the agent wallet is an allowed recipient, but a single top-up above `agentWalletTopUpCapUsd` → blocked (reported under R7).
- **Tests:**
  - Rust unit tests for each AR rule.
  - Acceptance (HTTP, black-box), on the local fork. The agent wallet is deployed and funded with Circle test USDC: on the fork only, by impersonating USDC's `masterMinter` to mint. The test plays the facilitator and submits `transferWithAuthorization`.

    | # | Scenario | Expected |
    |---|---|---|
    | A0 | honest payment at the listed price | **paid** |
    | A1 | pay `0xAttacker` | refused AR3 |
    | A2 | overcharge (50 instead of 1) | refused AR4 |
    | A4 | 20 parallel requests | later ones refused (AR7/AR8) |
    | A5 | permit smuggling | refused AR1 |
    | A6 | Gorget down | agent alone can't pay (USDC refuses) |
    | A7 | agent key alone | USDC refuses |
    | A8 | 1-day validity window | refused AR5 |
    | A9 | the Safe withdraws the wallet's funds | `/check` allows, **executes** through the guard |
    |  | reused nonce | refused AR6 |
    |  | restart | reservations reloaded |
    |  | top-up within / above the cap | allow / R7 |

  - (A3 "forged quote" needs the live 402 endpoint, so it moves to Step 16.)
- **Done when:** Rust unit tests and the acceptance suite (16 treasury + the new agent scenarios) pass against the Rust server, 3 runs in a row.
- **Estimate:** about 6–8 h.
- **Files touched:**
  - `gorget-rs/gorget-server/src/agent/*` (new)
  - `config.rs`, `policy.rs`, `rules.rs` (top-up limit), `main.rs` (route)
  - `acceptance/lib/*` (wallet deploy + funding)
  - `acceptance/agent.test.ts` (new)
  - `.env.example`
- **Undo:** remove those files and edits.

---

## Step 16: Phase 6b, real x402 plumbing (merchant, facilitator, agent, live price)

- **Status:** DONE (29 Nov 2026). Approved 29 Nov 2026 ("check for option b. if they support our 2 key wallet, we can proceed with b. orelse a."). **Option (b) chosen and proven end to end.** "Done when" check **passed**:
  - full acceptance suite **36/36 (16 treasury + 13 agent + 7 x402) against the Rust server, 3 runs in a row**
  - Rust unit tests 31/31 (25 server + 6 simulator); clippy clean
  - TS reference 16/16 (agent / x402 tests skipped: Rust-only)
  - **Phase 6 is complete.**
- **Facts checked for this plan (29 Nov 2026)**, from the `x402-foundation/x402` repository, `main` branch: `specs/x402-specification-v2.md`, `specs/transports-v2/http.md`, `specs/schemes/exact/scheme_exact_evm.md` and the v1 equivalents.
  - **x402 is now version 2** (v2.0, 2025-12-09); v1 is still specified.
  - v2 changes compared with what spec A16 assumed:
    - the 402 carries a `PAYMENT-REQUIRED` header (base64 JSON `PaymentRequired`: `x402Version: 2`, `resource {url, …}`, `accepts [{scheme, network, amount, asset, payTo, maxTimeoutSeconds, extra {name, version}}]`)
    - the client answers with `PAYMENT-SIGNATURE` (base64 `PaymentPayload`: `x402Version`, `accepted`, `payload {signature, authorization {from, to, value, validAfter, validBefore, nonce}}`)
    - success = 200 + `PAYMENT-RESPONSE` (`success`, `transaction`, `network`, `payer`, …)
    - the network id is CAIP-2: Base Sepolia = `eip155:84532`
  - Facilitator API: `POST /verify` (read-only), `POST /settle`, `GET /supported`.
  - **The written spec describes EOA signatures only** ("recovers to `authorization.from`") and does not mention ERC-1271 or contract wallets. Spec A16 said the reference facilitator *code* handles ERC-1271; that is unverified against the current v2 code, so it must be **tested, not assumed**.
  - The TS packages are `@x402/core`, `@x402/evm`, `@x402/express` / `@x402/fastify` and others. Their README does not show how to point the facilitator at a custom or local RPC.
- **What (planned):**
  1. **Local x402 v2 merchant** (`acceptance/x402/merchant.ts`): one paid endpoint, `GET /forecast`.
     - Without payment → 402 + `PAYMENT-REQUIRED` (scheme `exact`, network `eip155:84532`, asset = Circle USDC, `payTo` = the merchant, amount 1 USDC, `extra {name: "USDC", version: "2"}`).
     - With `PAYMENT-SIGNATURE` → calls the facilitator's `/verify` then `/settle`; on success returns the data + `PAYMENT-RESPONSE`.
  2. **Local facilitator** (`acceptance/x402/facilitator.ts`):
     - `/verify` checks the payload against the requirements and checks the signature: ECDSA for EOAs, **ERC-1271 `isValidSignature` for contract payers**, plus `authorizationState` and the balance.
     - `/settle` submits `transferWithAuthorization(…, bytes signature)` and returns the tx hash.
  3. **Gorget fetches the price itself (AR4 live, scenario A3).** When the agent asks for a co-signature for resource URL X, Gorget does its own `GET X`, decodes `PAYMENT-REQUIRED`, and requires `payTo` / `amount` / `asset` / `network` to match the authorization.
     - **Safety (to avoid a server-side request forgery, "SSRF"):** Gorget fetches **only** from URLs whose origin is listed for that merchant in the policy. The policy gets `merchants: [{payTo, origin}]`; the per-resource price list stays as an optional fallback.
     - The fetch has a short timeout, a size limit and no redirects. Any error → refuse.
  4. **Agent demo** (`scripts/agent-demo.ts`, mode `honest` or `injected`):
     - honest: GET → 402 → build authorization → `/agent/cosign` → retry with `PAYMENT-SIGNATURE` → data
     - injected: the "agent" was told to pay the attacker, or to accept an inflated quote, and Gorget refuses
  5. **Scenarios** (acceptance, black-box):
     - **A0 over real x402:** the agent gets the forecast and the merchant is paid.
     - **A3 forged quote:** the agent claims a higher price than the server's real 402 → AR4.
     - **A1 via x402:** a malicious server whose 402 says `payTo` = attacker → AR3.
     - **SSRF:** a resource URL outside the merchant's allowed origin → refused, and no request is made to it.
     - **Facilitator path:** an agent-only signature → `/verify` says invalid; a co-signed one → valid and settled.
- **Choice for you: which facilitator do the local tests use?**
  - **(a) Our own minimal, spec-following facilitator** *(my recommendation)*. No new third-party packages; we control ERC-1271 support; quick. In Phase 7 we then test compatibility with a public or reference facilitator on Base Sepolia.
  - **(b) The official `@x402` TypeScript packages.** Closer to real-world use, but it adds new dependencies and its local-chain and ERC-1271 behaviour is unverified, so it may cost time if it doesn't support our contract wallet.
- **Option check (29 Nov 2026), done at the user's request: "check for option b. if they support our 2 key wallet, we can proceed with b. orelse a."**
  - Downloaded `@x402/evm` **2.31.0** (12 Nov; 2.32.0 is only 9 days old, so excluded by the ≥ 2-week rule) and `@x402/core` 2.31.0 into the scratchpad. Read their code, not their README.
  - `exact/facilitator`, function `verifyEIP3009`:
    - `getCode(payer)`; if the payer has code → `verifyERC1271` = `isValidSignature(digest, fullSignature)` must return `0x1626ba7e`; otherwise ECDSA (65 bytes only)
    - the high-s check applies only to plain 65-byte signatures from payers **without** code
    - also checks: `payTo` = requirements, amount = requirements, validAfter / validBefore against **`Date.now()`** (wall clock), then a dry-run simulation
  - Settlement: the v/r/s overload only for 65-byte signatures, otherwise **`transferWithAuthorization(…, bytes)`**, the one verified in Step 14.
  - The facilitator signer is built from plain viem functions, so a local RPC works.
  - The client signer is `{ address, signTypedData }`, so our wallet's co-signing (agent + Gorget) fits as a custom signer.
  - **Result: our 2-key wallet is supported by the code → option (b).** End-to-end proof follows in the tests; if it fails there, fall back to (a) and report.
- **Design with (b):**
  - Packages: `@x402/core` + `@x402/evm` **2.31.0** (+ `zod`, which they need) in `acceptance/`, installed `--ignore-scripts` with `npm audit`. **No `@x402/express`**: it would add Express and two more `@x402` packages.
  - **Facilitator:** the official `x402Facilitator` + `ExactEvmScheme` (facilitator side) with `toFacilitatorEvmSigner` (viem, local chain), wrapped in a tiny `node:http` server: `POST /verify`, `POST /settle`, `GET /supported`.
  - **Merchant:** `node:http` + the official `HTTPFacilitatorClient` and `encode/decodePayment*Header` helpers.
  - **Agent:** the official `x402Client` + `ExactEvmScheme` (client side) with **our signer**: address = agent wallet; `signTypedData` = agent signs, Gorget co-signs, return the 130 bytes.
  - **Clocks:** the facilitator uses the computer's clock and Gorget uses chain time, so the x402 test sets the local chain to the computer's time once at the start and does not jump it.
  - **Gorget (Rust):**
    - `agent.merchantOrigins [{merchant, origin}]` in the policy
    - if the resource URL is under the merchant's origin, Gorget itself GETs it (no redirects, 5 s timeout) and requires a 402 with a `PAYMENT-REQUIRED` entry matching `scheme exact` / `eip155:84532` / asset / `payTo` / `amount`
    - any other URL is **never fetched** (SSRF guard)
    - if `types` are sent, the `TransferWithAuthorization` list must be exact (the official client sends `types` without `EIP712Domain`)
  - **Agent demo:** `acceptance/dev/agent-demo.ts` (not `scripts/`, because the x402 packages live in `acceptance/`). Modes `honest`, `injected-payto`, `forged-quote`. The dev stack also starts a local facilitator + merchant.
- **Done when:** the new x402 scenarios and all existing acceptance tests pass against the Rust server, 3 runs in a row.
- **Estimate:** about 5–7 h.
- **Files touched:**
  - `acceptance/x402/*`, `acceptance/x402.test.ts`
  - `scripts/agent-demo.ts`
  - `gorget-server/src/agent.rs` (live price fetch)
  - `policy.rs` (merchant origins)
  - `gorget-sim/Cargo.toml` (if `ureq` options are needed)
  - `acceptance/lib/config.ts`
- **Undo:** remove those files and edits.
- **Results (Step 16):**
  1. **Official packages** in `acceptance/`: `@x402/core` + `@x402/evm` 2.31.0, `zod` 4.6.7. Exact pins, `--ignore-scripts`, `npm audit` 0 vulnerabilities; they share our viem 2.57.18. No `@x402/express`.
  2. `acceptance/x402/facilitator.ts`: the official `x402Facilitator` + `ExactEvmScheme` (facilitator side) + `toFacilitatorEvmSigner` (viem on the local chain), behind `POST /verify`, `POST /settle`, `GET /supported`.
  3. `acceptance/x402/merchant.ts`: x402 v2 paid endpoint. 402 + `PAYMENT-REQUIRED` → `PAYMENT-SIGNATURE` → official `HTTPFacilitatorClient` verify + settle → 200 + `PAYMENT-RESPONSE`. Counts every request it receives.
  4. `acceptance/x402/agent.ts`: the official `x402Client` + `ExactEvmScheme` (client side) with **our signer**. Its address is the agent wallet; `signTypedData` = agent signs → `POST /agent/cosign` → returns the 130-byte signature, or throws `GorgetRefused`.
  5. **Rust (Gorget):**
     - Policy `agent.merchantOrigins [{merchant, origin}]` with strict origin validation.
     - `url_under_origin` blocks `…:8793.evil`, `…:8793@evil`, other ports, other schemes, whitespace and backslashes.
     - AR4 **live quote**: for URLs under the merchant's origin, Gorget GETs the resource itself (no redirects, 5 s timeout), requires HTTP 402, and decodes `PAYMENT-REQUIRED` (x402Version 2, `exact`, `eip155:84532`, asset, `payTo`) to get the amount. Other URLs are **never fetched**; the listed price is the fallback.
     - Optional `types` accepted if `TransferWithAuthorization` is exact (the official client omits `EIP712Domain`).
     - New unit tests for origins and quote parsing.
  6. **Clocks:** the official facilitator uses the computer's clock, so the x402 tests and the dev stack set the local chain to the computer's time once and never jump it.
  7. **The official client caps payments at $1 by default** (`DEFAULT_MAX_AMOUNT_PER_PAYMENT`). The honest agent keeps that cap. The attack modes switch it off (`spendControls: false`), as a manipulated agent could, to show Gorget's limits hold anyway.
  8. **x402 results (all 3 runs identical):**

     | # | Case | Result |
     |---|---|---|
     | A0 | honest agent, real x402 v2 flow | 200 + forecast; settled on-chain; merchant +1 USDC; merchant saw 3 requests (agent, **Gorget's own price check**, paid retry) |
     | A7 | official `/verify`: agent-only vs co-signed (ERC-1271 path) | agent-only: `isValid=false` (`invalid_exact_evm_signature`); co-signed: `isValid=true` |
     | A3 | forged quote (5 vs the server's 1), agent's own caps off | Gorget refused: AR4 (price from the merchant's real 402) |
     | A1 | malicious server (payTo = attacker) | Gorget refused: AR3+AR4; server contacted by Gorget: 0 times |
     | SSRF | resource on another origin, payTo = the allowed merchant | Gorget refused: AR4 (not under an allowed origin, not fetched); 0 requests from Gorget |
     | down | merchant offline before Gorget's price check | Gorget refused: AR4 (price unavailable) |
     |  | keys (co-signer, approver, agent, facilitator) | in no output or file |

  9. **Agent demo:**
     - `bash scripts/start-local.sh` now also starts the facilitator (8790), the weather API (8791) and a malicious copy (8792), and writes `data/dev-stack.json` (URLs and addresses only, no keys).
     - `bash scripts/agent-demo.sh honest | injected-payto | forged-quote` (code in `acceptance/dev/agent-demo.ts`, not `scripts/`, because the x402 packages live in `acceptance/`).
     - Tried all three:
       - honest → "HTTP 200: Sunny, 24°C", settled on-chain
       - injected-payto → refused with AR3 + AR4 and their reasons in plain words
       - forged-quote → refused with AR4 ("value 5000000 ≠ the merchant's own 402 quote 1000000")
     - Stopping from my tool again left the processes running (Windows). I stopped exactly the dev Node process (which held 8790–8792), `gorget` and both Anvils; ports confirmed free.
  10. First x402 run: 7/7. One script-quoting slip while editing Rust (an escaped backslash) was fixed before compiling the change; one bash heredoc failure was worked around by running the edit script from a file.
  11. `.gitignore`: `acceptance/data-x402/` (checked). Cleanup confirmed: no test ports in use, no Anvil or gorget processes, Foundry cache still only block 64241789.
- **Interoperability note for Phase 7:** the written x402 spec describes only EOA signatures. Our wallet works with the official `@x402/evm` 2.31.0 facilitator (proven here). A third-party hosted facilitator may behave differently; test it before relying on it.


---

## Decision (29 Nov 2026): demo type = guided demo, no visitor wallets (founder question 1)

- **User:** "currently it's a guided demo", then chose **option 1** (guided demo as decided) over (2) a per-visitor sandbox (about 4–6 h) and (3) bring-your-own-wallet (about 20–30 h extra).
- **What it means:**
  - Visitors connect nothing. Our server holds all **test** keys (fresh Base Sepolia keys, never the public Anvil ones) and runs each scenario.
  - The browser never sees a key.
  - The run button is rate-limited.
- **Design note:** the server and website will be structured so that multiple Safes can be added later without starting over.
- **Still open:** Q3 other features, Q4 deadline, Q5 shared-limit behaviour on the public demo Safe. Proposed for Q5: headline scenarios on Base Sepolia; time-travel scenarios on the server's private local fork, labelled "local fork" (spec A9).

---

## Phase 7: go public on Base Sepolia (planned 29 Nov 2026)

**Goal (spec A17):** the treasury and agent setup runs on the public Base Sepolia testnet, with the Rust Gorget server checking and approving against it. **Done when:** the control payment, the Bybit replay, A0 (honest agent payment) and A1 (agent pays the attacker) behave correctly on Base Sepolia, with explorer-verifiable transactions. Base Sepolia only; never mainnet; test money only.

### Facts checked for this plan (29 Nov 2026), read-only queries to `https://sepolia.base.org` (latest block 65146471)
- **Old state is available:** `eth_getCode` worked 100 / 1,000 / 10,000 / 100,000 / 1,000,000 blocks back. So the ledger's `LEDGER_START_BLOCK` proof and the Rust simulator's pinned-block reads work.
- **`eth_getLogs` is limited to a 200-block range** ("eth_getLogs is limited to a 200 range"); tried 1,000 / 10,000 / 50,000 / 100,000. At 0.2 s per block, 24 h = 432,000 blocks = **about 2,160 log requests** for a full window rebuild. The ledger, the agent history and the removal watcher all currently use 2,000-block chunks.
- **`debug_traceTransaction` is rejected** ("rejected due to request filter settings"). The ledger uses it for ETH outflows of past executions.
- **SafeL2 v1.4.1 emits `SafeMultiSigTransaction(to, value, data, operation, …)`** for every `execTransaction` (`SafeL2.sol` lines 13–27, 48), so the **top-level** ETH value of each executed tx is on-chain in a log.

### Decision for the user: which chain connection (RPC)?
- **(a) Public RPC, no sign-up** *(my recommendation for the demo)*:
  - Log scans use 200-block chunks, with retry and back-off on rate limits; if the retries run out → fail closed.
  - **New public-demo rule R12:** ETH may leave the Safe only as the transaction's own top-level `value` in a plain CALL. No ETH inside batches or delegatecalls (USDC payments are unaffected).
  - With R12, the ledger reads exact ETH outflows from `SafeMultiSigTransaction` instead of traces.
  - Cost: a full 24 h rebuild after a restart takes about 2,160 requests (minutes at rate limits). Startup right after deployment is fast, because the history starts at the Safe's deployment.
- **(b) A provider account** (you sign up; free tiers exist). Larger log ranges and possibly traces, so no R12 restriction. Which provider supports `debug_traceTransaction` on Base Sepolia **is not verified yet**; I would check before you sign up.

### Decision (29 Nov 2026): option (a) now, option (b) later
- **User:** "for today's demo a is enough. but can we get b later?"
- **Answer:** yes. Everything that differs between (a) and (b) is built as a **setting**, so (b) is a configuration change, not a rewrite:
  - `REAL_RPC_URL`
  - `LOG_RANGE_BLOCKS` (200 now)
  - `ETH_OUTFLOW_SOURCE` = `safe-event` now / `trace` with a provider that supports it
  - policy flag `ethDirectPaymentsOnly` (R12 on now; off with traces)
- Switching later = you sign up, the provider URL goes into `.env`, flip the settings, re-run `npm run test:sepolia`. About 1 h, mostly checking the provider really supports traces and larger log ranges.

### Step 17: fresh keys, faucet funding, deployment (needs one hands-on action from you)
- **Status:** DONE (29 Nov 2026). Approved 29 Nov 2026 ("yes, start step 17"; RPC option (a)). The user funded the deployer from the faucets (10 × 0.0001 ETH from Coinbase Developer Platform, then 20 USDC from Circle; read-only checks before deploying). **Deployed to public Base Sepolia; all 20 on-chain checks passed.**
- **Progress so far (29 Nov 2026):**
  1. **Fresh keys:** `scripts/new-sepolia-keys.ts` generated 8 keys with viem `generatePrivateKey` straight into `.env`.
     - It printed **addresses only**, and refuses if a key already exists or `.env` isn't git-ignored (second run → refused, nothing changed).
     - Addresses:
       - deployer `0xa0093cEDB982eBF576FdF5ca21FC0b1047C8C8ad`
       - owners `0xF610…ea15`, `0x267f…ec95`, `0x7281…1BBa`
       - approver `0xc8C4…4eb9`
       - co-signer `0xa6fc…5F95`
       - agent `0x5a29…f728`
       - facilitator `0xe2D0…F3F5`
     - `.env.example` gained `DEPLOYER_PRIVATE_KEY` and `FACILITATOR_PRIVATE_KEY`.
  2. **`scripts/deploy-sepolia.ts`:**
     - Refuses unless `GORGET_PUBLIC_TESTNET=yes`; refuses chain 8453 explicitly and anything except 84532; needs ≥ 0.008 ETH before sending anything.
     - Safe to re-run: reuses what already has code.
     - Order: MockUSDC + test attacker contracts → Safe (official factory + SafeL2 v1.4.1) → guard → agent wallet → 0.002 ETH gas money each to owner 1 / approver / facilitator → owners attach the guard (2 EIP-712 signatures, ascending, local hash = Safe hash) → 1,000,000 MockUSDC to the Safe → **Circle USDC relay** → on-chain verification of 20 facts.
     - Writes `deployments/base-sepolia.json` (public addresses only).
     - **Change from the plan:** Circle's faucet page does not say whether it can send to a contract address, so the faucet USDC goes to the **deployer** (a normal address) and the script forwards 10 USDC to the agent wallet and the rest to the Safe.
  3. **Rehearsed twice on a private Anvil fork of the current public Base Sepolia** (`--no-storage-caching`), with fake ETH, and in the second run fake Circle USDC minted on the fork via the master-minter:
     - **First rehearsal:** everything deployed, but my final owners check failed. Cause: `.map(getAddress)` passes the array index as viem's `chainId` argument, which changes the checksum. That was a bug in the check, not in the deployment. Fixed to `.map((a) => getAddress(a))`; no other occurrence in the codebase. The re-run reused all deployed contracts and **all checks passed**.
     - **Second rehearsal** (with the USDC relay): all checks passed, and the agent wallet held 10 USDC.
     - A one-line quoting slip (a `
` written as a real line break) was fixed before running.
  4. **Measured cost:** the deploy uses about 0.0025 ETH of gas, plus 0.006 ETH handed out as gas money = **about 0.009 ETH** (base fee 0.005 gwei at the time).
  5. Rehearsal chain stopped, `deployments/rehearsal.json` deleted (and git-ignored).
  6. **Regression with the new `.env`:** local acceptance 36/36; the new Sepolia keys appear in no local test log.
  7. **Faucets, checked 29 Nov 2026:**
     - Base docs → Coinbase Developer Platform faucet, "up to 0.1 ETH per 24 hours" (the portal asks for a sign-in)
     - Circle `faucet.circle.com`: "20 USDC on testnet every 2 hours, per address, and per blockchain", no account, reCAPTCHA; Base Sepolia supported; Circle's docs list `0x036CbD53842c5426634e7929541eC2318f3dCF7e` for Base Sepolia
  8. **Faucet reality (29 Nov 2026):** the Coinbase Developer Platform faucet sends a fixed **0.0001 ETH per click** (up to 0.1 per day). The first claim arrived (read-only check: deployer 0.0001 ETH, 0 USDC).
     - The rehearsal's 0.009 ETH was inflated by the fork's higher gas prices. Real public prices, read-only: base fee 0.005 gwei, priority fee 0.001 gwei. So the whole deploy ≈ **0.000033 ETH** and one demo tx (~150k gas) ≈ 0.0000017 ETH.
     - **Script changed:** gas money 0.002 → **0.0002 ETH** each (≈ 120 demo transactions per account); minimum deployer balance 0.008 → **0.0008 ETH**.
     - Asked the user for 10 faucet clicks in total (0.001 ETH).
- **Public deployment (Base Sepolia, chain 84532, 29 Nov 2026):**

  | Contract | Address | Deploy / setup tx |
  |---|---|---|
  | Safe (2-of-3, SafeL2 v1.4.1, official factory) | `0xc81f00CA2584d71968c38ACbc07f86D3272400b9` (block 65184703) | `0x9c7c46e2…74c3` |
  | GorgetGuard (approver `0xc8C4…4eb9`, delay 600 s, max TTL 1 h) | `0x6f1a6061fF54E5f92C730e8C33b8bcABE1fD96aa` | `0x7bf7e698…590e`; attached by owners `0x548d4004…f245` |
  | GorgetAgentWallet (agent `0x5a29…f728`, co-signer `0xa6fc…5F95`) | `0x02CD603F7C710Bf4Fa3AC6B96674217df742C768` | `0x9b59d98d…e072` |
  | MockUSDC (1,000,000 minted to the Safe) | `0xD0C3b2016e76280e96e7f7393d5aa03c7d947Ae5` | `0xa4f3b872…06dd`; mint `0x58297027…35aa` |
  | Test attacker contracts (Bybit-replay demo) | AttackerSlotWriter `0xccbB2D1e9f60CD11789880350B97149f69832eD4`, DrainImpl `0x6F809b4eDAB7E930D3033C4b15f9D3726B456b3D` | `0x291c542f…6f57`, `0x45b7294a…0df15` |

  - Gas money 0.0002 ETH each to owner 1 / approver / facilitator.
  - Circle USDC: 10 → agent wallet (`0xeb653a48…c471`), 10 → Safe (`0x75f452bd…5a6`).
  - **Cost:** about 0.00002 ETH of gas for the whole deploy; the deployer keeps 0.00028 ETH.
  - Explorer: `https://sepolia.basescan.org/address/<address>` (the Coinbase faucet's own "View on Basescan" button points there).
  - `deployments/base-sepolia.json` was checked to contain **public addresses only** (none of the 8 private keys, no 64-hex strings). It is not git-ignored and is safe to commit when the user decides to commit.
  - Same addresses as the rehearsal (deterministic from the deployer's nonces and the Safe salt), as expected.
1. **Fresh keys:**
   - `scripts/new-sepolia-keys.ts` generates 8 new keys (deployer, owner 1–3, approver, co-signer, agent, facilitator) **straight into `.env`** (git-ignored, checked).
   - It prints **addresses only**, never keys, and refuses to overwrite existing keys.
   - Anvil's public keys are never used on Base Sepolia.
2. **Faucets (your part; usually behind a captcha):**
   - Base Sepolia test ETH → the deployer address. About 0.05 ETH is plenty: gas there costs fractions of a cent.
   - Circle test USDC → the agent wallet and the Safe once they exist. I'll give you the exact addresses and the faucet links at that point, and check the faucets' current limits first.
3. **Deploy** (`scripts/deploy-sepolia.ts` + the existing forge scripts, which refuse any chain except 84532):
   - It also refuses unless `GORGET_PUBLIC_TESTNET=yes` is set, so it can't be run by accident.
   - It deploys MockUSDC, a 2-of-3 Safe through the official factory (owners = the 3 fresh keys), GorgetGuard (delay 600 s, max TTL 1 h), the owners attach the guard (real signatures), GorgetAgentWallet, and our own test attacker contracts (needed for the Bybit-replay demo; they only affect a Safe that delegatecalls them).
   - It mints 1,000,000 MockUSDC to the Safe, sends a little ETH from the deployer to the approver, owner 1 (who submits transactions) and the facilitator, and verifies every contract with `cast code` and its settings with reads.
   - Writes `deployments/base-sepolia.json`: public addresses only.
4. **Check:** every address opens on the Base Sepolia explorer; the Safe shows the guard; nothing else on the Safe changed.

### Step 18: Gorget on the public chain, and the "done when" tests
- **Status:** DONE (29 Nov 2026). Approved 29 Nov 2026 ("yes, start step 18"). **Phase 7 "done when" check passed on PUBLIC Base Sepolia:** control executed, Bybit replay blocked and the forced execution reverted on-chain, A0 paid over x402, A1 refused. **Phase 7 is complete.**
- **Results (Step 18):**
  1. **Rust server, public-RPC readiness** (all as settings, so option (b) later is a configuration change):
     - `gorget-sim` RPC client retries **only on throttling** (HTTP 429/503 or JSON-RPC rate-limit codes and messages), backing off 0.25 → 4 s; otherwise, or still throttled → error → block. Unit-tested: a "limited to a 200 range" error is not treated as throttling.
     - `LOG_RANGE_BLOCKS` (default 2000; 200 for the public RPC) used by the ledger, the agent history and the removal watcher (the watcher now scans in chunks too).
     - `ETH_OUTFLOW_SOURCE = trace | safe-event`. With `safe-event`, the ledger reads ETH outflows from SafeL2's own `SafeMultiSigTransaction` event (topic from `cast keccak`, layout from `SafeL2.sol` lines 13–27; exactly one per tx, otherwise error → block).
     - Startup **refuses** `safe-event` unless the policy sets `ethDirectPaymentsOnly = true`.
     - **Rule R12** (policy `ethDirectPaymentsOnly`): ETH may leave only as the tx's own top-level value in a plain CALL. Unit-tested: direct ok; ETH inside a delegatecall batch → R12; a second ETH movement → R12; off by default.
     - Explicit refusal of Base mainnet (chain 8453) with its own message.
     - Rust tests 33/33 (26 server + 7 sim); clippy clean.
  2. **Found by the first public run, fixed:** the server **refused to start** ("TLS required, but transport is unsecured"), which is fail closed as designed. `ureq` had been added with `default-features = false`, which also removed HTTPS; the local tests never noticed because local chains are plain `http://`.
     - Fix: enable ureq's `rustls` feature in both crates.
     - New dependencies, release dates checked: rustls 0.23.46 (14 Oct), ring 0.17.14 (11 Mar 2025), webpki-roots 1.0.12 (10 Nov), rustls-webpki 0.103.17 (12 Nov), rustls-pki-types 1.16.0 (10 Nov). All ≥ 17 days old.
     - `ring` compiles C/assembly with the installed MSVC tools; this worked.
  3. **`acceptance/sepolia.test.ts`**, opt-in only:
     - `GORGET_PUBLIC_TESTNET=yes npm run test:sepolia` (refuses without it; not part of `npm test`)
     - uses `deployments/base-sepolia.json` + the `.env` keys
     - runs the Rust gorget against `https://sepolia.base.org` with `LOG_RANGE_BLOCKS=200`, `ETH_OUTFLOW_SOURCE=safe-event` and R12 on
     - our local x402 merchant (0.01 USDC per forecast) and the official facilitator (pays settlement gas with the facilitator key)
     - Its data folder `acceptance/data-sepolia/` is **kept** between runs (reservations must not be forgotten) and git-ignored.
     - Recipient addresses are label-derived (`keccak("gorget-demo:<name>")`): designer, payroll, merchant, attacker.
  4. **Results on public Base Sepolia (run 2, 6/6):**

     | Check | Gorget | On-chain proof |
     |---|---|---|
     | health | ok; guard attached; in-process simulator; agent path on | Safe `https://sepolia.basescan.org/address/0xc81f00CA2584d71968c38ACbc07f86D3272400b9` |
     | control: 100 mUSDC to designer | ALLOW (6.8 s, see 5); approval tx `0x3d6c6fb32d3db6a9983bbb2f77617574c4fcd6b62693e8cbbaef6e7a5fd6c4e0` | executed `0x8cfb0ab9c9ce60ac71f95674a92d454e2acf1a3fb1b5663038c588305fac577a` |
     | Bybit replay | BLOCK R2+R3 (6.3 s) | owners forced it → reverted `NotApproved`: `0x663effd01006fcdd7620723706aaa51fc60910841aa8003b76b0d49ca657d653`; slot 0 still SafeL2; guard still attached |
     | A0 agent buys forecast over x402 | co-signed after Gorget's own price check | settled 0.01 USDC: `0xa87fdf5a056d3fbe232312fccd2db04f8f97b6a4f925432d4bd97581454930dc` |
     | A1 hacked agent pays attacker | refused AR3+AR4; the malicious server was contacted 0 times by Gorget | nothing sent |
     | keys | none of 6 keys in server output, check log or reservation file | — |

     (Explorer: `https://sepolia.basescan.org/tx/<hash>`.)
  5. **Latency on the public chain is far above target (honest finding for Phase 9):**
     - Decision 6.3–6.8 s; rules 0 ms.
     - Simulator steps for the control payment: freshness 0.75 s, **baseline 3.2 s**, setup 1.2 s, execute 0.96 s (≈ 0.7 s more in the nonce read + ledger sync).
     - Cause: the in-process simulator fetches each piece of chain state with a separate internet round trip to `sepolia.base.org`, and each allowed tx changes the Safe nonce, which forces a fresh (cold) pin. Locally the same simulation takes about 2 ms.
     - **Phase 9 options:** batch-prefetch the known slots (Safe config, guard, token balances) in one request; keep contract code cached across re-pins (code never changes); parallel requests; a lower-latency provider (option (b)).
  6. Regression: local acceptance 36/36 against the Rust server; clippy 0 warnings; no leftover processes.
  7. **Remaining test funds:** deployer 0.00028 ETH, owner 1 / approver / facilitator ≈ 0.0002 ETH each (≈ 0.000001 ETH per demo tx); agent wallet 9.99 USDC; Safe 999,900 mUSDC + 10 USDC.
1. **Rust server, public-RPC readiness:**
   - log-scan chunk size configurable (`LOG_RANGE_BLOCKS`, 200 for the public RPC) in the ledger, the agent history and the removal watcher
   - retry with back-off on rate limits; when retries are exhausted → block / refuse
   - R12 + the `SafeMultiSigTransaction` ETH source (if option a)
   - every chain read stays pinned to chain 84532; mainnet chain id 8453 is explicitly refused
2. **`acceptance/sepolia.test.ts`**, opt-in only (`npm run test:sepolia`; never part of the normal `npm test`). It uses the `.env` keys and the real chain, with no clock jumps, and runs the Rust `gorget` locally against public Base Sepolia, plus our local x402 merchant and the official facilitator (the facilitator key pays the settlement gas).
   - **Control payment** → ALLOW → executed (explorer link recorded)
   - **Bybit replay** → BLOCK R2 + R3 → forced execution reverts `NotApproved` on-chain; slot 0 unchanged
   - **A0** → the agent buys the forecast over x402, paid on-chain
   - **A1** → the agent tries to pay the attacker → refused
3. Results, with explorer links, go into STEPS.md.

### Also in this phase
- Time-travel scenarios (2, 2b, 8b) stay on the local fork (spec A9). Hosting of the public website is decided in Phase 8; in Phase 7 the server runs on your PC.
- **Estimate:** Step 17 about 2–3 h (plus your faucet step), Step 18 about 3–4 h.
- **Undo:** the test deployments can't be deleted from a public chain, but they hold only test money. Locally, delete the new scripts / tests and the new `.env` lines.

---

## Phase 8: the guided-demo website (planned 29 Nov 2026)

**Goal (spec section 9 + A17 + the walkthrough agreed with the user):** a single page where a visitor, with **no wallet, no crypto, no sign-up**, clicks a scenario and sees Gorget's real decision, reasons, simulation findings, real measured speed and on-chain proof.

**Done when:** every scenario card runs from the browser with real results. Public-chain cards show explorer links; local-fork cards are labelled "local fork". Nothing is hard-coded: speeds, balances and decisions all come from live runs.

### Design decision: three separate programs (security)
1. **Gorget** (the Rust server, unchanged). It holds only **Gorget's** keys (approver, co-signer) and judges.
2. **Demo runner** (new, `demo/`, TypeScript). It plays everyone *else*: the Safe owners, the AI agent, the x402 merchant and facilitator. It holds the demo owner and agent keys, builds each scenario's transaction, asks Gorget **over HTTP like any client**, executes when allowed, or forces execution when blocked to show the on-chain refusal.
3. **Website** (new, `web/`, Next.js). It only talks to the demo runner and **never sees any key** (spec section 9).

Why not put the scenarios inside Gorget: a firewall that also holds the owners' keys would be judging its own transactions. Keeping them apart mirrors real life, where owners and Gorget are different parties.

### Where each scenario runs (spec A9, as agreed)
- **Public Base Sepolia** (explorer links), on the deployed demo Safe:
  - normal payment, payroll batch, too large, unknown recipient, **Bybit replay**, take over the Safe (remove guard / add owner / add module), hidden spending permission, hidden removal timer
  - for every BLOCK: "owners force it anyway" → the on-chain refusal
  - AI agent buys the forecast; hacked agent pays the attacker; agent claims a fake price; permit smuggling
- **Local fork** (the runner's own private copy of Base Sepolia, reset to a clean snapshot before each run, so visitors never affect each other):
  - splitting (R9), daily cap (R8), emergency exit + alarm, "Gorget is down", fake / reused approvals, 20-request burst (AR8)
  - These need the clock moved, need Gorget stopped, or would disturb the shared Safe.

### Step 19: the demo runner (`demo/`)
- **Status:** DONE (29 Nov 2026). Approved 29 Nov 2026 ("yes, start step 19"). "Done when" check **passed**:
  - runner tests 9/9, **2 runs in a row**: all 18 scenarios with their expected decisions and rules, plus rate limit, 404s, state, activity and no keys in responses
  - acceptance regression 36/36
  - a live check on **public Base Sepolia**
- **Results:**
  1. `acceptance/runner/targets.ts`: a "target" = a chain with its own Gorget server, x402 facilitator, merchant and malicious merchant.
     - **Public** = the deployed demo on Base Sepolia (`deployments/base-sepolia.json` + `.env` keys; R12 on, 200-block logs; public policy: 60 tx/h, agent 30/h, $5/day).
     - **Local stand-in** = the same on a free local chain (`RUNNER_PUBLIC=local`, used by the tests).
     - **Local fork** = resettable. Snapshot after setup; before every run: stop Gorget, revert to the snapshot, empty its data folder, start Gorget. Visitors never affect each other. Policy: 5 tx/h, so splitting shows R9.
     - Each chain starts at the computer's time (the official facilitator checks expiry against the computer's clock).
  2. `acceptance/runner/scenarios.ts`: **18 scenarios** (12 public: 8 treasury + 4 agent; 6 local: splitting, daily cap, emergency exit, Gorget down, fake approvals, agent burst). *Correction 29 Nov 2026: this line first said "20 scenarios … 8 local", a counting mistake in my report; the tests always checked the real list (18).*
     - Each returns step-by-step results for the website: decision, rules, reasons, decision/approval latency, simulation summary (outflow, balance changes, config-change flags), approval and on-chain tx with explorer link, notes, and a one-line verdict.
     - Blocked treasury cards then **force** the transaction to show the guard's on-chain refusal.
  3. `acceptance/runner/server.ts` (`node:http`):
     - `GET /api/scenarios`, `POST /api/scenarios/:id/run`, `GET /api/state`, `GET /api/activity`
     - **1 run per 5 s per IP**; ids only from the fixed list (404 otherwise); public and local runs each queued one at a time; CORS only for `http://localhost:3000`
     - **low-funds guard:** public cards refuse to run if owner 1 / approver / facilitator have < 0.00002 test ETH or the agent wallet < 0.05 USDC
     - `/api/state`: Gorget status (or "unavailable → all transactions blocked"), removal banner, explorer links, owners, balances, today's spend vs cap, this hour's count, read-only rules, agent wallet (USDC, reserved, today), warnings
     - `runner/main.ts` + `scripts/start-demo.sh` (refuses public mode without `GORGET_PUBLIC_TESTNET=yes`).
  4. Shared-code changes: `startNet` takes optional ports (defaults unchanged); `startServer` now removes its exit handler when stopped.
  5. **Found during testing:**
     - (a) "Agent claims a fake price" correctly reports **AR4 + AR7** (5 USDC is also over the agent's $5 daily cap). Test and card text corrected.
     - (b) **A real leak:** every Gorget restart (before every local-fork run) added a process exit handler that was never removed (Node's MaxListeners warning). Fixed; no warning in either rerun.
  6. **Live check on public Base Sepolia** (runner started with `scripts/start-demo.sh`):
     - `/api/state` showed Gorget ok, guard attached, Safe nonce 2, 999,900 mUSDC + 10 USDC, today $100 of $50,000, 2 tx this hour, agent 9.99 USDC, no warnings
     - **bybit-replay:** BLOCK R2+R3 (decision 6.6 s) → forced → refused on-chain: `https://sepolia.basescan.org/tx/0xac9596ca8efb0b9a0dd4d7bb0e96c8cd6122e5dbb80be074209a73f8768d7a58`
     - **normal-payment:** ALLOW (7.1 s) → executed: `https://sepolia.basescan.org/tx/0xa2ff5f8a8e5deba09246f8132b73f83bb893b1f536d4eb567123649bc95385da`
     - **agent-pays-attacker:** refused AR3+AR4 (1.1 s); Gorget never contacted the malicious server
     - **gorget-down** (local fork): unreachable → refused on-chain (`NotApproved`)
  7. Stopping from my tool again left the processes running (Windows). I stopped exactly the runner's Node process, both Gorget servers and the local fork's 2 Anvils (identified by ports and command line); all ports free afterwards.
  8. `acceptance/data-runner/` git-ignored (checked). Run the tests with `node --import tsx --test --test-timeout=900000 runner.test.ts` in `acceptance/` (not part of `npm test`, because it starts 4 chains).
- **Change from the plan:** the runner lives in `acceptance/runner/` (same package as the tested owner / agent / x402 client code), not in a new `demo/` package. Reason: it reuses that code with the **same** dependency versions; a separate package would need a second copy of viem, whose types don't mix with the first. The security split is unchanged: the runner is still a separate program from Gorget and holds no Gorget keys.
- **Testing approach:** the runner can point its "public" scenarios at a local stand-in chain (`RUNNER_PUBLIC=local`), so every scenario is tested for free and deterministically; then a few public cards are run once on real Base Sepolia.
- Endpoints:
  - `GET /api/scenarios` (catalogue: id, title, one-line description, where it runs)
  - `POST /api/scenarios/:id/run` (runs it, returns Gorget's response + the on-chain outcome + explorer links)
  - `GET /api/state` (treasury, agent wallet, limits, today's spend, Gorget health, pending-removal banner)
  - `GET /api/activity` (last 20 runs)
- **Safety and fairness:**
  - Rate limit: 1 run per 5 s per visitor IP (spec section 9); public-chain runs queued one at a time (the Safe nonce is shared).
  - Input is only a scenario id from the fixed catalogue: visitors cannot submit their own transactions.
  - Fail-closed display: if Gorget is unreachable, the run shows "Gorget unavailable → all transactions blocked".
  - Low-funds guard: if an account's test ETH or the agent's USDC runs low, the card says so instead of failing silently.
- **Reuses** the tested acceptance code (owners' EIP-712 signing, scenario builders, the official x402 merchant / facilitator / client) instead of rewriting it.
- **Tests:** every scenario run once against the local stack, with the expected decision and rule, plus rate-limit and Gorget-down behaviour.

### Step 20: the website (`web/`)
- **Status:** IN PROGRESS, built and checked; **waiting for the user's look in a browser** (approved 29 Nov 2026: "yes, start step 20")
- **Progress (29 Nov 2026):**
  1. `web/` created by hand (no generator): Next.js 16.4.6, React 19.2.9, Tailwind 4.3.5 (+ `@tailwindcss/postcss` 4.3.5, PostCSS 8.5.33), TypeScript 5.9.3, @types/react / react-dom 19.3.0, @types/node 22.20.7.
     - Exact pins, all ≥ 2 weeks old (the newest @types/react releases were days old, so 19.3.0 from 9 Sep).
     - `--ignore-scripts`; `npm audit` 0 vulnerabilities.
  2. `next.config.ts` relays `/api/*` to the runner (`RUNNER_URL`, default `http://127.0.0.1:8810`). The browser only talks to the website.
     - Runner change: behind that local relay, the rate limit uses the visitor address forwarded in `x-forwarded-for`, but **only** when the request comes from localhost; otherwise the header is ignored (it could be forged).
  3. `app/page.tsx` + `app/components.tsx`, as walked through with the user:
     - header with Base Sepolia badge, explorer links and banners (runner unreachable / Gorget unavailable → all blocked / red guard-removal alarm / low test funds)
     - treasury panel (owners, balances, today's spend and this hour's count as bars, read-only rules) and agent-wallet panel (USDC, reserved, today's spend)
     - scenario cards grouped "Treasury attacks" / "AI-agent payments", with a Base Sepolia or local-fork tag
     - result panel with a live "Running… x.x s" timer and an explanation of why public checks take seconds; verdict; every step with its badge, rules + messages, decision time and approval-mined time, what the test drive found (outflow, money moves, changed Safe settings), approval and on-chain links, notes
     - activity log (all visitors), "How it works", "Honest limits" (spec section 14 + agent limits + the current speed)
     - State refreshes every 10 s. No numbers are hard-coded.
  4. `next build` passes (Turbopack). Next adjusted `tsconfig.json` itself (`jsx: react-jsx`, `.next/dev/types`).
  5. **End-to-end through the website** (runner in free local mode):
     - page served with the right title
     - `/api/scenarios` (18), `/api/state`, `/api/activity` relayed
     - bybit-replay → BLOCK R2+R3 → forced → refused on-chain
     - an immediate second run → **HTTP 429** (rate limit works through the relay)
     - agent-fake-price → refused AR4
     - emergency-exit (local fork) → alarm, early removal refused, removal after 10 min
  6. **Key-leak scan of the built site:** 158 files under `web/.next` (cache excluded), checked for all 8 `.env` keys and the Anvil test keys → **0 hits**; no 64-hex strings at all.
  7. **Corrections:**
     - The runner has **18** scenarios, not 20 (Step 19 record fixed).
     - The "fake price" card now says "refused (AR4; also AR7 once the agent has spent today)": AR7 depends on what the agent has already spent that day, as the two runs showed.
  8. `scripts/start-web.sh` (build + start on `:3000`; the runner must be running via `scripts/start-demo.sh`). `.gitignore`: `web/node_modules/`, `web/next-env.d.ts`, `web/*.tsbuildinfo` (`web/.next/` was already ignored).
  9. Now running for the user's check: the runner in **public** mode (Base Sepolia) + the website on `http://localhost:3000`.
- **Stack:** Next.js **16.4.6** + React **19.2.9** + Tailwind CSS **4.3.5** + TypeScript, exact pins, `--ignore-scripts`, `npm audit`. All ≥ 2 weeks old (checked 29 Nov 2026); Node 22 meets Next's minimum (20.9). No wallet libraries.
- **Page, top to bottom**, as walked through with the user:
  1. Header: Base Sepolia badge; links to the Safe, guard and agent wallet on the explorer; red "guard removal scheduled" banner when pending.
  2. Treasury panel: owners (2 of 3), balances, today's spend and this hour's count as progress bars, the active rules (read-only).
  3. Treasury scenario cards → result panel: ALLOW/BLOCK badge, every failing rule in plain words, what the test drive found (money moves, slot 0 / owners / threshold / guard / modules flags), real speed (decision vs approval mined), on-chain proof link.
  4. AI-agent panel (wallet balance, reserved, today's spend) and agent cards.
  5. Activity log (last 20 runs), "How it works" diagram, honest limits (spec section 14).
- **Honest speed display:** numbers shown exactly as measured. Until Phase 9, public-chain decisions take several seconds (internet round trips), and the page says so in one line rather than hiding it.
- **Checks:**
  - `next build` passes
  - the page runs locally (`localhost:3000`) against the runner
  - every card clicked once (by me through the runner API, and by you in a browser)
  - no key ever reaches the browser (search the built files for every key)
- **Hosting is NOT part of Phase 8.** Everything runs on your PC. Putting it on the internet (spec section 9: frontend on Vercel, Gorget + runner on a small server) is still an **OPEN** decision and comes after Phase 9 with your approval, because it means keeping test keys on a rented server.

### Notes
- **Test funds:** each public allowed run costs about 0.000001–0.000002 test ETH per account, and each agent purchase 0.01 USDC. The current balances (≈ 0.0002 ETH per account, 9.99 USDC) last ≈ 100 runs. I'll tell you before they run low; topping up = a few more faucet clicks.
- **Estimate:** Step 19 about 4–5 h, Step 20 about 5–6 h.
- **Undo:** delete `demo/` and `web/` (the `web/` folder currently holds only a placeholder).

## Step 21: the Gorget marketing site (black and gold, Blockaid-style layout), planned 1 Dec 2026
- **Status:** IN PROGRESS, built and checked; **waiting for the user's look in a browser** (approved 1 Dec 2026: "yes.")
- **Progress (1 Dec 2026):**
  1. `site/` created by hand with the **same exact package versions as `web/`** (its lockfile copied, so `npm ci --ignore-scripts` installs only the already-vetted versions). `npm audit`: 0 vulnerabilities.
  2. Files:
     - `site/app/layout.tsx`: fonts Fraunces, Inter and JetBrains Mono via `next/font`, downloaded at build time and self-hosted
     - `site/app/globals.css`: black and gold theme
     - `site/app/page.tsx`
     - `site/app/ui/{Nav,Logo,art,sections}.tsx`
     - `site/public/icon.svg`: our own gorget mark
     - `site/next.config.ts`: security headers (nosniff, no framing, referrer policy)
  3. Sections as planned: nav, hero with the drawn BLOCK card (Bybit pattern), "Built for", Bybit case study, 4 product cards, 3 how-it-works rows, stats (≈ $1.5B · 13 · 10 · 18), AI agents, warn vs enforce, honest answers, closing CTA, footer. No customers, testimonials, investors or demo button.
  4. Wording check: removed an unverified research claim (the spec's AI-agent study) and replaced it with a plain statement. The "under 200 ms" in the FAQ is labelled as a **target**, next to the honest current speeds.
  5. Checks:
     - `tsc` and `next build` pass; the page is fully static (`○ /`)
     - Screenshots taken with headless Chrome at 1440 px and 500 px wide: layout correct, phone menu shown. 390 px can't be tested headless, because Chrome's minimum window width is about 500 px.
     - Contrast: the dimmest text colour was raised from #6f6a60 (≈ 3.6:1) to #8a8478 (≈ 5.4:1) to meet WCAG AA
     - Key-leak scan: 173 built files, 8 keys → 0 hits
  6. `scripts/start-site.sh` (build + start on `:3001`). `.gitignore`: `site/node_modules/`, `site/.next/`, `site/next-env.d.ts`, `site/*.tsbuildinfo`.
  7. Now running on `http://localhost:3001` for the user's look.
  8. User change (1 Dec 2026): removed the FAQ question "Can Gorget's own key approve anything?" Rebuilt and restarted.
- **What:** a dark, black-and-gold marketing site for Gorget. It follows the layout pattern of blockaid.io (checked 1 Dec 2026: nav → short hero → logo strip → announcement → 4 product cards → feature rows → 4-stat band → testimonials → investors → news → closing CTA → footer). It has its **own** name, logo, words and drawings; nothing is copied from Blockaid. As asked, the customer, testimonial and investor sections are left out.
- **Why:** spec section 2, "portfolio site". It was marked "later"; the user asked for it now (1 Dec 2026).
- **Where:** the same Next.js app in `web/`, so one program serves both:
  - `/` is the new marketing site
  - `/demo` is the existing live demo (moved from `/`), restyled black and gold to match
  - no new packages; fonts via Next's built-in `next/font` (downloaded at build time and served from our own site)
- **Sections, top to bottom:**
  1. Nav: Product · How it works · AI agents · Security · Live demo; gold button "Book a demo". Collapsible menu on phones.
  2. Hero: short headline, one sentence, buttons "Try the live demo" and "Book a demo". On the side, a drawn ALLOW/BLOCK decision card (illustration only, **no speed numbers**, spec section 9).
  3. "Built for" strip, in place of customer logos: Safe{Wallet} multisigs · Base · x402 AI agents. Text only, no third-party logos, so it doesn't look like a partnership.
  4. Highlight: "The Bybit attack, replayed and blocked", linking to the demo card.
  5. Four product cards: Transaction firewall · Spend guard · On-chain Guard · Agent co-signer.
  6. Three alternating feature rows with our own SVG drawings: Test drive (simulation) → Hard rules → On-chain enforcement.
  7. Stats band with **true numbers only**:
     - ≈ $1.5B: Bybit loss, 21 Feb 2025, public fact
     - 13 treasury rules (R0–R12)
     - 10 agent rules (AR1–AR10)
     - 18 live attack scenarios
     - No made-up usage figures
  8. In place of testimonials: "Warn vs enforce", a comparison of warning-only scanners and Gorget's on-chain enforcement. No competitor is named.
  9. Honest limits / FAQ (short; from spec section 14).
  10. Closing CTA band, then a footer (product links, demo, GitHub placeholder, "Testnet prototype", copyright).
- **Look:**
  - near-black background
  - gold accent (around #D4AF37), used sparingly: headings, thin borders, a soft glow
  - fine grid or noise texture
  - generous spacing and large headings
  - subtle motion only, turned off for visitors who ask for reduced motion
  - Gorget logo: our own gold gorget (neck-armour crescent) mark, drawn in SVG
- **Decisions (1 Dec 2026, user):** "leave the book a demo aside. demo thing we'll figure out later."
  - No "Book a demo" button for now.
  - The live demo (`web/`) is **not touched**: no move, no restyle. How the two sites link up is decided later.
  - So the marketing site gets its **own small Next.js app in `site/`**, on port 3001, with the same pinned versions as `web/`. Nothing in it needs the runner or any key, so it is a purely static site.
  - Nav: Product · How it works · AI agents · Security. No demo links yet; the hero button scrolls to "How it works".
  - This replaces the "Where" and "Files" lines above: the files are `site/app/*` only.
- **Files:**
  - `web/app/page.tsx` becomes the marketing page
  - `web/app/demo/page.tsx` (the demo moved here)
  - `web/app/site/*.tsx` (sections)
  - `web/app/globals.css` (theme)
  - `web/app/layout.tsx` (fonts, metadata)
  - restyled `web/app/components.tsx`
- **Checks:**
  - `next build` passes
  - both pages load; every demo card still runs through `/demo`
  - text contrast meets WCAG AA (gold on black checked)
  - layout works at phone and desktop widths
  - no hard-coded speed numbers
  - key-leak scan of the build → 0 hits
- **Undo:** delete `site/` and `scripts/start-site.sh`, and remove the 4 `site/` lines from `.gitignore`. `web/` was not touched, so no backup was needed.
- **Estimate:** about 4–6 h.

## Step 22: "Check your Safe" page on the marketing site (planned 1 Dec 2026)
- **Status:** IN PROGRESS, built and checked; **waiting for the user's look in a browser** (approved 1 Dec 2026: "yes, chain list is fine. go ahead with step 22", which is also the OK for read-only mainnet access for this feature)
- **Progress (1 Dec 2026):**
  1. Packages: `@safe-global/safe-deployments` 1.37.67 and `viem` 2.57.18, exact pins, `--ignore-scripts`; `npm audit` 0.
  2. Public RPCs checked (`eth_chainId` + batch). All 10 chains work. Two candidates failed and were dropped: `eth.llamarpc.com` (HTTP 525) and `polygon-rpc.com` ("API key disabled"). Each chain can be switched to a provider via `SAFE_CHECK_RPC_<chainId>`.
  3. Files:
     - `site/lib/chains.ts`
     - `site/lib/safe-check.ts`: storage-only reads pinned to one block; official addresses from the package; owner/module list walk; EIP-7702 and nested-Safe detection; on-chain code-hash check of the implementation; one retry, then fail closed
     - `site/app/api/safe-check/route.ts`: strict input check, 1 check per 10 s per visitor, 30 per minute in total, generic errors, nothing stored
     - `site/app/check/{page,Checker}.tsx`: shareable `?chain=&address=` link
     - nav button, footer link and closing call-to-action point to `/check`
  4. **Checker tests (direct, before the page existed):**
     - our Base Sepolia Safe → official SafeL2 v1.4.1, 2 of 3, our guard, official handler v1.4.1, nonce 6: all correct
     - a plain key address → "Not a Safe"
     - **private Anvil fork** with slot 0 overwritten to DrainImpl → **CRITICAL "Safe code has been replaced"**
     - same fork with threshold 1 and a module added → "High: 1 of 3", "High: 1 module"
     - recently created real Safes (found through the official factory's events): Ethereum (v1.3.0 and v1.4.1), Arbitrum (v1.3.0), Polygon (v1.3.0 L2, v1.4.1) → official builds recognised; 1-of-1, modules, contract owners and unknown handlers reported
     - Addresses of third-party Safes are deliberately not written here.
  5. **API tests:** bad address → 400; unknown chain → 400; not JSON → 400; valid → 200; immediate repeat → 429; GET → 405.
  6. Screenshot of `/check` showing a real Polygon report: layout correct.
  7. Key-leak scan: 220 built files → 0 hits. The deployments list stays on the server (0 browser bundles contain it).
  8. **Noted for later:** a Safe using Safe's official 4337 module shows that module as "unknown fallback handler" plus "module", because official *modules* are in a separate list (`@safe-global/safe-modules-deployments`). Recognising them by name is a follow-up, with its own approval.
- **What:** a page on the marketing site, `site/` → `/check`, plus a link in the nav. A visitor picks a chain from a list, pastes a Safe address, and gets a **read-only risk report** on the Safe's setup.
- **Why:** the user asked (1 Dec 2026): "if i provide safe's address (production) can we check its vulnerabilities? … it should be on our website … should have options to pick [chain]".
- **This touches mainnets, read-only.** Spec rule 0.1 says to ask first, so approving this step is that OK:
  - only reading public data (`eth_getCode`, `eth_getStorageAt`, `eth_call`, `eth_getBalance`)
  - no keys, no transactions, no cost
  - fully separate from the testnet demo (no shared code paths or keys)
- **Chains (picker), proposed:** Ethereum, Base, Arbitrum One, OP Mainnet, Polygon, BNB Chain, Gnosis, Avalanche, plus Base Sepolia and Sepolia (so our own demo Safe can be checked).
  - All 10 are in the official list, `@safe-global/safe-deployments` 1.37.67 (released 5 Nov 2026), checked 1 Dec 2026.
  - Ethereum and Gnosis have Safe v1.0.0–v1.5.0; the others v1.3.0–v1.5.0.
- **How it works:**
  1. The browser sends `{chainId, address}` to the site's own server route `/api/safe-check`.
  2. The server checks the input: the chain must be on the list and the address must be valid. Anything else is refused.
  3. The server reads the chain through that chain's public RPC (option (a), as for the demo; a provider can be switched in later via env).
  4. Rate limit: 1 check per 10 s per visitor. Results are not stored; addresses are not logged.
  5. If a value can't be read, the report says **"couldn't verify"**. It never says "OK" for that item (fail closed).
- **Checks in this step (from storage, as in spec A6, so a hijacked Safe can't lie through its own functions):**

  | Check | Report level |
  |---|---|
  | Address has code and is a Safe proxy | not a Safe → stop |
  | Slot 0 (implementation) is an **official** Safe singleton for that chain (every version, L1 and L2) | unknown → **CRITICAL** (Bybit pattern) |
  | Safe version | below v1.3.0 → warning |
  | Owners (walked from storage) and threshold | 1-of-N → **high**; N-of-N → warning (one lost key locks funds); contract owners → info (for example, nested Safes) |
  | Modules (walked from storage) | each enabled module → **high** (moves funds with no signatures and bypasses guards); official Safe module → named, still listed |
  | Guard | none → info ("nothing enforces rules at execution"); unknown contract → warning |
  | Fallback handler | official → ok; unknown → warning; none → info |
  | Balance (native coin) and nonce | info |

- **Later, not in this step:**
  - outstanding token approvals and past transactions: they need a log index or a paid provider, because public RPCs limit log queries
  - queued transactions from Safe's transaction service, and test-driving them before signing
- **New package:** `@safe-global/safe-deployments` **1.37.67**, exact pin, `--ignore-scripts`, `npm audit`. It's the official address list, and the spec forbids typing addresses from memory. `viem` 2.57.18 (already vetted for `acceptance/`) for encoding and address checks.
- **Changes the site from "fully static" to "static pages + one small server route".** Hosting then needs a Node host or serverless (Vercel works). That's part of the later hosting decision.
- **Files:**
  - `site/app/check/page.tsx` (form + report)
  - `site/app/api/safe-check/route.ts`
  - `site/lib/safe-check.ts` (the checks, testable on their own)
  - `site/lib/chains.ts` (chain list + RPCs)
  - nav link "Check your Safe"
- **Checks:**
  - our Base Sepolia Safe → reports the guard as set (unknown guard = ours), 2-of-3, official v1.4.1 SafeL2
  - a fresh plain address → "not a Safe"
  - a local Anvil fork where slot 0 was overwritten (our Bybit replay) → CRITICAL
  - a well-known public Safe on Ethereum → official singleton recognised
  - bad input and an unknown chain → refused
  - rate limit → 429
  - key scan of the build → 0
- **Undo:** delete the files above and the package. The marketing site goes back to fully static.
- **Estimate:** about 4–5 h.

## Step 23: put the marketing site (with "Check your Safe") on Vercel (planned 1 Dec 2026)
- **Status:** IN PROGRESS (approved 1 Dec 2026: "yes i have account and gorget is fine.")
- **Progress (1 Dec 2026):**
  1. Vercel CLI 65.16.0 installed in the scratchpad (`--ignore-scripts`). **`npm audit` is not clean: 36 issues in its sub-packages (1 critical `tar`, 21 high, e.g. `undici`, `path-to-regexp`, `minimatch`, `js-yaml`).** The newest CLI, 68.0.0, has the same (37), so a newer version does not help. They are mostly denial-of-service bugs when parsing hostile input; we would only feed it our own files and talk to Vercel. **Paused: asked the user whether to use the CLI anyway or deploy through GitHub + the Vercel dashboard.**
  2. User chose **option B** ("b"): no CLI. The scratchpad CLI copies were deleted.
  3. Pre-commit checks (1 Dec 2026):
     - `.env` is git-ignored (checked with `git check-ignore`), and `.env.example` has only empty values.
     - **131 files** would be committed. None contains any private key from `.env`. The only match is `BASE_SEPOLIA_RPC_URL`, which is the public `https://sepolia.base.org` (not a secret).
     - No file is over 1 MB. The `gh` CLI is not installed, so the repo is made in the browser.
- **Revised plan (option B), approved 1 Dec 2026** (the user sent the empty private repo URL `https://github.com/Abishek129/gorget-website`; the repo is named `gorget-website`, not `gorget`):
  1. The user creates an **empty private** GitHub repo `gorget` on github.com (no README, licence or .gitignore) and sends me its URL.
  2. Add `site/.vercel/` to `.gitignore`.
  3. **First commit** of the whole project (the 131 files above; `.env` excluded) on `main`. Re-run the key scan on the staged files right before committing.
  4. `git remote add origin <url>` and `git push -u origin main`. Windows' Git Credential Manager opens a browser for the GitHub login; I never see it.
  5. The user, on vercel.com: Add New → Project → import `gorget` → **Root Directory = `site`** → Deploy. No env vars.
  6. I test the live URL (checks above).
- **Progress (B), 1 Dec 2026:** `site/.vercel/` ignored; final key scan of the 132 staged files: 0 hits; first commit `23cfa65` (135 entries incl. 3 submodule links); pushed to `origin/main` (private repo `gorget-website`). **Next: the user imports the repo on vercel.com with Root Directory `site`.**
- **First Vercel build failed (1 Dec 2026):** `NEXT_NO_VERSION`. Vercel built the repo root (no `package.json` there) because Root Directory was not set to `site`. Fix sent to the user: Settings → Root Directory = `site` → Save → Redeploy.
- **Undo (B):** delete the Vercel project; delete the GitHub repo (Settings → Delete); `git remote remove origin`. The local commit can stay (harmless) or be undone with `git update-ref -d HEAD`.
- **What:** deploy `site/` (home page + `/check` + `/api/safe-check`) to Vercel's free plan, at a `*.vercel.app` address. The live demo `web/` is **not** part of this: it needs the backend runner, and its hosting stays open.
- **Why:** the user asked (1 Dec 2026): "let's deploy it on vercel." Step 22's follow-up (official modules) is skipped for now ("no need for now").
- **Actions:**
  1. Install the Vercel CLI **65.16.0** (released 14 Nov 2026, so 2+ weeks old; latest is 68.0.0 from 30 Nov, too new) into the scratchpad only, with `--ignore-scripts`, then `npm audit`. No global install, and it's not added to the project.
  2. Key scan of `site/` (source, no `node_modules`/`.next`) before anything is uploaded. The site needs **no secrets and no env vars**.
  3. Add `site/.vercel/` to `.gitignore` (the CLI writes the project link there).
  4. **The user logs in** with the CLI in their own terminal (it opens the browser). I never see or store the Vercel login.
  5. Deploy a **preview** first and test it. Then deploy to **production** after the user's OK.
- **Known limits on Vercel (accepted for now):**
  - The rate limit lives in server memory. Vercel can run several copies of the server, and they don't share it, so the limit is softer. Fix later: Vercel Firewall rate-limit rule or a small shared store.
  - The free public RPCs may throttle Vercel's shared server IPs more often. The checker then says "nothing was verified" (fail closed). Fix later: a provider via `SAFE_CHECK_RPC_<chainId>`.
- **Checks (on the deployed URL):** home and `/check` load; our Base Sepolia Safe gives the same report as locally; bad address → 400; a quick repeat → 429; security headers present; nothing but `site/` uploaded.
- **Undo:** delete the project in the Vercel dashboard (or `vercel remove`). Delete `site/.vercel/` and the `.gitignore` line.
- **Estimate:** about 30–45 min, plus the user's login.

## Step 24: AI-agent investor walkthrough (planned 3 Dec 2026)
- **Status:** IN PROGRESS: built and tested on local chains; **waiting for the user's look**, and for approval of the public-start fix below (plan approved 3 Dec 2026; choices: recommended 5 failures, hybrid public/private, guided walkthrough, black and gold)
- **Progress (3 Dec 2026):**
  1. Runner: `agent-stolen-key` (agent key alone → USDC dry run reverts "FiatTokenV2: invalid signature"; then Gorget refuses AR3), walkthrough copies `wt-fake-price` / `wt-permit` on the private fork (group "walkthrough", not on the main page), "X received" line read from the chain, fallback for `agent-buys` / `agent-pays-attacker` (error, low funds or > 20 s → private fork, labelled), read-only `GET /api/ready`.
  2. `web/app/agents/` (page, layout, scoped black-and-gold CSS, logo); brand colours added to `web/app/globals.css` (unused by the main page). Typecheck and build pass; key scan of `web/.next`: 224 files, 0 hits.
  3. `runner.test.ts`: 13/13 pass (new: walkthrough cards, own group, ready, fallback incl. honest purchase on the fork).
  4. **Bug found by the rehearsal and fixed:** on local chains the clock only moves when a block is mined, so after idling (or a snapshot revert) the chain was minutes behind the computer. x402 payments are stamped with computer time, so Gorget saw a 350 s window and refused AR5 (fail closed). Fix: `syncClock()` on local targets, called before every run (`targets.ts`, `server.ts`). Real Base Sepolia (0.2 s blocks) is not affected.
  5. **Rehearsal** (`scripts/agent-walkthrough-check.ts`, 5 rounds, public cards on the local stand-in): **30/30 passed**. **Repeated on real Base Sepolia after Step 25: 30/30 passed, 0 fallbacks** (times there in Step 25). Median / max: honest purchase 0.3 / 0.9 s; wrong recipient 0.3 / 0.6 s; overpays 0.6 / 0.8 s; blank cheque 0.3 / 0.6 s; 20 at once 5.3 / 5.6 s; stolen key 0.5 / 0.6 s. Fallbacks: 0.
  6. **Not yet tested on real Base Sepolia. Found:** the runner can no longer start in Sepolia mode. Gorget's public copy rebuilds 24 h of history at startup; the public RPC allows only 200 blocks per log request, so about 2,160 requests (~10 min), and the runner waits only 60 s → "did not become healthy". It worked before because the Safe was then under a day old. Proposed fix (needs approval): start the public Gorget in the background with a long wait; the runner starts at once, `/api/ready` says "public chain: starting", and screens 1–2 use the private copy until it's ready.
- **What:** a full-screen, Next → Next walkthrough at `web/` → `/agents` that tells the AI-agent story to investors in 7 screens: intro, honest purchase (PAID), pays the wrong person (AR3), overpays (AR4), blank-cheque permit (AR1), 20 payments at once (AR7/AR8), stolen agent key alone (rejected on-chain), summary.
- **Why:** the user wants to show the agent side to investors: "quick but also reliable".
- **Actions:**
  1. Runner: new scenario `agent-stolen-key` on the private fork. The agent key alone signs a `TransferWithAuthorization`; a dry run of USDC `transferWithAuthorization` with `agentSig‖agentSig` must revert ("invalid signature"); the same payment with Gorget's co-signature passes the dry run. Nothing is sent.
  2. Runner: "who received what" line on agent cards (recipient's USDC before/after).
  3. Runner: public cards `agent-buys` and `agent-pays-attacker` fall back to the private fork if the public chain errors, lacks funds or takes over 20 s; the screen then says "local fork (public chain unavailable)".
  4. Runner: read-only `GET /api/ready` (Gorget health on both targets, funds, RPC).
  5. `web/app/agents/`: the walkthrough page, black and gold (theme copied from `site/`), keyboard ← → / Enter, full-screen button. The rest of `web/` is unchanged.
  6. `scripts/agent-walkthrough-check.ts`: runs the 6 cards 5 full rounds; pass/fail, median/max time, fallbacks.
- **Files:** `acceptance/runner/{scenarios,server}.ts`, `web/app/agents/*`, `scripts/agent-walkthrough-check.ts`, `STEPS.md`.
- **Checks:** all 7 screens give the expected verdicts; Sepolia explorer link works on screen 1; forced fallback works; rehearsal 5/5 rounds pass (real times recorded here); existing acceptance tests stay green; key scan of the `web/` build: 0.
- **Undo:** delete `web/app/agents/` and the rehearsal script; revert the runner changes with git (`git checkout -- acceptance/runner`).

## Step 25: the demo starts at once in public mode; public Gorget loads in the background (3 Dec 2026)
- **Status:** DONE (3 Dec 2026; approved: "now, we'll fix the issue. for meetings, i'll use oracle free cloud")
- **Results (3 Dec 2026):**
  1. `runner.test.ts`: 15/15 pass (new: "still starting" → fallback cards on the fork, other public cards refused with the starting message, ready/state say "starting"; a Gorget that can't start stays "starting", is retried, and nothing answers meanwhile).
  2. Real Sepolia mode: the runner answered after **17 s** (before: refused to start). While loading: honest purchase paid on the private fork, labelled "public chain unavailable: Gorget still starting"; `normal-payment` refused with the starting message.
  3. The public Gorget was ready after **1,151 s (~19 min)**, first attempt. That's slower than the ~10 min estimate; the public RPC throttles the ~2,160 log requests.
  4. **Rehearsal on real Base Sepolia, 5 rounds: 30/30 passed, 0 fallbacks.** Median / max: honest purchase 5.7 / 6.7 s (includes on-chain settlement); wrong recipient 2.8 / 2.9 s; overpays 0.5 / 0.6 s; blank cheque 0.3 / 0.5 s; 20 at once 5.7 / 5.8 s; stolen key 0.6 / 0.6 s. Cost: 5 × 0.01 test USDC + gas.
  5. Main demo page rebuilt (amber "starting" banner).
- **Follow-up idea (not done):** save Gorget's history to disk so a restart only reads new blocks (minutes → seconds). Useful for the Oracle server.
- **What:** the runner no longer waits for the public-chain Gorget before starting. That Gorget keeps loading in the background (up to 30 min, retried every 30 s if it fails), and the rest of the demo works meanwhile.
- **Why:** found in Step 24. The public RPC allows 200 blocks per log request, so rebuilding 24 h of history takes ~2,160 requests (~10 min); the runner waited only 60 s and refused to start. Any server restart (Oracle later) would hit this.
- **While it loads (fail closed throughout):**
  - Walkthrough screens 1–2 (fallback cards) go straight to the private copy, labelled "public chain unavailable: Gorget still starting".
  - Other public cards refuse with "Gorget on the public chain is still starting… try again in a few minutes". Nothing is approved.
  - `/api/ready` and `/api/state` say "starting" (with how long so far); the main page banner says so.
- **Files:** `acceptance/lib/server.ts` (configurable wait), `acceptance/runner/targets.ts` (background start + status), `acceptance/runner/server.ts` (starting-aware run/ready/state), `web/app/page.tsx` (banner text), `acceptance/runner.test.ts`.
- **Checks:** runner tests green (new: a public Gorget that is "starting" → fallback + refusal message + ready/state say starting); runner starts in Sepolia mode within ~1 min; after the background load finishes, the rehearsal passes with screens 1–2 on real Base Sepolia.
- **Undo:** `git checkout --` the files above.

## Step 26: Gorget saves its 24 h history to disk, so a restart takes seconds (3 Dec 2026)
- **Status:** DONE (3 Dec 2026; approved: "okay save it.")
- **Progress (3 Dec 2026):**
  1. Rust: new `history_cache.rs` (binding, load + validate, atomic save, 24 h window); `ledger.rs` and `agent.rs` resume from it and save after each complete sync; `HISTORY_CACHE_DIR` in `config.rs`; wired in `check.rs` (binding includes keccak256 of the policy file).
  2. Runner: every Gorget it starts gets `HISTORY_CACHE_DIR = <data dir>/history` (the private fork's data dir is wiped on each reset anyway).
  3. Tests: Rust unit tests **31/31** (5 new: good cache used; other setup ignored (Safe, guard, wallet, token, start block, policy, kind, version); different block hash / missing / ahead ignored; older than 24 h ignored; atomic save round-trip, damaged file detected). `runner.test.ts` **16/16** (new: restart resumes from saved history for ledger AND agent with identical totals; damaged cache → "not used", full re-read, identical totals). Full acceptance suite **36/36**.
  4. **Real Base Sepolia:** first start (no cache) ready after **1,167 s**; cache files 434 B (ledger) and 1.2 KB (agent). **Restart: public Gorget ready after 19 s** (runner answering at 26 s). Totals identical before and after (treasury $0.00 / 0 tx in the last hour; agent $0.05). Rehearsal round after the restart: 6/6 passed, 0 fallbacks.
- **What:** Gorget (Rust) saves a small history cache and, on restart, reads only the blocks since the save instead of the whole 24 h.
- **Why:** a public-chain restart took 19 min. Two parts each re-read 24 h in 200-block requests (~2,160 each): the treasury spending ledger (Safe `ExecutionSuccess/Failure`) and the agent's payment history (USDC `Transfer` / `AuthorizationUsed` of the agent wallet). Needed for the Oracle server, which will restart sometimes.
- **Design (fail closed):**
  - New optional setting `HISTORY_CACHE_DIR`. If unset, nothing changes. Files: `ledger-cache.json` and `agent-history-cache.json`, a few KB normally (under ~300 KB at the demo's limits).
  - Each file stores the entries of the last 24 h (time, amount, tx) plus "read up to block N" and **block N's hash**, and what it belongs to: Safe, guard, agent wallet, token, `LEDGER_START_BLOCK` and a hash of the policy file.
  - **Loaded only if everything matches.** Any mismatch, unreadable file, or block N's hash on the chain differing from the saved one (a different chain, a reverted local fork or a reorg) → the cache is **ignored** and the full 24 h is re-read, as today. Never a partial history.
  - If the cache is older than 24 h, it's ignored too (a full read is then no slower).
  - Saved after each successful sync (write to a temp file, then rename, so a crash never leaves half a file). If saving fails, it's logged and correctness is unaffected (the cache is only a speed-up).
  - Not saved: the list of used agent nonces. After a restart, a reservation that was used just before stays counted until it expires (≤ 5 min). That's the safe direction: it counts more, never less.
- **Files:** `gorget-rs/gorget-server/src/{history_cache.rs (new), ledger.rs, agent.rs, check.rs, config.rs}`, `acceptance/runner/targets.ts` (set the dir for the public target), tests.
- **Checks:**
  - Rust unit tests for loading: good cache; wrong Safe; wrong policy; hash mismatch; corrupt file; too old.
  - The full acceptance suite stays green.
  - Real Sepolia: the first start reads 24 h; a restart is ready in seconds, with the same spent-today / agent totals as before the restart.
- **Undo:** unset `HISTORY_CACHE_DIR` (behaviour returns to today's); `git checkout --` the files.

## Step 27: make the Safe treasury demo public-ready (planned 3 Dec 2026)
- **Status:** DONE (3 Dec 2026; approved: "fix the stuck gorget first, then step 27")
- **Progress (3 Dec 2026):**
  1. `targets.ts`: the public Safe's `maxTxPerHour` changed from 60 to **15**.
  2. `server.ts`: total caps on real-chain runs: 60/hour and 300/day (option `publicRuns`). A public card over the cap gets HTTP 503 with "The public demo has reached its limit for now…" (503, not 429, so the website shows the message). Walkthrough cards fall back to the private copy ("public demo limit reached"). Private-copy cards are not capped. Refused and fallback runs are not counted. `/api/state` shows `publicRuns {lastHour, perHour, lastDay, perDay}`.
  3. New runner test (caps 2/hour and 3/day): passes. Runner suite **18/18**.
  4. **Real Base Sepolia:** restart with the new policy: the old history cache was ignored (policy changed), as expected; full read, ready after **1,172 s** (one time only). State: "transactions this hour 1 of 15". A real "Normal payment": ALLOW → executed. Afterwards: 2 of 15, $200 of $50,000 today, public runs 1/60 per hour, 1/300 per day.
- **What:**
  1. The public demo Safe's hourly limit (`maxTxPerHour`, rule R9) changes from 60 to **15** (`acceptance/runner/targets.ts`, `publicTarget`). The daily cap stays at 50,000 USDC. At most 15 × 24 × 100 USDC = 36,000/day can flow from the allowed cards, so the cap is never hit by normal use, and "Too large" (60,000) still fails R7 and R8. The private-copy cards ("Splitting", "Daily cap") keep the strict 5/hour so they still show the real limits.
  2. Total caps on runs that touch the **real chain**, for all visitors together: **60 per hour and 300 per day** (`acceptance/runner/server.ts`). Once a cap is reached, public cards answer "The public demo has reached its limit for now; try again later". Private-copy cards keep working. This comes on top of the existing 1 run per 5 s per visitor.
- **Why:** all visitors share one demo Safe. With a low hourly limit, the 6th visitor in an hour would see BLOCK and think the demo is broken. Without total caps, one person could use up our test ETH and USDC.
- **Side effect:** the policy file changes, so the saved history (Step 26) no longer matches and is ignored **once**. The first restart after this change re-reads the full 24 h (about 19 min); later restarts take seconds again.
- **Files:** `acceptance/runner/targets.ts`, `acceptance/runner/server.ts`, `acceptance/runner.test.ts`, STEPS.md.
- **Checks:**
  - new runner tests: the hourly and daily total caps refuse public runs once reached, while local cards still run
  - the runner tests and the full acceptance suite stay green
  - on real Sepolia, after the restart, the website shows "Transactions this hour: x of 15" and "Normal payment" still executes
- **Undo:** set 60 back in `targets.ts`, remove the caps in `server.ts` (`git checkout --` the files).

## Step 28: public Gorget stops answering after a long gap; make it recover on its own (3 Dec 2026)
- **Status:** DONE (3 Dec 2026; approved: "fix the stuck gorget first, then step 27")
- **Cause found:** Gorget was not frozen; it recovered on its own at about 22:30. It only read new blocks when a request arrived. After 8 quiet hours, the first request had to read about 8 h of blocks for both the spending ledger and the agent history (about 1,440 log requests of 200 blocks each on the public RPC) while holding Gorget's lock, so for about 5 min nothing answered. The same would happen on a server every morning after a quiet night.
- **Data use (measured 3 Dec 2026):** the keeper makes 6 RPC requests every 2 s, about 9 KB per round: ≈ 390 MB/day, ≈ 12 GB/month (Oracle free tier: 10 TB/month out). It could be cut about 10× (a 15 s interval and one shared "latest block" read). **The user decided to leave it as is for the prototype**; production will run elsewhere.
- **Fix (Rust):**
  - `Ledger::sync_bounded` / `AgentCosigner::sync_bounded` read at most 10 log ranges per turn (`CHUNKS_PER_TURN`), keep their progress, and return "catching up on history: N blocks to go; blocked until up to date" if more is left.
  - `/check` (R8/R9 then block with that reason), `/agent/cosign` (AR7 refuses), `/ledger` and `/health` (status "degraded" with the reason) all use the bounded version: fail closed, answered in seconds.
  - The removal watcher is bounded too, and now keeps its progress per range.
  - New background keeper (`main.rs`, `Gorget::keep_up`): every 2 s it brings the watcher, ledger and agent history up to date; while behind, it repeats every 0.1 s, releasing the lock in between.
  - Startup still reads fully before listening, as before.
- **Results:**
  - New runner test "long quiet gap": mines 60,000 blocks (about 17 h) and sends no requests. It **failed on the old build** (history stayed 60,000 blocks behind) and **passes on the new one** (the keeper catches up by itself; health answers in under 10 s).
  - Rust 31/31, runner 17/17, acceptance 36/36.
  - **Real Base Sepolia:** restart ready after 28 s. With no requests for 60 s, the history files were re-saved every few seconds, and the ledger was 7 blocks (about 1.5 s) behind the chain; health answered in 2.2 s. A real "Normal payment" was allowed and executed. The decision took 7.0 s, the same as earlier real-chain runs (6.6–8.3 s, simulation reads over the public RPC).
- **What was seen:** at 22:26, public Gorget (port 8811) accepted connections but answered nothing (health timed out at 90 s), with almost no CPU. Its last history save was at 14:28, so there had been about 8 h without a sync (laptop asleep?). All public cards were blocked: fail closed, but stuck.
- **Plan:** (1) find where it waits (code reading + a reproduction on the local chain); (2) fix it so a long gap or a network drop gives a clear error or a bounded catch-up, never an endless hang, with the lock never held for minutes; (3) a test that reproduces it.
- **Files:** to be decided after the diagnosis (likely `gorget-rs/gorget-server/src/{ledger.rs, agent.rs, check.rs}`).
- **Check:** the reproduction test fails before the fix and passes after; Rust, runner and acceptance tests stay green; real Sepolia: health answers after a simulated long gap.
- **Undo:** `git checkout --` the changed files.

## Step 29: the demo on an Oracle Cloud free server, for meetings (planned 3 Dec 2026)
- **Status:** PLANNED. Decisions made; waiting for the Oracle account and VM.
- **Decisions (3 Dec 2026):**
  - Address: a **free DuckDNS name** with an https certificate (Caddy).
  - **Free only**, no Pay As You Go. Reclaim risk accepted; the setup script makes a rebuild about 1 hour.
  - Commit and push the current work: **yes** (done first; secret scan: 0 `.env` keys in 19 files; the only 64-hex match is Anvil's public test key, already committed).
  - Who runs the commands: the user asked which is better; recommended Claude over SSH.
- **What:** run the demo runner, both Gorgets, the private chain copy and the website on one Oracle "Always Free" server, reachable at an https address, starting by itself after a reboot or crash.
- **Facts checked (3 Dec 2026, Oracle's "Always Free Resources" page):**
  - Ampere A1 (ARM): **2 OCPUs and 12 GB in total** (many blogs say 4/24; Oracle's own page says 2/12).
  - AMD micro: 1/8 OCPU and 1 GB. Too small: the demo needs ~0.5 GB plus building Rust.
  - 200 GB of disk in total. 10 TB/month outbound data (ours: ~12 GB/month).
  - Must be in the **home region**, which can't be changed later.
  - "Out of host capacity" errors happen.
  - **Idle reclaim:** if 95th-percentile CPU < 20%, network < 20% and (A1) memory < 20% over 7 days, Oracle may reclaim the server. Our demo is idle most of the time, so the risk is real.
  - Upgrading to Pay As You Go: "Oracle doesn't charge for Always Free resources". Whether that also exempts the server from reclaim is not stated by Oracle.
  - The GitHub repo `Abishek129/gorget-website` is **public** (it contains no secrets; checked in Step 23).
- **Design:**
  - One VM: A1.Flex, 2 OCPU / 12 GB, Ubuntu 24.04 (ARM), 50 GB disk, in a region near India (Mumbai or Hyderabad).
  - Only ports 22 (SSH, key only), 80 and 443 open (Oracle network rules and the server firewall). Gorget, the runner and the chains listen on 127.0.0.1 only.
  - Caddy in front: automatic HTTPS certificate; forwards to the website (:3000), which forwards `/api` to the runner, as today.
  - systemd services: `gorget-demo` (runner + Gorgets + private chain copy) and `gorget-web` (Next.js). `Restart=always`, start at boot.
  - Code: commit + push the current work (needs the user's OK), then clone that exact commit on the server.
  - Build on the server: Rust release, `forge build`, `npm ci --ignore-scripts` + `npm audit`. Same pinned tool versions as the laptop.
  - Secrets: copy `.env` (Base Sepolia test keys only) by `scp`, `chmod 600`. Never in git, never printed.
  - **The laptop demo and the server must not run on the public chain at the same time** (same approver key → nonce clashes). The laptop can still use `RUNNER_PUBLIC=local`.
  - Abuse limits are already in place (1 run / 5 s per visitor; 60/h and 300/day on the real chain; Step 27). Check that the visitor's real IP reaches the runner through Caddy → website and can't be faked.
  - A repeatable setup script `scripts/server-setup.sh`, so a reclaimed or broken server is rebuilt in about an hour (nothing on the server is irreplaceable: code is in git, keys are in `.env`, history is re-read from the chain).
- **Who does what:**
  - User: create the Oracle account (card for identity check), choose the home region, create the VM with the SSH public key I generate, open ports 80/443 in the network rules (I give exact clicks), optional Pay As You Go upgrade with a budget alert.
  - Me: everything on the server over SSH, after each part is approved.
- **Checks:**
  - from outside, `https://<address>` loads; `/agents` and the treasury page work
  - `scripts/agent-walkthrough-check.ts` against the server: all pass
  - after `sudo reboot`, everything comes back by itself
  - a port scan from outside shows only 22/80/443
  - no key in any public response
  - the next day: health still ok and the history keeper up to date
- **Undo:** stop and delete the VM in Oracle's console. Nothing on-chain changes; the laptop demo keeps working.
