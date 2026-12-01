# backend/ (TypeScript reference implementation)

**This is not the production backend.** Since 28 Nov 2026 (spec A18), Gorget's backend is the Rust server in [`../gorget-rs/`](../gorget-rs/) (binary `gorget`, with revm running in-process).

This TypeScript version is kept on purpose:

- **Parity tests.** `test/parity.test.ts` runs this simulator (an Anvil fork) and the Rust simulator on the same transactions and requires identical results.
- **Second opinion.** The acceptance suite in [`../acceptance/`](../acceptance/) can run against it with `GORGET_SERVER=ts`. Both implementations must pass the same scenarios.

| Command | What it does |
|---|---|
| `npm test` | TS unit + integration tests, plus the parity test (needs `cargo build --release` in `gorget-rs/` first) |
| `node --import tsx src/server.ts` | Runs the TS server. Needs `REAL_RPC_URL`, `SIM_RPC_URL` (a second, local Anvil started with `--no-storage-caching`), `SAFE_ADDRESS`, `GUARD_ADDRESS`, `APPROVER_PRIVATE_KEY`, `POLICY_FILE`, `LEDGER_START_BLOCK` |

New features go into the Rust backend. Change this code only to keep it equivalent, for comparison.
