//! Pluggable multi-source Inbound Channels Gateway for Flock.
//!
//! Supported adapters:
//! - `webhook`: Generic signed JSON webhook (`POST /api/channels/{id}/inbound`) with optional
//!   Bearer secret or HMAC-SHA256 (`X-Flock-Signature: sha256=<hex>`) and outbound callback URL.
//! - `wecom`: Enterprise WeChat (企微) callback (`GET/POST /api/channels/{id}/wecom`) supporting
//!   SHA1 signature verification, AES-256-CBC decryption (`encoding_aes_key`), XML & JSON payloads,
//!   and outbound reply via group bot `webhook_url` or self-built app API (`corpid`/`corpsecret`/`agentid`).
//! - `imessage`: macOS Messages (`chat.db`) bridge running on a local Mac Node (see `crate::imessage`).

use std::sync::Arc;
use std::time::Duration;

use aes::cipher::{block_padding::NoPadding, BlockDecryptMut, KeyIvInit};
use base64::Engine;
use chrono::Utc;
use hmac::{Hmac, Mac};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use sha1::{Digest as Sha1Digest, Sha1};
use sha2::Sha256;
use tracing::{info, warn};
use uuid::Uuid;

use crate::bot_manager::BotManager;
use crate::protocol::{BotStatus, CreateBotRequest, ServerEvent};
use crate::storage::Storage;

type HmacSha256 = Hmac<Sha256>;
type Aes256CbcDec = cbc::Decryptor<aes::Aes256>;

pub const SUPPORTED_CHANNEL_KINDS: &[&str] = &["webhook", "wecom", "imessage"];

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ChannelConfig {
    pub id: String,
    /// "webhook" | "wecom" | "imessage"
    pub kind: String,
    pub name: String,
    pub enabled: bool,
    #[serde(default)]
    pub config: Value,
    pub created_at: String,
    pub updated_at: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ChannelBinding {
    pub channel_id: String,
    pub external_chat_id: String,
    pub bot_id: String,
    #[serde(default)]
    pub last_user_id: Option<String>,
    #[serde(default)]
    pub last_message_id: Option<String>,
    pub updated_at: String,
}

#[derive(Debug, Clone, Deserialize)]
pub struct CreateChannelRequest {
    pub kind: String,
    pub name: String,
    #[serde(default = "default_true")]
    pub enabled: bool,
    #[serde(default)]
    pub config: Value,
}

#[derive(Debug, Clone, Default, Deserialize)]
pub struct UpdateChannelRequest {
    #[serde(default)]
    pub name: Option<String>,
    #[serde(default)]
    pub enabled: Option<bool>,
    #[serde(default)]
    pub config: Option<Value>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct InboundMessage {
    pub external_chat_id: String,
    #[serde(default)]
    pub external_user_id: Option<String>,
    #[serde(default)]
    pub external_msg_id: Option<String>,
    pub text: String,
    #[serde(default)]
    pub metadata: Option<Value>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct InboundOutcome {
    pub ok: bool,
    pub duplicate: bool,
    pub action: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub bot_id: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub reused: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub reply: Option<String>,
}

fn default_true() -> bool {
    true
}

pub fn validate_channel_kind(kind: &str) -> Result<String, String> {
    let normalized = kind.trim().to_ascii_lowercase();
    if SUPPORTED_CHANNEL_KINDS.contains(&normalized.as_str()) {
        Ok(normalized)
    } else {
        Err(format!(
            "Unsupported channel kind `{kind}`. Supported: webhook, wecom, imessage"
        ))
    }
}

/// Computes `hex(HMAC-SHA256(secret, body))`.
pub fn compute_hmac_sha256(secret: &str, body: &[u8]) -> String {
    let mut mac = HmacSha256::new_from_slice(secret.as_bytes()).expect("HMAC accepts any key size");
    mac.update(body);
    hex::encode(mac.finalize().into_bytes())
}

/// Verifies `X-Flock-Signature` header (`sha256=<hex>` or raw `<hex>`) using constant-time check.
pub fn verify_webhook_signature(secret: &str, body: &[u8], provided: &str) -> bool {
    let trimmed = provided.trim();
    let candidate = trimmed
        .strip_prefix("sha256=")
        .or_else(|| trimmed.strip_prefix("SHA256="))
        .unwrap_or(trimmed);
    let expected = compute_hmac_sha256(secret, body);
    if candidate.len() != expected.len() {
        return false;
    }
    candidate
        .bytes()
        .zip(expected.bytes())
        .fold(0u8, |acc, (a, b)| acc | (a.to_ascii_lowercase() ^ b))
        == 0
}

/// Computes standard WeCom SHA1 callback signature: `sha1(sort([token, timestamp, nonce, msg_encrypt]).join(""))`.
pub fn compute_wecom_signature(
    token: &str,
    timestamp: &str,
    nonce: &str,
    msg_encrypt: &str,
) -> String {
    let mut parts = [token, timestamp, nonce, msg_encrypt];
    parts.sort_unstable();
    let mut hasher = Sha1::new();
    for p in parts {
        hasher.update(p.as_bytes());
    }
    hex::encode(hasher.finalize())
}

pub fn verify_wecom_signature(
    token: &str,
    timestamp: &str,
    nonce: &str,
    msg_encrypt: &str,
    signature: &str,
) -> bool {
    let expected = compute_wecom_signature(token, timestamp, nonce, msg_encrypt);
    let cand = signature.trim();
    if cand.len() != expected.len() {
        return false;
    }
    cand.bytes()
        .zip(expected.bytes())
        .fold(0u8, |acc, (a, b)| acc | (a.to_ascii_lowercase() ^ b))
        == 0
}

/// Decrypts a WeCom AES-256-CBC encrypted payload using the 43-char Base64 `encoding_aes_key`.
pub fn decrypt_wecom_message(encoding_aes_key: &str, cipher_b64: &str) -> Result<String, String> {
    let key_b64 = format!("{}=", encoding_aes_key.trim());
    let key = base64::engine::general_purpose::STANDARD
        .decode(key_b64.as_bytes())
        .map_err(|e| format!("Invalid encoding_aes_key base64: {e}"))?;
    if key.len() != 32 {
        return Err(format!(
            "Invalid encoding_aes_key decoded length {} (expected 32)",
            key.len()
        ));
    }
    let mut buf = base64::engine::general_purpose::STANDARD
        .decode(cipher_b64.trim().as_bytes())
        .map_err(|e| format!("Invalid WeCom cipher base64: {e}"))?;
    if buf.is_empty() || buf.len() % 16 != 0 {
        return Err("Invalid WeCom cipher block length".into());
    }
    let iv = &key[..16];
    let decryptor = Aes256CbcDec::new_from_slices(&key, iv)
        .map_err(|e| format!("Failed to initialize AES-256-CBC decryptor: {e}"))?;
    let decrypted = decryptor
        .decrypt_padded_mut::<NoPadding>(&mut buf)
        .map_err(|_| "AES-256-CBC decryption failed".to_string())?;

    // Strip PKCS#7 (32-byte block padding in WeCom spec)
    let pad = *decrypted.last().ok_or("Empty decrypted WeCom payload")? as usize;
    if pad == 0 || pad > 32 || pad > decrypted.len() {
        return Err("Invalid WeCom PKCS#7 padding".into());
    }
    let unpadded = &decrypted[..decrypted.len() - pad];
    if unpadded.len() < 20 {
        return Err("WeCom decrypted payload too short".into());
    }
    let msg_len = u32::from_be_bytes([unpadded[16], unpadded[17], unpadded[18], unpadded[19]])
        as usize;
    if 20 + msg_len > unpadded.len() {
        return Err("WeCom decrypted message length out of bounds".into());
    }
    String::from_utf8(unpadded[20..20 + msg_len].to_vec())
        .map_err(|e| format!("WeCom decrypted message is not UTF-8: {e}"))
}

/// Minimal zero-dependency XML tag extractor supporting both `<Tag><![CDATA[val]]></Tag>` and `<Tag>val</Tag>`.
pub fn extract_xml_tag(xml: &str, tag: &str) -> Option<String> {
    let open = format!("<{tag}>");
    let close = format!("</{tag}>");
    let start = xml.find(&open)? + open.len();
    let end = xml[start..].find(&close)? + start;
    let raw = xml[start..end].trim();
    if let Some(inner) = raw
        .strip_prefix("<![CDATA[")
        .and_then(|s| s.strip_suffix("]]>"))
    {
        Some(inner.to_string())
    } else {
        Some(raw.to_string())
    }
}

/// Parses a plaintext WeCom XML message into an `InboundMessage`.
pub fn parse_wecom_xml(xml: &str) -> Result<InboundMessage, String> {
    let content = extract_xml_tag(xml, "Content")
        .or_else(|| extract_xml_tag(xml, "Text"))
        .unwrap_or_default()
        .trim()
        .to_string();
    if content.is_empty() {
        return Err("WeCom XML payload has no <Content>".into());
    }
    let from_user = extract_xml_tag(xml, "FromUserName");
    let chat_id = extract_xml_tag(xml, "ChatId")
        .or_else(|| from_user.clone())
        .unwrap_or_else(|| "wecom-default".into());
    let msg_id = extract_xml_tag(xml, "MsgId");
    Ok(InboundMessage {
        external_chat_id: chat_id,
        external_user_id: from_user,
        external_msg_id: msg_id,
        text: content,
        metadata: None,
    })
}

/// Checks whether a sender matches the optional `allowed_senders` whitelist in channel config.
pub fn is_sender_allowed(config: &Value, sender: Option<&str>) -> bool {
    let Some(list) = config.get("allowed_senders").and_then(|v| v.as_array()) else {
        return true;
    };
    let entries: Vec<&str> = list
        .iter()
        .filter_map(|v| v.as_str())
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .collect();
    if entries.is_empty() {
        return true;
    }
    let Some(sender) = sender.map(str::trim).filter(|s| !s.is_empty()) else {
        return false;
    };
    entries
        .iter()
        .any(|allowed| *allowed == "*" || allowed.eq_ignore_ascii_case(sender))
}

#[derive(Clone)]
pub struct ChannelService {
    storage: Arc<Storage>,
    manager: BotManager,
    client: reqwest::Client,
}

impl ChannelService {
    pub fn new(storage: Arc<Storage>, manager: BotManager) -> Self {
        let client = reqwest::Client::builder()
            .timeout(Duration::from_secs(15))
            .build()
            .unwrap_or_else(|_| reqwest::Client::new());
        Self {
            storage,
            manager,
            client,
        }
    }

    pub fn list_channels(&self) -> Result<Vec<ChannelConfig>, String> {
        self.storage.list_channels()
    }

    pub fn get_channel(&self, id: &str) -> Result<Option<ChannelConfig>, String> {
        self.storage.get_channel(id)
    }

    pub fn create_channel(&self, req: CreateChannelRequest) -> Result<ChannelConfig, String> {
        let kind = validate_channel_kind(&req.kind)?;
        let name = req.name.trim().to_string();
        if name.is_empty() {
            return Err("Channel name is required".into());
        }
        let now = Utc::now().to_rfc3339();
        let ch = ChannelConfig {
            id: format!("ch-{}", &Uuid::new_v4().to_string()[..8]),
            kind,
            name,
            enabled: req.enabled,
            config: req.config,
            created_at: now.clone(),
            updated_at: now,
        };
        self.storage.insert_channel(&ch)?;
        Ok(ch)
    }

    pub fn update_channel(
        &self,
        id: &str,
        req: UpdateChannelRequest,
    ) -> Result<ChannelConfig, String> {
        let mut ch = self
            .storage
            .get_channel(id)?
            .ok_or_else(|| format!("Channel not found: {id}"))?;
        if let Some(name) = req.name {
            let trimmed = name.trim().to_string();
            if !trimmed.is_empty() {
                ch.name = trimmed;
            }
        }
        if let Some(enabled) = req.enabled {
            ch.enabled = enabled;
        }
        if let Some(cfg) = req.config {
            ch.config = cfg;
        }
        ch.updated_at = Utc::now().to_rfc3339();
        self.storage.update_channel(&ch)?;
        Ok(ch)
    }

    pub fn delete_channel(&self, id: &str) -> Result<(), String> {
        self.storage.delete_channel(id)
    }

    pub fn list_bindings(&self, channel_id: &str) -> Result<Vec<ChannelBinding>, String> {
        self.storage.list_channel_bindings(channel_id)
    }

    pub fn delete_binding(&self, channel_id: &str, external_chat_id: &str) -> Result<(), String> {
        self.storage
            .delete_channel_binding(channel_id, external_chat_id)
    }

    /// Processes an authenticated inbound message from any channel adapter:
    /// deduplicates by `external_msg_id`, enforces `allowed_senders`, handles control
    /// commands (`/new`, `/stop`, `/status`), and routes to a bound or newly created Bot.
    pub async fn ingest(
        &self,
        channel_id: &str,
        msg: InboundMessage,
    ) -> Result<InboundOutcome, String> {
        let ch = self
            .storage
            .get_channel(channel_id)?
            .ok_or_else(|| format!("Channel not found: {channel_id}"))?;
        if !ch.enabled {
            return Err(format!("Channel `{}` is disabled", ch.name));
        }
        if !is_sender_allowed(&ch.config, msg.external_user_id.as_deref()) {
            return Err("Sender is not in allowed_senders whitelist".into());
        }

        let trimmed = msg.text.trim();
        if trimmed.is_empty() {
            return Err("Inbound message text is empty".into());
        }

        if let Some(mid) = msg
            .external_msg_id
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
        {
            let is_new = self.storage.mark_channel_message_seen(channel_id, mid)?;
            if !is_new {
                return Ok(InboundOutcome {
                    ok: true,
                    duplicate: true,
                    action: "ignored_duplicate".into(),
                    bot_id: None,
                    reused: None,
                    reply: None,
                });
            }
        }

        // Control commands
        let existing_binding = self
            .storage
            .get_channel_binding(channel_id, &msg.external_chat_id)?;

        if trimmed.eq_ignore_ascii_case("/stop") {
            if let Some(binding) = existing_binding {
                let _ = self.manager.stop_bot(&binding.bot_id).await;
                let reply = format!("Stopped Bot `{}`.", binding.bot_id);
                let _ = self
                    .send_reply(&ch, &msg.external_chat_id, msg.external_user_id.as_deref(), &reply)
                    .await;
                return Ok(InboundOutcome {
                    ok: true,
                    duplicate: false,
                    action: "stopped".into(),
                    bot_id: Some(binding.bot_id),
                    reused: Some(true),
                    reply: Some(reply),
                });
            }
            return Ok(InboundOutcome {
                ok: true,
                duplicate: false,
                action: "no_active_bot".into(),
                bot_id: None,
                reused: None,
                reply: Some("No Bot is bound to this chat yet.".into()),
            });
        }

        if trimmed.eq_ignore_ascii_case("/status") {
            if let Some(binding) = existing_binding {
                let reply = match self.manager.get_bot(&binding.bot_id).await {
                    Some(b) => format!("Bot `{}` ({}) — {}: {}", b.name, b.id, b.status.as_str(), b.summary),
                    None => format!("Bound Bot `{}` is no longer available.", binding.bot_id),
                };
                return Ok(InboundOutcome {
                    ok: true,
                    duplicate: false,
                    action: "status".into(),
                    bot_id: Some(binding.bot_id),
                    reused: Some(true),
                    reply: Some(reply),
                });
            }
            return Ok(InboundOutcome {
                ok: true,
                duplicate: false,
                action: "status".into(),
                bot_id: None,
                reused: None,
                reply: Some("No Bot is bound to this chat yet.".into()),
            });
        }

        // `/new <prompt>` forces creation of a fresh Bot
        let (force_new, prompt_text) = if let Some(rest) = trimmed
            .strip_prefix("/new ")
            .or_else(|| trimmed.strip_prefix("/new\n"))
        {
            (true, rest.trim().to_string())
        } else {
            (false, trimmed.to_string())
        };

        let tagged_prompt = format!(
            "[VIA {} — {} | chat={}]\n{}",
            ch.kind.to_uppercase(),
            ch.name,
            msg.external_chat_id,
            prompt_text
        );

        // Reuse existing bound Bot when not forcing `/new`
        if !force_new {
            if let Some(binding) = existing_binding {
                if let Some(bot) = self.manager.get_bot(&binding.bot_id).await {
                    let send_res = if bot.status.is_active() {
                        self.manager
                            .send_message(&bot.id, tagged_prompt.clone())
                            .await
                            .map(|_| ())
                    } else {
                        self.manager
                            .claim_dispatch_follow_up(&bot.id, tagged_prompt.clone(), None)
                            .await
                            .map(|_| ())
                    };
                    if send_res.is_ok() {
                        let _ = self.storage.upsert_channel_binding(&ChannelBinding {
                            channel_id: channel_id.to_string(),
                            external_chat_id: msg.external_chat_id.clone(),
                            bot_id: bot.id.clone(),
                            last_user_id: msg.external_user_id.clone(),
                            last_message_id: msg.external_msg_id.clone(),
                            updated_at: Utc::now().to_rfc3339(),
                        });
                        return Ok(InboundOutcome {
                            ok: true,
                            duplicate: false,
                            action: "reused_bot".into(),
                            bot_id: Some(bot.id),
                            reused: Some(true),
                            reply: Some(format!("Forwarded to Bot `{}`.", bot.name)),
                        });
                    }
                }
            }
        }

        // Otherwise create a new Bot and bind this chat to it
        let bot_name = format!(
            "{}: {}",
            ch.name.chars().take(16).collect::<String>(),
            prompt_text.chars().take(24).collect::<String>()
        );
        let default_repo = ch
            .config
            .get("default_repo_path")
            .and_then(|v| v.as_str())
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(|s| s.to_string());
        let bot = self
            .manager
            .create_bot(CreateBotRequest {
                name: Some(bot_name),
                goal: tagged_prompt,
                repo_path: default_repo,
                ..Default::default()
            })
            .await?;

        let _ = self.storage.upsert_channel_binding(&ChannelBinding {
            channel_id: channel_id.to_string(),
            external_chat_id: msg.external_chat_id.clone(),
            bot_id: bot.id.clone(),
            last_user_id: msg.external_user_id.clone(),
            last_message_id: msg.external_msg_id.clone(),
            updated_at: Utc::now().to_rfc3339(),
        });

        Ok(InboundOutcome {
            ok: true,
            duplicate: false,
            action: "created_bot".into(),
            bot_id: Some(bot.id.clone()),
            reused: Some(false),
            reply: Some(format!("Started Bot `{}` ({}).", bot.name, bot.id)),
        })
    }

    /// Sends an outbound reply back to the originating channel adapter.
    pub async fn send_reply(
        &self,
        channel: &ChannelConfig,
        external_chat_id: &str,
        external_user_id: Option<&str>,
        text: &str,
    ) -> Result<(), String> {
        if !channel.enabled {
            return Ok(());
        }
        match channel.kind.as_str() {
            "webhook" => {
                let Some(url) = channel
                    .config
                    .get("reply_url")
                    .and_then(|v| v.as_str())
                    .map(str::trim)
                    .filter(|s| !s.is_empty())
                else {
                    return Ok(());
                };
                self.client
                    .post(url)
                    .json(&json!({
                        "channel_id": channel.id,
                        "external_chat_id": external_chat_id,
                        "external_user_id": external_user_id,
                        "text": text,
                    }))
                    .send()
                    .await
                    .map_err(|e| format!("Webhook reply failed: {e}"))?;
                Ok(())
            }
            "wecom" => {
                self.send_wecom_reply(channel, external_chat_id, external_user_id, text)
                    .await
            }
            "imessage" => {
                let recipient = external_user_id.unwrap_or(external_chat_id);
                crate::imessage::send_imessage_reply(recipient, text)
            }
            _ => Ok(()),
        }
    }

    async fn send_wecom_reply(
        &self,
        channel: &ChannelConfig,
        external_chat_id: &str,
        external_user_id: Option<&str>,
        text: &str,
    ) -> Result<(), String> {
        // Option A: Group robot webhook URL (simplest outbound path)
        if let Some(webhook_url) = channel
            .config
            .get("webhook_url")
            .and_then(|v| v.as_str())
            .map(str::trim)
            .filter(|s| !s.is_empty())
        {
            self.client
                .post(webhook_url)
                .json(&json!({
                    "msgtype": "markdown",
                    "markdown": { "content": text }
                }))
                .send()
                .await
                .map_err(|e| format!("WeCom webhook reply failed: {e}"))?;
            return Ok(());
        }

        // Option B: Self-built app API (`corpid` + `corpsecret` + `agentid`)
        let corpid = channel.config.get("corpid").and_then(|v| v.as_str()).unwrap_or("");
        let corpsecret = channel
            .config
            .get("corpsecret")
            .and_then(|v| v.as_str())
            .unwrap_or("");
        let agentid = channel.config.get("agentid").and_then(|v| v.as_i64());
        if corpid.is_empty() || corpsecret.is_empty() || agentid.is_none() {
            return Ok(());
        }
        let token_res: Value = self
            .client
            .get("https://qyapi.weixin.qq.com/cgi-bin/gettoken")
            .query(&[("corpid", corpid), ("corpsecret", corpsecret)])
            .send()
            .await
            .map_err(|e| format!("WeCom gettoken failed: {e}"))?
            .json()
            .await
            .map_err(|e| format!("WeCom gettoken JSON failed: {e}"))?;
        let access_token = token_res
            .get("access_token")
            .and_then(|v| v.as_str())
            .ok_or_else(|| "WeCom gettoken missing access_token".to_string())?;
        let touser = external_user_id.unwrap_or(external_chat_id);
        self.client
            .post("https://qyapi.weixin.qq.com/cgi-bin/message/send")
            .query(&[("access_token", access_token)])
            .json(&json!({
                "touser": touser,
                "msgtype": "text",
                "agentid": agentid.unwrap(),
                "text": { "content": text }
            }))
            .send()
            .await
            .map_err(|e| format!("WeCom message/send failed: {e}"))?;
        Ok(())
    }

    /// Spawns a background listener that forwards settled Bot completions back to any bound channels.
    pub fn spawn_outbound_relay(&self) {
        let svc = self.clone();
        let mut rx = self.manager.subscribe();
        tokio::spawn(async move {
            let mut last_status: std::collections::HashMap<String, BotStatus> =
                std::collections::HashMap::new();
            while let Ok(event) = rx.recv().await {
                let ServerEvent::BotUpdated { bot } = event else {
                    continue;
                };
                let prev = last_status.insert(bot.id.clone(), bot.status);
                let became_settled = matches!(prev, Some(BotStatus::Thinking | BotStatus::Coding | BotStatus::InspectingUi))
                    && matches!(bot.status, BotStatus::Done | BotStatus::Error);
                if !became_settled {
                    continue;
                }
                let Ok(bindings) = svc.storage.list_channel_bindings_for_bot(&bot.id) else {
                    continue;
                };
                if bindings.is_empty() {
                    continue;
                }
                let reply_text = format!(
                    "[Flock · {} ({})]\n{}",
                    bot.name,
                    bot.status.as_str(),
                    bot.summary
                );
                for b in bindings {
                    if let Ok(Some(ch)) = svc.storage.get_channel(&b.channel_id) {
                        if let Err(err) = svc
                            .send_reply(&ch, &b.external_chat_id, b.last_user_id.as_deref(), &reply_text)
                            .await
                        {
                            warn!("Outbound channel reply failed ({}): {err}", ch.id);
                        } else {
                            info!("Relayed Bot {} completion to channel {}", bot.id, ch.id);
                        }
                    }
                }
            }
        });
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::protocol::AgentRuntime;

    #[test]
    fn webhook_hmac_signature_verification() {
        let body = br#"{"external_chat_id":"c1","text":"hi"}"#;
        let sig = format!("sha256={}", compute_hmac_sha256("top-secret", body));
        assert!(verify_webhook_signature("top-secret", body, &sig));
        assert!(!verify_webhook_signature("wrong-secret", body, &sig));
        assert!(!verify_webhook_signature("top-secret", b"tampered", &sig));
    }

    #[test]
    fn wecom_signature_and_xml_parsing() {
        let sig = compute_wecom_signature("tok", "1700000000", "abc", "cipher");
        assert!(verify_wecom_signature("tok", "1700000000", "abc", "cipher", &sig));
        assert!(!verify_wecom_signature("tok", "1700000000", "abc", "cipher2", &sig));

        let xml = r#"<xml>
            <ToUserName><![CDATA[corp_id]]></ToUserName>
            <FromUserName><![CDATA[alice]]></FromUserName>
            <MsgId>123456</MsgId>
            <Content><![CDATA[Run tests please]]></Content>
        </xml>"#;
        let msg = parse_wecom_xml(xml).unwrap();
        assert_eq!(msg.external_chat_id, "alice");
        assert_eq!(msg.external_user_id.as_deref(), Some("alice"));
        assert_eq!(msg.external_msg_id.as_deref(), Some("123456"));
        assert_eq!(msg.text, "Run tests please");
    }

    #[test]
    fn sender_whitelist_enforces_allowed_senders() {
        let open_cfg = json!({});
        assert!(is_sender_allowed(&open_cfg, Some("anyone")));

        let restricted = json!({ "allowed_senders": ["+15551234567", "alice@icloud.com"] });
        assert!(is_sender_allowed(&restricted, Some("+15551234567")));
        assert!(is_sender_allowed(&restricted, Some("ALICE@ICLOUD.COM")));
        assert!(!is_sender_allowed(&restricted, Some("stranger")));
        assert!(!is_sender_allowed(&restricted, None));
    }

    #[tokio::test]
    async fn channel_ingest_deduplicates_binds_reuses_and_handles_commands() {
        let store = Arc::new(Storage::open_in_memory().unwrap());
        let manager = BotManager::new(store.clone(), 0);
        let svc = ChannelService::new(store.clone(), manager.clone());

        let ch = svc
            .create_channel(CreateChannelRequest {
                kind: "webhook".into(),
                name: "Ops".into(),
                enabled: true,
                config: json!({ "secret": "s1" }),
            })
            .unwrap();

        // Pre-create a Simulated Bot bound to chat-1 so no CLI spawn is needed
        let bot = manager
            .create_bot(CreateBotRequest {
                name: Some("OpsWorker".into()),
                goal: String::new(),
                runtime: Some(AgentRuntime::Simulated),
                allow_simulated: Some(true),
                ..Default::default()
            })
            .await
            .unwrap();
        store
            .upsert_channel_binding(&ChannelBinding {
                channel_id: ch.id.clone(),
                external_chat_id: "chat-1".into(),
                bot_id: bot.id.clone(),
                last_user_id: Some("u1".into()),
                last_message_id: None,
                updated_at: Utc::now().to_rfc3339(),
            })
            .unwrap();

        // First message reuses bound Bot
        let out1 = svc
            .ingest(
                &ch.id,
                InboundMessage {
                    external_chat_id: "chat-1".into(),
                    external_user_id: Some("u1".into()),
                    external_msg_id: Some("m-1".into()),
                    text: "Check logs".into(),
                    metadata: None,
                },
            )
            .await
            .unwrap();
        assert_eq!(out1.action, "reused_bot");
        assert_eq!(out1.bot_id.as_deref(), Some(bot.id.as_str()));

        // Duplicate msg_id is ignored
        let dup = svc
            .ingest(
                &ch.id,
                InboundMessage {
                    external_chat_id: "chat-1".into(),
                    external_user_id: Some("u1".into()),
                    external_msg_id: Some("m-1".into()),
                    text: "Check logs".into(),
                    metadata: None,
                },
            )
            .await
            .unwrap();
        assert!(dup.duplicate);

        // /status returns bound Bot summary
        let st = svc
            .ingest(
                &ch.id,
                InboundMessage {
                    external_chat_id: "chat-1".into(),
                    external_user_id: Some("u1".into()),
                    external_msg_id: Some("m-2".into()),
                    text: "/status".into(),
                    metadata: None,
                },
            )
            .await
            .unwrap();
        assert_eq!(st.action, "status");
        assert!(st.reply.unwrap_or_default().contains("OpsWorker"));
    }
}
