/// The shared behavior every `Backend` must satisfy. Expands to `#[tokio::test]`s
/// that build a fresh backend with `$factory` each.
#[macro_export]
macro_rules! store_contract_tests {
    ($factory:expr) => {
        use $crate::{Backend as _, Op};
        use $crate::serde_json::json;

        fn put(key: &str, value: $crate::Json, etag: Option<String>) -> Op {
            Op::put("p", key, value, etag)
        }

        #[tokio::test]
        async fn returns_none_for_a_missing_key() {
            let store = $factory;
            assert!(store.get("p", "k").await.unwrap().is_none());
        }

        #[tokio::test]
        async fn creates_only_if_absent() {
            let store = $factory;
            store.batch(vec![put("k", json!({"a": 1}), None)]).await.unwrap();
            assert_eq!(store.get("p", "k").await.unwrap().unwrap().value, json!({"a": 1}));
            let e = store.batch(vec![put("k", json!(2), None)]).await.unwrap_err();
            assert!(e.is_conflict());
            assert_eq!(store.get("p", "k").await.unwrap().unwrap().value, json!({"a": 1}));
        }

        #[tokio::test]
        async fn replaces_with_a_matching_etag_and_changes_the_etag() {
            let store = $factory;
            store.batch(vec![put("k", json!(1), None)]).await.unwrap();
            let first = store.get("p", "k").await.unwrap().unwrap();
            store
                .batch(vec![put("k", json!(2), Some(first.etag.clone()))])
                .await
                .unwrap();
            let second = store.get("p", "k").await.unwrap().unwrap();
            assert_eq!(second.value, json!(2));
            assert_ne!(second.etag, first.etag);
            assert!(store
                .batch(vec![put("k", json!(3), Some(first.etag.clone()))])
                .await
                .unwrap_err()
                .is_conflict());
            assert!(store
                .batch(vec![put("missing", json!(3), Some("1".into()))])
                .await
                .unwrap_err()
                .is_conflict());
            assert_eq!(store.get("p", "k").await.unwrap().unwrap().value, json!(2));
        }

        #[tokio::test]
        async fn deletes_unconditionally_and_conditionally() {
            let store = $factory;
            store
                .batch(vec![put("a", json!(1), None), put("b", json!(2), None)])
                .await
                .unwrap();
            store.batch(vec![Op::delete("p", "a", None)]).await.unwrap();
            store.batch(vec![Op::delete("p", "never", None)]).await.unwrap();
            assert!(store.get("p", "a").await.unwrap().is_none());
            assert!(store
                .batch(vec![Op::delete("p", "b", Some("stale".into()))])
                .await
                .unwrap_err()
                .is_conflict());
            let b = store.get("p", "b").await.unwrap().unwrap();
            store.batch(vec![Op::delete("p", "b", Some(b.etag))]).await.unwrap();
            assert!(store.get("p", "b").await.unwrap().is_none());
        }

        #[tokio::test]
        async fn rolls_back_the_whole_batch_on_conflict() {
            let store = $factory;
            store.batch(vec![put("b", json!("old"), None)]).await.unwrap();
            assert!(store
                .batch(vec![
                    put("a", json!("new"), None),
                    Op::delete("p", "b", None),
                    put("b", json!("x"), Some("stale".into())),
                ])
                .await
                .unwrap_err()
                .is_conflict());
            assert!(store.get("p", "a").await.unwrap().is_none());
            assert_eq!(store.get("p", "b").await.unwrap().unwrap().value, json!("old"));
        }

        #[tokio::test]
        async fn lists_by_prefix_in_key_order_within_a_partition() {
            let store = $factory;
            store
                .batch(
                    ["w/c", "w/a", "n/x", "w/b"]
                        .iter()
                        .map(|k| put(k, json!(k), None))
                        .collect(),
                )
                .await
                .unwrap();
            store.batch(vec![Op::put("q", "w/z", json!(0), None)]).await.unwrap();
            let rows = store.list("p", "w/").await.unwrap();
            let keys: Vec<_> = rows.iter().map(|r| r.key.as_str()).collect();
            assert_eq!(keys, ["w/a", "w/b", "w/c"]);
            assert_eq!(rows[0].etag, store.get("p", "w/a").await.unwrap().unwrap().etag);
            assert_eq!(store.list("p", "").await.unwrap().len(), 4);
            assert!(store.list("empty", "").await.unwrap().is_empty());
        }

        #[tokio::test]
        async fn isolates_stored_values_from_caller_mutation() {
            let store = $factory;
            let mut value = json!({"list": [1]});
            store.batch(vec![put("k", value.clone(), None)]).await.unwrap();
            value["list"].as_array_mut().unwrap().push(json!(2));
            let mut read = store.get("p", "k").await.unwrap().unwrap();
            assert_eq!(read.value, json!({"list": [1]}));
            read.value["list"].as_array_mut().unwrap().push(json!(3));
            assert_eq!(store.get("p", "k").await.unwrap().unwrap().value, json!({"list": [1]}));
        }

        #[tokio::test]
        async fn rejects_mixed_partitions() {
            let store = $factory;
            let e = store
                .batch(vec![put("a", json!(1), None), Op::put("q", "b", json!(1), None)])
                .await
                .unwrap_err();
            assert!(!e.is_conflict());
        }
    };
}
