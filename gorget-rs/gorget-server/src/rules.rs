//! Treasury rules R0–R11 (spec section 16): line-by-line port of backend/src/rules.ts + rules-core.ts.
//! Pure: proposed tx + simulator report + policy + spending summary → allow/block with EVERY reason.
//! Anything missing, unreadable or unexpected → block (fail closed).
use crate::policy::{fmt_usd, token_to_micro_usd, wei_to_micro_usd, Policy};
use alloy_primitives::{Address, U256};
use gorget_sim::safe::SafeTx;
use serde::Serialize;
use serde_json::Value;
use std::collections::HashSet;

#[derive(Serialize, Clone, Debug, PartialEq)]
pub struct Reason {
    pub rule: String,
    pub message: String,
}
fn reason(rule: &str, message: String) -> Reason {
    Reason { rule: rule.to_string(), message }
}

#[derive(Clone, Copy, Debug, PartialEq)]
pub struct LedgerSummary {
    pub spent_24h_micro_usd: U256,
    pub tx_count_last_hour: u64,
}

#[derive(Serialize, Clone, Debug, Default, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct ConfigFlags {
    pub singleton: bool,
    pub owners: bool,
    pub threshold: bool,
    pub guard: bool,
    pub modules: bool,
    pub fallback_handler: bool,
}

#[derive(Clone, Debug)]
pub struct Decision {
    pub allow: bool,
    pub reasons: Vec<Reason>,
    pub outflow_micro_usd: Option<U256>,
    pub config_changes: ConfigFlags,
}

// ---------------------------------------------------------------- shared core (rules-core.ts)

pub fn check_allowlist(rule: &str, what: &str, addresses: &[Address], allowed: &HashSet<Address>) -> Vec<Reason> {
    let mut seen = HashSet::new();
    addresses
        .iter()
        .filter(|a| seen.insert(**a) && !allowed.contains(*a))
        .map(|a| reason(rule, format!("{what} {} is not on the allowlist", a.to_checksum(None))))
        .collect()
}
pub fn check_per_tx_cap(rule: &str, amount: U256, cap: U256) -> Vec<Reason> {
    if amount > cap {
        vec![reason(rule, format!("Outflow {} exceeds per-transaction cap {}", fmt_usd(amount), fmt_usd(cap)))]
    } else {
        vec![]
    }
}
pub fn check_daily_cap(rule: &str, spent: U256, amount: U256, cap: U256) -> Vec<Reason> {
    let total = spent.saturating_add(amount);
    if total > cap {
        vec![reason(rule, format!("Last 24 h {} + this {} = {} exceeds daily cap {}", fmt_usd(spent), fmt_usd(amount), fmt_usd(total), fmt_usd(cap)))]
    } else {
        vec![]
    }
}
pub fn check_rate(rule: &str, count: u64, max: u64) -> Vec<Reason> {
    if count >= max {
        vec![reason(rule, format!("{count} transactions in the last hour; limit is {max} per hour"))]
    } else {
        vec![]
    }
}

// ---------------------------------------------------------------- typed view of the simulator's JSON report

struct Move { to: Address, value: U256 }
struct Transfer { token: Address, from: Address, to: Address, value: U256, erc20: bool }
/// `nft`: an ERC-721 approval of one token id (value = the id). `Permit2`: an allowance set in Permit2 (Step 40).
enum Appr { Amount { token: Address, spender: Address, value: U256, nft: bool }, All { token: Address, spender: Address, approved: bool }, Permit2 { token: Address, spender: Address, value: U256 } }
struct Change { address: Address, before: U256, after: U256, label: Option<String>, slot: String }
pub struct SimView {
    executed: bool,
    revert_reason: Option<String>,
    unsupported: Vec<String>,
    code_changes: Vec<Address>,
    eth_out: Vec<Move>,
    transfers: Vec<Transfer>,
    approvals: Vec<Appr>,
    changes: Vec<Change>,
}

fn s<'a>(v: &'a Value, k: &str) -> Result<&'a str, String> {
    v.get(k).and_then(|x| x.as_str()).ok_or_else(|| format!("simulation report: missing `{k}`"))
}
fn a(v: &Value, k: &str) -> Result<Address, String> {
    s(v, k)?.parse().map_err(|_| format!("simulation report: bad address `{k}`"))
}
fn dec(v: &Value, k: &str) -> Result<U256, String> {
    U256::from_str_radix(s(v, k)?, 10).map_err(|_| format!("simulation report: bad number `{k}`"))
}
fn hexw(v: &Value, k: &str) -> Result<U256, String> {
    U256::from_str_radix(s(v, k)?.trim_start_matches("0x"), 16).map_err(|_| format!("simulation report: bad word `{k}`"))
}
fn arr<'a>(v: &'a Value, k: &str) -> Result<&'a Vec<Value>, String> {
    v.get(k).and_then(|x| x.as_array()).ok_or_else(|| format!("simulation report: missing `{k}`"))
}

impl SimView {
    /// Parse an `ok: true` report. Any missing or malformed field → error (→ block).
    pub fn parse(v: &Value) -> Result<SimView, String> {
        Ok(SimView {
            executed: v.get("executed").and_then(|x| x.as_bool()).ok_or("simulation report: missing `executed`")?,
            revert_reason: v.get("revertReason").and_then(|x| x.as_str()).map(String::from),
            unsupported: arr(v, "unsupported")?.iter().map(|x| x.as_str().unwrap_or("?").to_string()).collect(),
            code_changes: arr(v, "codeChanges")?.iter().map(|x| x.as_str().and_then(|s| s.parse().ok()).ok_or("bad codeChanges")).collect::<Result<_, _>>()?,
            eth_out: arr(v, "ethOut")?.iter().map(|m| Ok(Move { to: a(m, "to")?, value: dec(m, "value")? })).collect::<Result<_, String>>()?,
            transfers: arr(v, "tokenTransfers")?.iter().map(|t| Ok(Transfer {
                token: a(t, "token")?, from: a(t, "from")?, to: a(t, "to")?, value: dec(t, "value")?, erc20: s(t, "standard")? == "erc20",
            })).collect::<Result<_, String>>()?,
            approvals: arr(v, "approvals")?.iter().map(|x| match s(x, "kind")? {
                "approval" => Ok(Appr::Amount { token: a(x, "token")?, spender: a(x, "spender")?, value: dec(x, "value")?,
                    // Older reports have no `standard`: read as ERC-20, the stricter reading for R14.
                    nft: match x.get("standard").and_then(|v| v.as_str()).unwrap_or("erc20") {
                        "erc20" => false,
                        "erc721" => true,
                        o => return Err(format!("unknown approval standard {o}")),
                    } }),
                "permit2" => Ok(Appr::Permit2 { token: a(x, "token")?, spender: a(x, "spender")?, value: dec(x, "value")? }),
                "approvalForAll" => Ok(Appr::All { token: a(x, "token")?, spender: a(x, "spender")?, approved: x.get("approved").and_then(|b| b.as_bool()).ok_or("bad approvalForAll")? }),
                k => Err(format!("unknown approval kind {k}")),
            }).collect::<Result<_, String>>()?,
            changes: arr(v, "storageChanges")?.iter().map(|c| Ok(Change {
                address: a(c, "address")?, before: hexw(c, "before")?, after: hexw(c, "after")?,
                label: c.get("label").and_then(|l| l.as_str()).map(String::from), slot: s(c, "slot")?.to_string(),
            })).collect::<Result<_, String>>()?,
        })
    }
}

/// Which rule a changed Safe slot violates, and how to describe it.
fn classify(label: &Option<String>, slot: &str) -> (&'static str, Option<&'static str>, String) {
    let l = label.as_deref().unwrap_or("");
    match l {
        "singleton" => ("R3", Some("singleton"), "slot 0 (singleton / implementation)".into()),
        "threshold" => ("R4", Some("threshold"), "threshold".into()),
        "guard" => ("R5", Some("guard"), "guard".into()),
        "fallbackHandler" => ("R5", Some("fallbackHandler"), "fallback handler".into()),
        _ if l == "ownerCount" || l.starts_with("owners[") => ("R4", Some("owners"), format!("owners ({l})")),
        _ if l.starts_with("modules[") => ("R5", Some("modules"), format!("modules ({l})")),
        "" => ("R3", None, format!("unknown slot {slot}")),
        _ => ("R3", None, l.to_string()),
    }
}
fn set_flag(f: &mut ConfigFlags, name: &str) {
    match name {
        "singleton" => f.singleton = true,
        "threshold" => f.threshold = true,
        "owners" => f.owners = true,
        "guard" => f.guard = true,
        "modules" => f.modules = true,
        "fallbackHandler" => f.fallback_handler = true,
        _ => {}
    }
}

pub struct RuleInput<'a> {
    pub safe: Address,
    pub guard: Address,
    pub tx: &'a SafeTx,
    pub real_nonce: Option<U256>,
    /// The simulator's JSON report (`ok: true` or `ok: false`).
    pub sim: &'a Value,
    pub policy: &'a Policy,
    pub ledger: Option<LedgerSummary>,
    /// The AI agent's wallet (spec A16), if the agent path is configured: top-ups have their own cap.
    pub agent_wallet: Option<Address>,
}

pub fn evaluate(i: &RuleInput) -> Decision {
    match evaluate_inner(i) {
        Ok(d) => d,
        Err(e) => Decision {
            allow: false,
            reasons: vec![reason("R1", format!("internal error while checking rules: {e}"))],
            outflow_micro_usd: None,
            config_changes: ConfigFlags::default(),
        },
    }
}

fn evaluate_inner(i: &RuleInput) -> Result<Decision, String> {
    let mut r: Vec<Reason> = vec![];
    let mut flags = ConfigFlags::default();
    let tx = i.tx;

    // R0: decoded fields (A5, A8).
    if tx.operation > 1 {
        r.push(reason("R0", format!("operation {} is not CALL (0) or DELEGATECALL (1)", tx.operation)));
    }
    if !tx.safe_tx_gas.is_zero() || !tx.base_gas.is_zero() || !tx.gas_price.is_zero() {
        r.push(reason("R0", "safeTxGas, baseGas and gasPrice must be 0 (gas refunds are not allowed)".into()));
    }
    if tx.gas_token != Address::ZERO || tx.refund_receiver != Address::ZERO {
        r.push(reason("R0", "gasToken and refundReceiver must be the zero address".into()));
    }
    match i.real_nonce {
        None => r.push(reason("R0", "could not read the Safe's nonce on the real chain".into())),
        Some(n) if n != tx.nonce => r.push(reason("R0", format!("tx nonce {} ≠ Safe nonce {} on the real chain", tx.nonce, n))),
        _ => {}
    }
    // R2: delegatecall allowlist (decoded).
    if tx.operation == 1 && !i.policy.allowed_delegatecall_targets.contains(&tx.to) {
        r.push(reason("R2", format!("DELEGATECALL to {}, which is not an allowed delegatecall target", tx.to.to_checksum(None))));
    }
    // R11 (decoded part).
    if tx.to == i.guard {
        r.push(reason("R11", "transaction is addressed to the GorgetGuard itself".into()));
    }

    // R1: the simulation must have worked.
    if i.sim.get("ok").and_then(|x| x.as_bool()) != Some(true) {
        let err = i.sim.get("error").and_then(|e| e.as_str()).unwrap_or("unknown error");
        r.push(reason("R1", format!("simulation unavailable: {err}")));
        return Ok(Decision { allow: false, reasons: r, outflow_micro_usd: None, config_changes: flags });
    }
    let sim = SimView::parse(i.sim)?;
    if !sim.executed {
        r.push(reason("R1", format!("transaction would fail: {}", sim.revert_reason.as_deref().unwrap_or("unknown reason"))));
    }
    for u in &sim.unsupported {
        r.push(reason("R1", format!("simulation could not account for: {u}")));
    }
    for a in &sim.code_changes {
        r.push(reason("R1", format!("contract code created or changed at {} (not supported)", a.to_checksum(None))));
    }

    // R3–R5: no Safe storage change except nonce + 1 (A6).
    for c in sim.changes.iter().filter(|c| c.address == i.safe) {
        if c.label.as_deref() == Some("nonce") {
            if c.before.checked_add(U256::from(1)) != Some(c.after) {
                r.push(reason("R3", format!("nonce changed unexpectedly ({} → {})", c.before, c.after)));
            }
            continue;
        }
        let (rule, flag, what) = classify(&c.label, &c.slot);
        if let Some(f) = flag {
            set_flag(&mut flags, f);
        }
        r.push(reason(rule, format!("transaction changes the Safe's {what}")));
    }
    // R11 (storage part): the guard may only lose this tx's own approval.
    for c in sim.changes.iter().filter(|c| c.address == i.guard) {
        if c.label.as_deref() == Some("approvals[thisTx]") && c.after.is_zero() {
            continue;
        }
        let what = c.label.clone().unwrap_or_else(|| format!("slot {}", c.slot));
        r.push(reason("R11", format!("transaction changes GorgetGuard storage ({what})")));
    }

    // Outflows (A4).
    let mut recipients = vec![];
    let mut outflow = U256::ZERO;
    let mut to_agent_wallet = U256::ZERO;
    for m in sim.eth_out.iter().filter(|m| m.to != i.safe) {
        recipients.push(m.to);
        let usd = wei_to_micro_usd(m.value, i.policy);
        outflow = outflow.saturating_add(usd);
        if Some(m.to) == i.agent_wallet {
            to_agent_wallet = to_agent_wallet.saturating_add(usd);
        }
    }
    for t in sim.transfers.iter().filter(|t| t.from == i.safe && t.to != i.safe) {
        recipients.push(t.to);
        if !t.erc20 {
            r.push(reason("R7", format!("NFT transfer of {} is not supported", t.token.to_checksum(None))));
            continue;
        }
        match i.policy.tokens.get(&t.token) {
            None => r.push(reason("R7", format!("outflow of token {}, which is not in the policy (cannot be priced)", t.token.to_checksum(None)))),
            Some(info) => {
                let usd = token_to_micro_usd(t.value, info);
                outflow = outflow.saturating_add(usd);
                if Some(t.to) == i.agent_wallet {
                    to_agent_wallet = to_agent_wallet.saturating_add(usd);
                }
            }
        }
    }
    // Agent wallet top-ups have their own, usually smaller, cap (spec A16: "its own top-up limit").
    if let (Some(w), Some(ap)) = (i.agent_wallet, &i.policy.agent) {
        if to_agent_wallet > ap.wallet_top_up_cap_micro_usd {
            r.push(reason("R7", format!("Top-up of the agent wallet {} by {} exceeds its cap {}", w.to_checksum(None), fmt_usd(to_agent_wallet), fmt_usd(ap.wallet_top_up_cap_micro_usd))));
        }
    }
    // R12 (public demo, policy ethDirectPaymentsOnly): ETH may leave only as the tx's own top-level value in a
    // plain CALL, so the ledger can read it exactly from the Safe's SafeMultiSigTransaction event (no traces).
    if i.policy.eth_direct_payments_only {
        let out: Vec<&Move> = sim.eth_out.iter().filter(|m| m.to != i.safe).collect();
        let direct = out.is_empty() || (tx.operation == 0 && out.len() == 1 && out[0].to == tx.to && out[0].value == tx.value);
        if !direct {
            r.push(reason("R12", "ETH may leave the Safe only as the transaction's own top-level value in a plain CALL (public-demo rule; no ETH inside batches or delegatecalls)".into()));
        }
    }
    r.extend(check_allowlist("R6", "Recipient", &recipients, &i.policy.allowed_recipients));
    r.extend(check_per_tx_cap("R7", outflow, i.policy.max_per_tx_micro_usd));
    match i.ledger {
        None => {
            r.push(reason("R8", "spending history unavailable".into()));
            r.push(reason("R9", "spending history unavailable".into()));
        }
        Some(l) => {
            r.extend(check_daily_cap("R8", l.spent_24h_micro_usd, outflow, i.policy.daily_cap_micro_usd));
            r.extend(check_rate("R9", l.tx_count_last_hour, i.policy.max_tx_per_hour));
        }
    }
    // R10: token approvals granted by the Safe (A2).
    let allowance = |token: &Address, value: &U256| match i.policy.tokens.get(token) {
        Some(info) => format!("allowance of {}", fmt_usd(token_to_micro_usd(*value, info))),
        None => format!("allowance of {value} units"),
    };
    for ap in &sim.approvals {
        let (token, spender, granting, what) = match ap {
            Appr::Amount { token, spender, value, nft: false } => (token, spender, !value.is_zero(), allowance(token, value)),
            Appr::Amount { token, spender, value, nft: true } => (token, spender, !value.is_zero(), format!("approval for NFT #{value}")),
            Appr::All { token, spender, approved } => (token, spender, *approved, "approval for all tokens".to_string()),
            Appr::Permit2 { token, spender, value } => (token, spender, !value.is_zero(), format!("{} via Permit2", allowance(token, value))),
        };
        if granting && !i.policy.allowed_spenders.contains(spender) {
            r.push(reason("R10", format!("Safe grants {} an {what} on {}; spender not allowed", spender.to_checksum(None), token.to_checksum(None))));
        }
    }
    // R14 (Step 40): no unlimited approval, even to an allowed spender. Unlimited = ERC-20 amount >= 2^255, Permit2
    // amount >= 2^159 (covers type(uint160).max), or ApprovalForAll. With `maxApprovalUsd` in the policy, a larger
    // priced allowance is blocked too, and an unpriced one can't be checked, so it is blocked (fail closed).
    for ap in &sim.approvals {
        let (token, spender, value, limit) = match ap {
            Appr::Amount { token, spender, value, nft: false } => (token, spender, *value, U256::from(1) << 255usize),
            Appr::Permit2 { token, spender, value } => (token, spender, *value, U256::from(1) << 159usize),
            Appr::All { token, spender, approved: true } => {
                r.push(reason("R14", format!("Safe grants {} approval for all tokens on {}", spender.to_checksum(None), token.to_checksum(None))));
                continue;
            }
            _ => continue, // one NFT, or ApprovalForAll(false)
        };
        let (sp, tk) = (spender.to_checksum(None), token.to_checksum(None));
        if value >= limit {
            r.push(reason("R14", format!("Safe grants {sp} an unlimited allowance on {tk}")));
        } else if let (Some(cap), false) = (i.policy.max_approval_micro_usd, value.is_zero()) {
            match i.policy.tokens.get(token) {
                Some(info) if token_to_micro_usd(value, info) > cap =>
                    r.push(reason("R14", format!("Safe grants {sp} an allowance of {} on {tk}, above the cap {}", fmt_usd(token_to_micro_usd(value, info)), fmt_usd(cap)))),
                Some(_) => {}
                None => r.push(reason("R14", format!("Safe grants {sp} an allowance on {tk}, which has no price, so it can't be checked against the cap"))),
            }
        }
    }
    Ok(Decision { allow: r.is_empty(), reasons: r, outflow_micro_usd: Some(outflow), config_changes: flags })
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::policy::{parse_policy, tests::POLICY};
    use alloy_primitives::{address, Bytes};
    use serde_json::json;

    const SAFE: Address = address!("5afe5afe5afe5afe5afe5afe5afe5afe5afe5afe");
    const GUARD: Address = address!("6a6a6a6a6a6a6a6a6a6a6a6a6a6a6a6a6a6a6a6a");
    const USDC: Address = address!("1111111111111111111111111111111111111111");
    const DESIGNER: Address = address!("2222222222222222222222222222222222222222");
    const PAYROLL: Address = address!("3333333333333333333333333333333333333333");
    const ATTACKER: Address = address!("badbadbadbadbadbadbadbadbadbadbadbadbad0");
    const MULTISEND: Address = address!("9641d764fc13c8B624c04430C7356C1C7C8102e2");
    const WETH: Address = address!("4444444444444444444444444444444444444444");

    fn cs(a: Address) -> String { a.to_checksum(None) }
    fn w(n: u64) -> String { format!("{:#066x}", U256::from(n)) }
    fn usdc(n: u64) -> String { (U256::from(n) * U256::from(1_000_000)).to_string() }
    fn pay(to: Address, amount: String, token: Address) -> Value {
        json!({ "token": cs(token), "from": cs(SAFE), "to": cs(to), "value": amount, "standard": "erc20" })
    }
    fn sim(over: Value) -> Value {
        let mut base = json!({
            "ok": true, "executed": true, "revertReason": null, "ethOut": [], "ethIn": [], "tokenTransfers": [], "approvals": [],
            "storageChanges": [
                { "address": cs(SAFE), "slot": w(5), "before": w(7), "after": w(8), "label": "nonce" },
                { "address": cs(GUARD), "slot": "0xaa", "before": w(123), "after": w(0), "label": "approvals[thisTx]" }
            ],
            "codeChanges": [], "unsupported": [],
        });
        for (k, v) in over.as_object().unwrap() { base[k] = v.clone(); }
        base
    }
    fn normal() -> Value { sim(json!({ "tokenTransfers": [pay(DESIGNER, usdc(8_000), USDC)] })) }
    fn tx() -> SafeTx {
        SafeTx { to: USDC, value: U256::ZERO, data: Bytes::new(), operation: 0, safe_tx_gas: U256::ZERO, base_gas: U256::ZERO,
            gas_price: U256::ZERO, gas_token: Address::ZERO, refund_receiver: Address::ZERO, nonce: U256::from(7) }
    }
    fn ledger(spent: u64, count: u64) -> Option<LedgerSummary> {
        Some(LedgerSummary { spent_24h_micro_usd: U256::from(spent) * U256::from(1_000_000), tx_count_last_hour: count })
    }
    fn run(t: &SafeTx, s: &Value, real_nonce: Option<u64>, l: Option<LedgerSummary>, p: &Policy) -> Decision {
        evaluate(&RuleInput { safe: SAFE, guard: GUARD, tx: t, real_nonce: real_nonce.map(U256::from), sim: s, policy: p, ledger: l, agent_wallet: None })
    }
    fn rules(t: &SafeTx, s: &Value) -> Vec<String> {
        let p = parse_policy(POLICY).unwrap();
        sorted(run(t, s, Some(7), ledger(0, 0), &p))
    }
    fn sorted(d: Decision) -> Vec<String> {
        let mut v: Vec<String> = d.reasons.into_iter().map(|r| r.rule).collect();
        v.sort();
        v
    }
    fn with_change(label: Option<&str>, slot: &str) -> Value {
        let mut s = sim(json!({}));
        s["storageChanges"].as_array_mut().unwrap().push(json!({ "address": cs(SAFE), "slot": slot, "before": w(1), "after": w(2), "label": label }));
        s
    }

    #[test]
    fn normal_payment_allows() {
        let p = parse_policy(POLICY).unwrap();
        let d = run(&tx(), &normal(), Some(7), ledger(0, 0), &p);
        assert!(d.allow, "{:?}", d.reasons);
        assert_eq!(d.outflow_micro_usd, Some(U256::from(8_000_000_000u64)));
    }
    #[test]
    fn r0_gas_fields_operation_nonce() {
        let p = parse_policy(POLICY).unwrap();
        let mut t = tx(); t.gas_price = U256::from(1);
        assert_eq!(rules(&t, &normal()), ["R0"]);
        let mut t = tx(); t.refund_receiver = ATTACKER;
        assert_eq!(rules(&t, &normal()), ["R0"]);
        let mut t = tx(); t.operation = 2;
        assert!(rules(&t, &normal()).contains(&"R0".to_string()));
        assert_eq!(sorted(run(&tx(), &normal(), Some(8), ledger(0, 0), &p)), ["R0"]);
        assert_eq!(sorted(run(&tx(), &normal(), None, ledger(0, 0), &p)), ["R0"]);
    }
    #[test]
    fn r1_simulation_problems() {
        assert_eq!(rules(&tx(), &json!({ "ok": false, "error": "timeout" })), ["R1"]);
        assert_eq!(rules(&tx(), &sim(json!({ "executed": false, "revertReason": "GS013" }))), ["R1"]);
        assert_eq!(rules(&tx(), &sim(json!({ "unsupported": ["CALLCODE with value"] }))), ["R1"]);
        assert_eq!(rules(&tx(), &sim(json!({ "codeChanges": [cs(WETH)] }))), ["R1"]);
        assert_eq!(rules(&tx(), &json!({ "ok": true })), ["R1"], "malformed report blocks");
    }
    #[test]
    fn r2_delegatecall_allowlist() {
        let mut t = tx(); t.to = ATTACKER; t.operation = 1;
        assert_eq!(rules(&t, &sim(json!({}))), ["R2"]);
        let mut t = tx(); t.to = MULTISEND; t.operation = 1;
        assert!(rules(&t, &sim(json!({}))).is_empty());
    }
    #[test]
    fn r3_r5_safe_storage_changes() {
        assert_eq!(rules(&tx(), &with_change(Some("singleton"), "0x00")), ["R3"]);
        assert_eq!(rules(&tx(), &with_change(Some("threshold"), "0x04")), ["R4"]);
        assert_eq!(rules(&tx(), &with_change(Some(&format!("owners[{}]", cs(ATTACKER))), "0x01")), ["R4"]);
        assert_eq!(rules(&tx(), &with_change(Some("guard"), "0x01")), ["R5"]);
        assert_eq!(rules(&tx(), &with_change(Some(&format!("modules[{}]", cs(ATTACKER))), "0x01")), ["R5"]);
        assert_eq!(rules(&tx(), &with_change(Some("fallbackHandler"), "0x01")), ["R5"]);
        assert_eq!(rules(&tx(), &with_change(Some("signedMessages"), "0x07")), ["R3"]);
        assert_eq!(rules(&tx(), &with_change(None, "0xdead")), ["R3"]);
        let p = parse_policy(POLICY).unwrap();
        assert!(run(&tx(), &with_change(Some("singleton"), "0x00"), Some(7), ledger(0, 0), &p).config_changes.singleton);
        let weird = sim(json!({ "storageChanges": [{ "address": cs(SAFE), "slot": w(5), "before": w(7), "after": w(9), "label": "nonce" }] }));
        assert_eq!(rules(&tx(), &weird), ["R3"]);
    }
    #[test]
    fn r6_unknown_recipients() {
        assert_eq!(rules(&tx(), &sim(json!({ "tokenTransfers": [pay(ATTACKER, usdc(500), USDC)] }))), ["R6"]);
        let eth = sim(json!({ "ethOut": [{ "from": cs(SAFE), "to": cs(ATTACKER), "value": "1000000000000000", "callType": "CALL" }] }));
        assert_eq!(rules(&tx(), &eth), ["R6"]);
    }
    #[test]
    fn r7_caps_unpriced_and_nfts() {
        assert_eq!(rules(&tx(), &sim(json!({ "tokenTransfers": [pay(DESIGNER, usdc(10_001), USDC)] }))), ["R7"]);
        assert!(rules(&tx(), &sim(json!({ "tokenTransfers": [pay(DESIGNER, usdc(10_000), USDC)] }))).is_empty(), "at the cap is allowed");
        let mixed = sim(json!({ "tokenTransfers": [pay(DESIGNER, usdc(8_000), USDC)],
            "ethOut": [{ "from": cs(SAFE), "to": cs(PAYROLL), "value": "1000000000000000000", "callType": "CALL" }] }));
        assert_eq!(rules(&tx(), &mixed), ["R7"], "8,000 USDC + 1 ETH ($3,000) = $11,000");
        assert_eq!(rules(&tx(), &sim(json!({ "tokenTransfers": [pay(DESIGNER, "1".into(), WETH)] }))), ["R7"]);
        let mut nft = pay(DESIGNER, "1".into(), USDC); nft["standard"] = json!("erc721");
        assert_eq!(rules(&tx(), &sim(json!({ "tokenTransfers": [nft] }))), ["R7"]);
    }
    #[test]
    fn r8_r9_spending_history() {
        let p = parse_policy(POLICY).unwrap();
        assert_eq!(sorted(run(&tx(), &normal(), Some(7), ledger(45_000, 0), &p)), ["R8"]);
        assert!(sorted(run(&tx(), &normal(), Some(7), ledger(42_000, 0), &p)).is_empty(), "42k + 8k = 50k: at the cap");
        assert_eq!(sorted(run(&tx(), &normal(), Some(7), ledger(0, 5), &p)), ["R9"]);
        assert!(sorted(run(&tx(), &normal(), Some(7), ledger(0, 4), &p)).is_empty());
        assert_eq!(sorted(run(&tx(), &normal(), Some(7), None, &p)), ["R8", "R9"]);
    }
    #[test]
    fn r10_approvals() {
        let appr = |value: &str| sim(json!({ "approvals": [{ "kind": "approval", "token": cs(USDC), "owner": cs(SAFE), "spender": cs(ATTACKER), "value": value }] }));
        assert_eq!(rules(&tx(), &appr(&usdc(1_000_000))), ["R10"]);
        assert!(rules(&tx(), &appr("0")).is_empty(), "revoking is fine");
        let all = |b: bool| sim(json!({ "approvals": [{ "kind": "approvalForAll", "token": cs(USDC), "owner": cs(SAFE), "spender": cs(ATTACKER), "approved": b }] }));
        assert_eq!(rules(&tx(), &all(true)), ["R10", "R14"]); // all NFTs = unlimited (Step 40)
        assert!(rules(&tx(), &all(false)).is_empty());
        let mut v: Value = serde_json::from_str(POLICY).unwrap();
        v["allowedSpenders"] = json!([cs(ATTACKER)]);
        let p = parse_policy(&v.to_string()).unwrap();
        assert!(sorted(run(&tx(), &appr("1"), Some(7), ledger(0, 0), &p)).is_empty());
    }
    #[test]
    fn r14_unlimited_approvals() {
        let mut v: Value = serde_json::from_str(POLICY).unwrap();
        v["allowedSpenders"] = json!([cs(ATTACKER)]);
        let p = parse_policy(&v.to_string()).unwrap();
        let go = |a: Value| sorted(run(&tx(), &sim(json!({ "approvals": [a] })), Some(7), ledger(0, 0), &p));
        let erc20 = |value: String| json!({ "kind": "approval", "standard": "erc20", "token": cs(USDC), "owner": cs(SAFE), "spender": cs(ATTACKER), "value": value });
        assert_eq!(go(erc20(U256::MAX.to_string())), ["R14"], "max uint256 to an allowed spender");
        assert_eq!(go(erc20((U256::from(1) << 255usize).to_string())), ["R14"], "near max");
        assert!(go(erc20(usdc(1_000_000))).is_empty(), "a large but limited allowance to an allowed spender, no cap set");
        let mut old = erc20(U256::MAX.to_string()); old.as_object_mut().unwrap().remove("standard");
        assert_eq!(go(old), ["R14"], "report without `standard` reads as ERC-20");
        let nft = json!({ "kind": "approval", "standard": "erc721", "token": cs(USDC), "owner": cs(SAFE), "spender": cs(ATTACKER), "value": U256::MAX.to_string() });
        assert!(go(nft).is_empty(), "one NFT id, however large, is not unlimited");
        let all = |b: bool| json!({ "kind": "approvalForAll", "token": cs(USDC), "owner": cs(SAFE), "spender": cs(ATTACKER), "approved": b });
        assert_eq!(go(all(true)), ["R14"]);
        assert!(go(all(false)).is_empty());
        let p2 = |value: U256| json!({ "kind": "permit2", "token": cs(USDC), "owner": cs(SAFE), "spender": cs(ATTACKER), "value": value.to_string() });
        assert_eq!(go(p2((U256::from(1) << 160usize) - U256::from(1))), ["R14"], "Permit2 max uint160");
        assert!(go(p2(U256::from(5_000_000))).is_empty());
        // Permit2 to a spender that is not allowed: R10 (and R14 if unlimited)
        assert_eq!(rules(&tx(), &sim(json!({ "approvals": [p2(U256::from(5_000_000))] }))), ["R10"]);
        assert_eq!(rules(&tx(), &sim(json!({ "approvals": [p2((U256::from(1) << 160usize) - U256::from(1))] }))), ["R10", "R14"]);
        assert!(rules(&tx(), &sim(json!({ "approvals": [{ "kind": "approval", "standard": "erc1155", "token": cs(USDC), "owner": cs(SAFE), "spender": cs(ATTACKER), "value": "1" }] }))).contains(&"R1".to_string()), "unknown standard → malformed → block");
        // maxApprovalUsd
        v["maxApprovalUsd"] = json!(10_000);
        let p = parse_policy(&v.to_string()).unwrap();
        let go = |a: Value| sorted(run(&tx(), &sim(json!({ "approvals": [a] })), Some(7), ledger(0, 0), &p));
        assert!(go(erc20(usdc(10_000))).is_empty(), "at the cap");
        assert_eq!(go(erc20(usdc(10_001))), ["R14"]);
        let unpriced = json!({ "kind": "approval", "standard": "erc20", "token": cs(WETH), "owner": cs(SAFE), "spender": cs(ATTACKER), "value": "1" });
        assert_eq!(go(unpriced), ["R14"], "unpriced token with a cap: can't check → block");
        assert!(go(erc20("0".into())).is_empty(), "revoking is fine");
    }
    #[test]
    fn r11_guard() {
        let mut t = tx(); t.to = GUARD;
        assert!(rules(&t, &sim(json!({}))).contains(&"R11".to_string()));
        let mut timer = sim(json!({}));
        timer["storageChanges"].as_array_mut().unwrap().push(json!({ "address": cs(GUARD), "slot": w(1), "before": w(0), "after": w(999), "label": "removalReadyAt" }));
        assert_eq!(rules(&tx(), &timer), ["R11"]);
        let mut other = sim(json!({}));
        other["storageChanges"].as_array_mut().unwrap().push(json!({ "address": cs(GUARD), "slot": "0xbb", "before": w(0), "after": w(5), "label": null }));
        assert_eq!(rules(&tx(), &other), ["R11"]);
    }
    #[test]
    fn agent_wallet_top_up_cap() {
        let mut v: Value = serde_json::from_str(POLICY).unwrap();
        v["agent"] = serde_json::from_str(crate::policy::tests::AGENT).unwrap();
        v["allowedRecipients"].as_array_mut().unwrap().push(json!(cs(WETH)));
        let p = parse_policy(&v.to_string()).unwrap();
        let wallet = WETH; // reuse a test address as the agent wallet
        let topup = |n: u64| sim(json!({ "tokenTransfers": [pay(wallet, usdc(n), USDC)] }));
        let go = |s: &Value| {
            let d = evaluate(&RuleInput { safe: SAFE, guard: GUARD, tx: &tx(), real_nonce: Some(U256::from(7)), sim: s, policy: &p, ledger: ledger(0, 0), agent_wallet: Some(wallet) });
            sorted(d)
        };
        assert!(go(&topup(50)).is_empty(), "at the cap is allowed");
        assert_eq!(go(&topup(51)), ["R7"]);
    }

    #[test]
    fn r12_eth_direct_payments_only() {
        let mut v: Value = serde_json::from_str(POLICY).unwrap();
        v["ethDirectPaymentsOnly"] = json!(true);
        let p = parse_policy(&v.to_string()).unwrap();
        let eth = |to: Address, wei: &str| json!({ "from": cs(SAFE), "to": cs(to), "value": wei, "callType": "CALL" });
        let go = |t: &SafeTx, s: &Value, p: &Policy| sorted(run(t, s, Some(7), ledger(0, 0), p));
        let mut direct = tx(); direct.to = DESIGNER; direct.value = U256::from(1_000_000_000_000_000u64);
        assert!(go(&direct, &sim(json!({ "ethOut": [eth(DESIGNER, "1000000000000000")] })), &p).is_empty(), "direct ETH payment is fine");
        let mut batch = tx(); batch.to = MULTISEND; batch.operation = 1;
        let two = sim(json!({ "ethOut": [eth(DESIGNER, "500"), eth(PAYROLL, "250")] }));
        assert_eq!(go(&batch, &two, &p), ["R12"], "ETH inside a delegatecall batch");
        let mut call = tx(); call.to = DESIGNER; call.value = U256::from(5);
        let extra = sim(json!({ "ethOut": [eth(DESIGNER, "5"), eth(PAYROLL, "7")] }));
        assert_eq!(go(&call, &extra, &p), ["R12"], "a second ETH movement from the Safe");
        let off = parse_policy(POLICY).unwrap();
        assert!(go(&batch, &two, &off).is_empty(), "rule is off unless the policy turns it on");
    }

    #[test]
    fn all_reasons_reported_together() {
        let p = parse_policy(POLICY).unwrap();
        let d = run(&tx(), &sim(json!({ "tokenTransfers": [pay(ATTACKER, usdc(60_000), USDC)] })), Some(8), ledger(0, 9), &p);
        assert!(!d.allow);
        assert_eq!(sorted(d), ["R0", "R6", "R7", "R8", "R9"]);
    }
}
