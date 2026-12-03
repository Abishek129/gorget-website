//! Optional on-disk cache of the last 24 h of history (Step 26), so a restart reads only the blocks since the save
//! instead of the whole day (the public RPC allows 200 blocks per log request: ~2,160 requests per day of history).
//!
//! Fail closed: the cache is only a speed-up. It is used ONLY if it belongs to this exact setup (Safe, guard, agent
//! wallet, token, start block, policy file) AND the saved "read up to" block still has the same hash on the chain
//! (so a different chain, a reverted local fork or a reorg is detected). Otherwise it is ignored and the full 24 h
//! is read again, as without a cache. Never a partial history.
use crate::eth::{self, tag, R};
use alloy_primitives::{Address, B256};
use gorget_sim::rpc::Rpc;
use serde::de::DeserializeOwned;
use serde::{Deserialize, Serialize};
use serde_json::json;
use std::io::Write;
use std::path::Path;

pub const VERSION: u32 = 1;

/// What a cache belongs to. A cache is loaded only if every field equals the running setup.
#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Binding {
    pub version: u32,
    /// "ledger" or "agent"
    pub kind: String,
    pub safe: Address,
    pub guard: Address,
    pub agent_wallet: Option<Address>,
    pub token: Option<Address>,
    pub start_block: u64,
    /// keccak256 of the policy file's text: prices and limits used to compute the saved amounts.
    pub policy_hash: B256,
}

#[derive(Serialize, Deserialize, Debug)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Cache<T> {
    pub binding: Binding,
    /// Every block up to and including this one has been read.
    pub synced_block: u64,
    pub synced_block_hash: B256,
    pub synced_timestamp: u64,
    pub entries: Vec<T>,
}

/// Where a kind of cache lives inside HISTORY_CACHE_DIR.
pub fn path(dir: &str, kind: &str) -> String {
    Path::new(dir).join(format!("{kind}-cache.json")).to_string_lossy().into_owned()
}

/// Pure checks (no chain): Err = the reason to ignore the cache.
/// `chain_hash`: the hash the chain reports today for block `synced_block`; `window_start`: first block of the 24 h window.
pub fn validate<T>(c: &Cache<T>, expected: &Binding, latest: u64, chain_hash: Option<B256>, window_start: u64) -> Result<(), String> {
    if c.binding.version != VERSION {
        return Err(format!("version {} ≠ {VERSION}", c.binding.version));
    }
    if &c.binding != expected {
        return Err("it belongs to a different setup (Safe, guard, wallet, token, start block or policy changed)".into());
    }
    if c.synced_block > latest {
        return Err(format!("saved block {} is ahead of the chain ({latest})", c.synced_block));
    }
    match chain_hash {
        Some(h) if h == c.synced_block_hash => {}
        Some(_) => return Err(format!("block {} has a different hash on the chain now (other chain, reverted fork or reorg)", c.synced_block)),
        None => return Err(format!("block {} not found on the chain", c.synced_block)),
    }
    if c.synced_block + 1 < window_start {
        return Err("older than 24 h (a full read is no slower)".into());
    }
    Ok(())
}

/// Read and check a cache against the chain. Err = reason to ignore it (the caller then reads the full 24 h).
pub fn load<T: DeserializeOwned>(file: &str, expected: &Binding, rpc: &Rpc, latest: u64, window_start: u64) -> Result<Cache<T>, String> {
    let raw = match std::fs::read_to_string(file) {
        Ok(r) => r,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Err("no cache yet".into()),
        Err(e) => return Err(format!("unreadable ({e})")),
    };
    let c: Cache<T> = serde_json::from_str(&raw).map_err(|e| format!("damaged ({e})"))?;
    let chain_hash = if c.synced_block <= latest {
        let b = rpc.call("eth_getBlockByNumber", json!([tag(c.synced_block), false])).map_err(|e| format!("could not read block {} ({})", c.synced_block, e.0))?;
        if b.is_null() { None } else { Some(eth::b256(&b["hash"])?) }
    } else {
        None
    };
    validate(&c, expected, latest, chain_hash, window_start)?;
    Ok(c)
}

/// Write atomically (temp file, flush, rename), so a crash never leaves half a file.
pub fn save<T: Serialize>(file: &str, c: &Cache<T>) -> R<()> {
    let body = serde_json::to_string(c).map_err(|e| e.to_string())?;
    let p = Path::new(file);
    if let Some(dir) = p.parent() {
        std::fs::create_dir_all(dir).map_err(|e| e.to_string())?;
    }
    let tmp = format!("{file}.tmp");
    let mut f = std::fs::File::create(&tmp).map_err(|e| e.to_string())?;
    f.write_all(body.as_bytes()).map_err(|e| e.to_string())?;
    f.sync_all().map_err(|e| e.to_string())?;
    drop(f);
    std::fs::rename(&tmp, p).map_err(|e| e.to_string())
}

/// First block whose timestamp is within 24 h of `now` (headers only, binary search from `start_block`).
pub fn window_start(rpc: &Rpc, start_block: u64, latest: u64, now: u64) -> R<u64> {
    let cutoff = now.saturating_sub(86_400);
    let (mut lo, mut hi) = (start_block, latest);
    while lo < hi {
        let mid = lo + (hi - lo) / 2;
        let (_, ts, _) = eth::block(rpc, json!(tag(mid)))?;
        if ts >= cutoff { hi = mid } else { lo = mid + 1 }
    }
    Ok(lo)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn binding() -> Binding {
        Binding {
            version: VERSION, kind: "ledger".into(), safe: Address::repeat_byte(1), guard: Address::repeat_byte(2),
            agent_wallet: None, token: None, start_block: 100, policy_hash: B256::repeat_byte(3),
        }
    }
    fn cache() -> Cache<u32> {
        Cache { binding: binding(), synced_block: 1_000, synced_block_hash: B256::repeat_byte(9), synced_timestamp: 5, entries: vec![1, 2] }
    }
    const H: Option<B256> = Some(B256::repeat_byte(9));

    #[test]
    fn good_cache_is_used() {
        assert_eq!(validate(&cache(), &binding(), 1_200, H, 900), Ok(()));
        assert_eq!(validate(&cache(), &binding(), 1_000, H, 1_001), Ok(()), "synced exactly up to the window start");
    }
    #[test]
    fn other_setup_is_ignored() {
        for change in [
            |b: &mut Binding| b.safe = Address::repeat_byte(7),
            |b: &mut Binding| b.guard = Address::repeat_byte(7),
            |b: &mut Binding| b.agent_wallet = Some(Address::repeat_byte(7)),
            |b: &mut Binding| b.token = Some(Address::repeat_byte(7)),
            |b: &mut Binding| b.start_block = 101,
            |b: &mut Binding| b.policy_hash = B256::repeat_byte(4),
            |b: &mut Binding| b.kind = "agent".into(),
        ] {
            let mut want = binding();
            change(&mut want);
            assert!(validate(&cache(), &want, 1_200, H, 900).unwrap_err().contains("different setup"));
        }
        let mut c = cache();
        c.binding.version = 0;
        assert!(validate(&c, &binding(), 1_200, H, 900).unwrap_err().contains("version"));
    }
    #[test]
    fn different_chain_history_is_ignored() {
        assert!(validate(&cache(), &binding(), 1_200, Some(B256::repeat_byte(8)), 900).unwrap_err().contains("different hash"));
        assert!(validate(&cache(), &binding(), 1_200, None, 900).unwrap_err().contains("not found"));
        assert!(validate(&cache(), &binding(), 999, H, 900).unwrap_err().contains("ahead of the chain"));
    }
    #[test]
    fn older_than_a_day_is_ignored() {
        assert!(validate(&cache(), &binding(), 5_000, H, 1_002).unwrap_err().contains("older than 24 h"));
    }
    #[test]
    fn save_then_parse_round_trips_and_damage_is_detected() {
        let dir = std::env::temp_dir().join(format!("gorget-cache-test-{}", std::process::id()));
        let file = path(dir.to_str().unwrap(), "ledger");
        save(&file, &cache()).unwrap();
        let back: Cache<u32> = serde_json::from_str(&std::fs::read_to_string(&file).unwrap()).unwrap();
        assert_eq!(back.entries, vec![1, 2]);
        assert_eq!(validate(&back, &binding(), 1_200, H, 900), Ok(()));
        assert!(!Path::new(&format!("{file}.tmp")).exists(), "temp file renamed away");
        std::fs::write(&file, "{\"binding\":").unwrap();
        assert!(serde_json::from_str::<Cache<u32>>(&std::fs::read_to_string(&file).unwrap()).is_err());
        std::fs::remove_dir_all(dir).ok();
    }
}
