//! How many requests per minute get through, counted in memory only.
//!
//! Without this a broken page could keep the booking and the model busy. Names are account ids,
//! forgotten every minute.

use std::{
    collections::HashMap,
    sync::Mutex,
    time::{Duration, Instant},
};

const WINDOW: Duration = Duration::from_secs(60);

/// A limit per name and one for all names together.
pub struct Pace {
    each: u32,
    together: u32,
    counts: Mutex<Counts>,
}

struct Counts {
    since: Instant,
    together: u32,
    each: HashMap<String, u32>,
}

impl Pace {
    #[must_use]
    pub fn new(each: u32, together: u32) -> Self {
        Self {
            each,
            together,
            counts: Mutex::new(Counts {
                since: Instant::now(),
                together: 0,
                each: HashMap::new(),
            }),
        }
    }

    /// Count one request of `name`. A refused one does not use up the places of others.
    pub fn admits(&self, name: &str) -> bool {
        self.admits_at(name, Instant::now())
    }

    fn admits_at(&self, name: &str, now: Instant) -> bool {
        let Ok(mut counts) = self.counts.lock() else {
            return false;
        };
        if now.duration_since(counts.since) >= WINDOW {
            *counts = Counts {
                since: now,
                together: 0,
                each: HashMap::new(),
            };
        }
        // The map never holds more names than `together`.
        if counts.together >= self.together
            || counts
                .each
                .get(name)
                .is_some_and(|count| *count >= self.each)
        {
            return false;
        }
        counts.together += 1;
        *counts.each.entry(name.to_owned()).or_default() += 1;
        true
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn each_name_and_all_together_have_a_limit_that_ends_after_a_minute() {
        let pace = Pace::new(2, 3);
        let start = Instant::now();
        let at = |name: &str, seconds| pace.admits_at(name, start + Duration::from_secs(seconds));
        assert!(at("a", 0) && at("a", 1) && !at("a", 2));
        assert!(at("b", 3) && !at("c", 4));
        assert!(at("a", 61) && at("c", 61));
    }
}
