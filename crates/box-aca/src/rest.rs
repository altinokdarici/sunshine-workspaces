//! The sandbox-group data-plane REST API, mirroring `@azure/containerapps-sandbox`.

use std::sync::Arc;
use std::time::Duration;

use async_trait::async_trait;
use reqwest::Method;
use serde_json::{Map, Value};

use crate::{
    AcaBoxSettings, AcaClient, AcaDiskImage, AcaError, AcaResult, AcaSandbox, AcaSnapshot,
    TokenCredential,
};

pub const DATA_PLANE_SCOPE: &str = "https://dynamicsessions.io/.default";
pub const API_VERSION: &str = "2026-02-01-preview";

pub fn endpoint_for_region(region: &str) -> String {
    format!("https://management.{region}.azuredevcompute.io")
}

pub struct RestClient {
    http: reqwest::Client,
    base: String,
    credential: Arc<dyn TokenCredential>,
    poll_interval: Duration,
}

fn labels(v: &Value) -> Map<String, Value> {
    v.get("labels")
        .and_then(Value::as_object)
        .cloned()
        .unwrap_or_default()
}

fn id(v: &Value) -> String {
    v.get("id")
        .and_then(Value::as_str)
        .unwrap_or_default()
        .to_string()
}

fn sandbox(v: &Value) -> AcaSandbox {
    AcaSandbox {
        id: id(v),
        labels: labels(v),
    }
}

fn snapshot(v: &Value) -> AcaSnapshot {
    AcaSnapshot {
        id: id(v),
        labels: labels(v),
    }
}

enum Body {
    None,
    Json(Value),
    Bytes(Vec<u8>),
}

impl RestClient {
    pub fn new(
        settings: &AcaBoxSettings,
        credential: Arc<dyn TokenCredential>,
        poll_interval: Duration,
    ) -> Self {
        RestClient {
            http: reqwest::Client::new(),
            base: format!(
                "{}/subscriptions/{}/resourceGroups/{}/sandboxGroups/{}",
                endpoint_for_region(&settings.region),
                settings.subscription,
                settings.resource_group,
                settings.sandbox_group
            ),
            credential,
            poll_interval,
        }
    }

    async fn send(
        &self,
        method: Method,
        url: &str,
        query: &[(&str, String)],
        body: Body,
        ok: &[u16],
    ) -> AcaResult<Value> {
        let token = self
            .credential
            .token(&[DATA_PLANE_SCOPE])
            .await
            .map_err(AcaError::msg)?;
        let mut req = self
            .http
            .request(method.clone(), url)
            .bearer_auth(token)
            .header("accept", "application/json");
        if !url.contains("api-version=") {
            req = req.query(&[("api-version", API_VERSION)]);
        }
        req = req.query(query);
        req = match body {
            Body::None => req,
            Body::Json(v) => req.json(&v),
            Body::Bytes(b) => req
                .header("content-type", "application/octet-stream")
                .body(b),
        };
        let res = req.send().await.map_err(|e| AcaError::msg(e.to_string()))?;
        let status = res.status().as_u16();
        let text = res.text().await.unwrap_or_default();
        if !ok.contains(&status) {
            let detail = serde_json::from_str::<Value>(&text)
                .ok()
                .and_then(|v| {
                    v.pointer("/error/message")
                        .and_then(Value::as_str)
                        .map(str::to_string)
                })
                .unwrap_or(text);
            return Err(AcaError {
                status: Some(status),
                message: format!("{method} {url}: {status} {detail}"),
            });
        }
        Ok(serde_json::from_str(&text).unwrap_or(Value::Null))
    }

    fn url(&self, path: &str) -> String {
        format!("{}{path}", self.base)
    }

    async fn get(&self, path: &str) -> AcaResult<Value> {
        self.send(Method::GET, &self.url(path), &[], Body::None, &[200])
            .await
    }

    /// Follows `nextLink`s and collects every `value` item.
    async fn list(&self, path: &str, query: &[(&str, String)]) -> AcaResult<Vec<Value>> {
        let mut out = Vec::new();
        let mut page = self
            .send(Method::GET, &self.url(path), query, Body::None, &[200])
            .await?;
        loop {
            let items = match &page {
                Value::Array(a) => a.clone(),
                v => v
                    .get("value")
                    .and_then(Value::as_array)
                    .cloned()
                    .unwrap_or_default(),
            };
            out.extend(items);
            match page.get("nextLink").and_then(Value::as_str) {
                Some(next) if !next.is_empty() => {
                    page = self
                        .send(Method::GET, next, &[], Body::None, &[200])
                        .await?;
                }
                _ => return Ok(out),
            }
        }
    }

    /// Polls `get` until `done` says so; 404s mean "not visible yet".
    async fn poll<T>(
        &self,
        path: &str,
        done: impl Fn(&Value) -> AcaResult<Option<T>>,
    ) -> AcaResult<T> {
        loop {
            match self.get(path).await {
                Ok(v) => {
                    if let Some(t) = done(&v)? {
                        return Ok(t);
                    }
                }
                Err(e) if e.status == Some(404) => {}
                Err(e) => return Err(e),
            }
            tokio::time::sleep(self.poll_interval).await;
        }
    }

    async fn delete_and_wait(&self, path: &str) -> AcaResult<()> {
        self.send(
            Method::DELETE,
            &self.url(path),
            &[],
            Body::None,
            &[200, 202, 204],
        )
        .await?;
        loop {
            match self.get(path).await {
                Err(e) if e.status == Some(404) => return Ok(()),
                Err(e) => return Err(e),
                Ok(_) => tokio::time::sleep(self.poll_interval).await,
            }
        }
    }
}

fn state_check(v: &Value, what: &str) -> AcaResult<Option<AcaSandbox>> {
    let st = v
        .get("state")
        .and_then(Value::as_str)
        .unwrap_or_default()
        .to_lowercase();
    match st.as_str() {
        "running" => Ok(Some(sandbox(v))),
        "failed" | "deleting" => Err(AcaError::msg(format!(
            "{what} entered terminal state '{st}'"
        ))),
        _ => Ok(None),
    }
}

#[async_trait]
impl AcaClient for RestClient {
    async fn create_sandbox(&self, body: Value) -> AcaResult<AcaSandbox> {
        let initial = self
            .send(
                Method::PUT,
                &self.url("/sandboxes"),
                &[],
                Body::Json(body),
                &[200, 201],
            )
            .await?;
        if let Some(s) = state_check(&initial, "Sandbox")? {
            return Ok(s);
        }
        let path = format!("/sandboxes/{}", id(&initial));
        self.poll(&path, |v| state_check(v, "Sandbox")).await
    }

    async fn delete_sandbox(&self, id: &str) -> AcaResult<()> {
        self.delete_and_wait(&format!("/sandboxes/{id}")).await
    }

    async fn list_sandboxes(&self, by: &[(&str, &str)]) -> AcaResult<Vec<AcaSandbox>> {
        let mut q = Vec::new();
        if !by.is_empty() {
            q.push((
                "labels",
                by.iter()
                    .map(|(k, v)| format!("{k}={v}"))
                    .collect::<Vec<_>>()
                    .join(","),
            ));
        }
        Ok(self
            .list("/sandboxes", &q)
            .await?
            .iter()
            .map(sandbox)
            .collect())
    }

    async fn create_snapshot(&self, sandbox_id: &str, name: &str) -> AcaResult<AcaSnapshot> {
        let body = serde_json::json!({"labels": {"name": name}});
        let initial = self
            .send(
                Method::POST,
                &self.url(&format!("/sandboxes/{sandbox_id}/snapshot")),
                &[],
                Body::Json(body),
                &[200, 201],
            )
            .await?;
        let path = format!("/snapshots/{}", id(&initial));
        self.poll(&path, |v| Ok(Some(snapshot(v)))).await
    }

    async fn get_snapshot(&self, id: &str) -> AcaResult<AcaSnapshot> {
        Ok(snapshot(&self.get(&format!("/snapshots/{id}")).await?))
    }

    async fn list_snapshots(&self) -> AcaResult<Vec<AcaSnapshot>> {
        Ok(self
            .list("/snapshots", &[])
            .await?
            .iter()
            .map(snapshot)
            .collect())
    }

    async fn delete_snapshot(&self, id: &str) -> AcaResult<()> {
        self.delete_and_wait(&format!("/snapshots/{id}")).await
    }

    async fn list_disk_images(&self) -> AcaResult<Vec<AcaDiskImage>> {
        Ok(self
            .list("/diskimages", &[])
            .await?
            .iter()
            .map(|v| AcaDiskImage {
                id: id(v),
                base: v
                    .pointer("/image/base")
                    .and_then(Value::as_str)
                    .map(str::to_string),
                state: v
                    .pointer("/status/state")
                    .and_then(Value::as_str)
                    .map(str::to_string),
            })
            .collect())
    }

    async fn write_file(
        &self,
        id: &str,
        path: &str,
        content: &str,
        mode: Option<&str>,
        create_dirs: bool,
    ) -> AcaResult<()> {
        let mut q = vec![
            ("path", path.to_string()),
            ("createDirs", create_dirs.to_string()),
        ];
        if let Some(m) = mode {
            q.push(("mode", m.to_string()));
        }
        self.send(
            Method::PUT,
            &self.url(&format!("/sandboxes/{id}/files")),
            &q,
            Body::Bytes(content.as_bytes().to_vec()),
            &[200, 201, 204],
        )
        .await?;
        Ok(())
    }
}
