//! Model calls, tool calls and sub-agents of one message, as spans.

use indexmap::IndexMap;
use serde_json::{json, Map, Value};

use crate::jsutil::{num, obj, str};
use crate::usage::{event_at, event_data, event_type, tool_failed, SessionEvent};

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum SpanKind {
    Chat,
    Tool,
    Subagent,
}

/// A finished operation reconstructed from session events, timed by event timestamps.
#[derive(Debug, Clone, PartialEq)]
pub struct EventSpan {
    /// `toolCallId` for tools and sub-agents, `chat-N` for model calls.
    pub id: String,
    /// The sub-agent's `toolCallId` when the operation ran inside one.
    pub parent_id: Option<String>,
    pub kind: SpanKind,
    pub name: String,
    pub start_ms: f64,
    pub end_ms: f64,
    pub ok: bool,
    /// Values are strings, numbers or booleans.
    pub attributes: IndexMap<String, Value>,
}

fn parent_of(event: &SessionEvent, data: &Map<String, Value>) -> Option<String> {
    str(data.get("parentToolCallId"))
        .or_else(|| str(event.get("agentId")))
        .map(String::from)
}

/// A model call ends at its `session.usage_record` and starts `duration`
/// earlier; tools and sub-agents pair start and complete events by
/// `toolCallId`. Unpaired starts end at the last event, marked not ok.
pub fn build_spans(events: &[SessionEvent]) -> Vec<EventSpan> {
    let mut spans = vec![];
    let mut open: IndexMap<String, EventSpan> = IndexMap::new();
    let mut last = f64::NAN;
    let mut chats = 0;

    for event in events {
        let at = event_at(event);
        if !at.is_finite() {
            continue;
        }
        last = if last.is_finite() { last.max(at) } else { at };
        let data = event_data(event);
        let parent_id = parent_of(event, &data);
        let ty = event_type(event);
        match ty {
            "session.usage_record" => {
                let empty = Map::new();
                let u = obj(data.get("usage")).unwrap_or(&empty);
                let model = str(u.get("model")).unwrap_or("unknown").to_string();
                let ms = num(u.get("duration")).unwrap_or(0.0);
                let n = |k: &str| json!(num(u.get(k)).unwrap_or(0.0));
                let mut attributes = IndexMap::new();
                attributes.insert("gen_ai.operation.name".into(), json!("chat"));
                attributes.insert("gen_ai.request.model".into(), json!(model));
                attributes.insert("gen_ai.usage.input_tokens".into(), n("inputTokens"));
                attributes.insert("gen_ai.usage.output_tokens".into(), n("outputTokens"));
                attributes.insert(
                    "gen_ai.usage.cache_read_tokens".into(),
                    n("cacheReadTokens"),
                );
                if let Some(i) = str(u.get("initiator")) {
                    attributes.insert("copilot.initiator".into(), json!(i));
                }
                if let Some(t) = num(u.get("timeToFirstTokenMs")) {
                    attributes.insert("gen_ai.server.time_to_first_token_ms".into(), json!(t));
                }
                spans.push(EventSpan {
                    id: format!("chat-{chats}"),
                    parent_id,
                    kind: SpanKind::Chat,
                    name: format!("chat {model}"),
                    start_ms: at - ms,
                    end_ms: at,
                    ok: true,
                    attributes,
                });
                chats += 1;
            }
            "tool.execution_start" | "subagent.started" => {
                let Some(id) = str(data.get("toolCallId")) else {
                    continue;
                };
                let tool = ty == "tool.execution_start";
                let name = if tool {
                    str(data.get("toolName"))
                } else {
                    str(data.get("agentName"))
                }
                .unwrap_or("unknown");
                let mut attributes = IndexMap::new();
                if tool {
                    attributes.insert("gen_ai.tool.name".into(), json!(name));
                    attributes.insert("gen_ai.tool.call.id".into(), json!(id));
                } else {
                    attributes.insert("gen_ai.agent.name".into(), json!(name));
                }
                open.insert(
                    format!("{ty}:{id}"),
                    EventSpan {
                        id: id.into(),
                        parent_id,
                        kind: if tool {
                            SpanKind::Tool
                        } else {
                            SpanKind::Subagent
                        },
                        name: if tool {
                            format!("execute_tool {name}")
                        } else {
                            format!("invoke_agent {name}")
                        },
                        start_ms: at,
                        end_ms: at,
                        ok: false,
                        attributes,
                    },
                );
            }
            "tool.execution_complete" | "subagent.completed" | "subagent.failed" => {
                let Some(id) = str(data.get("toolCallId")) else {
                    continue;
                };
                let start_type = if ty == "tool.execution_complete" {
                    "tool.execution_start"
                } else {
                    "subagent.started"
                };
                let Some(mut span) = open.shift_remove(&format!("{start_type}:{id}")) else {
                    continue;
                };
                span.end_ms = at;
                span.ok = if ty == "tool.execution_complete" {
                    !tool_failed(&data)
                } else {
                    ty == "subagent.completed"
                };
                if let Some(code) =
                    num(obj(data.get("shellExecution")).and_then(|s| s.get("exitCode")))
                {
                    span.attributes
                        .insert("process.exit.code".into(), json!(code));
                }
                spans.push(span);
            }
            _ => {}
        }
    }
    for (_, mut span) in open {
        span.end_ms = span.start_ms.max(last);
        spans.push(span);
    }
    spans.sort_by(|a, b| {
        a.start_ms
            .partial_cmp(&b.start_ms)
            .unwrap_or(std::cmp::Ordering::Equal)
    });
    spans
}
