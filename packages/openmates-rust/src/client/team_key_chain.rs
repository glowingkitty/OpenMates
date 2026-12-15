//! Earlier Team keys for reading Team chats older than a key rotation (shared core).
//! A rotation re-wraps Project keys but not chat keys, so a chat wrapper made at
//! epoch N stays under the epoch-N Team key; the Team row's
//! `encrypted_previous_team_keys` chain (encrypted under the current key, see
//! `previous_team_keys`) supplies it. Same rule as `work::open_team_wrapper`:
//! the chain key of the wrapper's epoch first, then the current key.
use super::*;

impl Client {
    /// Load `team`'s previous-key chain from its row, decrypted with the current
    /// Team key. Called wherever the core fetches the row and caches its key.
    ///
    /// # Errors
    /// `Crypto` when the chain does not authenticate under `current`.
    pub(super) fn remember_team_chain(
        &mut self,
        team: &str,
        row: &Value,
        current: &[u8; 32],
    ) -> Result<()> {
        let chain = match row["encrypted_previous_team_keys"]
            .as_str()
            .filter(|chain| !chain.is_empty())
        {
            Some(chain) => previous_team_keys(chain, current)?,
            None => Vec::new(),
        };
        self.team_previous_keys = Some((team.to_owned(), chain));
        Ok(())
    }

    /// Whether the chain of `team` was loaded in this process, so a cached
    /// Team key can be reused without fetching the row again.
    pub(super) fn team_chain_loaded(&self, team: &str) -> bool {
        self.team_previous_keys
            .as_ref()
            .is_some_and(|(id, _)| id == team)
    }

    /// The earlier Team key of a wrapper's `team_key_epoch`, for the active Team.
    /// `None` before any rotation or when the chain has no such epoch.
    pub(super) fn team_chain_key(&self, epoch: Option<u64>) -> Option<Key> {
        let epoch = epoch?;
        let team = self.team().ok().flatten()?;
        let (id, chain) = self.team_previous_keys.as_ref()?;
        if id != team {
            return None;
        }
        chain
            .iter()
            .find(|(older, _)| *older == epoch)
            .map(|(_, key)| key.clone())
    }

    /// Open a Team chat-key wrapper: the chain key of its epoch first, then
    /// `current`. Authenticated encryption makes a wrong key fail, so the
    /// order never yields a wrong chat key.
    pub(super) fn open_team_chat_key(
        &self,
        cipher: &str,
        epoch: Option<u64>,
        current: &[u8; 32],
    ) -> Result<Key> {
        if let Some(older) = self.team_chain_key(epoch)
            && let Ok(plain) = crypto::decrypt_bytes(cipher, &older)
        {
            return key_from_bytes(&plain);
        }
        key_from_bytes(&crypto::decrypt_bytes(cipher, current)?)
    }
}

#[cfg(test)]
#[path = "team_key_chain_tests.rs"]
mod team_key_chain_tests;
