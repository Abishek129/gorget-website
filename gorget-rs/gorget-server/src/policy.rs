//! Policy file (spec 7.2 + A13), same format and checks as backend/src/policy.ts (zod `.strict()`).
//! Whole dollars in the file → integer micro-USD in code. No floats. Conversions round UP.
use alloy_primitives::{Address, U256};
use serde::Deserialize;
use std::collections::{HashMap, HashSet};

pub const MICRO: u128 = 1_000_000;

#[derive(Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
struct TokenFile {
    symbol: String,
    address: String,
    decimals: u32,
    price_usd: serde_json::Number,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
struct PolicyFile {
    max_per_tx_usdc: serde_json::Number,
    daily_cap_usdc: serde_json::Number,
    max_tx_per_hour: serde_json::Number,
    eth_price_usd: serde_json::Number,
    tokens: Vec<TokenFile>,
    allowed_recipients: Vec<String>,
    allowed_delegatecall_targets: Vec<String>,
    #[serde(default)]
    allowed_spenders: Vec<String>,
    approval_ttl_seconds: serde_json::Number,
    #[serde(default)]
    agent: Option<AgentFile>,
    /// Public-demo rule R12: ETH may leave the Safe only as the tx's own top-level value in a plain CALL.
    #[serde(default)]
    eth_direct_payments_only: bool,
    /// Step 40, R14: optional cap (whole dollars) on any priced allowance the Safe grants.
    #[serde(default)]
    max_approval_usd: Option<serde_json::Number>,
    /// Step 41, R13: a tx that moves value out must exactly match an open payment intent.
    #[serde(default)]
    require_intent: bool,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
struct PriceFile {
    merchant: String,
    resource: String,
    /// Price in the token's smallest unit, as a decimal string (x402 prices are often cents).
    amount: String,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
struct OriginFile {
    merchant: String,
    /// e.g. "https://api.merchant.example" (scheme + host [+ port], no path). Gorget fetches live x402
    /// prices ONLY from URLs under a merchant's listed origins (SSRF guard).
    origin: String,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
struct AgentFile {
    token: String,
    allowed_merchants: Vec<String>,
    #[serde(default)]
    merchant_prices: Vec<PriceFile>,
    #[serde(default)]
    merchant_origins: Vec<OriginFile>,
    max_per_payment_usd: serde_json::Number,
    daily_cap_usd: serde_json::Number,
    max_payments_per_hour: serde_json::Number,
    wallet_top_up_cap_usd: serde_json::Number,
}

/// The AI-agent path (spec A16): which token, merchants, prices and limits Gorget co-signs for.
#[derive(Clone, Debug)]
pub struct AgentPolicy {
    pub token: Address,
    pub allowed_merchants: HashSet<Address>,
    /// (merchant, resource) → price in token units (fallback when there is no live x402 endpoint).
    pub prices: HashMap<(Address, String), U256>,
    /// merchant → origins whose x402 402 responses Gorget may fetch to learn the price itself (AR4).
    pub origins: HashMap<Address, Vec<String>>,
    pub max_per_payment_micro_usd: U256,
    pub daily_cap_micro_usd: U256,
    pub max_payments_per_hour: u64,
    pub wallet_top_up_cap_micro_usd: U256,
}

#[derive(Clone, Debug)]
pub struct TokenInfo {
    pub symbol: String,
    pub decimals: u32,
    pub price_micro_usd: U256,
}

#[derive(Clone, Debug)]
pub struct Policy {
    pub max_per_tx_micro_usd: U256,
    pub daily_cap_micro_usd: U256,
    pub max_tx_per_hour: u64,
    pub eth_price_micro_usd: U256,
    pub tokens: HashMap<Address, TokenInfo>,
    pub allowed_recipients: HashSet<Address>,
    pub allowed_delegatecall_targets: HashSet<Address>,
    pub allowed_spenders: HashSet<Address>,
    pub approval_ttl_seconds: u64,
    pub agent: Option<AgentPolicy>,
    pub eth_direct_payments_only: bool,
    pub max_approval_micro_usd: Option<U256>,
    pub require_intent: bool,
}

/// A whole number in [min, max]; refuses fractions ("whole dollars only").
fn whole(n: &serde_json::Number, what: &str, min: u64, max: u64) -> Result<u64, String> {
    let v = n.as_u64().ok_or_else(|| format!("{what}: whole dollars only (non-negative integer)"))?;
    if v < min || v > max {
        return Err(format!("{what}: must be between {min} and {max}"));
    }
    Ok(v)
}
fn address(s: &str, what: &str) -> Result<Address, String> {
    let ok = s.len() == 42 && s.starts_with("0x") && s[2..].chars().all(|c| c.is_ascii_hexdigit());
    let a: Address = if ok { s.parse().map_err(|_| format!("{what}: invalid address"))? } else { return Err(format!("{what}: must be a 0x-prefixed 20-byte address")) };
    if a == Address::ZERO {
        return Err(format!("{what}: zero address not allowed"));
    }
    Ok(a)
}

pub fn parse_policy(raw: &str) -> Result<Policy, String> {
    let p: PolicyFile = serde_json::from_str(raw).map_err(|e| format!("policy: {e}"))?;
    const MAX_DOLLARS: u64 = 1_000_000_000_000;
    let usd = |n: &serde_json::Number, what: &str, min: u64| -> Result<U256, String> {
        Ok(U256::from(whole(n, what, min, MAX_DOLLARS)?) * U256::from(MICRO))
    };
    let mut tokens = HashMap::new();
    for (i, t) in p.tokens.iter().enumerate() {
        if t.symbol.is_empty() || t.symbol.len() > 16 {
            return Err(format!("tokens[{i}].symbol: 1–16 characters"));
        }
        if t.decimals > 36 {
            return Err(format!("tokens[{i}].decimals: 0–36"));
        }
        let a = address(&t.address, &format!("tokens[{i}].address"))?;
        let info = TokenInfo { symbol: t.symbol.clone(), decimals: t.decimals, price_micro_usd: usd(&t.price_usd, &format!("tokens[{i}].priceUsd"), 1)? };
        if tokens.insert(a, info).is_some() {
            return Err(format!("policy: token {a} listed twice"));
        }
    }
    let set = |v: &[String], what: &str| -> Result<HashSet<Address>, String> {
        v.iter().enumerate().map(|(i, s)| address(s, &format!("{what}[{i}]"))).collect()
    };
    let agent = match &p.agent {
        None => None,
        Some(a) => {
            let token = address(&a.token, "agent.token")?;
            if !tokens.contains_key(&token) {
                return Err("agent.token: must also be listed in `tokens` (so it can be priced)".into());
            }
            let allowed_merchants = set(&a.allowed_merchants, "agent.allowedMerchants")?;
            let mut prices = HashMap::new();
            for (i, pr) in a.merchant_prices.iter().enumerate() {
                let m = address(&pr.merchant, &format!("agent.merchantPrices[{i}].merchant"))?;
                if !allowed_merchants.contains(&m) {
                    return Err(format!("agent.merchantPrices[{i}]: merchant is not in allowedMerchants"));
                }
                if pr.resource.is_empty() || pr.resource.len() > 512 {
                    return Err(format!("agent.merchantPrices[{i}].resource: 1–512 characters"));
                }
                let ok = !pr.amount.is_empty() && pr.amount.len() <= 30 && pr.amount.chars().all(|c| c.is_ascii_digit());
                let amount = if ok { U256::from_str_radix(&pr.amount, 10).ok() } else { None }
                    .filter(|v| !v.is_zero())
                    .ok_or_else(|| format!("agent.merchantPrices[{i}].amount: positive integer string (token units)"))?;
                if prices.insert((m, pr.resource.clone()), amount).is_some() {
                    return Err(format!("agent.merchantPrices[{i}]: duplicate merchant + resource"));
                }
            }
            let mut origins: HashMap<Address, Vec<String>> = HashMap::new();
            for (i, o) in a.merchant_origins.iter().enumerate() {
                let m = address(&o.merchant, &format!("agent.merchantOrigins[{i}].merchant"))?;
                if !allowed_merchants.contains(&m) {
                    return Err(format!("agent.merchantOrigins[{i}]: merchant is not in allowedMerchants"));
                }
                if !is_origin(&o.origin) {
                    return Err(format!("agent.merchantOrigins[{i}].origin: must be scheme://host[:port] with no path, user info or trailing slash"));
                }
                origins.entry(m).or_default().push(o.origin.clone());
            }
            Some(AgentPolicy {
                token,
                allowed_merchants,
                prices,
                origins,
                max_per_payment_micro_usd: usd(&a.max_per_payment_usd, "agent.maxPerPaymentUsd", 0)?,
                daily_cap_micro_usd: usd(&a.daily_cap_usd, "agent.dailyCapUsd", 0)?,
                max_payments_per_hour: whole(&a.max_payments_per_hour, "agent.maxPaymentsPerHour", 0, 10_000)?,
                wallet_top_up_cap_micro_usd: usd(&a.wallet_top_up_cap_usd, "agent.walletTopUpCapUsd", 0)?,
            })
        }
    };
    Ok(Policy {
        max_per_tx_micro_usd: usd(&p.max_per_tx_usdc, "maxPerTxUsdc", 0)?,
        daily_cap_micro_usd: usd(&p.daily_cap_usdc, "dailyCapUsdc", 0)?,
        max_tx_per_hour: whole(&p.max_tx_per_hour, "maxTxPerHour", 0, 10_000)?,
        eth_price_micro_usd: usd(&p.eth_price_usd, "ethPriceUsd", 1)?,
        tokens,
        allowed_recipients: set(&p.allowed_recipients, "allowedRecipients")?,
        allowed_delegatecall_targets: set(&p.allowed_delegatecall_targets, "allowedDelegatecallTargets")?,
        allowed_spenders: set(&p.allowed_spenders, "allowedSpenders")?,
        approval_ttl_seconds: whole(&p.approval_ttl_seconds, "approvalTtlSeconds", 10, 3600)?,
        agent,
        eth_direct_payments_only: p.eth_direct_payments_only,
        require_intent: p.require_intent,
        max_approval_micro_usd: match &p.max_approval_usd { Some(n) => Some(usd(n, "maxApprovalUsd", 0)?), None => None },
    })
}

/// "http(s)://host[:port]" only: no path, query, fragment, user info, whitespace or trailing slash.
pub fn is_origin(o: &str) -> bool {
    let rest = o.strip_prefix("https://").or_else(|| o.strip_prefix("http://"));
    match rest {
        Some(r) => !r.is_empty() && r.chars().all(|c| c.is_ascii_alphanumeric() || c == '.' || c == '-' || c == ':')
            && r.matches(':').count() <= 1 && !r.starts_with(':') && !r.ends_with(':'),
        None => false,
    }
}

/// Is `url` exactly an origin, or a path under it? ("https://a.b" vs "https://a.b.evil" are different.)
pub fn url_under_origin(url: &str, origin: &str) -> bool {
    if url.chars().any(|c| c.is_whitespace() || c == '\\') {
        return false;
    }
    url == origin || url.starts_with(&format!("{origin}/"))
}

fn ceil_div(a: U256, b: U256) -> U256 {
    if a.is_zero() { U256::ZERO } else { (a - U256::from(1)) / b + U256::from(1) }
}
/// Token amount → micro-USD, rounded UP. Saturates instead of overflowing (stricter, never looser).
pub fn token_to_micro_usd(amount: U256, t: &TokenInfo) -> U256 {
    ceil_div(amount.saturating_mul(t.price_micro_usd), U256::from(10).pow(U256::from(t.decimals)))
}
/// Wei → micro-USD at the policy's fixed ETH price (prototype simplification), rounded UP.
pub fn wei_to_micro_usd(wei: U256, p: &Policy) -> U256 {
    ceil_div(wei.saturating_mul(p.eth_price_micro_usd), U256::from(10).pow(U256::from(18)))
}

pub fn fmt_usd(micro: U256) -> String {
    let m = U256::from(MICRO);
    let whole = (micro / m).to_string();
    let cents = ((micro % m) / U256::from(10_000)).to_string();
    let mut grouped = String::new();
    for (i, c) in whole.chars().enumerate() {
        if i > 0 && (whole.len() - i).is_multiple_of(3) {
            grouped.push(',');
        }
        grouped.push(c);
    }
    format!("${grouped}.{cents:0>2}")
}

#[cfg(test)]
pub mod tests {
    use super::*;
    pub const POLICY: &str = r#"{
      "maxPerTxUsdc": 10000, "dailyCapUsdc": 50000, "maxTxPerHour": 5, "ethPriceUsd": 3000,
      "tokens": [{ "symbol": "mUSDC", "address": "0x1111111111111111111111111111111111111111", "decimals": 6, "priceUsd": 1 }],
      "allowedRecipients": ["0x2222222222222222222222222222222222222222", "0x3333333333333333333333333333333333333333"],
      "allowedDelegatecallTargets": ["0x9641d764fc13c8B624c04430C7356C1C7C8102e2"], "allowedSpenders": [], "approvalTtlSeconds": 300
    }"#;
    fn with(field: &str, value: &str) -> String {
        let mut v: serde_json::Value = serde_json::from_str(POLICY).unwrap();
        v[field] = serde_json::from_str(value).unwrap();
        v.to_string()
    }

    #[test]
    fn valid_file_parses_into_micro_dollars() {
        let p = parse_policy(POLICY).unwrap();
        assert_eq!(p.max_per_tx_micro_usd, U256::from(10_000u64 * 1_000_000));
        assert_eq!(p.tokens.values().next().unwrap().price_micro_usd, U256::from(MICRO));
    }
    #[test]
    fn invalid_files_are_refused() {
        assert!(parse_policy(&with("maxPerTxUsdc", "10.5")).unwrap_err().contains("whole dollars"));
        assert!(parse_policy(&with("extra", "1")).is_err());
        assert!(parse_policy(&with("allowedRecipients", r#"["0x1234"]"#)).is_err());
        assert!(parse_policy(&with("allowedRecipients", r#"["0x0000000000000000000000000000000000000000"]"#)).is_err());
        let dup = r#"[{"symbol":"a","address":"0x1111111111111111111111111111111111111111","decimals":6,"priceUsd":1},{"symbol":"b","address":"0x1111111111111111111111111111111111111111","decimals":6,"priceUsd":1}]"#;
        assert!(parse_policy(&with("tokens", dup)).unwrap_err().contains("twice"));
        assert!(parse_policy(&with("approvalTtlSeconds", "99999")).is_err());
    }
    pub const AGENT: &str = r#"{ "token": "0x1111111111111111111111111111111111111111",
        "allowedMerchants": ["0x4444444444444444444444444444444444444444"],
        "merchantPrices": [{ "merchant": "0x4444444444444444444444444444444444444444", "resource": "weather", "amount": "1000000" }],
        "maxPerPaymentUsd": 5, "dailyCapUsd": 20, "maxPaymentsPerHour": 5, "walletTopUpCapUsd": 50 }"#;

    #[test]
    fn agent_section_parses_and_is_strict() {
        let p = parse_policy(&with("agent", AGENT)).unwrap();
        let a = p.agent.unwrap();
        assert_eq!(a.prices.len(), 1);
        assert_eq!(a.max_payments_per_hour, 5);
        assert!(parse_policy(POLICY).unwrap().agent.is_none(), "agent section is optional");
        let bad = |from: &str, to: &str| parse_policy(&with("agent", &AGENT.replace(from, to))).is_err();
        assert!(bad("\"token\": \"0x1111111111111111111111111111111111111111\"", "\"token\": \"0x5555555555555555555555555555555555555555\""), "token must be priced");
        assert!(bad("\"amount\": \"1000000\"", "\"amount\": \"0\""), "zero price");
        assert!(bad("\"amount\": \"1000000\"", "\"amount\": \"1.5\""), "fractional units");
        assert!(bad("\"merchant\": \"0x4444", "\"merchant\": \"0x6666"), "price for a merchant not allowed");
        assert!(bad("\"maxPerPaymentUsd\": 5", "\"maxPerPaymentUsd\": 5, \"extra\": 1"), "unknown key");
    }

    #[test]
    fn origins_are_strict_and_urls_must_stay_under_them() {
        assert!(is_origin("http://127.0.0.1:8793"));
        assert!(is_origin("https://weather.example.test"));
        for bad in ["http://a.b/", "http://a.b/path", "ftp://a.b", "http://user@a.b", "http://a.b?x=1", "http://a.b:1:2", "a.b"] {
            assert!(!is_origin(bad), "{bad}");
        }
        let o = "http://127.0.0.1:8793";
        assert!(url_under_origin("http://127.0.0.1:8793/forecast", o));
        assert!(url_under_origin("http://127.0.0.1:8793", o));
        for bad in ["http://127.0.0.1:8793.evil/x", "http://127.0.0.1:87930/x", "http://127.0.0.1:8793@evil/x", "http://127.0.0.1:8794/x", "http://127.0.0.1:8793 /x", "https://127.0.0.1:8793/x"] {
            assert!(!url_under_origin(bad, o), "{bad}");
        }
        let with_origin = AGENT.replace("\"walletTopUpCapUsd\": 50", "\"walletTopUpCapUsd\": 50, \"merchantOrigins\": [{ \"merchant\": \"0x4444444444444444444444444444444444444444\", \"origin\": \"http://127.0.0.1:8793\" }]");
        let p = parse_policy(&with("agent", &with_origin)).unwrap();
        assert_eq!(p.agent.unwrap().origins.values().next().unwrap()[0], "http://127.0.0.1:8793");
        let bad_origin = with_origin.replace("http://127.0.0.1:8793", "http://127.0.0.1:8793/path");
        assert!(parse_policy(&with("agent", &bad_origin)).is_err());
    }

    #[test]
    fn conversions_round_up() {
        let p = parse_policy(POLICY).unwrap();
        let t = p.tokens.values().next().unwrap();
        assert_eq!(token_to_micro_usd(U256::from(1), t), U256::from(1));
        assert_eq!(token_to_micro_usd(U256::from(8_000_000_000u64), t), U256::from(8_000_000_000u64));
        assert_eq!(wei_to_micro_usd(U256::from(1), &p), U256::from(1));
        assert_eq!(wei_to_micro_usd(U256::from(10).pow(U256::from(18)), &p), U256::from(3_000_000_000u64));
        assert_eq!(fmt_usd(U256::from(8_000_500_000u64)), "$8,000.50");
        assert_eq!(fmt_usd(U256::ZERO), "$0.00");
    }
}
