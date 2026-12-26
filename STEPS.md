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
- **Status:** CANCELLED (3 Dec 2026). Oracle's sign-up failed ("an error occurred while creating your account", an automatic check). Alternatives compared: Google Cloud e2-micro, Hetzner, Railway, Render, Hostinger, laptop + tunnel. The user chose the **laptop + Tailscale Funnel** (Step 30). The commit/push part was done (`e193de6`).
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

## Step 30: a public https link to the demo on the laptop, via Microsoft Dev Tunnels (planned 3 Dec 2026)
- **Status:** IN PROGRESS (approved: "yes, go ahead"). All parts are done and checked from this laptop; waiting for the user's phone test on mobile data.
- **Progress (3 Dec 2026):**
  1. Installed `devtunnel` 1.0.2115 with winget (Microsoft's build, hash verified). Signed in with the user's Microsoft account (device code); the account is never printed.
  2. Tunnel `gorget-demo.inc1` (India relay): anonymous connect, 30-day expiry, port 3000 (http), 20 MB/s rate limit. **Public link: `https://p2nvgzv8-3000.inc1.devtunnels.ms/`**. It stayed the same after the host was restarted.
  3. Anonymous access works with no login (page title returned). The "inspect" URL redirects to a Microsoft sign-in, so it is owner-only.
  4. The website now listens on 127.0.0.1 only (`start-web.sh`, `WEB_HOST` to override).
  5. **Visitor IP (measured with a temporary header-echo server):** the tunnel sets `X-Forwarded-For` and `X-Real-IP` to the visitor's real IP and **drops a faked `X-Forwarded-For`**. End to end (tunnel → website → runner): a run, then a second one with a fake `X-Forwarded-For` → 429. No runner change was needed. The temporary port 3999 and the echo server were removed.
  6. Through the tunnel only the website answers (ports 3999, 8810, 8811, 8812 and 8545 → 404).
  7. `scripts/start-meeting.sh`: reuses or starts the runner and website, detects an expired sign-in, renews the 30-day expiry, hosts the tunnel, checks `/api/ready` through the public link, and prints the links. Tested: "Ready: private chain copy and public Base Sepolia both OK."
  8. Key scan of 6 public responses (`/`, `/agents`, `/api/state`, `/api/ready`, `/api/scenarios`, `/api/activity`) through the tunnel: 0 of the 8 `.env` keys.
- **History:**
  - First planned with Tailscale Funnel. Stopped before any change: this laptop's Tailscale is signed in to an organisation network (`neuract.hyd`, with other people's devices), and Funnel would have changed that network's settings.
  - Alternatives compared: Cloudflare quick/named tunnel, personal Tailscale account, ngrok, Dev Tunnels, Pinggy, localhost.run.
  - The user chose **Microsoft Dev Tunnels** ("fine for now").
- **What:** a fixed public address like `https://gorget-demo-3000.<region>.devtunnels.ms/` that shows the demo website (treasury page and `/agents`) running on this laptop. It works only while the laptop is on and the tunnel and demo are running. No public IP is needed: the laptop connects **out** to Microsoft's relay.
- **Facts checked (Microsoft Learn: dev-tunnels overview, get-started, cli-commands, security; 3 Dec 2026):**
  - Install: `winget install Microsoft.devtunnel`. Login: `devtunnel user login` (`-g` GitHub, `-d` device code). The login is "valid for several days", so it may need repeating before a meeting.
  - A persistent tunnel keeps its URL: `devtunnel create <id> -a` (anonymous visitors), `devtunnel port create <id> -p 3000 --protocol http`, `devtunnel host <id>`. Expiration is 1 h to 30 days (`--expiration 30d`; extend with `devtunnel update`).
  - **Warning page:** "When connecting to a web-forwarding url for the first time, users are presented with an interstitial anti-phishing page." Visitors click "Continue" once; it is remembered. The website's own `/api` calls aren't affected (POST, or no `text/html` in Accept).
  - "Dev tunnels is for adhoc testing and development, not for production workloads." It's a preview with no SLA. Usage limits: Microsoft's limits page returned 404, so none are known.
  - The headers passed to the website (visitor IP) aren't documented, so they must be tested.
- **Actions:**
  1. Install the CLI with winget (I run it; it may ask for permission).
  2. Login: I run `devtunnel user login -d`, which prints a short code; the user enters it at the Microsoft/GitHub page shown.
  3. Create the persistent tunnel `gorget-demo` (anonymous, 30 days) with port 3000 (http).
  4. The website is bound to **127.0.0.1 only** (`next start -H 127.0.0.1`), so it isn't open to the local Wi-Fi network.
  5. **Visitor-IP check:** test through the public URL with and without a fake `X-Forwarded-For`, and set the runner's rule so a faked header can't bypass the per-visitor limit. In every case, the global caps (60/h, 300/day on the real chain) hold.
  6. `scripts/start-meeting.sh`: starts the demo and the website (127.0.0.1) and the tunnel host, checks readiness and login, renews the 30-day expiry, and prints the public link.
- **Files:** `scripts/start-meeting.sh` (new), `scripts/start-web.sh` (host option), maybe `acceptance/runner/server.ts` (+ test), STEPS.md.
- **Checks:**
  - from a phone on mobile data: the warning page, then the demo loads; one public treasury card and one walkthrough story run
  - a fake `X-Forwarded-For` doesn't bypass the per-visitor limit
  - only the website is reachable
  - no keys in responses
  - stop and restart `start-meeting.sh` → the same URL comes back
- **Undo:** stop the host (Ctrl+C or kill), `devtunnel delete gorget-demo`, `devtunnel user logout`, `winget uninstall Microsoft.devtunnel`.

## Step 31: treasury investor walkthrough (planned 4 Dec 2026)
- **Status:** IN PROGRESS (approved: "yes, go ahead"). Built and checked; waiting for the user's look at `/treasury`.
- **Progress (4 Dec 2026):**
  1. Runner: 5 walkthrough cards, `wt-normal-payment`, `wt-bybit-unguarded` (new), `wt-bybit-gorget`, `wt-hidden-approval` and `wt-gorget-down`, with proof lines read from the chain (designer received, attacker took, Safe left with, Safe balance unchanged, attacker can spend). Per-card fallback timeout (`fallbackAfterMs`, 60 s for the public treasury cards). `ownersOnly` takes an operation; `gorgetDown` is shared.
  2. **"Without Gorget" is real:** on the private copy, the guard is removed through the timelocked exit, the owners' signed Bybit-style DELEGATECALL executes, slot 0 = `DrainImpl`, and the attacker's `sweepERC20` + `sweepETH` take **1,000,000 USDC + 10 ETH** (the Safe is left with 0).
  3. Web: shared walkthrough parts in `web/app/_wt/` (`Frame.tsx` fonts + style, `kit.tsx` navigation/runs/panels, `Logo.tsx`, `wt.css`; moved from `agents/`). `/agents` was rebuilt on them; all 6 stories gave the same verdicts. New `/treasury`: intro (Bybit problem, demo Safe, rules in plain sentences, readiness), normal payment, Bybit side by side, hidden permission, Gorget offline, and a summary with times measured live plus an honest latency note. On screen, long addresses in reasons are shortened. The main page is now labelled "Technical demo: all scenarios", with links to both walkthroughs.
  4. Screenshot review (1920×1080, headless Chrome driving the page with Enter/→) found and fixed: a "forced anyway" line shown on an allowed payment; the intro showing "–" while the Safe loads (now "Reading the Safe from the chain…", and the state is fetched in parallel with readiness); long raw addresses.
  5. `scripts/agent-walkthrough-check.ts` → `scripts/walkthrough-check.ts [agents|treasury] [rounds]`. `start-meeting.sh` prints `/treasury` first.
  6. **Rehearsal on real Base Sepolia, 5 rounds: 25/25 passed, 0 fallbacks.** Median / max: normal payment 13.3 / 15.3 s; Bybit without Gorget 0.3 / 0.3 s; Bybit with Gorget 11.3 / 12.7 s; hidden permission 12.0 / 12.7 s; Gorget offline 0.6 / 0.6 s. Gorget's decision part was 7–8 s on the public chain (simulation reads over the free public RPC).
  7. Tests: runner **19/19** (new: the drain is real; every treasury walkthrough card verdict and proof line; 8 walkthrough cards in their own group). Key scan of the web build (226 files): 0. `/treasury` is live through the public tunnel.
- **Why:** the user asked how an investor would see the current treasury page. Answer: it is a test checklist (13 equal cards, jargon such as R7, DELEGATECALL, slot 0, "local fork"), with no problem statement, no "without Gorget" contrast and no picture of the customer. Plan: a guided walkthrough like `/agents`, keeping the current page as the technical "all scenarios" page.
- **What:** a new page `/treasury`, black and gold, Next → Next, one story per screen, presentable full screen.
  0. **The problem:** Bybit, 21 Feb 2025, about $1.5 billion. Every signature was genuine; the signers' screen lied (spec §1). What Gorget does, in 3 lines. The demo Safe (2-of-3, balance) and its rules **in plain sentences**. A readiness badge (`/api/ready`).
  1. **Normal payment:** 100 USDC to the designer → ALLOWED and executed on Base Sepolia (explorer link), "Designer received 100 USDC" (balance read before and after).
  2. **The Bybit attack, side by side:**
     - **Without Gorget** (new scenario `wt-bybit-unguarded`, private copy): the owners remove the guard (timelocked exit, 10 min skipped on the private clock), sign the disguised "transfer" (DELEGATECALL into `AttackerSlotWriter`), slot 0 now points to `DrainImpl`, and the attacker calls `sweepERC20` → **the Safe's 1,000,000 test USDC go to the attacker** (balances read before and after).
     - **With Gorget** (Base Sepolia, falls back to the private copy): the same signed transaction → BLOCKED (simulation shows "slot 0 would change"); forced on-chain anyway → refused by the guard; the Safe's balance is unchanged.
  3. **Hidden spending permission:** a payroll batch that also lets the attacker spend 1,000,000 → BLOCKED, "attacker can spend: 0".
  4. **Gorget goes down** (private copy): owners sign a perfectly valid payment → refused on-chain (fails safe).
  5. **Summary:** 1 allowed, 3 stopped, the drain that Gorget prevents, and the **decision times measured in this session**, with one honest line: on the public chain the simulator reads over a free public RPC (~7 s); on the private copy it's faster; the production target is < 200 ms with a dedicated node.
- **How:**
  - Runner: walkthrough copies of the cards with `group: "walkthrough"` (`wt-normal-payment`, `wt-bybit-gorget`, `wt-hidden-approval`, `wt-gorget-down`, plus the new `wt-bybit-unguarded`). The public ones get `fallback: true`, and the fallback timeout is set **per card** after measuring them (treasury runs on the public chain take longer than agent runs). The main page's cards don't change.
  - Proof lines like the agent ones: who received what, read from the chain before and after.
  - Web: move the walkthrough building blocks (theme, intro/story/summary screens, keys ← → Enter, full screen, retry on 429) from `web/app/agents/` into a shared folder, used by both `/agents` and `/treasury`, so both look and behave the same.
  - The main page gets a header "Technical demo: all scenarios" with links to both walkthroughs. `start-meeting.sh` prints the `/treasury` link first.
  - The rehearsal script takes `treasury` or `agents` and runs 5 rounds.
- **Files:** `acceptance/runner/scenarios.ts`, `acceptance/runner/server.ts` (per-card timeout), `acceptance/runner.test.ts`, `web/app/treasury/` (new), shared walkthrough components (moved from `web/app/agents/`), `web/app/page.tsx` (header + links), `scripts/agent-walkthrough-check.ts` (→ either walkthrough), `scripts/start-meeting.sh`, STEPS.md.
- **Checks:**
  - runner tests: `wt-bybit-unguarded` really drains (attacker +1,000,000, Safe 0); every walkthrough card gives the expected verdict; fallback works
  - all existing tests stay green
  - rehearsal: 5 rounds on real Sepolia, all pass; the median and maximum per screen are recorded here
  - screenshots of every screen at 1920×1080 for a look before the user sees it
  - `/agents` still works after the shared-components move
  - key scan of the build: 0
- **Undo:** delete `web/app/treasury/` and the `wt-*` treasury cards; `git checkout --` the moved files.

## Step 32: faster decisions on the public chain + an honest live speed measurement (planned 4 Dec 2026)
- **Status:** DONE (4 Dec 2026; approved: "yes, go ahead"). Separate finding: owner 1 is out of test ETH (see the end).
- **Results:**
  - **Found:** the public RPC allows **25 calls per second** and counts each call inside a batch. When over the limit it answers `-32007 "25/second request limit reached"`, which Gorget did **not** recognise as throttling, so it treated it as a hard error and blocked (fail closed, but wrong). Fixed: `-32007` / "request limit" now retry with back-off (+ unit test). Batches are split into at most 20 calls (`MAX_BATCH`).
  - **Changes:**
    - `rpc.rs`: round-trip and call counters; chunked batches.
    - `db.rs`: `prefetch` (one batched read at the snapshot block). Contract code is reused across snapshots, since deployed code can't change under EIP-6780; only non-empty code is reused.
    - `simulate.rs`:
      - a bounded warm list (32 accounts, 128 slots) from the previous snapshot is prefetched with the Safe's settings slots
      - the transaction-specific slots (the guard's `approvals[h]`, slot 0; each owner's `approvedHashes[owner][h]`, Safe slot 8) are fetched in one batch
      - freshness takes 1 round trip (latest block + real nonce)
      - `roundTrips` is added to `timingsMs`
    - `check.rs`: the real-chain nonce + spending-history sync run on a second thread during the simulation (both still required, or block).
  - **Public chain, 20 blocked decisions spaced 6 s apart** (`scripts/decision-speed.ts`):

    | | Before | After |
    |---|---|---|
    | Median | 7.94 s | **1.74 s** |
    | P95 | 11.63 s | **4.12 s** |
    | Max | 11.75 s | 5.76 s |
    | Round trips per decision | ~22 | **5** (17 on the very first, while the warm list fills) |

    The spikes are the RPC's 25/s limit (retried).
  - **Live speed measurement:** `POST /api/speed` (runner; private copy, reset first, 20 decisions, rate-limited like a run) and a "Measure the decision speed" panel on the `/treasury` summary. Measured from the page: **median 1 ms, P95 2 ms, slowest 8 ms** (chain data next to Gorget, snapshot loaded).
  - **Tests:**
    - Rust: gorget-server 31/31; gorget-sim 8/8, including the new fail-closed test (unreachable chain → prefetch Err → simulation ok:false → R1 block) and the `-32007` throttle test.
    - **Rust↔TS parity 14/14 identical.**
    - runner **20/20** (new: speed endpoint); acceptance **36/36**.
  - **Treasury rehearsal on real Sepolia, 5 rounds: 25/25 passed.** Public screens now take ~7–8 s in total (before: 11–15 s). The rest is the on-chain execution / forced transaction.
  - **Finding (not fixed here):** in rounds 4–5 the public screens **fell back to the private copy** because owner 1, who submits Safe transactions and pays gas, has **0.0000229 test ETH**: "total cost … exceeds the balance". The fallback worked (all passed). The runner's low-funds warning threshold (0.00002 ETH) is too low to catch this. Other balances: approver 0.000167, facilitator 0.000191; owners 2 and 3 have 0 (they only sign).
- **Why:** on the public chain, "Gorget decided in" is 7–8 s. Gorget's own timing log (`simulateSteps`) shows the rules take 0 ms; the time is about 22 network round trips of ~0.33 s each to the free public RPC, made one after another: freshness ~0.9 s, setup ~1.4 s, baseline ~3.5 s, execute ~0.7–1.7 s, plus the Safe-nonce read and the spending-history sync before the simulation. With the chain on the same machine (local stand-in), the same code decides in a **median of 14 ms** (16 checks). The target (spec §1, A12) is < 200 ms per decision in production; Blockaid publishes < 300 ms at P99 (its own claim).
- **Corrected:** the earlier idea of "checking for confirmations more often" is dropped. The code already polls every 20 ms (runner) and 50 ms (approver).
- **What (code only, no new accounts, no cost):**
  1. **Measure first.** Add the number of RPC round trips to Gorget's timing report (the simulator already counts them). Record median / P95 over 20 decisions, separately on the public chain and on the private copy.
  2. **Prefetch in one request.** When the simulator takes a fresh snapshot, it fetches in one JSON-RPC batch everything recent simulations needed (accounts with balance, nonce and code, and storage slots: a bounded "warm list"), plus the Safe's settings slots and the last-known owner and module list entries. All values come from the same snapshot block, so they are exactly what the lazy one-by-one reads would return. Anything not prefetched is still read on demand as today, and the linked-list walks still verify every entry. **The decision logic doesn't change**; only how the same data arrives.
  3. **Overlap the independent reads in `/check`:** the real-chain Safe nonce, the spending-history sync and the simulator's freshness check, run together instead of one after another. All three must still succeed, or the transaction is blocked (fail closed).
  4. **Live speed measurement for the walkthroughs:** a runner endpoint that asks Gorget on the private copy for 20 decisions (only `/check`, nothing executed) and returns median / P95. It is rate-limited like a run. The `/treasury` summary gets a "Measure Gorget's decision speed" button that shows the live result next to the public-chain times. No number is stored or hard-coded.
- **Expected (to be measured, not promised):** public-chain decisions from ~7–8 s to roughly 1.5–3 s (a few round trips instead of ~22). **Still not < 200 ms over the free public RPC**, because one round trip alone is ~330 ms; that needs a close node (production).
- **Files:** `gorget-rs/gorget-sim/src/{db.rs, simulate.rs}`, `gorget-rs/gorget-server/src/check.rs`, `acceptance/runner/server.ts` (+ test), `web/app/treasury/page.tsx`, STEPS.md.
- **Checks:**
  - Rust tests; the **Rust↔TS simulator parity test** (13 cases) stays identical field for field
  - acceptance 36/36; runner tests (+ a test for the speed endpoint)
  - median / P95 before and after on the public chain (20 decisions each); treasury rehearsal 5 rounds
  - a fail-closed test: if the prefetch batch fails, the decision is "block"
- **Undo:** `git checkout --` the files (the prefetch is an optimisation; removing it restores today's behaviour).

## Step 33: keep the warm list small + warn about low test ETH earlier (4 Dec 2026)
- **Status:** IN PROGRESS (approved: "yes, go ahead")
- **Why:**
  - After Step 32, a mixed walkthrough sequence (payment, Bybit, payroll batch) slipped back to ~6 s per decision (8–17 round trips). The warm list carried forward everything a snapshot *loaded*, including prefetched-but-unused entries, so it grew to its cap (32 accounts / 128 slots ≈ 190 calls) and its prefetch hit the RPC's 25-calls-per-second limit.
  - Separately, owner 1 ran out of test ETH without the runner warning: the threshold (0.00002 ETH) is below what one transaction needs at the maximum fee.
- **What:**
  1. `db.rs` records which accounts and slots were actually **used** (asked for by the EVM or the simulator), separately from what was prefetched. `simulate.rs` builds the warm list from the keys used by the **last 6 simulations** only.
  2. Two low-funds levels in the runner:
     - **warn** below 0.0005 test ETH: banner, plus "top up soon" in the readiness check; runs continue
     - **stop** below 0.0001: real-chain runs don't start, and the walkthrough falls back to the private copy
     Measured cost: one full treasury walkthrough round ≈ 0.000011 test ETH for owner 1.
  3. `scripts/decision-speed.ts` adds the third transaction type (payroll batch with a hidden permission), so the benchmark matches the walkthrough mix.
- **Checks:** mixed benchmark before and after (20 decisions); Rust tests + parity; runner + acceptance tests; treasury rehearsal 5 rounds with Gorget's logged decision times; the readiness check shows the low-funds levels.
- **Undo:** `git checkout --` the files.

## Step 34: new Gorget logo (4 Dec 2026)
- **Status:** DONE for the marketing site (commit `6befa6f`, pushed to `main`; 7 files: logo.jpeg, site/public/{logo,logo-mark,icon}.png, icon.svg removed, Logo.tsx, layout.tsx; secret scan 0). The site builds; screenshot checked. Walkthrough logo changed in `web/` source but not yet rebuilt (the demo is running for a meeting). (user: "this is the logo. replace it and push it. i'll also deploy in vercel site.")
- **What:** the user's `logo.jpeg` (701×534, cream mark + "GORGET" on dark) replaces the drawn gold crescent. Transparent PNGs are cut from it (alpha from brightness, so it sits cleanly on the black site): the full logo and the round mark alone (also the browser-tab icon). Used in the marketing site (`site/`: header, footer, icon) and in the walkthroughs (`web/app/_wt/Logo.tsx`).
- **Push:** only the marketing site, the logo files and STEPS.md. The demo code (Steps 30–32) stays uncommitted for now, because the files of Step 32 also contain the unfinished, untested Step 33 edit.
- **Check:** both sites build; screenshots of the site header and a walkthrough header; secret scan before the push.
- **Undo:** `git revert` the commit.

## Step 35: guardrails list as an Excel file (7 Dec 2026)
- **Status:** DONE (user: "i want in a excel file. two sheets. one is for safe and other is for ai agent.")
- **What:** `docs/Gorget-guardrails.xlsx` with two sheets, "Safe treasury" (R0–R12 + the GorgetGuard on-chain protections) and "AI agent" (AR1–AR10 + the GorgetAgentWallet protections). Taken from the Rust server code (`rules.rs`, `agent.rs`), not the spec. Includes a column "Usable for the incident tracker?" (no owner settings needed).
- **Check:** opened with openpyxl and read back; no keys or addresses in it.
- **Undo:** delete the file.

## Step 36: real Safe activity on Base mainnet, feasibility check (8 Dec 2026)
- **Status:** DONE 8 Dec 2026 (approved: "1. yes [read-only Base mainnet] 2. yes go with base 3. no need of full address now"). Result: **free is enough.**
- **Findings:**
  - Events (from Safe source v1.3.0 / v1.4.1 / v1.5.0 L2): `SafeMultiSigTransaction(address,uint256,bytes,uint8,uint256,uint256,uint256,address,address,bytes,bytes)` = `0x66753cd2…1bed`, same in all three versions and carries every field (to, value, data, operation, gas fields). Owner/module/guard events: v1.3.0 has non-indexed args, v1.4.1 indexed (same topic, different layout).
  - Base mainnet (chain 8453 confirmed) Safe L2 singletons from safe-deployments, code present: v1.3.0 `0x3E5c…D36E` and `0xfb1b…91EA`, v1.4.1 `0x29fc…C762`, v1.5.0 `0xEdd1…7C7e` (v1.5.0 not yet code-checked). Batching contracts allowed as delegatecall targets: v1.3.0 ×4, v1.4.1 ×2, v1.5.0 `0x2185…eB7` and `0xA83c…1836`.
  - Free RPCs for `eth_getLogs` without an address: mainnet.base.org → 429 "request limit reached"; publicnode → needs an address; 1rpc → max 50 blocks; meowrpc → not supported; llamarpc → down; **base.drpc.org → works, max 100 blocks per call** (~4,320 calls per day to follow the chain; free-tier limits still to confirm).
  - Sample: 15,000 blocks (50 min of chain, 150 random windows over 24 h): **191 Safe transactions from 69 Safes ≈ 5,500/day**. Rough sort (calldata only, MultiSend batches unpacked): 82% ordinary; delegatecall to a non-batching contract ~10% (one target `0xe811…9074` still unidentified, the rest to be checked); unlimited token approvals ~5%; gas-refund fields ~2%; owner/threshold change 2 and module enabled 1 in the sample (rare kinds need a full-day scan for real numbers).
  - Not yet done: checking that each emitter is a genuine Safe proxy (slot 0 = known singleton) → Step 37.
- **Goal of the phase (Steps 36–39):** a marketing-site page showing what kinds of risky Safe transactions happened recently on Base (owner changes, delegatecalls, modules, guard changes, token approvals), with the Gorget rule that controls each kind. Wording: "this kind of transaction happened", never "these were attacks". Short addresses only, with explorer links.
- **This step is read-only:** public Base mainnet RPC (`https://mainnet.base.org`), no keys, no transactions, no money. No code in the repo changes; probe scripts live in the scratchpad.
- **Actions:**
  1. Take the Safe event definitions (`SafeMultiSigTransaction`, owner/threshold/module/guard/fallback events) from the official Safe source (v1.3.0 L2 and v1.4.1 L2) and compute their topic hashes with `cast keccak`.
  2. Take the Base mainnet singleton addresses from `safe-deployments`; confirm code with `cast code`.
  3. Measure what the free public RPC allows: max block range for `eth_getLogs` without an address filter, rate limit.
  4. Count Safe transactions on Base over a recent window, and how many fall in each risky kind (first rough sort from the event data).
- **Check:** numbers recorded here; a yes/no on "free is enough".
- **Undo:** nothing to undo (read-only; scratchpad files only).

## Decision log: public tracker wording (10 Dec 2026)
- The user chose the co-founder's framing for the public tracker: "$500M+ scanned", flagged transactions logged as "catches" with `usd_at_risk`, file `incidents.json`. (user: "okay let's do as he said. we'll change it later when we are doing security and code reviews.")
- Raised before the decision: "scanned" alone is fine; "catch"/"incident"/"at risk" on normal owner activity (e.g. unlimited approvals to well-known contracts, ~5% of all Safe txs in the Step 36 sample) can read as accusing real Safes and can be debunked. Alternative offered: "needed Gorget's approval", `flagged.json`.
- **Reminder for the security/code review:** revisit this wording before any wider launch.

### Step 36 addendum: Safe Transaction Service API (checked 11 Dec 2026, read-only)
- Base service `https://api.safe.global/tx-service/base/` (v6.16.0). OpenAPI schema lists **no global "all pending transactions" endpoint**: pending (`executed=false`) multisig transactions are only listed per Safe (`/api/v2/safes/{address}/multisig-transactions/`), or one by one by safeTxHash.
- Works without a key (addresses must be checksummed), but the response headers say `X-RateLimit-Limit: 5000` with a reset in ~2,592,000 s (**≈ 5,000 requests per 30 days** without a key). Auth scheme: `Authorization: Bearer <Safe API key>`; keyed limits not checked.
- Conclusion: polling all Safe queues every 15–30 s is not possible on a free plan; the pending queue is postponed (recommendation to the user).

## Step 37: Safe-activity tracker on Base mainnet (11 Dec 2026)
- **Status:** DONE 12 Dec 2026, with 2 tracker bugs found (see "24 h run results" below; fixes proposed as Step 37b, not started). (approved: "yes, go ahead with step 37"; the same message also OKs read-only access to the other EVM mainnets for Step 38)
- **What:** a new `tracker/` package (TypeScript, same pinned versions as `scripts/`: viem 2.57.18, tsx, typescript; installed with `--ignore-scripts`, no new packages). Each run:
  1. reads new `SafeMultiSigTransaction` events on Base from the free dRPC endpoint (100 blocks per request), continuing from a saved checkpoint; first run goes back 24 h;
  2. keeps only genuine Safes: proxy code hash on a verified list and slot 0 (before the tx) = an official Safe singleton (safe-deployments v1.3.0 / v1.4.1 / v1.5.0);
  3. checks the owner-setting-free rules: R0 gas-refund fields; R2 delegatecall to a non-Safe-batching contract (batches unpacked); R3 slot 0 changed (read before/after, for txs with such a delegatecall); R4 owner/threshold events; R5 module/guard/fallback-handler events; R10 token approvals by the Safe; R14 unlimited approvals (allowance > token total supply, or unreadable supply → counted as unlimited);
  4. measures money moved out (ETH value incl. batch items; ERC-20 `Transfer` logs from the Safe), priced with a free price API (DeFiLlama). Unpriced tokens count as $0. Prices are current, not historical (simplification, noted in stats);
  5. writes `tracker/data/incidents.json` (tx hash, chain, short Safe address, rule(s), usd_at_risk) and `tracker/data/stats.json` (scanned tx count, scanned USD, counts per rule, window) and `tracker/data/state.json` (checkpoint).
- **Wording:** co-founder's framing per the 10 Dec decision log.
- **Fail closed for the numbers:** a window that fails to read is retried, never skipped silently; anything unreadable is reported in stats, not guessed.
- **Not in this step:** website page, GitHub Actions, other chains, modules topic, R13; R14 in the Gorget server.
- **Check:** unit tests (decoding, batch unpacking, rule sorting) on real Base transactions; a 24 h run with no errors; 5 flagged transactions hand-checked on Basescan.
- **Undo:** delete `tracker/`.
- **Progress (11 Dec 2026):**
  - Built: `tracker/src/{config,decode,rules,rpc,prices,scan}.ts`, `tracker/test/{rules.test.ts,capture.ts,fixtures/}`. `npm audit`: 2 high (ws via viem, WebSocket only, unused) → `ws` overridden to 8.23.0 (released 12 Nov 2026) → 0 vulnerabilities. Type-check clean.
  - Findings while building:
    - Third genuine Safe proxy code (171 bytes, hash `0xd7d4…fb4c`), from the official v1.4.1 factory `0x4e1D…ec67` (checked via the Safe API /creation). Without it, real v1.4.1 Safes were wrongly rejected.
    - dRPC's public endpoint rate-limits hard ("You reached Public endpoint rate limit"). Now: dRPC only for the log query (paced 1 req/s, ~1 retry per 120), everything else on mainnet.base.org + publicnode (both: archive reads, batches of 10, 4 req/s clean). 24 h backfill ≈ 75 min.
    - Most R2 flags are delegatecalls to `0xE811…9074`: a 443-byte batching-style contract (contains the multiSend selector), not in safe-deployments, not verified on Sourcify; Basescan blocks automated lookups. R2 is correct (Gorget blocks it); identity unknown.
    - R0 hand-check: the flagged tx had safeTxGas 150000 and a refundReceiver, but gasPrice 0, so no refund was paid. The message now lists exactly which fields were set.
  - Tests: 15/15 pass (7 real Base receipts: plain payment, official batch, R2, R10+R14, R10, R4, R0; 8 constructed: R3, revoke, supply threshold, approval hidden in a batch, delegatecall in a batch, Permit2/NFT-all, failed execution, ERC-20 outflow).
  - Independent hand-check with `cast` (Basescan blocks scripts): r4 = RemovedOwner + AddedOwner (owner swap) ✓; r14 = Approval value 2^256−1 ✓; r0 as above ✓.
  - Note for Step 39: the root `.gitignore` ignores every `data/` folder, so `tracker/data/` needs an exception before incidents.json/stats.json can be committed.
- **24 h run results (run finished 11 Dec 2026 06:46 UTC, exit 0; checked 12 Dec 2026):**
  - Blocks 68,451,599 → 68,883,599 (4,321 windows, none skipped), 4,513 s, 8,089 RPC calls, 215 retries (all recovered: rate limits and dRPC timeouts).
  - 6,214 Safe txs seen, 6,206 from genuine Safes (865 Safes genuine, 8 rejected). $41.7M scanned. 1,252 flagged ($4.54M "at risk"): R10 665, R14 529, R2 445, R0 130, R4 39, R5 25, R3 4.
  - **Machine change:** the repo is now at `C:\gorget\Gorget\Gorget` on a different PC. This PC has no Node, git, Foundry or Python on PATH, so the tracker can't run here yet. The hand-check below used plain JSON-RPC from PowerShell (mainnet.base.org + publicnode, read-only).
- **Hand-check of 6 flagged txs (12 Dec 2026, read-only RPC, receipts + slot 0 at block−1 and block):**
  1. `0xee92…969d` (R2+R3+R5): delegatecall to `0x6439…72AC` = **official Safe v1.5.0 `SafeMigration`** (safe-deployments v1.5.0 `safe_migration.json`, canonical, listed for Base). Slot 0 went `0x29fc…C762` (v1.4.1 SafeL2) → `0xEdd1…7C7e` (v1.5.0 SafeL2), fallback handler changed. Flags are correct (Gorget would block an unapproved upgrade), but this is a **routine official upgrade**, not an attack. 3 of the 4 R3 flags are this same upgrade.
  2. `0x0dde…f6bf` (R0+R2+R3): **R3 is a false positive.** The Safe `0x9496…60be` had **no code at block−1**; it was deployed inside this same tx (SafeSetup + ProxyCreation logs from the v1.3.0 factory `0xC228…10BC`), so "slot 0 before" read as 0. Code was also absent before and after its earlier tx at 07:50 (block 68,493,362), on both RPCs: this Safe is created and removed within transactions. It passed the genuine-Safe check anyway (state.json says "safe"). Likely cause: `scan.ts` line 102 keeps the **last** tx per Safe in a chunk (`new Map(...)` overwrites), so the slot-0 check ran against a later tx, not the first. R0 (refundReceiver set, gasPrice 0) and R2 (`0xB818…a19D`, unknown) are correct.
  3. `0xc5b1…d4ed` (R4): `AddedOwner` on the Safe itself, call (op 0). ✓
  4. `0x0732…ae16` (R5): `EnabledModule` via delegatecall to `0xA238…7761` (official v1.3.0 MultiSend, so no R2, correctly). ✓
  5. `0xcbcc…1202` (R10, largest "at risk", $1.76M): `Approval` from the Safe through official MultiSendCallOnly `0x9641…02e2`; value ≈ 1.1×10²⁵, below unlimited, so no R14. ✓ "At risk" is the Safe's balance of that token, not money that moved.
  6. `0xc085…d4ed` (R0): safeTxGas 289,665, baseGas 87,211, gasPrice > 0, refundReceiver 0 → the Safe paid a gas refund in ETH to the sender. ✓ Delegatecall to `0xA1da…102B` (official v1.3.0 MultiSendCallOnly), so no R2, correctly.
- **Proposed Step 37b:** see below.

## Step 37b: tracker fixes from the hand-check (12 Dec 2026)
- **Status:** DONE 12 Dec 2026 (approved: "yes, go ahead with step 37b"). Check passed: see "Re-scan results".
- **Why:** the Step 37 hand-check found (1) a Safe created and removed within transactions counted as genuine, and its creation reported as "slot 0 changed" (R3 false positive); (2) official Safe upgrades shown with no label, next to real risks.
- **Actions:**
  1. Write this entry.
  2. `scan.ts` genuine-Safe check: check each Safe **per tx** (not one tx per chunk). A Safe tx counts as genuine only if, at block−1, the address had proxy code on the verified list **and** slot 0 = an official singleton. Cache by (Safe, block) only within a run's chunk; keep the "safe"/"not-safe" cache in state.json for Safes that passed with code at block−1 (code can't change for a normal proxy), never cache a "safe" verdict for an address with no code at block−1.
  3. `rules.ts` R3: if slot 0 before is 0 (no Safe yet), don't flag R3; such txs are already excluded by (2), so this is belt and braces.
  4. `config.ts`: list official Safe migration contracts on Base from safe-deployments (v1.5.0 `SafeMigration` `0x6439…72AC`, v1.4.1 `SafeToL2Migration` `0xfF83…9f69`; addresses taken from the safe-deployments JSON on 12 Dec 2026 and code-checked on Base). Delegatecalls to them stay flagged (R2/R3/R5: Gorget requires approval), but the incident gets `"label": "official Safe upgrade"` and the R2 message says so.
  5. Tests: add cases for (2) via a unit test of the verdict function, (3), (4) (real receipt `0xee92…969d` if it can be captured, else constructed).
  6. Run tests + type-check, then re-run the 24 h scan into `tracker/data/` (backup of the old run in `tracker/data/run-2026-12-11/`) and compare counts.
- **Prerequisite:** Node.js ≥ 20 on this PC (not installed as of 12 Dec 2026). Code edits (2–5) can be written before; running needs Node.
- **Files:** `tracker/src/{scan,rules,config}.ts`, `tracker/test/rules.test.ts`, `tracker/data/*`.
- **Check:** tests pass; new run: Safe `0x9496…60be` not counted, R3 = 3 (all labelled "official Safe upgrade"), other counts close to the old run.
- **Undo:** revert the edits in the files above; restore `tracker/data/` from the backup folder.
- **Progress (12 Dec 2026):**
  - Migration contracts verified: safe-deployments (main) lists for 8453 v1.4.1 `SafeMigration` `0x5266…DaC6`, v1.4.1 `SafeToL2Migration` `0xfF83…9f69`, v1.5.0 `SafeMigration` `0x6439…72AC`; on Base, `eth_getProof` (publicnode) code hash = the listed codeHash for all three. (v1.5.0 has no `SafeToL2Migration`.)
  - Code written (not yet run, Node missing): `config.ts` `migrationContracts`; `rules.ts` `genuineSafeAt()` (code + slot 0 at block−1), `labelOf()`, R2 message names official upgrade contracts, R3 skipped when slot 0 before is empty; `scan.ts` checks every (Safe, block) at block−1 instead of caching one verdict per address, incidents get `label`, day stats get `officialUpgrades`, notes explain both.
  - Fixtures captured read-only from publicnode in the existing format plus `safeBefore {code, slot0}` and `slot0After`: `test/fixtures/upgrade.json` (`0xee92…969d`), `test/fixtures/created-in-tx.json` (`0x0dde…f6bf`). 4 new tests.
  - Cost of the new check: 2 extra reads per Safe tx (batched 10 per request), about +1,000 requests per day of chain.
  - **Blocked on:** Node.js on this PC, to run type-check, tests and the re-scan.
  - Node.js 26.15.0 LTS installed with `winget install OpenJS.NodeJS.LTS` (approved: "yes, run the winget install"). Type-check clean; **tests 19/19 pass** (15 old + 4 new).
  - `scan.ts` gained optional `--from BLOCK --to BLOCK` (first run only) so the re-scan covers exactly the old run's blocks.
  - Old results moved to `tracker/data/run-2026-12-11/`. Re-scan started 12 Dec 2026: `npx tsx src/scan.ts --from 68451599 --to 68883599` → `tracker/data/run-24h.log`. First two chunks match the old run (34 and 33 Safe txs, 7 and 6 flagged).
  - The PC slept twice during the run (02:23–10:29, 11:09–11:37); the scan resumed by itself each time with nothing lost. After that, a background PowerShell held `SetThreadExecutionState(ES_CONTINUOUS|ES_SYSTEM_REQUIRED)` until the scan process exited (approved: "yes, keep it awake while the scan runs"); no power settings changed.
- **Re-scan results (finished 12 Dec 2026, exit 0, same blocks 68,451,599 → 68,883,599, 13,379 RPC calls, 181 retries all recovered):**

  | | old (11 Dec) | new (37b) |
  |---|---|---|
  | genuine Safe txs | 6,206 | 6,204 |
  | not counted (not a genuine Safe at block−1) | 8 | 10 |
  | flagged | 1,252 | 1,250 |
  | R0 / R2 / R3 / R4 / R5 / R10 / R14 | 130 / 445 / 4 / 39 / 25 / 665 / 529 | 129 / 444 / 3 / 39 / 25 / 664 / 529 |
  | labelled "official Safe upgrade" | — | 3 |
  | $ scanned / $ at risk | 41.74M / 4.54M | 41.83M / 4.63M |

  - Exactly 2 incidents dropped, none added. Both are Safes **created inside the same tx** (no code at block−1; SafeSetup + ProxyCreation logs in the receipt): `0x0dde…f6bf` (Safe `0x9496…60be`, v1.3.0 factory, the R3 false positive) and `0x83f9…ce04` (Safe `0xb3c0…1FC6`, official v1.4.1 factory `0x4e1D…ec67`, R10). The old run counted them because its per-address cache checked a different tx of the same Safe.
  - All 3 remaining R3 flags are the official v1.5.0 upgrade (`0x6439…72AC`) and carry the label. **No unexplained slot-0 change in 24 h of Base.**
  - Dollar totals differ slightly because prices are fetched at run time (current prices, as noted in stats.json), not because of the code change.
  - Trade-off (accepted in the plan): a genuine Safe that is created and used in one tx is now not counted (2 of ~6,200 txs per day).

## Step 38: more chains for the tracker, part A: read-only feasibility check (12 Dec 2026)
- **Status:** DONE 12 Dec 2026, see "Go / no-go" below (approved 12 Dec 2026: "yes, go ahead with step 38a").
- **Plan agreed on 11 Dec:** Step 38 adds Ethereum (input-data route) plus Arbitrum, Optimism, Polygon, BNB Chain and Gnosis, each after a quick check like Step 36. Split into: **38a** feasibility (this entry), **38b** add the L2-style chains that pass, **38c** Ethereum.
- **Why a check first:** on Base, 4 of 6 free RPCs refused what the tracker needs. Each chain can differ in free-RPC limits, archive access, event support and volume.
- **Actions (per chain: Ethereum 1, Arbitrum 42161, Optimism 10, Polygon 137, BNB Chain 56, Gnosis 100):**
  1. Confirm the chain id on each RPC.
  2. From safe-deployments (main): Safe singletons (v1.3.0 / v1.4.1 / v1.5.0, L2 and non-L2), MultiSend / MultiSendCallOnly, migration contracts, factories. Confirm code and code hash on-chain (`eth_getProof` codeHash, since `cast` isn't installed here).
  3. Free RPCs: which one allows `eth_getLogs` by topic without an address, and over how many blocks; which serve archive reads (`eth_getCode` / `eth_getStorageAt` at old blocks) and batches; rough rate limits.
  4. Volume over sample windows: `SafeMultiSigTransaction` count (L2 event, full details) vs `ExecutionSuccess` + `ExecutionFailure` count (emitted by every Safe). The ratio is the coverage the current tracker would get; the gap is Safes on non-L2 singletons.
  5. Ethereum only: for a sample of `ExecutionSuccess` logs, what share of their transactions call `execTransaction` on the Safe directly (details readable from the tx input), vs relayed through another contract (not readable without traces).
  6. Estimate the 24 h backfill time per chain at the measured limits.
- **No code changes; no keys; no transactions.** Probe scripts in the scratchpad (PowerShell, or Node now that it's installed).
- **Check:** a table per chain here: chain id ✓, Safe contracts ✓, working free RPCs, coverage %, txs per day, backfill time, and a go / no-go for 38b / 38c.
- **Undo:** nothing to undo (read-only).
- **Findings (12 Dec 2026; probe script `probe.mjs` in the session scratchpad):**
  - **Safe contracts:** safe-deployments (main) lists 23 contracts per chain (v1.3.0 / v1.4.1 / v1.5.0 singletons L2 + non-L2, MultiSend, MultiSendCallOnly, factories, migrations) for all 6 chains; `eth_getCode` + keccak = listed codeHash for **23/23 on every chain**. `execTransaction` selector `0x6a761202` recomputed with viem.
  - **Free RPCs** (logs = `eth_getLogs` by topic, no address; archive = state ~2 days back; batch = JSON-RPC batch):

    | Chain | Logs | Archive | Notes |
    |---|---|---|---|
    | Ethereum | rpc.flashbots.net (≥1,000 blocks), eth.drpc.org (100) | flashbots ✓, drpc ✓ | flashbots also batches; publicnode/1rpc no archive; llamarpc down; cloudflare errors |
    | Arbitrum | arb1.arbitrum.io (≥1,000), drpc (100) | **none free** | arb1 keeps state ~20–90 min only ("missing trie node" beyond) |
    | Optimism | mainnet.optimism.io (≥1,000), drpc (100) | both ✓ | |
    | Polygon | polygon.drpc.org (100) | drpc ✓ | polygon-rpc.com disabled; 1rpc 50 blocks, no archive |
    | BNB Chain | only 1rpc (50 blocks) | **none free** | bsc-dataseed "limit exceeded"; bsc.drpc.org rate-limited (429) |
    | Gnosis | rpc.gnosischain.com (≥1,000), drpc (100) | gnosischain ✓ | |

    publicnode refuses topic-only log queries on every chain (as on Base).
  - **Volume** (24 sample windows over the last 24 h; `exec` = ExecutionSuccess/Failure from known Safe proxy code = every Safe tx; `L2 events` = SafeMultiSigTransaction = what the tracker reads today):

    | Chain | Safe txs/day (exec) | L2 events/day | Coverage | Log windows/day |
    |---|---|---|---|---|
    | Base (for reference) | ~9,000 | ~6,500 | **72%** | 4,320 × 100 |
    | Arbitrum | ~1,280 | ~570 | 44% | 311 × 1,000 |
    | Optimism | ~440 | ~130 | 29% | 44 × 1,000 |
    | Polygon | ~1,300 genuine | (see note) | — | 576 × 100 |
    | BNB Chain | ~5,100 (rough: only 1,200 blocks sampled) | ~5,100 | ~100% | 3,838 × 50 |
    | Gnosis | ~4,700 | ~3,900 | 83% | 18 × 1,000 |

  - **Polygon note:** ~54,000 Safe-style events/day, but almost all come from a 124-byte proxy (not on our list) pointing to `0xe51a…a4a8`, a contract reporting VERSION "1.3." whose code matches **no** official Safe deployment and which isn't in safe-deployments: a modified Safe fork used by some app. The genuine-Safe check excludes it correctly. Genuine Safe activity ≈ 1,300/day.
  - **Coverage gap, Base included:** Safes on the non-L2 singleton emit only ExecutionSuccess, not the detailed event. The current tracker misses ~28% of Base Safe txs; "$ scanned" is therefore an undercount. Reading those needs the tx input (direct `execTransaction` calls), the same route as Ethereum (38c).
  - **Ethereum:** ~6,000 Safe txs/day (12 windows, 382 genuine Safes seen); only **10%** emit the detailed event. Of 150 sampled txs, **145 (97%) call `execTransaction` on the Safe directly**, so their details are in the tx input; 5 go through another contract (3 of them a Safe executing a Safe, i.e. nested Safes). Archive reads only on flashbots and drpc, and both rate-limited us during this probe (flashbots "over rate limit", drpc 429): the per-tx state reads (~6,000 × code + slot 0 + receipt + tx per day) need pacing tests in 38c.
  - **Probe incident:** the first Ethereum probe hung for ~25 min in retries after flashbots rate-limited it; stopped (task `bn4zxmg7q`) and re-run lighter with current-state reads on publicnode.
- **Go / no-go:**

  | Chain | Verdict | Why |
  |---|---|---|
  | Optimism | **go** | official RPC does logs (≥1,000 blocks) + archive + batch; 44 windows/day; small volume. But events cover only 29%: worth it mainly with the input route. |
  | Gnosis | **go** | official RPC does logs + archive + batch; 18 windows/day; ~4,700 txs/day, 83% via events. |
  | Polygon | **go, with a change** | drpc only (logs + archive), shared rate limit with Base logs. ~54,000/day events from a non-official Safe fork would each cost a genuine-check read: needs a "not a Safe proxy" cache by code hash (safe direction: it only excludes). |
  | Arbitrum | **live-only** | no free archive; official RPC keeps state ~20–90 min, so it works only if the tracker runs every ≤15 min near the tip (no 24 h backfill). Coverage 44%. |
  | BNB Chain | **no-go (free)** | no free archive, logs only 50 blocks per call on 1rpc (3,838 calls/day), others refuse or rate-limit. Needs a paid/keyed RPC. |
  | Ethereum | **go, via 38c** | 90% of txs need the input route; 97% are readable that way. Archive pacing to be tested. |

- **Recommendation:** build the input route (38c) first, written for every chain: it raises Base coverage from ~72% to near 100% right away and is required for Ethereum, Optimism and Arbitrum to be meaningful. Then add Gnosis, Optimism, Polygon (38b), Ethereum, and Arbitrum in live mode. BNB waits for a keyed RPC.

## Decision log: co-founder's tracker requests (13 Dec 2026)
- Requests received (via the user): R13 off-chain intent match, R14 unlimited approvals, $500M+ scanned in 7 days on Ethereum + Base, Safe Transaction Service API for history, pending-queue polling every 15–30 s, module monitoring (`execTransactionFromModule`, Safes with active modules), public GitHub repo, scheduled runner committing `incidents.json`, simulation on Alchemy/Infura/public nodes.
- **User decision:** "Use Safe's Transaction Service API for history / Poll the pending queue every 15–30 s: leave these two aside. we'll complete the remaining."
- **Order agreed:** 38c input route → 38d Ethereum → module monitoring → Step 39 publish (repo, GitHub Actions, auto-committed `incidents.json`) → R14 and R13 in the Gorget server. Each step still gets a written plan and explicit approval.
- Points raised to pass to the co-founder: R11 can't fire on Safes that don't use Gorget; tx hashes aren't anonymous; "catch"/"at risk" wording still to be revisited; his outside figures (Safe Q3 $44.75B, $6.45M module exploit) unverified; Safe API terms unchecked.

## Step 38c: read Safe transactions from the transaction input ("input route") (13 Dec 2026)
- **Status:** DONE 13 Dec 2026, see Results below (approved 13 Dec 2026: the user's reply to "go ahead with Step 38c … as the first move" was "leave these two aside. we'll complete the remaining.").
- **Renumbering:** 38c = the input route, built for every chain and proven on Base. Adding Ethereum becomes **38d**; adding Gnosis / Optimism / Polygon stays **38b**; Arbitrum live mode later; BNB waits for a keyed RPC.
- **Why:** Safes on the non-L2 singleton don't emit `SafeMultiSigTransaction`, only `ExecutionSuccess` / `ExecutionFailure`. The tracker misses them: ~28% of Base Safe txs, ~90% on Ethereum (Step 38a). For a direct call (97% of sampled Ethereum Safe txs), the full details are in the tx input: `execTransaction(to, value, data, operation, safeTxGas, baseGas, gasPrice, gasToken, refundReceiver, signatures)`, selector `0x6a761202`.
- **Design:**
  1. **Discovery:** the existing log query asks for 3 topics instead of 1: `SafeMultiSigTransaction`, `ExecutionSuccess`, `ExecutionFailure` (topics recomputed with viem; same number of log calls, more logs per call).
  2. **One unit per execution:** each `ExecutionSuccess`/`ExecutionFailure` log is one Safe execution (Safe address, tx hash, log index). If the same Safe emitted a `SafeMultiSigTransaction` earlier in the same tx with no other execution in between → **event route** (unchanged code). Otherwise → **input route**. Never counted twice.
  3. **Input route:** `eth_getTransactionByHash` (batched 10). Accept only if `tx.to` = the Safe, the input starts with `0x6a761202`, it decodes with the Safe ABI (viem `decodeFunctionData`), and that Safe has exactly one execution log in the tx. Then the decoded fields become the same `SafeTx` the rules already use. The unit's logs are the receipt logs before the execution log (the whole tx is that one Safe call). Success/failure comes from which event was emitted.
  4. **Anything else is "unreadable", never guessed:** relayed calls (another contract calls the Safe), nested Safes, multiple executions of the same Safe in one tx without events, decode errors. Counted per day as `unreadableTxs`, with the reason, and listed in stats notes. (Nested Safe → Safe could be decoded one level deep later; not in this step.)
  5. **Same genuine-Safe check** (code + slot 0 at block−1, Step 37b) for both routes, and the same rules (R0–R14), slot-0 reads, outflow and "at risk" logic.
  6. **New fields:** incidents get `source: "event" | "input"`; day stats get `eventRouteTxs`, `inputRouteTxs`, `unreadableTxs` (by reason) and `allSafeExecutions` (so coverage = read / all is shown, not assumed). Notes updated.
- **Integrity check (tests + hand-check, not per tx):** for input-route samples, recompute the EIP-712 safeTxHash from the decoded fields with the Safe's nonce (slot 5 at block−1) and chain id, and compare with the `txHash` in the `ExecutionSuccess` log. A match proves the decoded input is exactly what executed.
- **Files:** `tracker/src/{config,decode,rules,scan}.ts`, `tracker/test/rules.test.ts`, new fixtures from real Base txs (a non-L2 Safe direct payment, a non-L2 Safe flagged tx if one exists, a relayed/unreadable case).
- **Cost:** +1 `eth_getTransactionByHash` per input-route tx (~2,600/day on Base, ~260 batched requests) and receipts/state reads for the extra txs. 24 h Base backfill estimated ~1.5–2 h instead of ~75 min (to be measured).
- **Check:**
  1. Type-check clean; all old tests pass; new tests: input decode, unit split (event vs input route, no double count), unreadable cases, safeTxHash match on real fixtures.
  2. Re-scan the same Base blocks (68,451,599 → 68,883,599) into a new folder: event-route results identical to the Step 37b run (6,204 txs, 1,250 flagged, same incidents); coverage = (event + input) / all genuine Safe executions **≥ 95%**; unreadable count and reasons reported.
  3. Hand-check 5 input-route incidents on-chain (receipt, decoded fields, safeTxHash match).
- **Undo:** revert the edits in the files above; the Step 37b results stay in `tracker/data/` until the new run is accepted (new run writes to `tracker/data/run-38c/` first).
- **Not in this step:** new chains, website, GitHub Actions, nested-Safe decoding, wording review.
- **Progress (13 Dec 2026):**
  - Code: `src/units.ts` (new: `splitUnits`, `readInput`, `inputUnitLogs`), `decode.ts` `decodeExecTransactionInput` (viem `decodeFunctionData`), `config.ts` `SEL.execTransaction`, `rpc.ts` allows `eth_getTransactionByHash`, `scan.ts` (3-topic log query, two routes, coverage fields, `source` on incidents, `coverage` in last7Days, notes, clearer progress line).
  - Fixture `test/fixtures/input-direct.json`: real Base non-L2 Safe `0x7d46…ba04`, direct `execTransaction`, tx `0x97e4…5752`, with code / slot 0 / nonce at block−1. No relayed example in the 38a sample, so relayed cases are constructed.
  - **Tests 23/23 pass** (19 old + 4 new). The real-fixture test recomputes the EIP-712 safeTxHash (viem `hashTypedData`, domain chainId + Safe) from the decoded input and the nonce at block−1: **it equals the txHash in the Safe's `ExecutionSuccess` log**, so the decoded input is exactly what executed.
  - Smoke run (first 30 windows): 43 genuine executions, 34 via events (same 34 / 7 flagged as Step 37b), 9 unreadable, all "relayed".
  - Sampled the mix over the day (6 points × 12 windows, read-only): of 147 executions without the event, **133 direct**, 14 relayed. All relayed ones contain an `execTransaction` call inside their input (an app contract `0x8090…58a0`, selector `0xd85064c2`, executing several Safes; and nested Safe → Safe). Option for a later step: decode the embedded call and accept it only if its safeTxHash matches the execution log (same proof as the test).
  - Full re-scan started 13 Dec 2026: `npx tsx src/scan.ts --from 68451599 --to 68883599 --out data/run-38c` → `data/run-38c/run.log`. Kept awake (user approved 13 Dec 2026). Finished 13 Dec 2026, exit 0. dRPC rate-limited 221 times and timed out 5 times; all were retried.
- **Results (same 24 h of Base, blocks 68,451,599 → 68,883,599):**

  | | Step 37b | Step 38c |
  |---|---|---|
  | Genuine Safe executions seen | (not counted) | **11,086** |
  | Read via event route | 6,204 | 6,204 (identical) |
  | Read via input route | — | **4,554** |
  | Unreadable (all "relayed") | — | 328 |
  | **Coverage** (read / all) | ~72% (Step 38a estimate) | **97%** (target ≥95% ✓) |
  | Flagged | 1,250 | 1,257 (1,250 event + 7 input) |
  | Executions failing the genuine check | 10 | 179 (see below) |
  | USD scanned / "at risk" | $41.83M / $4.63M | $42.19M / $4.90M (current prices, a day later) |

  - **Check 1** ✓ (tsc clean, tests 23/23).
  - **Check 2** ✓: all 1,250 event-route incidents match Step 37b exactly (same ids, same rules; 0 missing, 0 extra, 0 different). Coverage 97%. The 328 unreadable are all "relayed".
  - **Input-route incidents (7):** 6 × R0 and 1 × R10.
    - 5 of the R0s are one Safe, `0xF866…e69E`, retrying a USDC transfer with `safeTxGas 50000`. Each failed inside (`ExecutionFailure`) but still used up a nonce. This is the A5 "failure without revert" case.
    - The sixth R0 is a relayer refunding itself (`refundReceiver` = sender).
    - The R10 is the Safe `0x0658…CCb5` approving 490,000 USDC to `0x3E25…7f8D`, with $398k at risk (the Safe's USDC balance).
    - Non-L2 Safes on Base are mostly plain payments: 4,554 more txs, only 7 more flags.
  - **Check 3** ✓: 5 input-route incidents hand-checked read-only (`0xdbf9…`, `0x7126…`, `0x1aa9…`, `0x27cb…`, `0x26ee…`). Each is a direct `execTransaction` to the Safe, and the decoded fields match the incident. **For each, the recomputed safeTxHash equals the hash in the Safe's execution log** at the Safe's nonce (2, 1, 2365, 2366, 2369). The approval log matches the R10 details.
  - **Why "fails the genuine check" rose from 10 to 179:** non-L2 Safe-like contracts were never seen before; now their execution logs are read. 127 contracts in total:
    - **104** use a 124-byte proxy (code hash `0x9256…`). It is Safe proxy logic (reads slot 0, answers `masterCopy()`, delegatecalls) compiled with solc 0.8.4, so it was not deployed by an official Safe factory. Its slot 0 = the official v1.3.0 singleton `0xd9Db…9552`.
    - **21** have an official proxy and singleton today. Most likely they were created in the same block as their first transaction (Step 37b rule); this was not checked one by one.
    - **2** are other unknown proxy/singleton pairs.
    - All are left out (fail closed). Possible later step: accept the 124-byte proxy only if its factory can be verified.
- **Status:** DONE (13 Dec 2026). Results are in `tracker/data/run-38c/`. The Step 37b results in `tracker/data/` are kept until we decide which folder Step 39 publishes.

## Step 38d: add Ethereum mainnet to the tracker (planned 13 Dec 2026)
- **Status:** DONE 13 Dec 2026, see Results (approved 13 Dec 2026: "yes, go ahead with step 38d"). One finding proposed as Step 38e.
- **What:** run the same read-only tracker on Ethereum mainnet (chain 1). It uses the same rules and both routes (event and input), and gets its own section in `stats.json` and `incidents.json` (`chain: "ethereum"`).
- **Why:** the co-founder asked for Ethereum + Base. Ethereum holds the largest Safe treasuries. Step 38a measured ~6,000 Safe txs/day there, with only 10% readable from events and 97% readable from the input route (now built, Step 38c).
- **Read-only:** no keys, no transactions; the user's Step 36/38 exception covers reads only. Never touch the Bybit or attacker addresses (spec 3.3); they are only ever seen as data if they show up in logs.

### Part 1: facts to verify before any code (read-only, recorded here)
1. **Older Safe versions.** Many Ethereum treasuries run Safe v1.0.0, v1.1.1 or v1.2.0, which don't exist on Base. For each version, from safe-deployments (main, chain 1) and the safe-smart-account source at that tag, check:
   - the singleton address, with the code hash checked on-chain (`eth_getProof`);
   - that `execTransaction` has the same selector `0x6a761202` (v1.0.0 names the field `dataGas`; the types should be the same);
   - that `ExecutionSuccess` / `ExecutionFailure` exist with the same topics, and where the hash sits (data or topic);
   - that the config events (`AddedOwner`, `ChangedThreshold`, `EnabledModule`, …) have the same topics;
   - the EIP-712 domain (versions before v1.3.0 have no chainId in the domain; this only matters for the hash check in the tests).
   - **Recommendation:** include each old version that passes every point; leave out any that doesn't, and say so. Leaving them out would miss exactly the large, older treasuries.
2. **Proxy code hashes on Ethereum.** Collect them on-chain: from `ProxyCreation` logs of the official factories (addresses from safe-deployments, code checked), read each created proxy's code and hash it. Only hashes produced by official factories go on the list. This method doesn't use the Safe Transaction Service.
3. **The rest of the Ethereum config**, all from safe-deployments plus an on-chain code check:
   - MultiSend / MultiSendCallOnly (all versions);
   - migration contracts;
   - Permit2's code at its address;
   - the DeFiLlama prefix `ethereum`.
4. **RPCs:**
   - Does flashbots return `blockTimestamp` in logs? If not, the scan must look up block times. Today it stops with an error when they are missing (fail closed).
   - Measure the largest log window, and a safe pace for archive reads on flashbots and drpc. Base on today's "stay N blocks behind the tip" rule, scaled to Ethereum's 12 s blocks. Current guess: ~64 blocks, about 13 min, to be confirmed.

### Part 1 findings (13 Dec 2026, read-only; scripts in the session scratchpad `s38d\`)
- **safe-deployments (main @ `1f94f2c`), chain 1:** 52 contracts listed across v1.0.0 to v1.5.0. **52/52** code hashes match on-chain (`deploy.mjs`). Old singletons:
  - v1.0.0 `0xb6029EA3B2c51D09a50B53CA8012FeEB05bDa35A`
  - v1.1.1 `0x34CfAC646f301356fAa8B21e94227e3583Fe3F5F`
  - v1.2.0 `0x6851D6fDFAfD08c0295C392436245E5bc78B0185`
  - v1.1.1 MultiSend `0x8D29bE29923b68abfDD21e541b9374737B49cdAD`
  - Newer versions: same addresses as on Base.
- **Source at each tag** (safe-smart-account, `source.mjs`):
  - **v1.1.1, v1.2.0:**
    - `execTransaction` selector `0x6a761202` ✓.
    - `ExecutionSuccess(bytes32,uint256)` / `ExecutionFailure(bytes32,uint256)`: same topics, hash in data ✓.
    - `AddedOwner` / `RemovedOwner` / `ChangedThreshold`: same ✓.
    - `EnabledModule(Module)` / `DisabledModule(Module)`: a contract-type parameter is `address` in the ABI, so the topics are the same as v1.3.0's.
    - EIP-712 domain `EIP712Domain(address verifyingContract)`, **no chainId** (typehash `0x035a…4749`).
    - **No event when the fallback handler changes** (`setFallbackHandler` exists, emits nothing; no guards before v1.3.0) → Part 2 adds a decoded-call check for R5.
    - v1.1.1 MultiSend: same packed format and `multiSend(bytes)` ✓.
  - **v1.0.0: left out.** It emits no `ExecutionSuccess` (only `ExecutionFailed(bytes32)`), so its successful txs can't be found from logs.
- **Proxy code hashes**, taken from the factories themselves (`proxycode.mjs`): read each official factory's `proxyCreationCode()`, then `eth_call` it as a contract creation to get the runtime code a real deployment leaves.
  - v1.3.0 (both factories) `0xb89c…b000`, v1.4.1 `0xd7d4…fb4c`, v1.5.0 `0x4e38…a46f`: **identical on Ethereum and Base, which independently confirms the Step 37 Base list.**
  - New for Ethereum: the **v1.1.1 factory** `0x76E2…1F9B` (also used for v1.2.0 Safes) → 170 bytes, `0xaea7d4252f6245f301e540cfbee27d3a88de543af8e49c5c62405d5499fab7e5`.
  - (v1.0.0 factory: 110 bytes `0xf8ff…6eaf`; not used, since v1.0.0 is left out.)
  - Historical `ProxyCreation` logs are not usable on free RPCs: publicnode "archive requests require a personal token"; drpc 100 blocks.
- **RPCs** (`rpccheck.mjs`, `pace.mjs`):
  - **flashbots:**
    - topic-only logs up to **2,000 blocks** per call, `blockTimestamp` included, so no header lookups are needed;
    - archive reads 24 h and 7 d back ✓;
    - batches of 10 refused ("too many"); batches of 3–5 at a steady **~3.8 reads/s**: 30/30 OK.
  - **drpc:** logs 100 blocks; batches ≤3; rate-limited us during the test → not used.
  - **publicnode:** no archive, no topic-only logs → not used.
  - **Estimate:** ~6,000 executions/day × ~4 reads + at-risk reads for flagged txs ≈ 40,000 reads ≈ **~3 h** for 24 h at 3.8/s. The smoke run will measure the real figure.
- **Confirmations:** 64 blocks (~13 min, about 2 epochs, past the usual finality).

### Part 2: code
- `config.ts`:
  - add `ETHEREUM` (logs from flashbots in large windows; state reads from flashbots + drpc, paced; block time 12 s);
  - add a per-chain number of confirmation blocks;
  - optional env vars `TRACKER_ETHEREUM_LOG_RPC` / `TRACKER_ETHEREUM_STATE_RPC` for a free keyed RPC later (never committed).
- `scan.ts`:
  - the confirmation count comes from the chain config;
  - if logs lack `blockTimestamp`, fetch the block headers in batches (one per block that has Safe logs);
  - no change in logic.
- `rules.ts` / `units.ts`: only if Part 1 finds an old-version difference, such as where the hash sits.
- **Base behaviour stays the same:** its values are unchanged.
- **Tests:**
  - a real Ethereum fixture: a direct `execTransaction` with its safeTxHash matching the log;
  - one fixture per old version included, using its own domain;
  - the Ethereum genuine-Safe check;
  - all existing tests still pass.

### Part 2 progress (13 Dec 2026)
- `config.ts`:
  - `ETHEREUM` added (flashbots for logs and state; state batches of 5, 1.3 s apart; 2,000-block log windows; 64 confirmations);
  - v1.1.1 / v1.2.0 singletons, v1.1.1 MultiSend, v1.1.1 proxy hash;
  - `confirmations` per chain (Base 10, unchanged);
  - `SEL.setFallbackHandler` `0xf08a0323` (checked by test with viem `toFunctionSelector`).
- `scan.ts`: confirmations come from the chain config. No timestamp lookup was needed, because flashbots logs carry `blockTimestamp`.
- `rules.ts`: R5 also fires when the Safe calls its own `setFallbackHandler` (directly or inside an official batch) and the tx executed. The flag isn't doubled when the v1.3.0+ event is also present.
- New real fixtures (read-only, flashbots):
  - `eth-input-old.json`: a v1.1.1 Safe `0x5a8d…166a`, tx `0x866d…3c74`;
  - `eth-input-v130.json`: a v1.3.0 Safe `0xcbef…d5d8` with the 170-byte v1.1.1-factory proxy, tx `0xd9db…40b8`.
- **Tests 27/27 pass** (4 new). Both real Ethereum txs: genuine on Ethereum, and **the recomputed safeTxHash equals the execution log**. For v1.1.1 this uses the domain without chainId, which confirms the source reading. The v1.1.1 Safe is not genuine under Base's lists, as expected. tsc clean.
- Rate limit: after a few minutes of probes, flashbots answered "over rate limit" to a batch of 4. Its budget is shared over time, so the pacing must stay conservative; the smoke run measures it.

- **Smoke run 1 (13 Dec 2026): FAILED (closed).** `--chain ethereum --hours 1 --out data/run-38d-smoke`, blocks 26,621,701 → 26,622,001. It stopped at the first genuine-Safe check: `eth_getCode: over rate limit` 8 times. Nothing was written.
  - Measured afterwards: flashbots serves `eth_getCode` steadily at **one call per 1.5–3 s** (40/40 OK), but gives a temporary penalty after bursts. Storage reads are not limited the same way.
  - `eth_getProof` doesn't help (flashbots: "proof window exceeded" or 504; drpc gives no answer). drpc `eth_getCode`: 8 of 40 OK.
  - The scanner reads code once per (Safe, block), about 6,000/day. At 1 per 2 s that alone is ~3.3 h.
- **Proposed fix (waiting for approval): read each Safe's code once per run, and keep slot 0 per (Safe, block).**
  - Why it is still exact: since Ethereum's Cancun upgrade (Mar 2024) and Base's matching Ecotone upgrade, `SELFDESTRUCT` only removes code in the same tx that created the contract. So once created, a contract's code can't change. Its code at block−1 is therefore either "none yet" or the same as its code now.
  - "None yet" is still caught: slot 0 at block−1 is empty, so the Safe is not genuine (Step 37b rule unchanged).
  - Code that is gone now → not genuine (fail closed).
  - Cost: ~400 code reads/day on Ethereum instead of ~6,000. Applies to Base too; the Base 30-window smoke run must give the same numbers as Step 38c.
  - Alternative: a free keyed RPC (an account you'd create), passed via `TRACKER_ETHEREUM_STATE_RPC`.
- **Code fix approved and done (13 Dec 2026: "yes, go ahead with the code fix").**
  - `codeFixedFromBlock` per chain, found on-chain as the first header with `blobGasUsed`: Ethereum **19,426,587** (block 19,426,586 has none), Base **11,792,527** (11,792,526 has none).
  - From that block on, code is read once per Safe per run (`latest`, single requests), and slot 0 is read per (Safe, block) at block−1 in batches. Older blocks keep the per-block code read.
  - tsc clean, tests 27/27.
  - **Base check ✓:** the first 30 windows of the 38c range give 43 genuine, 34 event, 0 input, 9 unreadable, 7 flagged, the **same 7 incidents and rules** as run-38c (`data/run-38d-basecheck/`).
- **Smoke run 2: FAILED (closed)** on `eth_getTransactionReceipt: over rate limit`. flashbots throttles any read that comes faster than it allows, not only `eth_getCode`.
  - Tuning (one attempt, within Part 3): Ethereum state reads in batches of 3, 2 s apart; the RPC client waits out a penalty for up to ~6 min (12 tries, backoff up to 60 s) before failing closed. Applies to Base too, but only changes anything when requests fail.
  - Smoke run 3 started after a 2-minute pause.
- **Smoke run 3: FAILED (closed)** with `HTTP 403 "rpc method is not whitelisted"`.
  - One call per method, 3 s apart: flashbots allows `eth_chainId`, `eth_blockNumber`, `eth_getLogs`, `eth_getCode`, `eth_getStorageAt`, `eth_getTransactionByHash`, `eth_getTransactionReceipt` and `eth_getBalance`, but **not `eth_call`**.
  - The tracker needs `eth_call` for token `totalSupply` (R14) and `balanceOf` at the tx's block (usd_at_risk), an archive read.
  - Run 3 got past the code and receipt reads with no throttling at the slower pace.
  - The other free sources from Step 38a: publicnode has no archive ("personal token" needed); drpc allows archive `eth_call` but rate-limited us to about 1 in 4 calls.
- **Stopped here as the plan says ("free RPCs keep refusing → stop and report"). Waiting for the user's choice:**
  - (a) Probe a few more free Ethereum endpoints for archive `eth_call` (read-only, ~10 min). If one works, send only `eth_call` there: a small `rpc.ts` change.
  - (b) A free keyed RPC (Alchemy / Infura account created by the user) via `TRACKER_ETHEREUM_STATE_RPC`. The key stays in a local git-ignored file.
- **User chose (b) (13 Dec 2026):** gave a free Alchemy key.
  - Stored only in `tracker/.env` (git-ignored by the root `.gitignore` `.env` rule) as `ALCHEMY_API_KEY`. `config.ts` loads it with `process.loadEnvFile`.
  - Error messages carry only the host name, never the URL.
  - Checked: 0 output files contain the key.
- **Key test** (read-only, `alchemy.mjs`, key never printed):
  - chain 1 ✓;
  - archive `eth_call` / `getCode` / `getStorageAt` at 24 h and 7 d back ✓;
  - batches of 10 ✓; 30/30 batches in 8 s.
  - Free-plan `eth_getLogs`: 10 blocks only, so **logs stay on flashbots** (2,000 blocks) and **state reads go to Alchemy** (batches of 10, 250 ms apart). Without a key the config falls back to flashbots, which fails closed on `eth_call`.
- **Smoke run 4 ✓** (1 h, blocks 26,622,610 → 26,622,910): **52 s, 203 RPC calls, 0 retries**.
  - 154 executions, 148 genuine, **129 read (23 event, 106 input)**, 19 unreadable (all relayed): 87% coverage in this hour.
  - 52 flagged: R10 42, R14 27, R0 7, R2 6, R4 4, R5 1. Mostly token approvals.
  - Projected 24 h ≈ 20 min.
- **Full 24 h Ethereum run started** → `data/run-38d/`.

### Results (13 Dec 2026): 24 h of Ethereum, blocks 26,615,717 → 26,622,917
- **Run:**
  - 1,503 s (25 min), 3,665 RPC calls.
  - 427 retries, all on Alchemy: "exceeded its compute units per second" (62) and bare HTTP errors (362); all recovered.
  - 0 output files contain the key.

  | | Ethereum 24 h |
  |---|---|
  | Safe executions seen / genuine | 3,939 / **3,893** |
  | Read via event / input route | 304 / **3,378** |
  | Unreadable (all "relayed") | 211 |
  | **Coverage** | **94.6%** (target ≥90% ✓) |
  | Fails the genuine check | 46 |
  | Flagged | **808** (R10 623, R14 428, R0 152, R2 94, R5 30, R4 26, R3 12) |
  | Labelled "official Safe upgrade" | 13 |
  | USD scanned / "at risk" | **$54.2M** / $15.8M |

  - Only 8% of Ethereum Safe txs were readable from events alone. The input route (Step 38c) gives 94.6%.
  - Base + Ethereum together: ~$96M scanned per day, which projects to roughly $670M over 7 days. That's above the co-founder's $500M, but 7 days were not run.
- **Check 1** ✓: tsc clean, tests 27/27.
- **Check 2** ✓: every Ethereum address and hash was verified (Part 1).
- **Check 3** ✓: coverage 94.6%; unreadable and not-genuine counts are reported above.
- **Check 4** ✓: 5 incidents hand-checked read-only (`handcheck38d.mjs`, Alchemy). **All 5 safeTxHashes match the execution log**:
  - `0x866d…3c74`: v1.1.1 Safe, **old domain without chainId**, nonce 113. Batch via MultiSendCallOnly with safeTxGas 109209 → R0 ✓. Approves 10M tokens of `0xaea4…ad85`, then **resets the approval to 0 in the same tx** (see finding).
  - `0xafb7…2746`: v1.5.0 Safe, nonce 0. Batch with a max USDC approval to `0xC92E…0110` → R10 + R14 ✓.
  - `0x4a6f…721f`: v1.3.0 Safe `swapOwner`; RemovedOwner + AddedOwner events → R4 ✓.
  - `0x2fef…fdbf`: v1.5.0 Safe, nonce 0. Batch enabling module `0xf99b…8c23` → R5 ✓ (relevant to module monitoring).
  - `0xe2d6…03af`: v1.4.1 Safe, delegatecall to unknown `0x6e7d…1Cae` → R2 ✓; `refundReceiver` set → R0 ✓.
- **Check 5** ✓: Base check unchanged (same 7 incidents), done after the code-read change.
- **Finding (proposed fix, not started): approvals reset to 0 in the same tx are still flagged.**
  - A batch "approve → use → approve 0" leaves no permission behind, but R10 flags it and counts the token balance as at risk.
  - Measured with the Safe's own `Approval` logs, last value per (token, spender) = 0 (`revoked.mjs`):
    - **Ethereum:** 15 of 623 R10 incidents, but **$8.2M of the $15.8M at risk**, mostly `0x866d…`.
    - **Base (run-38c):** 14 of 665, $491. 5 of those are also R14: the allowance used up exactly, so the token logged 0.
  - Proposed fix: drop R10/R14 for a (token, spender) only when the tx's own `Approval` logs end at 0 for it. Explicit evidence only; no log → still flagged.
- **Alchemy free plan:** the per-second compute limit was hit at batches of 10 every 250 ms (recovered by retries). Monthly usage is not known here; worth a look in the Alchemy dashboard before 7-day runs.
- **Status:** DONE (13 Dec 2026), with one finding (the approval reset above), proposed as Step 38e. Results are in `tracker/data/run-38d/`.

### Part 3: runs (output to `tracker/data/run-38d/`, nothing overwritten)
1. **Smoke run:** 1 hour of Ethereum blocks. Measure RPC calls, retries and time, then project the cost of 24 h. **If the projection is over ~4 h, or the free RPCs keep refusing, stop and report** (with options: slower pacing, or a free keyed RPC that you'd sign up for).
2. **Full run:** 24 h of Ethereum (keep-awake only if you approve it then).
3. **Base check:** a 30-window Base smoke run must give the same numbers as Step 38c (34 event, 7 flagged; the 38c input counts for the same blocks).

### Check (done when)
1. tsc clean; all tests pass.
2. Every Ethereum address and hash in the config has been verified (Part 1), with notes here.
3. Ethereum 24 h:
   - coverage (read / all genuine executions) **≥ 90%**. 38a estimates ~97%, but old versions or relayers may lower it; the real figure is reported either way;
   - unreadable executions and "fails the genuine check" counted and explained.
4. 5 Ethereum incidents hand-checked on-chain (decoded fields, safeTxHash match, rule facts). At least one of them is from an old Safe version, if any were flagged.
5. Base smoke numbers unchanged.

### Other notes
- **Undo:** remove `ETHEREUM` from `config.ts` and revert the small `scan.ts` changes; delete `tracker/data/run-38d/`. Base data is untouched.
- **Not in this step:**
  - 7 days of history (the co-founder's "$500M in 7 days"): decided after we know what 24 h costs;
  - module monitoring (next step);
  - publishing (Step 39);
  - decoding relayed calls;
  - accepting the non-official 124-byte proxy;
  - other chains.
- **Honest caveats for the results:**
  - "USD scanned" uses current prices;
  - ETH moved by unknown delegatecalls isn't seen without tracing (same as Base);
  - the free RPCs may make the run slow.

## Step 38e: don't flag approvals that end at 0 in the same transaction (planned 14 Dec 2026)
- **Status:** DONE (approved 14 Dec 2026: "yes, go ahead with step 38e and keep it awake").
- **What:** R10 (approval granted) and R14 (unlimited approval) skip a (token, spender) pair when the transaction's own logs show that this Safe's allowance for it **ended at 0**.
- **Why:** batches often do "approve → use → approve 0" (or use the allowance up exactly), which leaves no permission behind. The Step 38d hand-check found one (`0x866d…`), and the count is:
  - **Ethereum:** 15 of 623 R10 incidents, but **$8.2M of the $15.8M** "at risk";
  - **Base:** 14 of 665, $491.
  - Publishing these as "at risk" would overstate the Ethereum figure by about half.
- **Rule (explicit evidence only, so it stays fail-closed):**
  1. For each ERC-20 grant found in the decoded calls (Step 37 logic, unchanged), look at the unit's logs: ERC-20 `Approval` events (3 topics) emitted **by that token**, with **owner = this Safe** and **spender = the grant's spender**.
  2. If there is at least one, and the **last** one (highest log index) has value 0 → no R10/R14 for that grant.
  3. Otherwise (no log, last value > 0, or data unreadable) → flagged as today.
  4. Not changed: Permit2 grants (Permit2 logs its own event; still flagged), NFT approvals, and grants inside unknown delegatecalls (R2 already flags those).
- **Effect on the incident:**
  - If R10/R14 were its only rules, the tx is no longer an incident.
  - If it has other rules (like `0x866d…`, which also has R0), it stays, with "at risk" computed by the Safe-wide method as for any non-approval rule. **So `0x866d…` may still show a large figure.** The check reports what actually changes, and the "at risk" wording stays on the open wording-review list.
- **Files:**
  - `tracker/src/rules.ts`: `approvalsOf` gets the filter, so both `classify` and the at-risk token list use it.
  - `tracker/test/rules.test.ts`: new tests:
    - approve X then approve 0 → no R10;
    - approve X, then a log ending at Y > 0 → R10;
    - approve with no Approval log → R10 (fail closed);
    - a log for a different spender or owner doesn't count;
    - existing real fixtures unchanged.
  - A real fixture from `0x866d…` (read-only capture): R0 kept, R10 gone.
- **Check:**
  1. tsc clean, all tests pass.
  2. Re-run both chains over the same blocks into new folders: Base 68,451,599 → 68,883,599 (`data/run-38e-base`, ~1.5 h on free RPCs; keep-awake if you approve) and Ethereum 26,615,717 → 26,622,917 (`data/run-38e-eth`, ~25 min with Alchemy).
  3. Compared with run-38c / run-38d, **the only incidents that differ are the ones `revoked.mjs` listed** (Ethereum 15, Base 14):
     - each loses R10/R14, or disappears when nothing else is left;
     - every other incident has the same id and rules;
     - new "at risk" totals reported.
  4. Hand-check 3 of the changed txs on-chain (the Approval logs end at 0).
- **Undo:** revert `rules.ts` and the tests; the new run folders can be deleted. run-38c and run-38d stay untouched.
- **Not in this step:** reading the allowance on-chain (`allowance()` at the end of the tx), Permit2 resets, the "at risk" wording, publishing.
- **Progress (14 Dec 2026):**
  - `rules.ts`: new `endsAtZero`; `approvalsOf(tx, chain, logs, safe)` now requires the Safe, so every caller (`classify`, the scan's totalSupply list and its at-risk token list) uses the filter.
  - Fixture `eth-approve-reset.json` (tx `0x866d…`, read-only via Alchemy, no key inside).
  - Tests **29/29** (2 new): the real tx gives R0 only (R10 gone); constructed cases cover reset → not flagged, ends > 0, no log, other spender / owner / token, and an unreadable value. tsc clean.
  - Both re-runs started in parallel (`data/run-38e-base`, `data/run-38e-eth`), with keep-awake until both scans exit.
- **Result, Ethereum (14 Dec 2026):** re-run finished (17 min; 448 Alchemy retries, all recovered: "compute units per second" throughput limit).
  - Counts identical to 38d: 3,893 genuine, 3,682 read, 211 unreadable, coverage 94.6%.
  - Flagged 808 → **794**. Compared incident by incident (`compare38e.mjs`): 793 same id and rules, **14 gone** (all R10-only), **1 changed** (`0x866d…`: R0+R10 → R0), **0 unexpected**. Exactly the 15 that `revoked.mjs` listed.
  - "At risk" $15.81M → $15.76M. The $8.2M of `0x866d…` stays, because R0 still applies there (as the plan warned); its figure moved slightly with current prices.
  - Hand-check (read-only, Alchemy) of `0xcbc3…`, `0x20b2…`, `0x91c8…`: in each, every allowance owned by the Safe ends at 0. The remaining large approvals in those txs are owned by other contracts, not the Safe.
- **Result, Base (14 Dec 2026):** re-run finished (~80 min on public RPCs; rate-limit retries all recovered).
  - Counts identical to run-38c: 10,758 read, coverage 97%.
  - Flagged 1,257 → **1,243**: **14 gone** (R10 or R10+R14 only), **0 changed, 0 unexpected**. Exactly the 14 that `revoked.mjs` listed.
  - "At risk" $4.897M → $4.877M.
  - Hand-check (read-only, mainnet.base.org) of `0xc7f2…`, `0x34bf…`, `0x1c70…`: every allowance owned by the Safe ends at 0. In `0xc7f2…` the Safe was called through a relayer, so the tx's `to` is another address.

## Overnight work order (14 Dec 2026)
- **User instruction (14 Dec 2026):** "Module monitoring … Step 39, publish … R14 in the Gorget server … R13 in the Gorget server … complete till here without asking approvals. i'll sleep."
- This waives the per-step approval for **these four steps only**. Each is still written here before it starts, and its status is updated, failures included.
- **Limits kept regardless:**
  - nothing is pushed to GitHub, and no public repo is created (needs the user's login, and public vs private is the user's and founder's decision);
  - no Base mainnet writes, no mainnet keys;
  - no secrets in any committed file;
  - tool installs only without admin rights (no UAC prompt can be answered at night).
- **Order:** finish 38e → 38f module monitoring → 39 publish (prepared, not pushed) → 40 R14 → 41 R13.

## Step 38f: module monitoring in the tracker (14 Dec 2026)
- **Status:** PLANNED (covered by the overnight instruction above).
- **Why:** Safe modules can execute without owner signatures, and in v1.4.1 they skip the Guard (spec 3.2, A15). The co-founder asked to "flag any Safe that already has an active module enabled (getModulesPaginated()), and monitor execTransactionFromModule events".
- **What:**
  1. **Verify first** (safe-smart-account source per tag, recomputed topics; nothing from memory):
     - `ExecutionFromModuleSuccess(address)` / `ExecutionFromModuleFailure(address)` (v1.1.1+);
     - `SafeModuleTransaction(address,address,uint256,bytes,uint8)` (L2 singletons; gives to/value/data/operation);
     - `getModulesPaginated(address,uint256)`.
  2. **Discovery:** the log query adds these 3 topics. Each `ExecutionFromModule*` log from a genuine Safe (same check as other Safe txs, at block−1) is one **module execution**.
     - Its logs are those after the previous execution log of the same Safe in that tx, up to the module log.
     - L2 Safes: its details come from the `SafeModuleTransaction` event. Other Safes: no call details (the call goes through the module's own contract), so only the log rules apply.
  3. **Rules for module executions**, each incident labelled **"via module (Guard bypassed)"**:
     - from logs: R4 (owners/threshold), R5 (modules/guard/fallback), R10/R14 (approvals from the Safe's own `Approval` logs, with the 38e end-at-0 rule);
     - L2 details only: R2 (delegatecall by a module to anything but Safe's own batching), R3 (slot 0 read before/after when there's a delegatecall);
     - outflow (ETH from L2 value, tokens from `Transfer` logs) is counted in "USD scanned".
  4. **Stats:** `moduleTxs`, `moduleUsdMoved`, `moduleFlagged` per day.
  5. **Safes with active modules:** at the end of each run, for every genuine Safe seen, `getModulesPaginated(0x…01, 10)` at the checkpoint block → `modules.json`: Safe, modules (and whether more than 10), module executions and USD moved in the window. An unreadable result is listed as "unknown", never as "none".
- **Files:** `tracker/src/{config,units,scan,rules}.ts`; tests in `tracker/test/rules.test.ts`; real fixtures of a module execution (L2 and non-L2 if found).
- **Check:**
  1. tsc clean, all tests pass (new: unit split for module logs, no double count with normal executions, label, log-based rules).
  2. A 1-hour smoke run on each chain; module executions hand-checked on-chain (2–3: module log present, Safe genuine, rules right).
  3. A full 24 h re-run of both chains (`data/run-38f-*`): normal-route incidents identical to 38e; module numbers reported.
- **Undo:** revert the files; delete the new run folders.
- **Status update:** DONE (14 Dec 2026), except the full 24 h Base re-run (Check 3 for Base), which is left as a decision for the user (see below).
- **Progress:**
  - Verified: the topics and selector are recomputed in a test (`keccak256` of each signature), not copied.
  - Code:
    - `units.ts`: `splitModuleUnits`, `moduleUnitLogs`, `decodeSafeModuleTransaction`, `ownerRange`, `insideOwnerExec`;
    - `rules.ts`: `classifyModule`, `logApprovals`;
    - `scan.ts`: module discovery and stats, `modules.json`, notes.
  - **Changes from the plan, found while testing:**
    1. **R3 also without call details.** Non-L2 Safes give no call details, so slot 0 is read before/after for those module executions too (otherwise a module overwriting slot 0 on a non-L2 Safe would go unseen).
    2. **Module totals are kept apart** (`moduleTxs`, `moduleUsdMoved`, `moduleFlagged`, `moduleUsdAtRisk`, `moduleByRule`; summary `modulesLast7Days`).
       - They are not added to `usdScanned` / `flaggedTxs` / `byRule`, which stay owner-signed only. Mixing them would change the flagged share, since `safeTxs` counts owner-signed executions.
       - Module money flows also don't feed the "tracked tokens" list used for owner-signed at-risk figures, so those stay identical to 38e.
    3. **Hand-check finding 1 (`0xb900…`, Ethereum):** an owner-signed `execTransaction` enabled a module and a module call ran *inside* it.
       - The module unit (no L2 details, so its range starts at the tx start) took the outer tx's "module enabled" (R5) and approvals.
       - Fix: a module execution inside the range of a **read** owner-signed execution of the same Safe keeps only R2 (its own delegatecall). Its logs are already judged in that owner-signed incident. Counted as `moduleInsideOwnerTx`.
       - If the owner-signed execution was unreadable, the module unit is judged in full (fail closed).
    4. **Hand-check finding 2 (`0xda86…`, Ethereum):** one module call approved a token, and a later module call in the same tx reset it to 0. Bots often split approve → use → reset across module calls.
       - Fix: for module executions, approvals are judged **at the end of the tx** (the last Approval log in the whole receipt for that token, Safe and spender). Owner-signed units keep the 38e per-unit rule.
  - Tests **41/41** (12 new), with real fixtures:
    - `base-module-l2` (nested module calls of two Safes);
    - `base-module-nol2`, `eth-module-l2`, `eth-module-nol2`;
    - `eth-module-reset` (finding 2), `eth-module-nested` (finding 1), `eth-module-delegatecall`;
    - constructed cases. No key in any fixture.
  - **Ethereum 1-hour smoke** (blocks 26,622,618 → 26,622,917), 84 s:
    - 91 module executions (90 genuine, 84 without call details, 1 inside an owner-signed tx), **4 flagged**: R2 ×3, R10 ×2, $616 at risk;
    - 103 genuine Safes checked, **24 with modules enabled**, 0 unreadable;
    - owner-signed incidents in this range **identical to run-38e-eth** (52 = 52, same ids and rules).
  - **Hand-checks (read-only):**
    - `0x9c89…`: genuine v1.4.1 L2 Safe; all 3 `SafeModuleTransaction` logs have operation 1 to `0xFD16…` → R2 correct.
    - `0x435a…`: v1.4.1 L2 Safe; the module leaves a USDT allowance of about $1.91 to `0x8b1f…` at the end → R10 correct.
    - `0xb900…` and `0xda86…`: the findings above, now not flagged.
  - **Volume note:** Base has far more module executions than Ethereum (a sample: 182 module txs in 300 blocks, about 260,000 a day). The Base 24 h run will take longer; measured in the Base smoke run.
  - **Ethereum 24 h, first run (`data/run-38f-eth`):**
    - owner-signed incidents **identical to run-38e-eth** (794 = 794, 0 differences);
    - module executions: 1,443 genuine, **161 flagged** (R10 145, R2 21, R14 16, R5 2, R4 1), $315k at risk; 1,133 without call details, 9 inside an owner-signed tx, 80 from unverified contracts;
    - 281 Safes with modules enabled, **32 "unknown"**.
  - **Bug found from the 32 unknowns (pre-existing, also in 38e):** reading those Safes again one by one worked, so the failures were temporary. Rate-limit answers from the RPC ("429", "-32005", "compute units exceeded" …) reached the `allowError` path, which turns an expected revert into "no value". So a rate-limited read looked like a revert:
    - `getModulesPaginated` → "unknown" (harmless: fail closed);
    - `totalSupply` → "unreadable" → a **false R14** "unlimited approval" (possible in owner-signed incidents too).
    - Fix: `rpc.ts` `isTransient(err)`; transient errors are always retried and never handed to `allowError`. Test added (42/42), tsc clean.
  - **Base 1-hour smoke** (blocks 68,865,600 → 68,883,599), before the rpc fix:
    - took **1,552 s for one hour of chain** (about 26 min);
    - owner-signed incidents identical to run-38e-base (33 = 33);
    - 14,567 genuine module executions (2,113 from unverified contracts, 194 without call details, 0 inside owner-signed txs); **213 flagged** (R10 212, R2 3, R5 1, R14 1), $264k at risk;
    - 5,111 Safes checked: **4,700 with modules**, 366 unreadable (rate limits, see the fix).
    - Hand-check `0x911a…` (read-only): Safe `0x0d7c…` is v1.4.1 L2 (slot 0 `0x29fc…`); module `0x75cf…` calls MultiSend; USDC `Approval` of 130,000 units ($0.13) to `0xeE8F…` (log #19); later module calls in the tx emit no further Approval → allowance left open → **R10 correct**. The $5,944 "at risk" is the Safe's USDC balance.
  - **Ethereum 24 h re-run with the rpc fix (`data/run-38f-eth2`):**
    - the RPC hit its per-second limit many times during the run (eth_getTransactionByHash 27, receipts 23, eth_call 6 …). All were retried and recovered;
    - owner-signed incidents **identical to run-38e-eth** (794 = 794, same ids and rules; at-risk and scanned USD differ by <1% from token prices read at a different time);
    - module results identical to the first run (1,443 executions, 161 flagged, same rule counts);
    - **282 Safes with modules, 0 unknown** (was 32 unknown). 5 Safes have more than 10 modules.
    - The fix changed no incident in this window. The false-R14 risk it removes did not occur here, but would on a busier run.
  - **Decision for the user (not done overnight):** a full 24 h Base re-run would take about **10 hours** on free RPCs, so it was not started. Options: (a) accept the smoke run as the Base check; (b) run it on a paid RPC; (c) turn module monitoring off for Base.
  - **14 Dec 2026, user said "do it":** the full 24 h Base re-run was started (blocks 68,451,599 → 68,883,599, same as run-38e-base, into `data/run-38f-base`; read-only, free RPCs, keep-awake until it exits; expected about 10 h). Check: owner-signed incidents identical to run-38e-base; module numbers reported; 0 unknown expected. Undo: delete the folder.
  - **Workflow change:** the Base cap in `.github/workflows/tracker.yml` was lowered from 3,000 to **1,200 windows** (≈6.7 h of chain, ≈3 h of run time), so one run stays inside GitHub's time limit while keeping up with the 6-hourly schedule. YAML re-parsed: 12 steps.

## Step 39: publish the tracker: prepared locally, not pushed (14 Dec 2026)
- **Status:** PLANNED (covered by the overnight instruction; the push itself stays with the user).
- **What:**
  1. A small installer-free git (MinGit, the official portable build from git-for-windows) in the session scratchpad, only to check ignore rules and what a commit would contain. No commit, no push.
  2. `.gitignore`: allow `tracker/data/published/` only (`incidents.json`, `stats.json`, `modules.json`). Every other `data/` stays ignored, including the run folders, logs and state.
  3. `tracker/scripts/publish.ts`: copies the accepted run's outputs into `tracker/data/published/` with only the public fields: tx_hash, chain, block, time, safe (shortened), failed rules, details, usd_at_risk, usd_moved, label, source.
  4. `.github/workflows/tracker.yml`: a schedule every 6 hours plus a manual run.
     - Node 22, `npm ci`, then scan both chains from the saved checkpoint, then publish, then commit `tracker/data/published/` only if it changed.
     - Alchemy key from the GitHub secret `ALCHEMY_API_KEY`, never echoed.
     - Fails closed: a failed scan commits nothing.
     - The checkpoint (`state.json`) is kept with the GitHub Actions cache, so nothing private is committed.
  5. `tracker/README.md`: what it does, rules, honest caveats (current prices, "at risk" meaning, coverage), how to run locally, secrets.
- **Check:**
  - tsc and tests pass;
  - `git check-ignore` confirms `.env` files, keys, scratch and run folders are ignored, and the published files are not;
  - a secret scan of every file a commit would add (patterns: `alch_`, `PRIVATE_KEY=0x`, 64-hex keys in `.env`-like files) finds nothing;
  - the workflow YAML is parsed with a YAML parser.
- **Left for the user:** a GitHub repo choice (public or private; the remote today is `Abishek129/gorget-website`), adding the `ALCHEMY_API_KEY` secret, the first commit and push.
- **Undo:** delete the new files; revert `.gitignore`.
- **Status update:** DONE as prepared, **not committed and not pushed** (14 Dec 2026).
- **Result:**
  - **Files:**
    - `tracker/scripts/publish.ts`: public fields only. Fails closed on any malformed input, an unshortened Safe address or anything that looks like a key.
    - `tracker/scripts/seed-live.ts` (**new**, not in the plan): if the Actions cache is lost, it rebuilds the checkpoint and incident list from the published files. Without it, a lost cache would reset history.
    - `.github/workflows/tracker.yml`, `tracker/README.md`;
    - `.gitignore` (`!tracker/data/`, `tracker/data/*`, `!tracker/data/published/`);
    - `tsconfig` includes `scripts/`; `npm run publish`.
  - **Design detail:** the scanner works in `tracker/data/live/`, which is kept in the Actions cache and never committed. Each run is capped (Base 3,000 windows = 300,000 blocks, Ethereum 200 windows), so a long gap is caught up over several runs instead of hitting the 5 h job limit. The scanner state is saved even after a failed scan, but publish and commit run only after success.
  - **Checks:**
    - **MinGit:** portable git 2.56.1 (official release; SHA-256 equals the release digest; Authenticode signature valid), in the scratchpad. Used read-only.
    - **`git check-ignore --no-index`:** ignored are all `.env` files, `tracker/data/{state,stats}.json`, run folders, `data/live/*`, logs, `*.tmp` and `state.json` even inside `published/`. Included are the 3 published files, the scripts, the tests and the workflow.
    - **Secret scan** of every changed or untracked file in the repo (63 files: `alch_…`, Alchemy URL with key, `PRIVATE_KEY=0x…`, PEM keys): **0 hits**.
    - **Workflow YAML** parsed with `yaml@2` in strict mode (unique keys): 12 steps in the planned order; the secret is only passed via `env`, never echoed.
    - `publish.ts` on the 38f Ethereum smoke output: 56 incidents, 24 Safes with modules. Round trip publish → seed → identical incidents and checkpoint; a second seed does nothing.
    - tsc and tests (41/41) green.
  - **Noticed while checking (for the user, not touched):** the working tree also has older uncommitted changes outside the tracker:
    - `web/app` (including a rename to `web/app/_wt`);
    - `gorget-rs`, `acceptance`, `scripts`;
    - `docs/Gorget-guardrails.xlsx`;
    - and a `WhatsApp Image 2026-12-01 at 2.56.37 PM.jpeg` in the repo root.
    - Decide what goes into the first commit; the image probably shouldn't.

## Step 40: R14 in the Gorget server: no unlimited token approvals (14 Dec 2026)
- **Status:** PLANNED (covered by the overnight instruction).
- **Rule R14:** block any approval the simulated tx grants, **even to an allowed spender**, when it is unlimited:
  - ERC-20 `Approval` value ≥ 2^255 (covers `type(uint256).max` and near-max);
  - Permit2 approval amount = `type(uint160).max`;
  - `ApprovalForAll(…, true)`.
  - Optional policy field `maxApprovalUsd`: for priced tokens, an allowance above it is also blocked.
- **Gap found while planning:** the simulator only reads ERC-20/721 `Approval` and `ApprovalForAll`. A Safe calling **Permit2 `approve`** emits Permit2's own event, which nobody reads today, so **R10 misses it as well**.
  - Fix: the simulator also reports Permit2 `Approval(address,address,address,uint160,uint48)` when emitted by the Permit2 address (topic recomputed; Permit2 code checked on Base Sepolia). R10 and R14 both use it.
- **Files:** `gorget-rs/gorget-sim/src/simulate.rs`, `gorget-rs/gorget-server/src/{rules,policy}.rs` (unit tests); the TS reference backend (`backend/src/{rules,simulate}.ts`) is kept in step for parity; a new acceptance scenario "unlimited approval to an allowed spender → blocked R14".
- **Toolchain (this PC has none):**
  - Rust 1.92.0, GNU host (MSVC needs an admin install), installed per user with `rustup-init`;
  - MinGW-w64 GCC for the C parts (blst, c-kzg, ring, secp256k1), via winget portable or zip, per user;
  - Foundry 1.10.0 Windows binaries (Anvil for the acceptance suite), per user.
  - **If the toolchain can't be set up without admin rights, the code and tests are still written, the step is marked "built, not compiled", and the reason is recorded.**
- **Check:**
  - `cargo test` (sim + server) green;
  - TS backend tests green;
  - acceptance suite green, including the new scenario, if Anvil runs here.
- **Undo:** revert the files.
- **Status update:** DONE (14 Dec 2026).
- **Result:**
  - **Verified first:**
    - Permit2 events read from the Uniswap/permit2 source (`IAllowanceTransfer.sol`, main): `Approval(address,address,address,uint160,uint48)` and `Permit(address,address,address,uint160,uint48,uint48)`, with owner, token and spender indexed. Topics computed with keccak and re-checked in Rust and TS tests.
    - Permit2 `0x0000…8BA3` has code on Base Sepolia (chain 84532).
  - **Simulator (`gorget-sim/src/simulate.rs`):** a new pure `approval_from_log`.
    - It now also reports Permit2 `Approval`/`Permit` logs (only when emitted by the Permit2 address; token from topic 2) as kind `permit2`.
    - It marks ERC-721 single approvals with `standard: "erc721"`. Before, the token id was reported like an ERC-20 amount, so a large id could have read as "unlimited".
    - Malformed approval-shaped logs → `unsupported` → R1 block.
  - **Server (`rules.rs`, `policy.rs`, `check.rs`):**
    - **R14** blocks, even for an allowed spender:
      - ERC-20 amount ≥ 2^255;
      - Permit2 amount ≥ 2^159 (covers `type(uint160).max`);
      - `ApprovalForAll(true)`.
    - Optional policy `maxApprovalUsd` (whole dollars): a priced allowance above it → R14; an unpriced token can't be checked → R14 (fail closed).
    - R10 now also covers Permit2 allowances, which closes the gap found while planning.
    - Reports without `standard` are read as ERC-20 (the stricter reading); an unknown standard → malformed → block.
  - **Behaviour change:** `ApprovalForAll(true)` to an unknown spender now returns R10 **and** R14. The existing unit test was updated. No acceptance scenario used it.
  - **TS reference (`backend/src/{policy,simulate,rules,check}.ts`):** the same R14, Permit2 and ERC-721 changes.
  - **Toolchain set up per user, no admin:**
    - Foundry **1.10.0** Windows binaries in `%USERPROFILE%\.foundry\bin` (official release; SHA-256 equals the release checksum);
    - `cargo build --release` for the acceptance suite.
  - **Checks:**
    - `cargo test --workspace`: server 32, sim 9 (incl. `approvals_from_logs`, `r14_unlimited_approvals`), all green.
    - TS: `tsc` clean, `rules.test.ts` 16/16.
    - **Acceptance suite (Rust server, Anvil fork of Base Sepolia): 37/37 green** in 86 s, including the new `R14 · unlimited approvals`:
      - `approve(attacker, max uint256)` → BLOCK R10+R14, reverts `NotApproved` on-chain;
      - Permit2 `approve(attacker, max uint160)`, run through the real Permit2 contract on the fork → BLOCK R10+R14, reverts `NotApproved`.
    - Existing scenarios 9 / hidden-approval (1,000,000 USDC, limited) are unchanged: R10 only.

## Step 41: R13 in the Gorget server: expected-payment (intent) matching (14 Dec 2026)
- **Status:** PLANNED (covered by the overnight instruction).
- **What the co-founder asked:** "R13 Off Chain Intent Match (POST /intent webhook and CSV upload; diff simulated balance changes against expected transfers; fail closed)".
- **Design (decisions made overnight, for the user to review):**
  - An **intent** is a list of expected transfers `{token, to, amount}` (ETH as token `0x0`) for one Safe, with an expiry (default 24 h, max 7 days) and a free-text reference.
  - **`POST /intent`** (JSON) and **`POST /intent/csv`** (`text/csv` with `token,to,amount` rows, plus `?safe=&reference=&expiresIn=`).
    - Both need the header `Authorization: Bearer <INTENT_API_TOKEN>` from the server's `.env`, compared in constant time.
    - **If no token is configured, both endpoints are off** (fail closed). Without this, anyone could post an intent that matches their own attack.
  - **Rule R13** (only when the policy has `requireIntent: true`): the simulated outflows of the Safe must **exactly equal** one open intent: the same multiset of (token, recipient, amount), nothing extra, nothing missing.
    - No intent, an expired one, or any difference → **block**, with the difference listed ("expected 8,000 USDC to 0x…, simulated 8,000 USDC to 0x… + 500 USDC to 0x…").
    - On approval, the matched intent is used up (single use).
    - Txs that move nothing (pure config changes) aren't covered by R13; R4/R5/R11 handle those.
  - Intents are stored on disk (`data/intents.json`) and reloaded at start, so a restart doesn't lose or revive them. Used ones stay listed as used.
  - **`GET /intents?safe=`** lists open and used intents (no secrets).
  - The demo policy keeps `requireIntent: false`, so all existing scenarios behave as before. The acceptance suite runs a second server with `requireIntent: true`.
- **Files:** `gorget-rs/gorget-server/src/{intent.rs (new), rules.rs, policy.rs, check.rs, main.rs}`; acceptance tests; `.env.example` gets `INTENT_API_TOKEN=`.
  - The TS reference gets the same rule, or is marked "R13: Rust only", whichever is smaller; recorded either way.
- **Check:**
  - unit tests: exact match passes, extra recipient / missing / different amount / other token / expired / used intent blocks, CSV parse errors refuse the whole upload, wrong or no token → 401, no token configured → endpoints off;
  - acceptance: with `requireIntent`, the control payment with a matching intent executes, without one it is blocked R13, and a tampered amount is blocked R13.
- **Status update:** DONE (14 Dec 2026); full-suite regression result below.
- **Result:**
  - **New `gorget-rs/gorget-server/src/intent.rs`:**
    - strict JSON and CSV parsing: header `token,to,amount`; `ETH` or `0x0` for ether; amounts as positive integers in the smallest unit; one bad line refuses the whole upload and names the line;
    - simulated outflows of the Safe (ETH sent + ERC-20 sent; an outgoing NFT → R13 block);
    - exact multiset matching. A block names the closest open intent and the difference ("not expected: …", "expected but missing: …");
    - an atomic on-disk store (`INTENTS_FILE`, default `data/intents.json`); a corrupt file refuses to start, it is never read as empty;
    - a constant-time bearer-token check.
  - **`check.rs`:**
    - R13 runs after the other rules (only with `requireIntent` and a successful simulation; a tx that moves nothing is not covered).
    - On a match, the intent is **marked used and saved before** the approval is written, and released if that write fails. A crash can never let one intent approve two txs.
    - The response gains `"intent": "<id>"`.
  - **Endpoints (`main.rs`):**
    - `POST /intent` and `POST /intent/csv?safe=&reference=&expiresInSeconds=` → 201;
    - `GET /intents` → open, expired and used intents.
    - Status codes: no `INTENT_API_TOKEN` → 503 (off); wrong or missing token → 401; bad input → 400.
  - **Config/policy:**
    - `INTENT_API_TOKEN` is optional, 24–256 printable characters; errors name the setting, never the value.
    - Policy `requireIntent` (default false; the demo policy is unchanged).
    - `.env.example` gets `INTENT_API_TOKEN=` and `INTENTS_FILE=`.
  - **Decisions made overnight (for the user to review):**
    1. `GET /intents` **also needs the token**: intents reveal payees and amounts.
    2. The server **refuses to start** with `requireIntent: true` and no token (no intent could ever be posted).
    3. Expiry default 24 h, allowed 60 s – 7 days; at most 100 transfers per intent.
    4. **TS reference: "R13: Rust only"** (the smaller option, as planned). The new acceptance file skips itself when `GORGET_SERVER=ts`.
  - **Checks:**
    - `cargo test --workspace`: server **38** (5 new in `intent.rs` + 1 config), sim 9, all green.
    - New **`acceptance/intent.test.ts`: 8/8 green** (Rust server, Anvil fork of Base Sepolia, policy with `requireIntent: true`):
      - endpoints need the token (401);
      - a CSV with a bad line is refused whole and nothing is stored;
      - no intent → R13, and the owners' forced execution reverts `NotApproved`;
      - a matching intent → allow, executes, intent `used`; the same payment again → R13;
      - a tampered amount (5,001 vs 5,000) → R13 and the intent stays open;
      - a CSV intent for a two-payee MultiSend: exact batch (in another order) executes; a batch with an extra payee → R13 "not expected";
      - used and open intents survive a restart;
      - without a token: `requireIntent` refuses to start, and with it off the endpoints answer 503.
    - Added to the suite's `npm test`; `acceptance/data-intent/` is git-ignored.
    - **Full acceptance regression (Rust server): 45/45 green** in 98 s (37 earlier + 8 intent). The TS reference run earlier in the night: 17/17 (agent, x402 and intent tests skip themselves for TS).
- **Undo:** revert the files; delete `data/intents.json`.

## Step 42: live tracker on this PC, shown on the Vercel site through ngrok (14 Dec 2026)
- **Status:** IN PROGRESS (approved 14 Dec 2026). Code done and tested locally; waiting for the user's ngrok sign-in.
- **Decided by the user (14 Dec 2026):** stop the local 24 h Base run (done: stopped, no scan process left; `data/run-38f-base` holds a partial run and can be deleted). Website stays on Vercel, the Gorget server runs on this PC, the tunnel is **ngrok**, and tracking updates should show on the website live.
- **Why:** GitHub Actions scans only every 6 hours. A scanner running nonstop on this PC keeps up with both chains (Base: 1 h of chain in about 26 min), so the site can be a few minutes behind the chain instead of hours.
- **Facts checked (ngrok docs, 14 Dec 2026):**
  - Free plan: one assigned dev domain that stays the same across restarts; 1 active endpoint; **1 GB outgoing per month**; a free account (sign-up) and an authtoken are needed.
  - Free endpoints show a browser warning page to visitors with a browser; a client we control skips it with the header `ngrok-skip-browser-warning`.
  - Some third-party articles mention a 2-hour session cap on the free plan; ngrok's own pages don't. To check in practice (the start script reconnects if needed).
  - Consequence for the design: **only Vercel's server talks to ngrok**, never visitors' browsers. No warning page for visitors, and small cached JSON keeps well under 1 GB.
- **Design:**
  ```
  Visitor → Vercel site /tracker → Vercel /api/tracker (server side, cache ~30 s)
                                       │ ngrok-skip-browser-warning + feed token
                                       ▼
                          ngrok dev domain → this PC 127.0.0.1:8820 (tracker feed, read-only)
                                                   ▲
                                 tracker scanner, nonstop (Base + Ethereum)
  ```
  - If the PC is off or the feed fails: the page shows the last snapshot committed by the GitHub Actions backup run, labelled "snapshot from <time>", never fake "live".
- **Actions:**
  1. **Scanner follow mode** (`tracker/src/scan.ts --follow`): after catching up, keep scanning new blocks of both chains, a few blocks behind the tip; save the checkpoint and write the public files (same fields and secret check as `publish.ts`) after every chunk. Stops cleanly on Ctrl+C. Rate-limit errors are retried (Step 38f fix).
  2. **Tracker feed** (`tracker/src/feed.ts`): a tiny read-only HTTP server on **127.0.0.1:8820** only. `GET /stats`, `/incidents`, `/modules`, `/health` (how far behind each chain is). Answers only with the published public fields, and only when the request carries the feed token (`TRACKER_FEED_TOKEN` in the git-ignored `.env`), so strangers can't use up the 1 GB.
  3. **ngrok:** the user creates a free ngrok account. I install the ngrok agent without admin rights (official download, checksum checked) and the user adds the authtoken (`ngrok config add-authtoken`; stored in ngrok's own config, never in the repo or in chat). One endpoint: the dev domain → `127.0.0.1:8820`.
  4. **Vercel site:** new `/tracker` page and `/api/tracker` route in `site/`. The route reads the ngrok URL and token from Vercel environment variables (`TRACKER_FEED_URL`, `TRACKER_FEED_TOKEN`, which the user adds in Vercel's settings), caches for about 30 s, and falls back to the committed snapshot. The page shows: incidents (newest first), per-chain stats, Safes with modules, and a "live / snapshot" badge with how far behind the chain it is.
  5. **Start script** `scripts/start-live.ps1`: starts the scanner (follow mode), the feed and ngrok; keeps Windows awake; restarts any of them if it stops; prints the public status.
  6. GitHub Actions stays as the backup scanner (every 6 h).
- **Not in this step:** the Gorget server/treasury demo stays on the existing Dev Tunnel (Step 30). ngrok's free plan allows only one endpoint; moving the demo too would need a small gateway on this PC that serves both behind one address. Can follow as a later step.
- **Files:** `tracker/src/scan.ts`, new `tracker/src/feed.ts`, `tracker/scripts/publish.ts` (shared code), tests in `tracker/test/`, new `site/app/tracker/`, `site/app/api/tracker/route.ts`, `site/lib/tracker.ts`, nav link, `scripts/start-live.ps1`, `.env.example` (`TRACKER_FEED_TOKEN=`, `TRACKER_FEED_PORT=8820`).
- **Check:**
  1. tsc clean and all tracker tests pass (new: follow mode stops at the tip and continues; feed refuses without the token; feed returns only public fields).
  2. Run locally for at least 1 hour: both chains stay within a few minutes of the tip; no "unknown" Safes from rate limits.
  3. Through ngrok: without the token → refused; with it → data. Ports other than 8820 aren't reachable. Key scan of every feed response: 0 secrets.
  4. Site locally (`npm run dev` in `site/`): live badge with the feed on; snapshot badge with the feed off.
  5. On Vercel (after the user pushes and adds the 2 environment variables): the same two checks on the public site.
- **Undo:** stop the start script; `ngrok config` remove or uninstall the agent; delete the ngrok account; revert the files; remove the 2 Vercel variables.
- **Progress (14 Dec 2026):**
  - **Changes from the plan:**
    - The live loop is a separate script (`tracker/scripts/live.ts`) that runs the unchanged scanner in rounds (Base 30 windows = 10 min of chain, then Ethereum 1 window), instead of a `--follow` flag inside `scan.ts`. The two chains share the same output files, so they take turns. A fresh start covers only the last hour.
    - The feed serves one document, `/v1/snapshot` (newest 100 incidents, last 7 days of stats, Safes with modules, notes), plus `/v1/health`. Fields are copied one by one (`buildSnapshot` in `tracker/src/live-core.ts`), so a new scanner field can't leak by accident.
    - `publish.ts` also writes `feed.json` (the same document), so the GitHub Actions snapshot and the live feed look the same to the site. The site copies it in at build time (`site/scripts/tracker-snapshot.mjs`; output `site/lib/generated/`, git-ignored).
    - ngrok runs with `--inspect=false`, so its local inspector keeps no copies of requests (which would include the token header).
    - Rate limit (60/min) counts only requests with the right token, so strangers can't lock the site out.
  - **ngrok install:** winget's `Ngrok.Ngrok` had no installer for this PC. Downloaded the official zip (`bin.equinox.io/c/bNyj1mQVY4c/ngrok-v3-stable-windows-amd64.zip`, the address in ngrok's Windows docs; SHA-256 `C202F101…7029`). Authenticode signature **Valid, "ngrok, Inc."**. Installed per user at `%LOCALAPPDATA%\ngrok\ngrok.exe`, v3.39.14. Not signed in yet.
  - **Feed token:** 43 random characters generated into `tracker/.env` (git-ignored), never printed.
  - **Checks so far:**
    1. Tracker tsc clean; tests **48/48** (6 new: idle/back-off, token check, token strength, snapshot fields, fail closed, secret guard).
    2. Live loop, round 1 (6 min): Base 30 windows, Ethereum 1 window, published (67 incidents, 972 Safes with modules). Base gains about 5 min of chain per round, so it catches up from 1 h in about an hour. Ethereum stays about 13 min behind by design (64 confirmations).
    3. Feed (local): no token → 401; wrong token → 401; POST → 405; with token → 200, **11 KB gzipped** (59 KB plain); same ETag → 304; no token or `alch_` in the output; listens on 127.0.0.1 only.
    4. Site: typecheck and production build OK (`/tracker` and `/api/tracker` dynamic). With the local feed → **LIVE**. Feed unreachable + a snapshot → **SNAPSHOT**. The token is in no page and no file under `.next/static` or `.next/server`.
  - **Bandwidth estimate:** at most 1 feed call a minute (CDN `s-maxage=60` + a 60 s server cache) × 11 KB ≈ 475 MB a month in the worst case. Unchanged data answers 304, so in practice it's less. Inside ngrok's free 1 GB.
  - **ngrok signed in** (14 Dec 2026): the user pasted the authtoken in the chat (not as advised). It was stored with `ngrok config add-authtoken` (`%LOCALAPPDATA%\ngrok\ngrok.yml`) and not printed. **To do: the user resets the token in the ngrok dashboard after setup, then runs `add-authtoken` again with the new one.**
  - **Started with `scripts/start-live.ps1`** (06:05 IST): live loop, feed and ngrok up; the script found the public address and the health check through it passed.
  - **Public checks (through ngrok):** no token → 401; wrong token → 401; with token → 200, 14 KB gzipped; a path outside the feed (`/../../.env`) → 404; no token or `alch_` in the body.
  - **Finding:** without `--url`, ngrok gave a temporary address that **contains this PC's public IPv6 address** (`…2405-201-…ngrok-free.app`). Only Vercel's server would see it, but the account's fixed dev domain is better (no IP, same after restarts). Waiting for the user to send the domain from the dashboard (Domains page); it then goes in `tracker/.env` as `NGROK_URL`.
  - **Fixed domain** (user, 14 Dec 2026): `<your-ngrok-domain>` (the real one is only in `tracker/.env`) → `NGROK_URL` in `tracker/.env`. Restarted with `start-live.ps1` (06:15 IST); the IP-based address is no longer used.
  - **Public checks on the fixed domain:** no token → 401; wrong token → 401; with token → 200, 13.7 KB gzipped; `/admin` → 404; no token or `alch_` in the body. Base 44 min behind and catching up; Ethereum 13 min (by design).
  - **Remaining:** commit and push (the user decides which files), 2 Vercel variables (`TRACKER_FEED_URL`, `TRACKER_FEED_TOKEN`), check LIVE on the public site, and the ngrok token reset.
  - **Decided by the user (14 Dec 2026):** the website lives in a **separate repo, `gorget-site`** (not on this PC). **Option A: no GitHub Actions backup.** When the PC is off, the page says OFFLINE.
    - Site code changed accordingly:
      - the snapshot build step was removed (`site/scripts/tracker-snapshot.mjs`, `site/lib/generated/`, the `pre*` npm scripts);
      - `lib/tracker.ts` now has three states: LIVE / DELAYED / OFFLINE. While offline, a server instance shows data it received in the last 24 h, labelled with its age.
    - `.github/workflows/tracker.yml` and `publish.ts`'s `feed.json` stay in this repo, unused for now (a later option B).
  - **Re-checked:** site typecheck and build OK.
    - Through the real ngrok address → **LIVE** (100 incidents).
    - Feed unreachable → **OFFLINE**.
    - Token in no page and in no file under `.next/static`.
  - **`docs/TRACKER_FOR_WEBSITE.md`** (for the gorget-site maintainer) covers:
    - the data path and its rules (server-to-server only);
    - the Vercel variables and the feed API (headers, endpoints, errors, full response with field meanings, rule names);
    - what the page shows (badges, cards, list, modules, notes);
    - caching and bandwidth;
    - which ready-made files to copy, a minimal fetch example, and checks before going public.
  - **Public check (14 Dec 2026):** the Vercel site (`gorget-2iro.vercel.app`) showed **LIVE** through the feed: about $39.5M scanned in about 8 hours of chain.
- **Outage (14 Dec 2026, 16:52 IST):**
  - Windows Defender flagged `%LOCALAPPDATA%\ngrok\ngrok.exe` as "Trojan:Win32/Kepavll!rfn" and quarantined it. This is very likely a false positive: the file is the official zip, Authenticode "ngrok, Inc.", SHA-256 C202F101…7029.
  - The tunnel closed. `start-live.ps1` could not restart ngrok (file missing), so it stopped the scanner and feed as well. The site showed OFFLINE with no data, because Vercel server instances don't keep `lastGood`.
  - **Decision (16 Dec 2026):** the user restores ngrok in Windows Security (Protection history → Allow on device) and keeps the same URL.
  - Before restarting, Claude re-checks that the restored file has the same signature and SHA-256.
  - **Restored (16 Dec 2026, 09:40 IST):**
    - The user clicked Restore. The restored file has a valid "ngrok, Inc." signature, v3.39.14. Its hash couldn't be compared, because Defender now blocks reading the original zip.
    - `start-live.ps1` restarted on the same URL (health ok), and the site is reachable again.
    - The site shows **DELAYED**, not LIVE:
      - The PC slept 4 times on 16 Dec (13:47, 15:37, 17:12, 19:04–21:31). Keep-awake doesn't stop sleep that the user starts, or closing the lid.
      - Base is about 45 h behind after the 2-day gap and isn't catching up (lag 157,757 s → 161,902 s over rounds 28–33). Ethereum is fine (about 13 min, by design).
    - The 7-day total jumped to about $1.2B. Ethereum shows about $465–489M a day, against about $96M a day for both chains in the earlier 24 h runs. Flagged txs alone moved $290M, the largest $49.9M (USDT, R10) plus several of about $10M (R0+R2+R5, same refundReceiver). Not verified yet.
  - Follow-ups (some now Steps 43–44): the restart loop should not take down the scanner when only ngrok fails; the tracker feed should carry the real data start time, since the "last 7 days" label is shown before 7 days exist; "at risk" should count each Safe once.

## Step 43: skip the 2-day Base gap so the live tracker is current again (16 Dec 2026)
- **Status:** DONE (17 Dec 2026), with one new finding below (approved 16 Dec 2026: "yes, skip the base gap and verify the $1.2B").
- **Why:**
  - The tracker was off for 2 days (Step 42 outage), so Base is about 45 h behind.
  - At 10 min of chain per round, about 7 min of work, it would need days to catch up, longer when the PC sleeps. The site stays DELAYED meanwhile.
  - Ethereum is current and stays untouched.
- **What:** move the Base checkpoint to just behind the chain tip. The skipped blocks are recorded as a **gap** and shown on the site, never silently.
- **Actions:**
  1. Stop `start-live.ps1` (tracker, feed, ngrok), and make sure no scan process is left running.
  2. Back up `tracker/data/pc-live/{stats,state}.json` to `tracker/data/pc-live/backup-step43/`.
  3. Set Base `lastBlock` in both files to the tip − 10 confirmations − 3,000 blocks, so the first round scans the last 10 min.
  4. Append to `stats.chains.base.gaps`: `{ fromBlock, toBlock, fromTime, toTime, reason }`, with times from the real block timestamps (read-only RPC).
  5. `buildSnapshot` (`tracker/src/live-core.ts`):
     - passes `gaps` through per chain, with fields picked one by one;
     - adds one plain-language note per gap ("Base blocks X–Y (time–time) were not scanned: the tracker PC was offline").
     - The site already shows `notes` under "How this is measured", so no site change is needed.
  6. Unit test for the gap note; `tsc` and the tracker tests.
  7. Restart `start-live.ps1`.
- **Files:** `tracker/src/live-core.ts`, `tracker/test/live.test.ts`, data files in `tracker/data/pc-live/` (git-ignored).
- **Check:** after one round the site shows LIVE, Base is under about 3 min behind, and the gap note is in the feed's `notes`.
- **Undo:** stop the tracker, copy the two backups back, revert `live-core.ts`.

- **Result (Step 43):**
  - Base checkpoint moved from 70,379,001 to 71,274,854 (tip 71,277,864 − 10 − 3,000). Backups are in `tracker/data/pc-live/backup-step43/`.
  - Gap recorded: blocks 70,379,002–71,274,854, 2026-12-14T16:36:16Z → 2026-12-16T18:22:26Z.
  - `buildSnapshot` passes `gaps` through per chain and puts a "Not scanned: …" note first. Test added: tracker tests 49/49, `tsc` clean.
  - **Check passed:** round 1 brought Base to 456 s behind. The public feed shows the gap note.
  - **New finding:** the tracker is started from inside a Claude session, so it stops when that session ends. It stopped at about 00:26 IST on 17 Dec and was restarted at 06:12, leaving a new Base gap of about 5.8 h. To keep it running, the user starts `scripts\start-live.ps1` in their own PowerShell window.

## Step 44: verify the "$1.2B scanned" figure (16 Dec 2026)
- **Status:** DONE (17 Dec 2026): mostly real, but about 20% is notional (see Result). The fix is proposed, not started.
- **Why:**
  - The 7-day total jumped to about $1.24B, almost all Ethereum (about $465–489M a day). The earlier 24 h test runs found about $96M a day for both chains.
  - The figure is on the public home page.
- **Facts so far** (from `state.json` `tokenVolumeUsd`, Ethereum, USD moved per token): USDT 283M, **`0x8b14…caea` 244M**, USDC 199M, WETH 122M, wstETH 78M, **`0xe2e7…c372` 50M**, `0x2387…086a` 24M, `0xcd5f…b7ee` 23M.
- **Actions (read-only):**
  1. For each top token: `name`/`symbol`/`decimals`/`totalSupply` on Ethereum (read-only `eth_call`, public RPC) and the price the tracker used (DeFiLlama).
  2. The largest transactions behind the suspicious tokens: read the receipts and compare the Transfer amounts × price with what the tracker counted.
  3. Verdict per token: real, or mispriced / miscounted.
- **Not in this step:** changing the scanner. If something is wrong, the fix is proposed as its own step.
- **Check:** every token over $20M explained, with the evidence written here.
- **Result (Step 44)**, from read-only checks (Ethereum public RPC, DeFiLlama):
  - Top tokens: USDT, USDC, WETH, wstETH ($1,713), weETH ($1,521), aEthUSDT ($0.999), spUSDT (Spark Savings USDT, $1.039). All are real tokens with sane prices.
  - **ADI** (`0x8b14…caea`, 18 decimals, 1B supply, DeFiLlama $6.95, so a $6.95B notional cap): $244M "moved" came almost entirely from **two single transfers** by Safes: 30M ADI ($208.5M, tx `0x7cd2…f288`) and 5M ADI ($34.8M, tx `0x5b27…930a`). All other ADI senders together moved about $2.4M.
    - These are real on-chain transfers, but their value is notional: 3.5% of the supply moved in two treasury-style transfers of a thinly traded token.
  - The largest single item, $49.9M USDT (R10), is a deposit into Spark Savings (spUSDT). Moves into and out of vaults count each time value leaves the Safe, which matches the definition "value leaving Safes" but inflates "volume".
  - **Verdict:** about $1.0B of the $1.24B is liquid, correctly priced value. About $243M (about 20%) is two notional ADI transfers. The total also covers only about 2.5 days of data (Ethereum since 14 Dec; Base minus the gap), not 7.
  - **Proposed fix (not started, needs approval):** count a token in the headline only when it is liquid (for example, DeFiLlama `confidence` ≥ 0.9 plus an allowlist of major tokens, or cap any single transfer at 1% of the token's supply). Report the rest separately as "other tokens (notional)".

- **Second skip (17 Dec 2026, approved: "yes, skip the gap"):**
  - Base blocks 71,283,855–71,392,276 (2026-12-16T18:52:26Z → 2026-12-17T00:53:50Z), reason "tracker stopped when the Claude session that started it ended". Backups in `tracker/data/pc-live/backup-step43b/`.
  - The skip script (scratchpad `step43-skip.mts`) gained `--bak` and `--reason`.
  - The tracker now runs in its **own PowerShell window** (`Start-Process`, `-NoExit`), not inside the Claude session.

## Step 45: count only liquid tokens in the headline "scanned" figure (planned 17 Dec 2026)
- **Status:** DONE (17 Dec 2026; approved: "yes, go ahead with step 45"), with data option (b).
- **Why:**
  - Step 44 found that about $243M of the $1.24B came from two treasury transfers of ADI, a thinly traded token, priced at DeFiLlama's $6.95.
  - DeFiLlama's `confidence` (already required ≥ 0.9) didn't stop it, and neither did the $500M per-transfer cap.
  - A headline number must be money that could really be sold at that price.
- **Rule:**
  1. **Major tokens** (a short list per chain, below) count in full.
  2. **Any other priced token:** one transfer counts in the headline only up to **$1M**. Anything above is left out of `usdScanned` and added to a new `usdOtherTokens` total, with `otherTokenTransfers` counting them. Nothing disappears silently.
  3. Unpriced tokens stay at $0, as now.
  4. The same rule applies to `usd_moved`, `usd_at_risk` and `moduleUsdMoved`, so all figures agree.
- **Major-token list:** built from the tokens actually seen, not from memory.
  - Candidates: the tokens that make up 90% of the dollar value on each chain (19 on Ethereum, 16 on Base).
  - Each one is checked on-chain (`name`/`symbol`/`decimals`, read-only) and against DeFiLlama, and is kept only if it is a stablecoin, ETH or a liquid-staked/wrapped ETH, BTC-wrapped, or a lending/savings receipt for one of these.
  - The list goes into `tracker/src/config.ts` with each address's symbol, and is recorded here for review.
- **Files:** `tracker/src/config.ts` (lists), `tracker/src/scan.ts` (the rule in `moved` and at-risk), `tracker/src/live-core.ts` (pass `usdOtherTokens` through, add a note), `tracker/test/rules.test.ts`/`live.test.ts`.
- **Data:** existing totals were counted under the old rule. Two options for the user:
  - (a) re-scan the current window (about 2.5 days of Ethereum; slow on free RPCs);
  - (b) correct the current totals once, from the recorded big transfers. The two ADI transfers are known exactly ($208.5M + $34.8M), so subtract them, add them to `usdOtherTokens`, and note it.
  - Recommendation: (b), with a note.
- **Check:**
  - unit tests: a $5M transfer of a major token counts; a $5M transfer of another token gives $1M in the headline and $4M in other; usd_at_risk follows the same rule;
  - tracker tests and `tsc` green;
  - after a live round the feed's `last7Days.usdScanned` drops by about $243M, and `usdOtherTokens` appears.
- **Undo:** revert the files; restore `tracker/data/pc-live/` from a backup taken before the change.
- **Result:**
  - **Major-token lists** in `tracker/src/config.ts`, all taken from the on-chain check of the tokens seen (symbol, name and decimals read on-chain, price from DeFiLlama), none typed from memory:
    - Ethereum, 18: USDT, USDC, USDS, sUSDe, WETH, stETH, wstETH, eETH, weETH, rsETH, WBTC, aEthUSDT, aEthUSDC, aEthWETH, aEthwstETH, aEthweETH, spUSDT, spwstETH.
    - Base, 5: USDC, EURC, WETH, cbBTC, sparkUSDC.
    - Left out on purpose (conservative): ADI, U, apxUSD (trading at $0.895), AUSD, EURCV, LINK, GEN, tokenized stocks (QQQon, IVVon, SPYon, the Base `…c` stocks), SOL on Base, VVV, a Curve LP token, and `0xbb9b…9413`, which has no symbol, a price of 1.4e-14 and a "$15.8B cap" (garbage price).
  - **Rule:** `headlineUsd()` in `prices.ts`. A major token counts in full; any other token counts at most `OTHER_TOKEN_CAP_USD` = $1M per transfer, or per balance in usd_at_risk. The rest goes to `usdOtherTokens` and `otherTokenTransfers` per day and in `last7Days`, and the feed passes it through. New method note "Liquid tokens only in the totals: …".
  - **Tests:** new `test/prices.test.ts` (4). Tracker suite 53/53, `tsc` clean.
  - **One-time correction:** tx `0x7cd2…f288` moved 30,000,000 ADI and `0x5b27…930a` moved 5,000,000 ADI, both on 14 Dec, at $6.9442. $207.3M + $33.7M moved from `usdScanned` to `usdOtherTokens`. Ethereum 14 Dec is now $249M (was $490M). Backups in `tracker/data/pc-live/backup-step45/`.
    - Small approximation: the price is today's, not the one at scan time (difference < 0.5%).
    - Other non-major transfers over $1M counted before the change (for example GEN about $10.5M, `0xbb9b…` about $5.5M) were not corrected; they leave the 7-day window by 21 Dec.
  - **Check passed:** live feed `last7Days.usdScanned` $1.213B, `usdOtherTokens` $241.0M (2 transfers), and the note is present.
    - The headline is not about $1.0B as expected, because a full extra day of Ethereum came in after Step 44 (16 Dec: $468M, 17 Dec so far: $63M).
    - Ethereum's major-token flow is a steady about $465M a day (15 and 16 Dec), so the $96M a day from the single earlier 24 h sample was low.
  - **Seen, not changed:** usd_at_risk is now $542M. 16 Dec Ethereum alone is $368M, and $223M of it is one Safe (`0xc730…fe1d`, one R0+R2 incident). That is a real single Safe's holdings, not double counting. The open follow-up remains "count each Safe once".

## Step 46: Telegram alerts for the Safe tracker (planned 22 Dec 2026)
- **Status:** DONE (live-tested 22 Dec 2026). The bot is @gorget_alertBot; the token is in `tracker/.env` (git-ignored). Live test: the user subscribed through a Start link, the bot saved the row, and a test incident was sent (Telegram accepted it). It isn't running permanently yet; that is Steps 47–51 (Railway). The token was pasted in chat once; get a new one with @BotFather `/revoke` when moving to Railway.
- **What:** people subscribe to alerts for their own Safe. On the marketing site (`/alerts`) they enter the chain and Safe address, click "Open Telegram", and press **Start** in the Gorget bot. From then on, whenever the live tracker flags a transaction on that Safe, the bot sends them a Telegram message.
- **Why:** the tracker already finds risky transactions on real Safes; owners only learn about them if they visit the site. Alerts bring the finding to the owner.
- **Decisions (user, 22 Dec 2026):** tracker incidents only; sign-up through the website form + bot link; Safe wallet address; **mapping key = Telegram chat ID, no phone number** (a bot can't message a phone number; it can only message people who pressed Start, by chat ID).
- **Cost:** free. Telegram Bot API is free; the bot runs on the same PC as the live tracker; the site stays on Vercel's free plan.
- **Actions:**
  1. `tracker/src/scan.ts`: incidents in the live (private) files get `safeFull` (the full address). `publish.ts` already copies public fields only, so it never reaches the website. Test added.
  2. `tracker/src/alerts-core.ts` (pure, tested): parse the Start value `b_<40 hex>` / `e_<40 hex>`, subscription table `chat_id → (chain, safe)` (max 5 per chat), match new incidents, format messages, first run marks existing incidents as seen.
  3. `tracker/scripts/alerts.ts`: the bot. Long polling (`getUpdates`), commands `/start`, `/list`, `/stop <addr>`, `/stopall`, `/help`; checks `data/pc-live/incidents.json` every 30 s; sends at most 1 msg/s per chat; removes subscriptions of people who blocked the bot (403). State in `tracker/data/alerts/` (git-ignored). Token `TELEGRAM_BOT_TOKEN` in `tracker/.env`, never logged.
  4. `scripts/start-live.ps1`: the bot becomes a 4th process (only when the token is set), restarted like the others.
  5. `site/app/alerts/`: the sign-up page; links from the nav, `/check` and `/tracker`. Bot username from `NEXT_PUBLIC_TELEGRAM_BOT_USERNAME`.
  6. README / `.env.example`: new variables.
- **Files:** `tracker/src/scan.ts`, `tracker/src/alerts-core.ts`, `tracker/scripts/alerts.ts`, `tracker/test/alerts.test.ts`, `scripts/start-live.ps1`, `site/app/alerts/*`, `site/app/ui/Nav.tsx`, `site/app/check/*`, `site/app/tracker/*`, `tracker/README.md`, `.env.example`.
- **Check:** tracker tests + `tsc` green; `site` builds; live: subscribe via the page, receive confirmation, a test incident gives exactly one alert, `/list` and `/stop` work; `start-live.ps1` starts and restarts the bot.
- **Undo:** revert the files; delete `tracker/data/alerts/`; revoke the bot token in @BotFather (`/revoke`).
- **Limits:** alerts only while the PC runs `start-live.ps1`; as late as the tracker (minutes); coverage < 100%; anyone can subscribe to any Safe (public data).
- **Needs from the user:** create the bot in @BotFather and put the token in `tracker/.env`, the username in Vercel.
- **Result (22 Dec 2026):**
  - Tracker tests 62/62 (9 new in `tracker/test/alerts.test.ts`, including one that runs `publish.ts` and confirms `safeFull` is dropped); `tsc` clean; `site` builds (`/alerts` is a dynamic page).
  - End-to-end check of `scripts/alerts.ts` against a fake Telegram server on 127.0.0.1 (11/11): the Start link subscribes; a pasted address asks Base/Ethereum and the button subscribes; `/list` works; the old incident isn't sent; new incidents reach only the chats watching that Safe on that chain, once each; a chat that blocked the bot (403) is removed; the outbox ends empty; the token is never printed.
  - Test-only settings: `TELEGRAM_API_BASE` (only `http://127.0.0.1:<port>` is accepted, so the token can only go to Telegram) and `ALERTS_CHECK_MS`.
  - Without a token the bot refuses to start, and `start-live.ps1` prints "Telegram alerts off" and runs the other three as before.
  - **Note:** incidents found before this change have no `safeFull` and never trigger alerts. The running live tracker must be restarted to pick up the `scan.ts` change.

## Step 46b: "✓ Subscribed" confirmation on the website (approved 23 Dec 2026)
- **Status:** DONE (26 Dec 2026). The user saw "✓ Subscribed" on the page after pressing Start.
- **What:** after the visitor clicks "Open Telegram" and presses Start, the `/alerts` page shows "✓ Subscribed" by itself.
- **When the address is saved (user's question):** only when the visitor presses Start, by the bot, together with the Telegram chat ID, as one row. The website saves nothing; until Start the address exists only in the link in the browser. No Start → nothing saved.
- **Why:** visitors otherwise have to switch back and forth to know whether sign-up worked.
- **Actions:**
  1. Website: the form adds a random one-time code (16 letters/digits, made in the browser) to the link: `start=b_<40 hex>_<code>` (59 characters, within Telegram's 64). The page shows "Waiting for you to press Start…" and asks every 4 s, for at most 15 min.
  2. Bot: Start with a code saves the subscription as before and also records `code → (chain, safe, result, time)` for 30 min. The old link form without a code still works.
  3. Feed (`tracker/scripts/feed.ts`, token-protected, read-only): `GET /v1/alerts/status?code=…` → `{ found, status, chain, safe (short) }`. Never the chat ID. Own rate limit (600/min) so polling can't lock out the tracker page.
  4. Site: `GET /api/alerts/status?code=…` validates the code and asks the feed (server-side; the feed token never reaches the browser). If the PC is off, the page says it couldn't confirm and that the bot's reply in Telegram is the confirmation.
- **Files:** `tracker/src/alerts-core.ts`, `tracker/scripts/alerts.ts`, `tracker/scripts/feed.ts`, `tracker/test/alerts.test.ts`, `site/lib/tracker.ts` (export the feed config), `site/lib/alerts.ts`, `site/app/api/alerts/status/route.ts`, `site/app/alerts/AlertsForm.tsx`.
- **Safety:** the code is random (about 95 bits), so it can't be guessed; the website only reads; the chat ID never leaves the PC.
- **Check:** tracker tests + `tsc`; site build; live: site on this PC + bot + feed, subscribe through the page, press Start, see "✓ Subscribed".
- **Undo:** revert the files.
- **Result (26 Dec 2026):**
  - Tracker tests 65/65 (3 new: the code in the Start link, confirmations that are single-use and expire after 30 min, and the real feed answering `/v1/alerts/status` with the token, without the chat ID); `tsc` clean; site builds.
  - **First live try failed, and why:** the 22 Dec test bot was still running. Stopping its task had stopped only the `npx` launcher, not the bot itself. Two bots then shared Telegram's messages; the old one (code from before 46b) received the Start and didn't recognize the link with a code. The page kept waiting (184 checks, no "yes"). The old bot was stopped by process ID.
  - **Second live try passed:** the user subscribed `0x7e57…0002` on Base through http://localhost:3000/alerts; the bot saved the row and the confirmation (`added`); the page showed "✓ Subscribed". Test state was in the scratchpad; the real `tracker/data/alerts/` is untouched.
  - Test programs (bot, feed, site dev server) stopped as whole process trees. An `AGENTS.md` that `next dev` generated in `site/` was removed.
  - **Lesson for Step 48 (Railway):** only one copy of the bot may run. The bot should detect a second copy (Telegram answers `getUpdates` with 409) and log a loud error, and the start script must stop the whole process group.

## Step 47: the Telegram bot's storage moves to SQLite (approved 26 Dec 2026)
- **Status:** DONE (26 Dec 2026). The user subscribed through the page ("✓ Subscribed"); after a bot restart, `/list` still showed the Safe.
- **What:** the bot keeps its data in `tracker/data/alerts/alerts.db` (SQLite, built into Node; no package, no cost) instead of `state.json`. Tables: `subscriptions` (chat_id, chain, safe, created_at; index on chain+safe), `seen_incidents`, `outbox`, `confirmations`, `meta`.
- **Why:** each change is saved on its own and survives a crash or power cut (no whole-file rewrite); the feed can read while the bot writes (WAL mode); it is what Railway will use (Step 48+).
- **Actions:**
  1. New `tracker/src/alerts-db.ts`: the same behaviour as the tested state functions, on SQLite. The pure parts (parsing links, formatting messages, send outcomes) stay in `alerts-core.ts`.
  2. `scripts/alerts.ts` uses the database. On first start, an existing `state.json` is imported once and left in place (renamed to `state.json.imported`).
  3. `scripts/feed.ts` reads confirmations from the database.
  4. Lessons from 46b: the bot logs a loud error when Telegram reports a second running copy (409), and stops cleanly on Ctrl+C / SIGTERM (aborts the open Telegram request, closes the database).
  5. Tests move to an in-memory database; the fake-Telegram rehearsal runs again.
- **Files:** `tracker/src/alerts-core.ts`, `tracker/src/alerts-db.ts` (new), `tracker/scripts/alerts.ts`, `tracker/scripts/feed.ts`, `tracker/test/alerts.test.ts`, `tracker/README.md`, `tracker/package.json` (Node ≥ 22.13 for `node:sqlite`).
- **Check:** tracker tests + `tsc`; fake-Telegram rehearsal; live with the user: subscribe on the page → "✓ Subscribed" → restart the bot → `/list` still shows the Safe.
- **Undo:** revert the files; `state.json.imported` can be renamed back to `state.json`.
- **Result (26 Dec 2026):**
  - New `tracker/src/alerts-db.ts` (`AlertsDb`): WAL mode, `busy_timeout` 5 s, each change in its own transaction. The file-based state functions were removed from `alerts-core.ts`, so there is one implementation; `loadState` stays only for the one-time import.
  - Tracker tests 68/68 (in-memory database; new: outbox order/tries/delete, data survives close and reopen, import of a Step 46 `state.json`; the feed test now reads a database the "bot" holds open). `tsc` clean. `package.json` engines: Node ≥ 22.13 (this PC: Node 26.15, SQLite 3.54.1).
  - Fake-Telegram rehearsal 11/11 on the database. Extra check 3/3: an old `state.json` is imported (renamed to `state.json.imported`), and a second running copy (Telegram 409) is logged as "ANOTHER COPY OF THIS BOT IS RUNNING".
  - Live with the user (test database in the scratchpad): subscribed `0x7e57…0003` on Base → "✓ Subscribed" → bot stopped and restarted → startup showed "1 subscription(s)", no "first run" (the 12,367 old incidents stayed seen) → `/list` showed the Safe.
  - **Not tested here:** the clean stop on SIGTERM (Windows can't send it); to test on Linux in Step 48.
  - Test programs stopped as whole process trees; `next dev` generated `site/AGENTS.md` again and it was removed again (Step 48 or later: consider `agentRules: false` in `next.config`).

## Step 48: make the tracker ready for Railway (approved 26 Dec 2026)
- **Status:** DONE (26 Dec 2026), except the graceful Linux stop, which is to be tested on Railway in Step 50.
- **What:** one Node start program that runs the tracker, feed and Telegram bot together on Railway (or anywhere), with all data in one folder (the Railway volume).
- **Why:** Railway runs one service with one start command; a volume attaches to one service only, so the three programs must share it. `start-live.ps1` is Windows-only and uses ngrok.
- **Actions:**
  1. `tracker/scripts/run-all.ts`: starts `live.ts`, `feed.ts` (if `TRACKER_FEED_TOKEN` is set) and `alerts.ts` (if `TELEGRAM_BOT_TOKEN` is set); restarts a crashed one with a growing pause (10 s … 5 min); on SIGTERM/SIGINT passes the stop to all three, waits up to 20 s, then forces. `--public` makes the feed listen on all addresses (for Railway).
  2. `DATA_DIR` (default `tracker/data`; Railway `/data`): `pc-live/`, `pc-published/`, `alerts/` under it, the same layout as on the PC, so PC data could be copied over.
  3. `feed.ts`: address from `FEED_HOST` (default 127.0.0.1, unchanged on the PC); port from `TRACKER_FEED_PORT`, else Railway's `PORT`, else 8820; new `GET /healthz` → `{"ok":true}` without a token and without any data.
  4. `package.json`: `start` and `start:railway` scripts; `tsx` moves to dependencies (Railway may skip dev dependencies).
  5. `tracker/railway.json`: start command, health check `/healthz`, restart on failure. (Field names to be checked against Railway's docs in Step 50.)
- **Files:** `tracker/scripts/run-all.ts` (new), `tracker/scripts/feed.ts`, `tracker/package.json`, `tracker/railway.json` (new), `tracker/README.md`, `.env.example`.
- **Check:** tracker tests + `tsc`; run-all locally with a test `DATA_DIR`: all three start; a killed one is restarted; stopping run-all stops all three; `/healthz` answers without a token, `/v1/snapshot` still needs it. Linux SIGTERM: WSL if available, otherwise on Railway in Step 50.
- **Undo:** revert the files; delete `run-all.ts` and `railway.json`.
- **Result (26 Dec 2026):**
  - Tracker tests 68/68, `tsc` clean.
  - Local run with a test `DATA_DIR`: live, feed and alerts all started under run-all with prefixed logs; the scanner began reading Base (read-only); the bot started on a fresh `alerts.db` in the data folder.
  - Feed: `/healthz` → 200 `{"ok":true}` without a token; `/v1/health` and `/v1/snapshot` without a token → 401.
  - Restart: killing the feed → "feed stopped (exit 1); restarting in 10s" → started again, `/healthz` 200.
  - Railway mode: `FEED_HOST=0.0.0.0` + `PORT=8831` → listening on `0.0.0.0:8831`.
  - **Change during the step:** the start command calls `node --import tsx scripts/run-all.ts` directly instead of `npm run …`, so Railway's SIGTERM reaches run-all without passing through npm and a shell. `tsx` moved to dependencies (the lock file shows it as non-dev).
  - **Not tested here:** the graceful SIGTERM stop (this PC has no WSL or Docker; Windows can only force-stop). To check on Railway in Step 50: a redeploy should log "SIGTERM received … all stopped".
  - **For Step 50:** check the `railway.json` field names against Railway's current docs, and where Railway looks for the file when the service's root directory is `tracker/`.
  - Test run stopped as a whole process tree; ports 8820/8831 free.

## Step 49: put the code on GitHub, branch `railway-tracker` (approved 26 Dec 2026)
- **Status:** DONE (26 Dec 2026). Commit `a718ca8` on branch `railway-tracker`; `main` unchanged at `6befa6f`.
- **What:** commit all uncommitted work (Steps 40–48, about 50 files, plus the Gorget logo image) and push it to a new branch `railway-tracker` of the **public** repo github.com/Abishek129/gorget-website.
- **Why:** Railway deploys from GitHub (Step 50). A branch instead of `main`, so the live website (Vercel) doesn't change until Step 51.
- **Decisions (user, 26 Dec 2026):** the repo is public; commit everything, including "WhatsApp Image 2026-12-01 at 2.56.37 PM.jpeg" (checked: the Gorget logo); push to a branch.
- **Actions:**
  1. Replace the ngrok address in `docs/TRACKER_FOR_WEBSITE.md` and `STEPS.md` with `https://<your-ngrok-domain>` (token-protected, but a public address invites traffic against ngrok's free 1 GB).
  2. Scan again for secrets (real values from the `.env` files, Telegram/Alchemy key patterns, private keys); confirm `.env` files and `tracker/data/{pc-live,alerts}` are ignored.
  3. Tracker tests + `tsc`; `site` build.
  4. `git checkout -b railway-tracker`, commit, `git push -u origin railway-tracker`.
- **Check:** the scan has no real secrets; the branch appears on GitHub; `main` unchanged.
- **Undo:** delete the branch (`git push origin --delete railway-tracker`). Anything pushed to a public repo should be treated as seen, so the scan comes first.
- **Result (26 Dec 2026):**
  - ngrok address replaced in `docs/TRACKER_FOR_WEBSITE.md` and `STEPS.md`; no copy left in files git sees.
  - Secret scan of all 104 files to be committed against 14 real values from the `.env` files plus Telegram/Alchemy/private-key patterns: 0 hits (earlier hits were fake test values and the public `https://sepolia.base.org`). No file over 1 MB. `.env` files and `tracker/data/{pc-live,pc-published,alerts}` confirmed ignored; only `.env.example` (empty values) is staged.
  - Tracker tests 68/68, `tsc` clean; `site` and `web` build.
  - **First commit attempt failed:** git on this PC had no name/email. The first push therefore created `railway-tracker` pointing at `6befa6f` (same as `main`), so nothing new was published by it.
  - **Identity (user's choice):** repo-local `user.name Abishek129`, `user.email` the same as the earlier commits (not global).
  - Commit `a718ca8`: 105 files, +14,564 / −357; pushed to `origin/railway-tracker`. `origin/main` still `6befa6f`, so Vercel's production site is unchanged.
  - This STEPS.md result is written after the commit, so it goes into the next commit.

## Step 50: set up Railway (started 26 Dec 2026; the user does the clicks, I guide and check)
- **Status:** IN PROGRESS.
- **What:** a Railway project deploying `tracker/` from branch `railway-tracker`, with a volume at `/data`, the secrets as Railway variables, and a public `*.up.railway.app` address for the feed.
- **Settings:** root directory `tracker`; config file `/tracker/railway.json` (Railway doesn't apply the root directory to it); variables `DATA_DIR=/data`, `TRACKER_FEED_TOKEN` (same as `tracker/.env`, already shared with Vercel), `ALCHEMY_API_KEY`, `TELEGRAM_BOT_TOKEN` (new, after `/revoke` in @BotFather); no `TRACKER_FEED_PORT` (Railway's `PORT` is used).
- **Check:** logs show run-all starting live, feed and alerts; `/healthz` → `{"ok":true}`; data endpoints need the token; a redeploy logs "SIGTERM received … all stopped" (the Step 48 open item).
- **Undo:** delete the Railway project.
- **Progress:**
  - First builds failed (two services: `carefree-inspiration` and `gorget-website`). The `gorget-website` build log listed the repo's top-level files and ended with "railpack process exited with an error": the root directory wasn't set to `tracker`. Volume `gorget-website-volume` is attached. Told the user to set root directory, branch and config file path, and to delete the extra service.

## Step 50a: Ethereum logs in 50-block requests (approved 26 Dec 2026)
- **Status:** IN PROGRESS.
- **Why:** on Railway the Ethereum scan failed: "block range greater than 50 max for filters without an address". Tested from this PC the same day: `rpc.flashbots.net` `eth_getLogs` (topic only) works for 50 blocks and is refused for 100 and 2,000. On 13 Dec it served 2,000, so Flashbots lowered its limit; the PC tracker would fail the same way.
- **Actions:** `tracker/src/config.ts` Ethereum `logRange` 2000 → 50 (with the new measurement in the comment); `tracker/scripts/live.ts` Ethereum windows per round 1 → 6 (about 1 hour of chain per round).
- **Check:** tracker tests + `tsc`; a short real Ethereum scan from this PC (test data folder) without the error; commit + push to `railway-tracker`; Railway redeploys; the old deployment logs "SIGTERM received … all stopped" (Step 48 open item); the feed then shows Ethereum.
- **Undo:** revert the two values.

## Step 51: connect the website (Vercel) to the Railway tracker (approved 26 Dec 2026)
- **Status:** IN PROGRESS.
- **What:** the marketing site reads the tracker feed from Railway instead of ngrok, and the Telegram alerts page goes live.
- **Actions:**
  1. `.github/workflows/tracker.yml`: remove the 6-hourly schedule, keep `workflow_dispatch` (manual). Railway now scans continuously; otherwise, once on `main`, the job would commit every 6 h and redeploy the website each time.
  2. Vercel (user), site project, Production + Preview: `TRACKER_FEED_URL=https://gorget-website-production.up.railway.app`, `NEXT_PUBLIC_TELEGRAM_BOT_USERNAME=gorget_alertBot`, `TRACKER_FEED_TOKEN` unchanged (same as Railway's).
  3. Check on the Vercel preview of `railway-tracker`: `/tracker` live, `/alerts` subscribe → "✓ Subscribed".
  4. Merge `railway-tracker` into `main`, push; Vercel redeploys production. Same check on the real site.
  5. The user closes the PC's `start-live.ps1` window (ngrok no longer needed).
- **Open before announcing alerts:** the Railway redeploy test (data on the `/data` volume survives a restart).
- **Undo:** Vercel `TRACKER_FEED_URL` back to the ngrok address; revert the merge on `main`.
