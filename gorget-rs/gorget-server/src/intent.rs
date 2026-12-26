//! Step 41, rule R13: expected-payment ("intent") matching.
//! An intent lists the transfers a Safe is expected to make: `{token, to, amount}` (ETH = token 0x0), with an expiry
//! and a reference. With policy `requireIntent: true`, a tx that moves value out of the Safe is allowed only if its
//! simulated outflows EXACTLY equal one open intent (same multiset; nothing extra, nothing missing). The intent is
//! then used up. Intents are posted by the treasury's own systems (POST /intent, POST /intent/csv) with a bearer token;
//! without a configured token the endpoints are off (fail closed). Stored on disk, so a restart neither loses nor
//! revives one.
use alloy_primitives::{Address, U256};
use serde_json::{json, Map, Value};
use std::io::Write;

pub const MAX_TRANSFERS: usize = 100;
pub const DEFAULT_TTL: u64 = 24 * 3600;
pub const MAX_TTL: u64 = 7 * 24 * 3600;
pub const MIN_TTL: u64 = 60;

#[derive(Clone, Debug, PartialEq, Eq, PartialOrd, Ord)]
pub struct Transfer {
    pub token: Address, // Address::ZERO = ETH
    pub to: Address,
    pub amount: U256, // smallest unit (wei / token units)
}

#[derive(Clone, Debug)]
pub struct Intent {
    pub id: String,
    pub safe: Address,
    pub reference: String,
    pub created_at: u64,
    pub expires_at: u64,
    pub transfers: Vec<Transfer>, // kept sorted
    pub used_by: Option<String>,  // safeTxHash that used it
    pub used_at: Option<u64>,
}

impl Intent {
    pub fn is_open(&self, now: u64) -> bool {
        self.used_by.is_none() && now <= self.expires_at
    }
    pub fn to_json(&self, now: u64) -> Value {
        json!({
            "id": self.id, "safe": self.safe.to_checksum(None), "reference": self.reference,
            "createdAt": self.created_at, "expiresAt": self.expires_at,
            "status": if self.used_by.is_some() { "used" } else if now > self.expires_at { "expired" } else { "open" },
            "usedBy": self.used_by, "usedAt": self.used_at,
            "transfers": self.transfers.iter().map(|t| json!({ "token": t.token.to_checksum(None), "to": t.to.to_checksum(None), "amount": t.amount.to_string() })).collect::<Vec<_>>(),
        })
    }
    fn from_json(v: &Value) -> Result<Intent, String> {
        let s = |k: &str| v.get(k).and_then(|x| x.as_str()).ok_or(format!("intents file: missing `{k}`"));
        let n = |k: &str| v.get(k).and_then(|x| x.as_u64()).ok_or(format!("intents file: missing `{k}`"));
        let mut transfers = v.get("transfers").and_then(|x| x.as_array()).ok_or("intents file: missing `transfers`")?
            .iter().map(|t| Ok(Transfer {
                token: t["token"].as_str().and_then(|x| x.parse().ok()).ok_or("intents file: bad token")?,
                to: t["to"].as_str().and_then(|x| x.parse().ok()).ok_or("intents file: bad to")?,
                amount: t["amount"].as_str().and_then(|x| U256::from_str_radix(x, 10).ok()).ok_or("intents file: bad amount")?,
            })).collect::<Result<Vec<_>, String>>()?;
        transfers.sort();
        Ok(Intent {
            id: s("id")?.to_string(), safe: s("safe")?.parse().map_err(|_| "intents file: bad safe")?, reference: s("reference")?.to_string(),
            created_at: n("createdAt")?, expires_at: n("expiresAt")?, transfers,
            used_by: v.get("usedBy").and_then(|x| x.as_str()).map(String::from), used_at: v.get("usedAt").and_then(|x| x.as_u64()),
        })
    }
}

/// A new intent as posted, before it gets an id.
#[derive(Debug)]
pub struct NewIntent {
    pub safe: Address,
    pub reference: String,
    pub ttl: u64,
    pub transfers: Vec<Transfer>,
}

fn addr(s: &str, what: &str, allow_zero: bool) -> Result<Address, String> {
    let ok = s.len() == 42 && s.starts_with("0x") && s[2..].chars().all(|c| c.is_ascii_hexdigit());
    let a: Address = if ok { s.parse().map_err(|_| format!("{what}: invalid address"))? } else { return Err(format!("{what}: must be a 0x-prefixed 20-byte address")) };
    if a == Address::ZERO && !allow_zero {
        return Err(format!("{what}: zero address not allowed"));
    }
    Ok(a)
}
fn amount(s: &str, what: &str) -> Result<U256, String> {
    let ok = !s.is_empty() && s.len() <= 78 && s.chars().all(|c| c.is_ascii_digit());
    let v = if ok { U256::from_str_radix(s, 10).ok() } else { None };
    v.filter(|v| !v.is_zero()).ok_or_else(|| format!("{what}: positive integer string in the token's smallest unit"))
}
fn reference(s: &str) -> Result<String, String> {
    if s.is_empty() || s.len() > 200 || s.chars().any(|c| c.is_control()) {
        return Err("reference: 1–200 characters, no control characters".into());
    }
    Ok(s.to_string())
}
fn ttl(v: Option<u64>) -> Result<u64, String> {
    match v {
        None => Ok(DEFAULT_TTL),
        Some(t) if (MIN_TTL..=MAX_TTL).contains(&t) => Ok(t),
        Some(_) => Err(format!("expiresInSeconds: {MIN_TTL}–{MAX_TTL}")),
    }
}
fn finish(safe: Address, reference: String, ttl: u64, mut transfers: Vec<Transfer>) -> Result<NewIntent, String> {
    if transfers.is_empty() || transfers.len() > MAX_TRANSFERS {
        return Err(format!("transfers: 1–{MAX_TRANSFERS} entries"));
    }
    transfers.sort();
    Ok(NewIntent { safe, reference, ttl, transfers })
}

/// POST /intent body: `{ "safe", "reference", "expiresInSeconds"?, "transfers": [{ "token", "to", "amount" }] }`. Strict.
pub fn parse_json(body: &[u8]) -> Result<NewIntent, String> {
    let v: Value = serde_json::from_slice(body).map_err(|_| "body: invalid JSON".to_string())?;
    let o: &Map<String, Value> = v.as_object().ok_or("body: must be a JSON object")?;
    for k in o.keys() {
        if !["safe", "reference", "expiresInSeconds", "transfers"].contains(&k.as_str()) {
            return Err(format!("unrecognized key \"{k}\""));
        }
    }
    let safe = addr(o.get("safe").and_then(|x| x.as_str()).ok_or("safe: required")?, "safe", false)?;
    let r = reference(o.get("reference").and_then(|x| x.as_str()).ok_or("reference: required")?)?;
    let t = ttl(match o.get("expiresInSeconds") { None => None, Some(x) => Some(x.as_u64().ok_or("expiresInSeconds: whole seconds")?) })?;
    let list = o.get("transfers").and_then(|x| x.as_array()).ok_or("transfers: required (a list)")?;
    let mut transfers = vec![];
    for (i, e) in list.iter().enumerate() {
        let e = e.as_object().ok_or(format!("transfers[{i}]: must be an object"))?;
        for k in e.keys() {
            if !["token", "to", "amount"].contains(&k.as_str()) {
                return Err(format!("transfers[{i}]: unrecognized key \"{k}\""));
            }
        }
        let g = |k: &str| e.get(k).and_then(|x| x.as_str()).ok_or(format!("transfers[{i}].{k}: required string"));
        transfers.push(Transfer { token: addr(g("token")?, &format!("transfers[{i}].token"), true)?, to: addr(g("to")?, &format!("transfers[{i}].to"), false)?, amount: amount(g("amount")?, &format!("transfers[{i}].amount"))? });
    }
    finish(safe, r, t, transfers)
}

/// POST /intent/csv: header `token,to,amount`, one transfer per line; safe / reference / expiresInSeconds from the
/// query. Any bad line refuses the whole upload (the error names the line).
pub fn parse_csv(text: &str, safe: Option<&str>, reference_q: Option<&str>, expires: Option<&str>) -> Result<NewIntent, String> {
    let safe = addr(safe.ok_or("safe: required query parameter")?, "safe", false)?;
    let r = reference(reference_q.ok_or("reference: required query parameter")?)?;
    let t = ttl(match expires { None => None, Some(x) => Some(x.parse::<u64>().map_err(|_| "expiresInSeconds: whole seconds")?) })?;
    let mut lines = text.lines().enumerate().map(|(i, l)| (i + 1, l.trim())).filter(|(_, l)| !l.is_empty());
    match lines.next() {
        Some((_, h)) if h.trim_start_matches('\u{feff}').replace(' ', "").eq_ignore_ascii_case("token,to,amount") => {}
        _ => return Err("CSV: the first line must be the header token,to,amount".into()),
    }
    let mut transfers = vec![];
    for (n, l) in lines {
        let f: Vec<&str> = l.split(',').map(|x| x.trim()).collect();
        if f.len() != 3 {
            return Err(format!("CSV line {n}: expected 3 fields (token,to,amount)"));
        }
        let token = if f[0].eq_ignore_ascii_case("ETH") { Address::ZERO } else { addr(f[0], &format!("CSV line {n} token"), true)? };
        transfers.push(Transfer { token, to: addr(f[1], &format!("CSV line {n} to"), false)?, amount: amount(f[2], &format!("CSV line {n} amount"))? });
    }
    finish(safe, r, t, transfers)
}

/// The Safe's outflows in a simulation report, as transfers: ETH it sent (ethOut) and ERC-20 tokens it sent
/// (tokenTransfers from = Safe). NFT outflows can't be expressed in an intent → Err (block).
pub fn outflows(sim: &Value, safe: Address) -> Result<Vec<Transfer>, String> {
    let bad = |what: &str| format!("simulation report: bad {what}");
    let mut out = vec![];
    for m in sim.get("ethOut").and_then(|x| x.as_array()).ok_or_else(|| bad("ethOut"))? {
        let to = m["to"].as_str().and_then(|x| x.parse().ok()).ok_or_else(|| bad("ethOut.to"))?;
        let v = m["value"].as_str().and_then(|x| U256::from_str_radix(x, 10).ok()).ok_or_else(|| bad("ethOut.value"))?;
        if !v.is_zero() {
            out.push(Transfer { token: Address::ZERO, to, amount: v });
        }
    }
    for t in sim.get("tokenTransfers").and_then(|x| x.as_array()).ok_or_else(|| bad("tokenTransfers"))? {
        let from: Address = t["from"].as_str().and_then(|x| x.parse().ok()).ok_or_else(|| bad("tokenTransfers.from"))?;
        if from != safe {
            continue;
        }
        if t["standard"].as_str() != Some("erc20") {
            return Err("an NFT leaves the Safe; intents cover ETH and ERC-20 payments only".into());
        }
        out.push(Transfer {
            token: t["token"].as_str().and_then(|x| x.parse().ok()).ok_or_else(|| bad("tokenTransfers.token"))?,
            to: t["to"].as_str().and_then(|x| x.parse().ok()).ok_or_else(|| bad("tokenTransfers.to"))?,
            amount: t["value"].as_str().and_then(|x| U256::from_str_radix(x, 10).ok()).ok_or_else(|| bad("tokenTransfers.value"))?,
        });
    }
    out.retain(|t| !t.amount.is_zero());
    out.sort();
    Ok(out)
}

fn describe(t: &[Transfer]) -> String {
    if t.is_empty() {
        return "nothing".into();
    }
    t.iter().map(|x| format!("{} {} to {}", x.amount, if x.token == Address::ZERO { "wei ETH".to_string() } else { format!("units of {}", x.token.to_checksum(None)) }, x.to.to_checksum(None))).collect::<Vec<_>>().join(" + ")
}

/// Multiset difference a − b (both sorted).
fn minus(a: &[Transfer], b: &[Transfer]) -> Vec<Transfer> {
    let mut rest = b.to_vec();
    let mut out = vec![];
    for x in a {
        match rest.iter().position(|y| y == x) {
            Some(i) => { rest.remove(i); }
            None => out.push(x.clone()),
        }
    }
    out
}

/// R13: the index of the open intent for `safe` whose transfers exactly equal `actual`, or a message saying why not
/// (naming the difference to the closest open intent).
pub fn find_match(intents: &[Intent], safe: Address, actual: &[Transfer], now: u64) -> Result<usize, String> {
    let open: Vec<(usize, &Intent)> = intents.iter().enumerate().filter(|(_, i)| i.safe == safe && i.is_open(now)).collect();
    if let Some((i, _)) = open.iter().find(|(_, x)| x.transfers == actual) {
        return Ok(*i);
    }
    let closest = open.iter().min_by_key(|(_, x)| minus(&x.transfers, actual).len() + minus(actual, &x.transfers).len());
    match closest {
        None => Err(format!("no open payment intent for this Safe; the tx sends {}", describe(actual))),
        Some((_, x)) => {
            let (missing, extra) = (minus(&x.transfers, actual), minus(actual, &x.transfers));
            let mut parts = vec![];
            if !extra.is_empty() { parts.push(format!("not expected: {}", describe(&extra))); }
            if !missing.is_empty() { parts.push(format!("expected but missing: {}", describe(&missing))); }
            Err(format!("outflows don't match any open payment intent (closest: \"{}\", {}): {}", x.reference, x.id, parts.join("; ")))
        }
    }
}

/// Intents on disk (JSON list), written atomically after every change.
pub struct IntentStore {
    file: String,
    pub intents: Vec<Intent>,
}

impl IntentStore {
    /// A missing file is an empty store; an unreadable or malformed one refuses to start (never silently empty).
    pub fn load(file: &str) -> Result<IntentStore, String> {
        let intents = match std::fs::read_to_string(file) {
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => vec![],
            Err(e) => return Err(format!("INTENTS_FILE: cannot read ({e})")),
            Ok(raw) => {
                let v: Value = serde_json::from_str(&raw).map_err(|_| "INTENTS_FILE: not valid JSON")?;
                v.as_array().ok_or("INTENTS_FILE: must be a list")?.iter().map(Intent::from_json).collect::<Result<_, _>>()?
            }
        };
        Ok(IntentStore { file: file.to_string(), intents })
    }
    pub fn save(&self) -> Result<(), String> {
        let now = 0; // status is recomputed when read; the file keeps the raw fields
        let body = serde_json::to_string_pretty(&self.intents.iter().map(|i| i.to_json(now)).collect::<Vec<_>>()).map_err(|e| e.to_string())?;
        let path = std::path::Path::new(&self.file);
        if let Some(dir) = path.parent() {
            std::fs::create_dir_all(dir).map_err(|e| format!("intents: {e}"))?;
        }
        let tmp = format!("{}.tmp", self.file);
        let mut f = std::fs::File::create(&tmp).map_err(|e| format!("intents: {e}"))?;
        f.write_all(body.as_bytes()).and_then(|_| f.sync_all()).map_err(|e| format!("intents: {e}"))?;
        std::fs::rename(&tmp, path).map_err(|e| format!("intents: {e}"))
    }
    pub fn add(&mut self, n: NewIntent, now: u64) -> Result<&Intent, String> {
        let next = self.intents.iter().filter_map(|i| i.id.strip_prefix("intent-").and_then(|x| x.parse::<u64>().ok())).max().unwrap_or(0) + 1;
        self.intents.push(Intent { id: format!("intent-{next}"), safe: n.safe, reference: n.reference, created_at: now, expires_at: now + n.ttl, transfers: n.transfers, used_by: None, used_at: None });
        if let Err(e) = self.save() {
            self.intents.pop();
            return Err(e);
        }
        Ok(self.intents.last().unwrap())
    }
    /// Mark used and persist; on a failed save the change is undone and an error returned (→ block).
    pub fn mark_used(&mut self, idx: usize, by: &str, now: u64) -> Result<(), String> {
        self.intents[idx].used_by = Some(by.to_string());
        self.intents[idx].used_at = Some(now);
        self.save().inspect_err(|_| { self.intents[idx].used_by = None; self.intents[idx].used_at = None; })
    }
    /// Undo `mark_used` (the approval could not be written).
    pub fn release(&mut self, idx: usize) -> Result<(), String> {
        self.intents[idx].used_by = None;
        self.intents[idx].used_at = None;
        self.save()
    }
}

/// Constant-time comparison of the bearer token (length may leak; content doesn't).
pub fn token_ok(given: Option<&str>, expected: &str) -> bool {
    let Some(g) = given.and_then(|h| h.strip_prefix("Bearer ")) else { return false };
    let (a, b) = (g.as_bytes(), expected.as_bytes());
    if a.len() != b.len() {
        return false;
    }
    a.iter().zip(b).fold(0u8, |acc, (x, y)| acc | (x ^ y)) == 0
}

#[cfg(test)]
mod tests {
    use super::*;
    use alloy_primitives::address;
    const SAFE: Address = address!("5afe5afe5afe5afe5afe5afe5afe5afe5afe5afe");
    const USDC: Address = address!("1111111111111111111111111111111111111111");
    const DESIGNER: Address = address!("2222222222222222222222222222222222222222");
    const PAYROLL: Address = address!("3333333333333333333333333333333333333333");
    const ATTACKER: Address = address!("badbadbadbadbadbadbadbadbadbadbadbadbad0");
    fn cs(a: Address) -> String { a.to_checksum(None) }
    fn tr(token: Address, to: Address, n: u64) -> Transfer { Transfer { token, to, amount: U256::from(n) } }
    fn intent(id: &str, t: Vec<Transfer>, exp: u64) -> Intent {
        let mut t = t; t.sort();
        Intent { id: id.into(), safe: SAFE, reference: format!("ref {id}"), created_at: 0, expires_at: exp, transfers: t, used_by: None, used_at: None }
    }
    fn sim(eth: &[(Address, u64)], tokens: &[(Address, Address, Address, u64, &str)]) -> Value {
        json!({
            "ethOut": eth.iter().map(|(to, v)| json!({ "from": cs(SAFE), "to": cs(*to), "value": v.to_string(), "callType": "CALL" })).collect::<Vec<_>>(),
            "tokenTransfers": tokens.iter().map(|(tk, f, to, v, st)| json!({ "token": cs(*tk), "from": cs(*f), "to": cs(*to), "value": v.to_string(), "standard": st })).collect::<Vec<_>>(),
        })
    }

    #[test]
    fn exact_match_and_every_difference_blocks() {
        let pay = vec![tr(USDC, DESIGNER, 8_000_000_000), tr(USDC, PAYROLL, 2_000_000_000)];
        let list = vec![intent("intent-1", pay.clone(), 1000)];
        let act = |s: &Value| outflows(s, SAFE).unwrap();
        let exact = sim(&[], &[(USDC, SAFE, PAYROLL, 2_000_000_000, "erc20"), (USDC, SAFE, DESIGNER, 8_000_000_000, "erc20")]);
        assert_eq!(find_match(&list, SAFE, &act(&exact), 10), Ok(0), "order doesn't matter");
        let extra = sim(&[], &[(USDC, SAFE, PAYROLL, 2_000_000_000, "erc20"), (USDC, SAFE, DESIGNER, 8_000_000_000, "erc20"), (USDC, SAFE, ATTACKER, 500_000_000, "erc20")]);
        let e = find_match(&list, SAFE, &act(&extra), 10).unwrap_err();
        assert!(e.contains("not expected") && e.contains(&cs(ATTACKER)), "{e}");
        let missing = sim(&[], &[(USDC, SAFE, DESIGNER, 8_000_000_000, "erc20")]);
        assert!(find_match(&list, SAFE, &act(&missing), 10).unwrap_err().contains("expected but missing"));
        let amount = sim(&[], &[(USDC, SAFE, PAYROLL, 2_000_000_000, "erc20"), (USDC, SAFE, DESIGNER, 8_000_000_001, "erc20")]);
        assert!(find_match(&list, SAFE, &act(&amount), 10).is_err());
        let token = sim(&[], &[(PAYROLL, SAFE, PAYROLL, 2_000_000_000, "erc20"), (USDC, SAFE, DESIGNER, 8_000_000_000, "erc20")]);
        assert!(find_match(&list, SAFE, &act(&token), 10).is_err(), "other token");
        assert!(find_match(&list, SAFE, &act(&exact), 1001).unwrap_err().contains("no open payment intent"), "expired");
        let mut used = list.clone(); used[0].used_by = Some("0xabc".into());
        assert!(find_match(&used, SAFE, &act(&exact), 10).is_err(), "used");
        assert!(find_match(&list, ATTACKER, &act(&exact), 10).is_err(), "other Safe");
        // duplicates count: two identical payments need two entries
        let twice = vec![intent("intent-2", vec![tr(USDC, DESIGNER, 5), tr(USDC, DESIGNER, 5)], 1000)];
        assert_eq!(find_match(&twice, SAFE, &[tr(USDC, DESIGNER, 5), tr(USDC, DESIGNER, 5)], 10), Ok(0));
        assert!(find_match(&twice, SAFE, &[tr(USDC, DESIGNER, 5)], 10).is_err());
    }

    #[test]
    fn outflows_from_the_simulation() {
        let s = sim(&[(PAYROLL, 7)], &[(USDC, SAFE, DESIGNER, 3, "erc20"), (USDC, DESIGNER, SAFE, 9, "erc20")]);
        assert_eq!(outflows(&s, SAFE).unwrap(), vec![tr(Address::ZERO, PAYROLL, 7), tr(USDC, DESIGNER, 3)], "incoming ignored, ETH = token 0x0");
        assert!(outflows(&sim(&[], &[(USDC, SAFE, DESIGNER, 3, "erc721")]), SAFE).is_err(), "NFT out → block");
        assert!(outflows(&json!({ "ethOut": [] }), SAFE).is_err(), "malformed → block");
    }

    #[test]
    fn json_and_csv_parsing_are_strict() {
        let body = json!({ "safe": cs(SAFE), "reference": "payroll Dec", "transfers": [{ "token": cs(USDC), "to": cs(DESIGNER), "amount": "8000000000" }] });
        let n = parse_json(body.to_string().as_bytes()).unwrap();
        assert_eq!((n.ttl, n.transfers.len()), (DEFAULT_TTL, 1));
        let bad = |f: &dyn Fn(&mut Value)| { let mut b = body.clone(); f(&mut b); parse_json(b.to_string().as_bytes()).is_err() };
        assert!(bad(&|b| { b["extra"] = json!(1); }));
        assert!(bad(&|b| { b["transfers"][0]["amount"] = json!("0"); }));
        assert!(bad(&|b| { b["transfers"][0]["amount"] = json!("1.5"); }));
        assert!(bad(&|b| { b["transfers"][0]["to"] = json!("0x0000000000000000000000000000000000000000"); }));
        assert!(bad(&|b| { b["transfers"] = json!([]); }));
        assert!(bad(&|b| { b["expiresInSeconds"] = json!(MAX_TTL + 1); }));
        assert!(bad(&|b| { b["reference"] = json!(""); }));

        let csv = format!("token,to,amount\n{},{},8000000000\nETH,{},1000\n", cs(USDC), cs(DESIGNER), cs(PAYROLL));
        let n = parse_csv(&csv, Some(&cs(SAFE)), Some("payroll"), Some("3600")).unwrap();
        assert_eq!((n.ttl, n.transfers.len()), (3600, 2));
        assert!(n.transfers.contains(&tr(Address::ZERO, PAYROLL, 1000)));
        let e = parse_csv(&format!("token,to,amount\n{},{},8000000000\n{},{},abc\n", cs(USDC), cs(DESIGNER), cs(USDC), cs(PAYROLL)), Some(&cs(SAFE)), Some("x"), None).unwrap_err();
        assert!(e.contains("line 3"), "the whole upload is refused and the line named: {e}");
        assert!(parse_csv("to,token,amount\n", Some(&cs(SAFE)), Some("x"), None).is_err(), "header required");
        assert!(parse_csv(&csv, None, Some("x"), None).is_err(), "safe required");
    }

    #[test]
    fn store_persists_and_undoes_failed_changes() {
        let dir = std::env::temp_dir().join(format!("gorget-intents-{}", std::process::id()));
        let file = dir.join("intents.json").to_string_lossy().to_string();
        let _ = std::fs::remove_dir_all(&dir);
        let mut s = IntentStore::load(&file).unwrap();
        let n = NewIntent { safe: SAFE, reference: "r".into(), ttl: 100, transfers: vec![tr(USDC, DESIGNER, 1)] };
        assert_eq!(s.add(n, 50).unwrap().id, "intent-1");
        s.mark_used(0, "0xhash", 60).unwrap();
        let again = IntentStore::load(&file).unwrap();
        assert_eq!(again.intents[0].used_by.as_deref(), Some("0xhash"), "used state survives a restart");
        assert_eq!(again.intents[0].expires_at, 150);
        s.release(0).unwrap();
        assert!(IntentStore::load(&file).unwrap().intents[0].used_by.is_none());
        std::fs::write(&file, "{ broken").unwrap();
        assert!(IntentStore::load(&file).is_err(), "a corrupt file refuses to start, never an empty store");
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn bearer_token() {
        assert!(token_ok(Some("Bearer s3cret-token-xyz"), "s3cret-token-xyz"));
        assert!(!token_ok(Some("Bearer s3cret-token-xyZ"), "s3cret-token-xyz"));
        assert!(!token_ok(Some("s3cret-token-xyz"), "s3cret-token-xyz"));
        assert!(!token_ok(None, "s3cret-token-xyz"));
    }
}
