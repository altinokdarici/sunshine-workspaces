/// The shared behavior every `TranscriptStore` must satisfy. Expands to
/// `#[tokio::test]`s that build a fresh store with `$factory` each.
#[macro_export]
macro_rules! transcript_contract_tests {
    ($factory:expr) => {
        use $crate::TranscriptStore as _;

        fn lines(xs: &[&str]) -> Vec<String> {
            xs.iter().map(|s| s.to_string()).collect()
        }

        #[tokio::test]
        async fn a_missing_log_is_empty() {
            let store = $factory;
            assert_eq!(store.count("ns", "k").await.unwrap(), 0);
            let page = store.read("ns", "k", 0, 100).await.unwrap();
            assert!(page.lines.is_empty());
            assert_eq!(page.next_offset, 0);
            assert!(!page.more);
            store.delete("ns", "k").await.unwrap();
        }

        #[tokio::test]
        async fn appends_in_order_and_counts() {
            let store = $factory;
            assert_eq!(
                store.append("ns", "k", &lines(&["a", "b"])).await.unwrap(),
                2
            );
            assert_eq!(store.append("ns", "k", &[]).await.unwrap(), 2);
            assert_eq!(store.append("ns", "k", &lines(&["c"])).await.unwrap(), 3);
            assert_eq!(store.count("ns", "k").await.unwrap(), 3);
            let page = store.read("ns", "k", 0, 1 << 20).await.unwrap();
            assert_eq!(page.lines, lines(&["a", "b", "c"]));
            assert_eq!(page.next_offset, 3);
            assert!(!page.more);
            let rest = store.read("ns", "k", 1, 1 << 20).await.unwrap();
            assert_eq!(rest.lines, lines(&["b", "c"]));
            let past = store.read("ns", "k", 5, 1 << 20).await.unwrap();
            assert!(past.lines.is_empty());
            assert_eq!(past.next_offset, 5);
            assert!(!past.more);
        }

        #[tokio::test]
        async fn pages_by_utf16_units_with_at_least_one_line() {
            let store = $factory;
            store
                .append("ns", "k", &lines(&["aaaa", "é😀", "bbbbbbbbbb", "c"]))
                .await
                .unwrap();
            let page = store.read("ns", "k", 0, 7).await.unwrap();
            assert_eq!(page.lines, lines(&["aaaa", "é😀"]));
            assert_eq!(page.next_offset, 2);
            assert!(page.more);
            let big = store.read("ns", "k", 2, 3).await.unwrap();
            assert_eq!(big.lines, lines(&["bbbbbbbbbb"]));
            assert_eq!(big.next_offset, 3);
            assert!(big.more);
            let last = store.read("ns", "k", 3, 3).await.unwrap();
            assert_eq!(last.lines, lines(&["c"]));
            assert!(!last.more);
        }

        #[tokio::test]
        async fn isolates_logs_and_deletes_one() {
            let store = $factory;
            store.append("ns", "a", &lines(&["1"])).await.unwrap();
            store.append("ns", "..", &lines(&["2"])).await.unwrap();
            store.append("other", "a", &lines(&["3"])).await.unwrap();
            store
                .append("ns", "a.b:c-d_e", &lines(&["4"]))
                .await
                .unwrap();
            assert_eq!(
                store.read("ns", "..", 0, 99).await.unwrap().lines,
                lines(&["2"])
            );
            assert_eq!(
                store.read("other", "a", 0, 99).await.unwrap().lines,
                lines(&["3"])
            );
            store.delete("ns", "a").await.unwrap();
            assert_eq!(store.count("ns", "a").await.unwrap(), 0);
            assert_eq!(store.count("ns", "..").await.unwrap(), 1);
            assert_eq!(store.count("other", "a").await.unwrap(), 1);
            assert_eq!(store.count("ns", "a.b:c-d_e").await.unwrap(), 1);
            assert_eq!(store.append("ns", "a", &lines(&["x"])).await.unwrap(), 1);
            assert_eq!(
                store.read("ns", "a", 0, 99).await.unwrap().lines,
                lines(&["x"])
            );
        }

        #[tokio::test]
        async fn rejects_line_breaks() {
            let store = $factory;
            store.append("ns", "k", &lines(&["ok"])).await.unwrap();
            assert!(store
                .append("ns", "k", &lines(&["a", "b\nc"]))
                .await
                .is_err());
            assert!(store.append("ns", "k", &lines(&["a\r"])).await.is_err());
            assert_eq!(store.count("ns", "k").await.unwrap(), 1);
        }

        #[tokio::test]
        async fn concurrent_appends_never_interleave() {
            let store = std::sync::Arc::new($factory);
            let tasks: Vec<_> = (0..16)
                .map(|t| {
                    let store = store.clone();
                    tokio::spawn(async move {
                        let run: Vec<String> = (0..5).map(|i| format!("{t}:{i}")).collect();
                        store.append("ns", "k", &run).await.unwrap()
                    })
                })
                .collect();
            for t in tasks {
                t.await.unwrap();
            }
            let page = store.read("ns", "k", 0, 1 << 20).await.unwrap();
            assert_eq!(page.lines.len(), 80);
            assert_eq!(store.count("ns", "k").await.unwrap(), 80);
            for run in page.lines.chunks(5) {
                let t = run[0].split(':').next().unwrap();
                let want: Vec<String> = (0..5).map(|i| format!("{t}:{i}")).collect();
                assert_eq!(run, &want[..]);
            }
        }
    };
}
