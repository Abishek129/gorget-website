//! Long-running simulator process: one JSON request per line on stdin → one JSON result per line on
//! stdout. Keeps its pinned-state cache between requests (like the TS simulator keeps its fork).
//! Request: {"rpcUrl": "...", "guard": "0x…", "safe": "0x…", "tx": {to, value, data, operation,
//!           safeTxGas, baseGas, gasPrice, gasToken, refundReceiver, nonce}}   (numbers as decimal strings)
use alloy_primitives::{Address, Bytes, U256};
use gorget_sim::safe::SafeTx;
use gorget_sim::simulate::Simulator;
use serde_json::{json, Value};
use std::io::{BufRead, Write};

fn field<'a>(v: &'a Value, k: &str) -> Result<&'a str, String> {
    v.get(k).and_then(|x| x.as_str()).ok_or_else(|| format!("missing string field `{k}`"))
}
fn addr(v: &Value, k: &str) -> Result<Address, String> {
    field(v, k)?.parse().map_err(|e| format!("`{k}`: {e}"))
}
fn uint(v: &Value, k: &str) -> Result<U256, String> {
    U256::from_str_radix(field(v, k)?, 10).map_err(|e| format!("`{k}`: {e}"))
}

fn parse(line: &str) -> Result<(String, Address, Address, SafeTx), String> {
    let v: Value = serde_json::from_str(line).map_err(|e| format!("bad JSON: {e}"))?;
    let tx = v.get("tx").ok_or("missing `tx`")?;
    let op = tx.get("operation").and_then(|o| o.as_u64()).ok_or("missing `operation`")?;
    let tx = SafeTx {
        to: addr(tx, "to")?,
        value: uint(tx, "value")?,
        data: field(tx, "data")?.parse::<Bytes>().map_err(|e| format!("`data`: {e}"))?,
        operation: u8::try_from(op).map_err(|_| "operation out of range")?,
        safe_tx_gas: uint(tx, "safeTxGas")?,
        base_gas: uint(tx, "baseGas")?,
        gas_price: uint(tx, "gasPrice")?,
        gas_token: addr(tx, "gasToken")?,
        refund_receiver: addr(tx, "refundReceiver")?,
        nonce: uint(tx, "nonce")?,
    };
    Ok((field(&v, "rpcUrl")?.to_string(), addr(&v, "guard")?, addr(&v, "safe")?, tx))
}

fn main() {
    let stdin = std::io::stdin();
    let mut stdout = std::io::stdout();
    let mut sim: Option<(String, Address, Simulator)> = None;
    for line in stdin.lock().lines() {
        let Ok(line) = line else { break };
        if line.trim().is_empty() {
            continue;
        }
        let out = match parse(&line) {
            Err(e) => json!({ "ok": false, "error": e }),
            Ok((url, guard, safe, tx)) => {
                let reuse = matches!(&sim, Some((u, g, _)) if *u == url && *g == guard);
                if !reuse {
                    sim = Some((url.clone(), guard, Simulator::new(&url, guard)));
                }
                sim.as_mut().map(|(_, _, s)| s.simulate(safe, &tx)).unwrap_or(json!({"ok": false, "error": "no simulator"}))
            }
        };
        if writeln!(stdout, "{out}").and_then(|_| stdout.flush()).is_err() {
            break;
        }
    }
}
