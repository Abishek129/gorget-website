# Gorget

Authoritative spec (section 16 "Amendments" overrides earlier sections):
@GORGET_PROJECT_SPEC.md

Working rules for this repo:
- Before doing any step, write it in detail in `STEPS.md` (what, why, actions, files, check, undo, status). Update the status afterwards, including failures.
- Before **every** step, explain the plan to the user in plain words, then wait for their explicit approval before starting. The user is new to blockchain.
- Base Sepolia only (local Anvil fork of it, then public Base Sepolia). Never Base mainnet. Fail closed.
- Plain-language overview for the user: `PHASES.md`.
