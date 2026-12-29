//! macOS iMessage (`~/Library/Messages/chat.db`) inbound bridge and outbound `osascript` sender.
//!
//! Designed to run on a user's Mac (local daemon or `flock-daemon node`) so iMessage can trigger
//! Flock Bots over the existing outbound reverse tunnel without exposing the Mac to the internet.

use std::path::Path;
use std::time::Duration;

use rusqlite::{Connection, OpenFlags};
use serde::{Deserialize, Serialize};
use tracing::{info, warn};

use crate::channels::{ChannelService, InboundMessage};

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct IMessageEntry {
    pub rowid: i64,
    pub sender: String,
    pub text: String,
}

/// Queries new incoming (non-`is_from_me`) text messages from a Messages SQLite database
/// strictly after `after_rowid`.
pub fn query_new_messages(db_path: &Path, after_rowid: i64) -> Result<Vec<IMessageEntry>, String> {
    let conn = Connection::open_with_flags(db_path, OpenFlags::SQLITE_OPEN_READ_ONLY)
        .map_err(|e| format!("Failed to open iMessage DB {}: {e}", db_path.display()))?;
    let mut stmt = conn
        .prepare(
            "SELECT m.ROWID, COALESCE(h.id, 'unknown'), COALESCE(m.text, '')
             FROM message m
             LEFT JOIN handle h ON h.ROWID = m.handle_id
             WHERE m.ROWID > ?1 AND m.is_from_me = 0 AND m.text IS NOT NULL AND length(trim(m.text)) > 0
             ORDER BY m.ROWID ASC
             LIMIT 50",
        )
        .map_err(|e| format!("Failed to prepare iMessage query: {e}"))?;
    let rows = stmt
        .query_map([after_rowid], |row| {
            Ok(IMessageEntry {
                rowid: row.get(0)?,
                sender: row.get(1)?,
                text: row.get(2)?,
            })
        })
        .map_err(|e| format!("Failed to query iMessages: {e}"))?;
    let mut out = Vec::new();
    for r in rows {
        out.push(r.map_err(|e| format!("Failed to read iMessage row: {e}"))?);
    }
    Ok(out)
}

/// Sends an iMessage reply via `osascript` on macOS. Returns `Ok(())` as a no-op warning on other OSes.
pub fn send_imessage_reply(recipient: &str, text: &str) -> Result<(), String> {
    #[cfg(target_os = "macos")]
    {
        let escaped_text = text.replace('\\', "\\\\").replace('"', "\\\"");
        let escaped_recipient = recipient.replace('\\', "\\\\").replace('"', "\\\"");
        let script = format!(
            "tell application \"Messages\" to send \"{escaped_text}\" to buddy \"{escaped_recipient}\""
        );
        let output = std::process::Command::new("osascript")
            .arg("-e")
            .arg(script)
            .output()
            .map_err(|e| format!("Failed to execute osascript: {e}"))?;
        if !output.status.success() {
            return Err(format!(
                "osascript failed: {}",
                String::from_utf8_lossy(&output.stderr).trim()
            ));
        }
        Ok(())
    }
    #[cfg(not(target_os = "macos"))]
    {
        warn!(
            "iMessage outbound reply skipped on non-macOS host (recipient={recipient}, len={})",
            text.len()
        );
        Ok(())
    }
}

/// Spawns an optional polling loop when `FLOCK_IMESSAGE_CHANNEL_ID` is configured.
pub fn spawn_imessage_bridge_loop(channels: ChannelService) {
    let Ok(channel_id) = std::env::var("FLOCK_IMESSAGE_CHANNEL_ID") else {
        return;
    };
    let channel_id = channel_id.trim().to_string();
    if channel_id.is_empty() {
        return;
    }
    let db_path = std::env::var("FLOCK_IMESSAGE_DB_PATH")
        .ok()
        .map(std::path::PathBuf::from)
        .or_else(|| dirs::home_dir().map(|h| h.join("Library/Messages/chat.db")));
    let Some(db_path) = db_path else {
        warn!("iMessage bridge skipped: unable to resolve chat.db path");
        return;
    };

    tokio::spawn(async move {
        let mut last_rowid: i64 = query_new_messages(&db_path, 0)
            .ok()
            .and_then(|v| v.last().map(|e| e.rowid))
            .unwrap_or(0);
        info!(
            "Started iMessage bridge for channel `{channel_id}` (db={}, start_rowid={last_rowid})",
            db_path.display()
        );
        loop {
            tokio::time::sleep(Duration::from_secs(5)).await;
            let entries = match query_new_messages(&db_path, last_rowid) {
                Ok(v) => v,
                Err(err) => {
                    warn!("iMessage poll error: {err}");
                    continue;
                }
            };
            for entry in entries {
                last_rowid = last_rowid.max(entry.rowid);
                let _ = channels
                    .ingest(
                        &channel_id,
                        InboundMessage {
                            external_chat_id: entry.sender.clone(),
                            external_user_id: Some(entry.sender),
                            external_msg_id: Some(format!("imsg-{}", entry.rowid)),
                            text: entry.text,
                            metadata: None,
                        },
                    )
                    .await;
            }
        }
    });
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn queries_incremental_incoming_imessages() {
        let tmp = std::env::temp_dir().join(format!("flock-imsg-{}.db", uuid::Uuid::new_v4()));
        {
            let conn = Connection::open(&tmp).unwrap();
            conn.execute_batch(
                "CREATE TABLE handle (ROWID INTEGER PRIMARY KEY, id TEXT);
                 CREATE TABLE message (ROWID INTEGER PRIMARY KEY, handle_id INTEGER, text TEXT, is_from_me INTEGER);
                 INSERT INTO handle VALUES (1, '+15551234567');
                 INSERT INTO message VALUES (1, 1, 'old message', 0);
                 INSERT INTO message VALUES (2, 1, 'my own reply', 1);
                 INSERT INTO message VALUES (3, 1, 'new task from phone', 0);",
            )
            .unwrap();
        }
        let rows = query_new_messages(&tmp, 1).unwrap();
        assert_eq!(rows.len(), 1);
        assert_eq!(rows[0].rowid, 3);
        assert_eq!(rows[0].sender, "+15551234567");
        assert_eq!(rows[0].text, "new task from phone");
        let _ = std::fs::remove_file(&tmp);
    }
}
