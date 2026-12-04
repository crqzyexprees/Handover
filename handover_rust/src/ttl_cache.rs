//! A short-lived cache of per-Instance measurements: resource stats and
//! which AI Tool is running.
//!
//! Several windows, a hidden terminal and the Resources dialog can all ask
//! for the same Instance within a second. Measuring is not free (a
//! process-tree scan, or a Docker call that samples for about a second),
//! so a result is reused for [`DEFAULT_TTL`] after it arrives, and requests
//! that arrive while one is being measured wait for that one instead of
//! starting their own.
//!
//! Nothing measures in the background: the backend outlives the app, so a
//! poller would keep sampling with no window open.

use std::collections::HashMap;
use std::future::Future;
use std::sync::Arc;
use std::time::{Duration, Instant};

use tokio::sync::{Mutex, OnceCell};

/// How long a measurement is reused.
pub const DEFAULT_TTL: Duration = Duration::from_secs(2);

/// One measurement: empty while in flight, then the value and when it
/// arrived.
type Slot<T> = Arc<OnceCell<(Instant, T)>>;

pub struct TtlCache<T> {
    ttl: Duration,
    slots: Mutex<HashMap<String, Slot<T>>>,
}

impl<T: Clone> Default for TtlCache<T> {
    fn default() -> Self {
        Self::new(DEFAULT_TTL)
    }
}

impl<T: Clone> TtlCache<T> {
    pub fn new(ttl: Duration) -> Self {
        Self {
            ttl,
            slots: Mutex::new(HashMap::new()),
        }
    }

    /// The value for `key` (an Instance id): a fresh cached copy, the
    /// measurement already in flight, or a new one from `measure`.
    ///
    /// If the caller running the measurement goes away, the next waiter
    /// measures instead, so a dropped request can't leave others hanging.
    pub async fn get<F, Fut>(&self, key: &str, measure: F) -> T
    where
        F: FnOnce() -> Fut,
        Fut: Future<Output = T>,
    {
        let slot = {
            let mut slots = self.slots.lock().await;
            let ttl = self.ttl;
            // Forget finished measurements that have gone stale, including
            // those of Instances that have since closed.
            slots.retain(|_, slot| slot.get().is_none_or(|(at, _)| at.elapsed() < ttl));
            slots
                .entry(key.to_string())
                .or_insert_with(|| Arc::new(OnceCell::new()))
                .clone()
        };
        slot.get_or_init(|| async { (Instant::now(), measure().await) })
            .await
            .1
            .clone()
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::model::ResourceStats;
    use std::sync::atomic::{AtomicUsize, Ordering};

    fn stats(cpu: f64) -> ResourceStats {
        ResourceStats {
            cpu_percent: cpu,
            ..Default::default()
        }
    }

    #[tokio::test]
    async fn reuses_a_fresh_result() {
        let cache = TtlCache::new(Duration::from_secs(60));
        let calls = AtomicUsize::new(0);
        for _ in 0..3 {
            let got = cache
                .get("a", || async {
                    calls.fetch_add(1, Ordering::SeqCst);
                    stats(5.0)
                })
                .await;
            assert_eq!(got.cpu_percent, 5.0);
        }
        assert_eq!(calls.load(Ordering::SeqCst), 1);
    }

    #[tokio::test]
    async fn measures_again_once_stale() {
        let cache = TtlCache::new(Duration::from_millis(20));
        let calls = AtomicUsize::new(0);
        let measure = || async {
            let n = calls.fetch_add(1, Ordering::SeqCst);
            stats(n as f64)
        };
        assert_eq!(cache.get("a", measure).await.cpu_percent, 0.0);
        tokio::time::sleep(Duration::from_millis(40)).await;
        assert_eq!(cache.get("a", measure).await.cpu_percent, 1.0);
    }

    #[tokio::test]
    async fn concurrent_requests_share_one_measurement() {
        let cache = TtlCache::new(Duration::from_secs(60));
        let calls = AtomicUsize::new(0);
        let measure = || async {
            calls.fetch_add(1, Ordering::SeqCst);
            tokio::time::sleep(Duration::from_millis(50)).await;
            stats(7.0)
        };
        let results = futures::future::join_all((0..5).map(|_| cache.get("a", measure))).await;
        assert!(results.iter().all(|s| s.cpu_percent == 7.0));
        assert_eq!(calls.load(Ordering::SeqCst), 1);
    }

    #[tokio::test]
    async fn instances_are_measured_separately() {
        let cache = TtlCache::new(Duration::from_secs(60));
        assert_eq!(
            cache.get("a", || async { stats(1.0) }).await.cpu_percent,
            1.0
        );
        assert_eq!(
            cache.get("b", || async { stats(2.0) }).await.cpu_percent,
            2.0
        );
    }

    #[tokio::test]
    async fn a_dropped_measurement_is_taken_over() {
        let cache = Arc::new(TtlCache::new(Duration::from_secs(60)));
        // Starts measuring, then is cancelled before it finishes.
        let first = {
            let cache = cache.clone();
            tokio::spawn(async move {
                cache
                    .get("a", || async {
                        tokio::time::sleep(Duration::from_secs(60)).await;
                        stats(1.0)
                    })
                    .await
            })
        };
        tokio::time::sleep(Duration::from_millis(20)).await;
        first.abort();
        let got = tokio::time::timeout(
            Duration::from_secs(1),
            cache.get("a", || async { stats(2.0) }),
        )
        .await
        .expect("the second request must not wait for the dropped one");
        assert_eq!(got.cpu_percent, 2.0);
    }
}
