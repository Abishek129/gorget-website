//! Configuration from environment variables, same names as the TS server (backend/src/config.ts).
//! Missing or invalid → refuse to start. Errors name the setting, NEVER its value (one is a key).
//! SIM_RPC_URL is not needed: the simulator runs in-process and reads the real chain directly.
use alloy_primitives::Address;
use std::collections::HashMap;

pub struct Config {
    pub real_rpc_url: String,
    pub safe: Address,
    pub guard: Address,
    pub approver_key: String,
    pub policy_file: String,
    pub ledger_start_block: u64,
    pub check_log: String,
    pub host: String,
    pub port: u16,
    /// AI-agent path (optional; both or neither): the agent wallet and Gorget's co-signing key,
    /// which must differ from the treasury approver key.
    pub agent_wallet: Option<Address>,
    pub cosigner_key: Option<String>,
    pub reservations_file: String,
    /// Max blocks per eth_getLogs request (public Base Sepolia RPC: 200).
    pub log_range_blocks: u64,
    /// Where the ledger reads ETH outflows of past executions: a call trace (needs debug_traceTransaction)
    /// or the Safe's own SafeMultiSigTransaction event (needs policy ethDirectPaymentsOnly = true).
    pub eth_outflow_source: EthOutflowSource,
    /// Optional folder for the 24 h history cache (Step 26): restarts then read only new blocks. Unset = no cache.
    pub history_cache_dir: Option<String>,
    /// Step 41: bearer token for POST /intent, POST /intent/csv and GET /intents. Unset = those endpoints are off.
    pub intent_api_token: Option<String>,
    pub intents_file: String,
}

#[derive(Clone, Copy, Debug, PartialEq)]
pub enum EthOutflowSource {
    Trace,
    SafeEvent,
}

fn is_hex(s: &str, len: usize) -> bool {
    s.len() == len + 2 && s.starts_with("0x") && s[2..].chars().all(|c| c.is_ascii_hexdigit())
}

impl Config {
    pub fn from_env(env: &HashMap<String, String>) -> Result<Config, String> {
        let mut issues: Vec<String> = vec![];
        let get = |k: &str| env.get(k).map(|s| s.trim().to_string()).filter(|s| !s.is_empty());
        let mut need = |k: &str, ok: &dyn Fn(&str) -> bool, msg: &str| -> String {
            match get(k) {
                Some(v) if ok(&v) => v,
                Some(_) => { issues.push(format!("{k}: {msg}")); String::new() }
                None => { issues.push(format!("{k}: required")); String::new() }
            }
        };
        let url = |s: &str| (s.starts_with("http://") || s.starts_with("https://")) && !s.contains(char::is_whitespace);
        let real_rpc_url = need("REAL_RPC_URL", &url, "must be an http(s) URL");
        let safe = need("SAFE_ADDRESS", &|s| is_hex(s, 40), "must be a 20-byte hex address");
        let guard = need("GUARD_ADDRESS", &|s| is_hex(s, 40), "must be a 20-byte hex address");
        let approver_key = need("APPROVER_PRIVATE_KEY", &|s| is_hex(s, 64), "must be a 32-byte hex private key");
        let policy_file = need("POLICY_FILE", &|s| !s.is_empty(), "required");
        let start = need("LEDGER_START_BLOCK", &|s| !s.is_empty() && s.chars().all(|c| c.is_ascii_digit()) && s.len() < 20, "must be a block number");
        let port = get("PORT").unwrap_or_else(|| "8787".into());
        let port: Option<u16> = port.parse().ok().filter(|p| *p > 0);
        if port.is_none() {
            issues.push("PORT: must be 1–65535".into());
        }
        let agent_wallet = get("AGENT_WALLET_ADDRESS");
        let cosigner_key = get("GORGET_COSIGNER_PRIVATE_KEY");
        match (&agent_wallet, &cosigner_key) {
            (None, None) => {}
            (Some(_), None) | (None, Some(_)) => issues.push("AGENT_WALLET_ADDRESS and GORGET_COSIGNER_PRIVATE_KEY: set both or neither".into()),
            (Some(w), Some(k)) => {
                if !is_hex(w, 40) {
                    issues.push("AGENT_WALLET_ADDRESS: must be a 20-byte hex address".into());
                }
                if !is_hex(k, 64) {
                    issues.push("GORGET_COSIGNER_PRIVATE_KEY: must be a 32-byte hex private key".into());
                } else if k.eq_ignore_ascii_case(&approver_key) {
                    issues.push("GORGET_COSIGNER_PRIVATE_KEY: must be a different key from APPROVER_PRIVATE_KEY".into());
                }
            }
        }
        let log_range_blocks = match get("LOG_RANGE_BLOCKS") {
            None => 2_000,
            Some(v) => match v.parse::<u64>() {
                Ok(n) if (1..=100_000).contains(&n) => n,
                _ => { issues.push("LOG_RANGE_BLOCKS: must be 1–100000".into()); 2_000 }
            },
        };
        let eth_outflow_source = match get("ETH_OUTFLOW_SOURCE").as_deref() {
            None | Some("trace") => EthOutflowSource::Trace,
            Some("safe-event") => EthOutflowSource::SafeEvent,
            Some(_) => { issues.push("ETH_OUTFLOW_SOURCE: must be trace or safe-event".into()); EthOutflowSource::Trace }
        };
        let intent_api_token = get("INTENT_API_TOKEN");
        if let Some(t) = &intent_api_token {
            if t.len() < 24 || t.len() > 256 || !t.chars().all(|c| c.is_ascii_graphic()) {
                issues.push("INTENT_API_TOKEN: 24–256 printable characters, no spaces".into());
            }
        }
        if !issues.is_empty() {
            return Err(format!("invalid configuration: {}", issues.join("; ")));
        }
        Ok(Config {
            real_rpc_url,
            safe: safe.parse().map_err(|_| "SAFE_ADDRESS: invalid")?,
            guard: guard.parse().map_err(|_| "GUARD_ADDRESS: invalid")?,
            approver_key,
            policy_file,
            ledger_start_block: start.parse().map_err(|_| "LEDGER_START_BLOCK: invalid")?,
            check_log: get("CHECK_LOG").unwrap_or_else(|| "data/checks.log".into()),
            host: get("HOST").unwrap_or_else(|| "127.0.0.1".into()),
            port: port.unwrap_or(8787),
            agent_wallet: match agent_wallet { Some(w) => Some(w.parse().map_err(|_| "AGENT_WALLET_ADDRESS: invalid")?), None => None },
            cosigner_key,
            reservations_file: get("AGENT_RESERVATIONS_FILE").unwrap_or_else(|| "data/agent-reservations.json".into()),
            log_range_blocks,
            eth_outflow_source,
            history_cache_dir: get("HISTORY_CACHE_DIR"),
            intent_api_token,
            intents_file: get("INTENTS_FILE").unwrap_or_else(|| "data/intents.json".into()),
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    fn env(pairs: &[(&str, &str)]) -> HashMap<String, String> {
        pairs.iter().map(|(k, v)| (k.to_string(), v.to_string())).collect()
    }
    #[test]
    fn errors_name_the_setting_but_never_print_the_key() {
        let secret = "0x11112222333344445555666677778888999900001111222233334444555566"; // 62 hex: invalid
        let e = Config::from_env(&env(&[("APPROVER_PRIVATE_KEY", secret)])).err().unwrap();
        assert!(e.contains("APPROVER_PRIVATE_KEY"));
        assert!(!e.contains(&secret[2..]));
        assert!(e.contains("REAL_RPC_URL: required"));
    }
    #[test]
    fn agent_settings_both_or_neither_and_separate_key() {
        let k = format!("0x{}", "ab".repeat(32));
        let base = [("REAL_RPC_URL", "http://127.0.0.1:8545"), ("SAFE_ADDRESS", "0x399c61b017A871181d8B6C418c93a8bB361E3Db8"),
            ("GUARD_ADDRESS", "0xd223d4Ab783B814d0e4cde4f1F9128cC576918a2"), ("APPROVER_PRIVATE_KEY", k.as_str()),
            ("POLICY_FILE", "p.json"), ("LEDGER_START_BLOCK", "1")];
        assert!(Config::from_env(&env(&base)).unwrap().agent_wallet.is_none());
        let mut one = base.to_vec(); one.push(("AGENT_WALLET_ADDRESS", "0x1111111111111111111111111111111111111111"));
        assert!(Config::from_env(&env(&one)).err().unwrap().contains("both or neither"));
        let mut same = one.clone(); same.push(("GORGET_COSIGNER_PRIVATE_KEY", k.as_str()));
        let e = Config::from_env(&env(&same)).err().unwrap();
        assert!(e.contains("different key"));
        assert!(!e.contains(&"ab".repeat(32)), "never prints the key");
    }
    #[test]
    fn intent_token_is_optional_but_must_be_strong() {
        let k = format!("0x{}", "ab".repeat(32));
        let base = vec![("REAL_RPC_URL", "http://127.0.0.1:8545"), ("SAFE_ADDRESS", "0x399c61b017A871181d8B6C418c93a8bB361E3Db8"),
            ("GUARD_ADDRESS", "0xd223d4Ab783B814d0e4cde4f1F9128cC576918a2"), ("APPROVER_PRIVATE_KEY", k.as_str()),
            ("POLICY_FILE", "p.json"), ("LEDGER_START_BLOCK", "1")];
        assert!(Config::from_env(&env(&base)).unwrap().intent_api_token.is_none());
        let mut weak = base.clone(); weak.push(("INTENT_API_TOKEN", "short-pw"));
        let e = Config::from_env(&env(&weak)).err().unwrap();
        assert!(e.contains("INTENT_API_TOKEN") && !e.contains("short-pw"), "names the setting, never the value");
        let mut good = base.clone(); good.push(("INTENT_API_TOKEN", "a-long-random-intent-token-123"));
        assert!(Config::from_env(&env(&good)).unwrap().intent_api_token.is_some());
    }
}
