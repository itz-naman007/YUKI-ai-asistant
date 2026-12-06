//! Provider-agnostic LLM streaming. Providers: Ollama, any OpenAI-compatible server, Anthropic.
pub mod context;

use anyhow::{anyhow, Result};
use futures_util::StreamExt;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct ChatMsg {
    pub role: String,
    pub content: String,
}

pub struct LlmRequest {
    pub provider: String,
    pub base_url: String,
    pub api_key: Option<String>,
    pub model: String,
    pub system: String,
    pub messages: Vec<ChatMsg>,
    pub temperature: f32,
    pub max_tokens: u32,
    pub image_jpeg_b64: Option<String>,
    /// Ollama context window; derived from the prompt budget + answer length.
    pub num_ctx: u32,
}

#[derive(Default, Debug, Clone, Copy)]
pub struct Usage {
    pub prompt: i64,
    pub completion: i64,
}

/// Splits a byte stream into text lines.
struct LineBuf {
    buf: Vec<u8>,
}
impl LineBuf {
    fn push(&mut self, chunk: &[u8]) -> Vec<String> {
        self.buf.extend_from_slice(chunk);
        let mut out = Vec::new();
        while let Some(pos) = self.buf.iter().position(|&b| b == b'\n') {
            let line: Vec<u8> = self.buf.drain(..=pos).collect();
            let s = String::from_utf8_lossy(&line).trim_end_matches(['\r', '\n']).to_string();
            if !s.is_empty() {
                out.push(s);
            }
        }
        out
    }
}

async fn until(cancelled: &impl Fn() -> bool) {
    while !cancelled() {
        tokio::time::sleep(std::time::Duration::from_millis(80)).await;
    }
}

pub async fn stream(
    http: &reqwest::Client,
    req: LlmRequest,
    mut on_token: impl FnMut(&str),
    cancelled: impl Fn() -> bool,
) -> Result<Usage> {
    let (url, body, headers): (String, Value, Vec<(&str, String)>) = match req.provider.as_str() {
        "ollama" => {
            let mut msgs = vec![json!({"role":"system","content":req.system})];
            let n = req.messages.len();
            for (i, m) in req.messages.iter().enumerate() {
                let mut v = json!({"role": m.role, "content": m.content});
                if i + 1 == n {
                    if let Some(img) = &req.image_jpeg_b64 {
                        v["images"] = json!([img]);
                    }
                }
                msgs.push(v);
            }
            (
                format!("{}/api/chat", req.base_url.trim_end_matches('/')),
                json!({
                    "model": req.model, "messages": msgs, "stream": true, "keep_alive": "5m",
                    "options": {"temperature": req.temperature, "num_predict": req.max_tokens, "num_ctx": req.num_ctx}
                }),
                vec![],
            )
        }
        "openai" => {
            let mut msgs = vec![json!({"role":"system","content":req.system})];
            let n = req.messages.len();
            for (i, m) in req.messages.iter().enumerate() {
                if i + 1 == n {
                    if let Some(img) = &req.image_jpeg_b64 {
                        msgs.push(json!({"role": m.role, "content": [
                            {"type":"text","text": m.content},
                            {"type":"image_url","image_url":{"url": format!("data:image/jpeg;base64,{img}")}}
                        ]}));
                        continue;
                    }
                }
                msgs.push(json!({"role": m.role, "content": m.content}));
            }
            let mut h = vec![];
            if let Some(k) = &req.api_key {
                h.push(("Authorization", format!("Bearer {k}")));
            }
            (
                format!("{}/chat/completions", req.base_url.trim_end_matches('/')),
                json!({
                    "model": req.model, "messages": msgs, "stream": true,
                    "temperature": req.temperature, "max_tokens": req.max_tokens,
                    "stream_options": {"include_usage": true}
                }),
                h,
            )
        }
        "anthropic" => {
            let key = req.api_key.clone().ok_or_else(|| anyhow!("Anthropic API key not set (Settings → AI)"))?;
            let n = req.messages.len();
            let msgs: Vec<Value> = req
                .messages
                .iter()
                .enumerate()
                .map(|(i, m)| {
                    if i + 1 == n {
                        if let Some(img) = &req.image_jpeg_b64 {
                            return json!({"role": m.role, "content": [
                                {"type":"image","source":{"type":"base64","media_type":"image/jpeg","data": img}},
                                {"type":"text","text": m.content}
                            ]});
                        }
                    }
                    json!({"role": m.role, "content": m.content})
                })
                .collect();
            (
                "https://api.anthropic.com/v1/messages".to_string(),
                json!({
                    "model": req.model, "system": req.system, "messages": msgs, "stream": true,
                    // no temperature: current Claude models reject sampling parameters
                    "max_tokens": req.max_tokens
                }),
                vec![("x-api-key", key), ("anthropic-version", "2023-06-01".to_string())],
            )
        }
        p => return Err(anyhow!("LLM provider '{p}' is not available")),
    };

    let mut rb = http.post(&url).json(&body).timeout(std::time::Duration::from_secs(180));
    for (k, v) in headers {
        rb = rb.header(k, v);
    }
    // "Stop" must work at any moment, including while the model is still loading (no bytes yet).
    let sent = tokio::select! {
        r = rb.send() => r,
        _ = until(&cancelled) => return Ok(Usage::default()),
    };
    let resp = sent.map_err(|e| {
        if e.is_connect() && req.provider == "ollama" {
            anyhow!("Cannot reach Ollama at {}. Is it running?", req.base_url)
        } else {
            anyhow!("LLM request failed: {e}")
        }
    })?;
    if !resp.status().is_success() {
        let status = resp.status();
        let text = resp.text().await.unwrap_or_default();
        let msg = serde_json::from_str::<Value>(&text)
            .ok()
            .and_then(|v| {
                v.pointer("/error/message")
                    .or_else(|| v.get("error"))
                    .and_then(|e| e.as_str().map(String::from))
            })
            .unwrap_or_else(|| text.chars().take(200).collect());
        return Err(anyhow!("{} error {status}: {msg}", req.provider));
    }

    let mut usage = Usage::default();
    let mut lb = LineBuf { buf: Vec::new() };
    let mut body = resp.bytes_stream();
    let mut ended = false;
    while !ended {
        let chunk = tokio::select! {
            c = body.next() => c,
            _ = until(&cancelled) => break, // dropping the stream closes the connection; Ollama stops generating
        };
        // a final line without a newline still counts
        let chunk = chunk.unwrap_or_else(|| {
            ended = true;
            Ok(b"\n".to_vec().into())
        });
        if cancelled() {
            break;
        }
        for line in lb.push(&chunk?) {
            match req.provider.as_str() {
                "ollama" => {
                    let Ok(v) = serde_json::from_str::<Value>(&line) else { continue };
                    if let Some(e) = v.get("error").and_then(|e| e.as_str()) {
                        return Err(anyhow!("ollama: {e}"));
                    }
                    if let Some(t) = v.pointer("/message/content").and_then(|t| t.as_str()) {
                        if !t.is_empty() {
                            on_token(t);
                        }
                    }
                    if v.get("done").and_then(|d| d.as_bool()) == Some(true) {
                        usage.prompt = v.get("prompt_eval_count").and_then(|x| x.as_i64()).unwrap_or(0);
                        usage.completion = v.get("eval_count").and_then(|x| x.as_i64()).unwrap_or(0);
                    }
                }
                "openai" => {
                    let Some(data) = line.strip_prefix("data:").map(str::trim) else { continue };
                    if data == "[DONE]" {
                        continue;
                    }
                    let Ok(v) = serde_json::from_str::<Value>(data) else { continue };
                    if let Some(t) = v.pointer("/choices/0/delta/content").and_then(|t| t.as_str()) {
                        on_token(t);
                    }
                    if let Some(u) = v.get("usage").filter(|u| !u.is_null()) {
                        usage.prompt = u.get("prompt_tokens").and_then(|x| x.as_i64()).unwrap_or(0);
                        usage.completion = u.get("completion_tokens").and_then(|x| x.as_i64()).unwrap_or(0);
                    }
                }
                _ => {
                    let Some(data) = line.strip_prefix("data:").map(str::trim) else { continue };
                    let Ok(v) = serde_json::from_str::<Value>(data) else { continue };
                    match v.get("type").and_then(|t| t.as_str()) {
                        Some("content_block_delta") => {
                            if let Some(t) = v.pointer("/delta/text").and_then(|t| t.as_str()) {
                                on_token(t);
                            }
                        }
                        Some("message_start") => {
                            usage.prompt = v.pointer("/message/usage/input_tokens").and_then(|x| x.as_i64()).unwrap_or(0);
                        }
                        Some("message_delta") => {
                            usage.completion = v.pointer("/usage/output_tokens").and_then(|x| x.as_i64()).unwrap_or(0);
                        }
                        Some("error") => {
                            return Err(anyhow!(
                                "anthropic: {}",
                                v.pointer("/error/message").and_then(|m| m.as_str()).unwrap_or("error")
                            ))
                        }
                        _ => {}
                    }
                }
            }
        }
    }
    Ok(usage)
}

/// Lists models available from the configured provider (Ollama / OpenAI-compatible).
pub async fn list_models(http: &reqwest::Client, provider: &str, base_url: &str, api_key: Option<String>) -> Result<Vec<String>> {
    let base = base_url.trim_end_matches('/');
    match provider {
        "ollama" => {
            let v: Value = http
                .get(format!("{base}/api/tags"))
                .timeout(std::time::Duration::from_secs(4))
                .send()
                .await?
                .json()
                .await?;
            Ok(v["models"].as_array().into_iter().flatten().filter_map(|m| m["name"].as_str().map(String::from)).collect())
        }
        "openai" => {
            let mut rb = http.get(format!("{base}/models")).timeout(std::time::Duration::from_secs(6));
            if let Some(k) = api_key {
                rb = rb.bearer_auth(k);
            }
            let v: Value = rb.send().await?.error_for_status()?.json().await?;
            Ok(v["data"].as_array().into_iter().flatten().filter_map(|m| m["id"].as_str().map(String::from)).collect())
        }
        "anthropic" => Ok(vec!["claude-haiku-5-5".into(), "claude-sonnet-5-5".into(), "claude-opus-5-5".into()]),
        _ => Ok(vec![]),
    }
}

#[cfg(test)]
mod tests {
    #[test]
    fn line_buffer_splits_across_chunks() {
        let mut lb = super::LineBuf { buf: vec![] };
        assert!(lb.push(b"data: {\"a\"").is_empty());
        let l = lb.push(b":1}\r\ndata: x\n\n");
        assert_eq!(l, vec!["data: {\"a\":1}".to_string(), "data: x".to_string()]);
    }
}
