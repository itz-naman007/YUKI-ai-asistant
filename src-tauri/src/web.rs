//! Live web search for time-sensitive questions (news, "latest", prices, who-is-currently...).
//! Providers with free tiers: Tavily (built for LLMs) and Brave Search. Keys live in Windows Credential
//! Manager. Only the question text is sent, and only when the router decides it needs fresh info.
use anyhow::{anyhow, Result};
use serde_json::{json, Value};
use std::time::Duration;

pub struct Hit {
    pub title: String,
    pub url: String,
    pub snippet: String,
}

pub struct Results {
    pub answer: Option<String>,
    pub hits: Vec<Hit>,
}

pub async fn search(http: &reqwest::Client, provider: &str, key: &str, query: &str) -> Result<Results> {
    let q: String = query.chars().take(300).collect();
    match provider {
        "tavily" => {
            let v: Value = http
                .post("https://api.tavily.com/search")
                .timeout(Duration::from_secs(12))
                .bearer_auth(key)
                .json(&json!({ "query": q, "max_results": 5, "search_depth": "basic", "include_answer": true }))
                .send()
                .await?
                .error_for_status()?
                .json()
                .await?;
            let hits = v["results"]
                .as_array()
                .into_iter()
                .flatten()
                .map(|r| Hit {
                    title: r["title"].as_str().unwrap_or("").to_string(),
                    url: r["url"].as_str().unwrap_or("").to_string(),
                    snippet: r["content"].as_str().unwrap_or("").chars().take(400).collect(),
                })
                .collect();
            Ok(Results { answer: v["answer"].as_str().filter(|a| !a.is_empty()).map(String::from), hits })
        }
        "brave" => {
            let url = reqwest::Url::parse_with_params("https://api.search.brave.com/res/v1/web/search", &[("q", q.as_str()), ("count", "5")])?;
            let v: Value = http
                .get(url)
                .timeout(Duration::from_secs(12))
                .header("X-Subscription-Token", key)
                .header("Accept", "application/json")
                .send()
                .await?
                .error_for_status()?
                .json()
                .await?;
            let hits = v["web"]["results"]
                .as_array()
                .into_iter()
                .flatten()
                .map(|r| Hit {
                    title: r["title"].as_str().unwrap_or("").to_string(),
                    url: r["url"].as_str().unwrap_or("").to_string(),
                    snippet: strip_tags(r["description"].as_str().unwrap_or("")).chars().take(400).collect(),
                })
                .collect();
            Ok(Results { answer: None, hits })
        }
        p => Err(anyhow!("unknown web search provider '{p}'")),
    }
}

fn strip_tags(s: &str) -> String {
    let mut out = String::new();
    let mut tag = false;
    for c in s.chars() {
        match c {
            '<' => tag = true,
            '>' => tag = false,
            _ if !tag => out.push(c),
            _ => {}
        }
    }
    out
}

/// Formats results as a compact context block for the model.
pub fn to_context(r: &Results, today: &str) -> String {
    let mut s = format!("[Live web results fetched today ({today}); prefer these over your own memory for current facts]\n");
    if let Some(a) = &r.answer {
        s.push_str(&format!("Summary: {a}\n"));
    }
    for (i, h) in r.hits.iter().enumerate() {
        s.push_str(&format!("{}. {} — {} ({})\n", i + 1, h.title, h.snippet, h.url));
    }
    s
}

#[cfg(test)]
mod tests {
    #[test]
    fn strips_brave_highlight_tags() {
        assert_eq!(super::strip_tags("The <strong>latest</strong> news"), "The latest news");
    }
    #[test]
    fn context_lists_results() {
        let r = super::Results {
            answer: Some("A".into()),
            hits: vec![super::Hit { title: "T".into(), url: "https://x".into(), snippet: "S".into() }],
        };
        let c = super::to_context(&r, "2026-12-02");
        assert!(c.contains("Summary: A") && c.contains("1. T — S (https://x)"));
    }
}
