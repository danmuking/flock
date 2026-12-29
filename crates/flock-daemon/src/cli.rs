//! Lightweight CLI subcommands (`ls`, `spawn`, `msg`, `diff`, `merge`, `pr`, etc.)
//! for driving a running `flock-daemon` instance over HTTP.

pub async fn run_cli_subcommand(
    port: u16,
    auth_token: Option<&str>,
    args: &[String],
) -> Result<(), String> {
    let base = format!("http://127.0.0.1:{port}");
    let mut default_headers = reqwest::header::HeaderMap::new();
    if let Some(tok) = auth_token {
        if let Ok(val) = reqwest::header::HeaderValue::from_str(&format!("Bearer {tok}")) {
            default_headers.insert(reqwest::header::AUTHORIZATION, val);
        }
    }
    let client = reqwest::Client::builder()
        .default_headers(default_headers)
        .build()
        .map_err(|e| e.to_string())?;

    match args[0].as_str() {
        "ls" => {
            let txt = client
                .get(format!("{base}/api/bots"))
                .send()
                .await
                .map_err(|e| e.to_string())?
                .text()
                .await
                .map_err(|e| e.to_string())?;
            println!("{txt}");
            Ok(())
        }
        "spawn" => {
            let goal = args
                .get(1)
                .ok_or_else(|| "Usage: flock-daemon spawn <goal> --name <n> [--runtime <rt>] [--model <m>] [--repo <path>] [--parent <id>] [--after <id>]".to_string())?;
            let mut name: Option<String> = None;
            let mut runtime: Option<String> = None;
            let mut model: Option<String> = None;
            let mut repo_path: Option<String> = None;
            let mut parent_bot_id: Option<String> = std::env::var("FLOCK_BOT_ID").ok();
            let mut depends_on: Vec<String> = Vec::new();
            let mut i = 2;
            while i < args.len() {
                match args[i].as_str() {
                    "--name" if i + 1 < args.len() => {
                        name = Some(args[i + 1].clone());
                        i += 2;
                    }
                    "--runtime" | "-r" if i + 1 < args.len() => {
                        runtime = Some(args[i + 1].clone());
                        i += 2;
                    }
                    "--model" | "-m" if i + 1 < args.len() => {
                        model = Some(args[i + 1].clone());
                        i += 2;
                    }
                    "--repo" if i + 1 < args.len() => {
                        repo_path = Some(args[i + 1].clone());
                        i += 2;
                    }
                    "--parent" if i + 1 < args.len() => {
                        parent_bot_id = Some(args[i + 1].clone());
                        i += 2;
                    }
                    "--after" if i + 1 < args.len() => {
                        depends_on.push(args[i + 1].clone());
                        i += 2;
                    }
                    _ => i += 1,
                }
            }
            let name = name
                .map(|n| n.trim().to_string())
                .filter(|n| !n.is_empty())
                .ok_or_else(|| {
                    "Bot name is required. Usage: flock-daemon spawn <goal> --name <n> [--runtime <rt>] [--model <m>] [--repo <path>] [--parent <id>] [--after <id>]".to_string()
                })?;
            let body = serde_json::json!({
                "name": name,
                "goal": goal,
                "runtime": runtime,
                "model": model,
                "repo_path": repo_path,
                "parent_bot_id": parent_bot_id,
                "depends_on": depends_on,
            });
            let txt = client
                .post(format!("{base}/api/bots"))
                .json(&body)
                .send()
                .await
                .map_err(|e| e.to_string())?
                .text()
                .await
                .map_err(|e| e.to_string())?;
            println!("{txt}");
            Ok(())
        }
        "msg" => {
            let bot_id = args
                .get(1)
                .ok_or_else(|| "Usage: flock-daemon msg <bot_id> <message>".to_string())?;
            let text = args[2..].join(" ");
            if text.is_empty() {
                return Err("Usage: flock-daemon msg <bot_id> <message>".into());
            }
            let body = serde_json::json!({
                "from_bot_id": std::env::var("FLOCK_BOT_ID").ok(),
                "text": text,
            });
            let txt = client
                .post(format!("{base}/api/bots/{bot_id}/message"))
                .json(&body)
                .send()
                .await
                .map_err(|e| e.to_string())?
                .text()
                .await
                .map_err(|e| e.to_string())?;
            println!("{txt}");
            Ok(())
        }
        "report-done" => {
            let mut outcome = "succeeded".to_string();
            let mut subject: Option<String> = None;
            let mut body_text = String::new();
            let mut dispatch_id: Option<String> = None;
            let mut to_bot_id: Option<String> = None;
            let from_bot_id: Option<String> = std::env::var("FLOCK_BOT_ID").ok();
            let mut i = 1;
            while i < args.len() {
                match args[i].as_str() {
                    "--outcome" if i + 1 < args.len() => {
                        outcome = args[i + 1].clone();
                        i += 2;
                    }
                    "--subject" if i + 1 < args.len() => {
                        subject = Some(args[i + 1].clone());
                        i += 2;
                    }
                    "--body" if i + 1 < args.len() => {
                        body_text = args[i + 1].clone();
                        i += 2;
                    }
                    "--dispatch-id" if i + 1 < args.len() => {
                        dispatch_id = Some(args[i + 1].clone());
                        i += 2;
                    }
                    "--to" if i + 1 < args.len() => {
                        to_bot_id = Some(args[i + 1].clone());
                        i += 2;
                    }
                    _ => i += 1,
                }
            }
            let payload = serde_json::json!({
                "to_bot_id": to_bot_id,
                "from_bot_id": from_bot_id,
                "kind": "worker_done",
                "outcome": outcome,
                "subject": subject,
                "body": body_text,
                "dispatch_id": dispatch_id,
            });
            let txt = client
                .post(format!("{base}/api/orchestration/send"))
                .json(&payload)
                .send()
                .await
                .map_err(|e| e.to_string())?
                .text()
                .await
                .map_err(|e| e.to_string())?;
            println!("{txt}");
            Ok(())
        }
        "ask" => {
            let question = args[1..].join(" ");
            if question.trim().is_empty() {
                return Err("Usage: flock-daemon ask <question>".into());
            }
            let payload = serde_json::json!({
                "from_bot_id": std::env::var("FLOCK_BOT_ID").ok(),
                "kind": "question",
                "body": question,
            });
            let txt = client
                .post(format!("{base}/api/orchestration/send"))
                .json(&payload)
                .send()
                .await
                .map_err(|e| e.to_string())?
                .text()
                .await
                .map_err(|e| e.to_string())?;
            println!("{txt}");
            Ok(())
        }
        "reply" => {
            let reply_to_id = args
                .get(1)
                .ok_or_else(|| "Usage: flock-daemon reply <msg_id> <answer>".to_string())?;
            let answer = args[2..].join(" ");
            if answer.trim().is_empty() {
                return Err("Usage: flock-daemon reply <msg_id> <answer>".into());
            }
            let payload = serde_json::json!({
                "reply_to_id": reply_to_id,
                "from_bot_id": std::env::var("FLOCK_BOT_ID").ok(),
                "body": answer,
            });
            let txt = client
                .post(format!("{base}/api/orchestration/reply"))
                .json(&payload)
                .send()
                .await
                .map_err(|e| e.to_string())?
                .text()
                .await
                .map_err(|e| e.to_string())?;
            println!("{txt}");
            Ok(())
        }
        "inbox" => {
            let bot_id = args
                .get(1)
                .cloned()
                .or_else(|| std::env::var("FLOCK_BOT_ID").ok())
                .ok_or_else(|| "Usage: flock-daemon inbox [bot_id]".to_string())?;
            let txt = client
                .get(format!("{base}/api/orchestration/inbox/{bot_id}"))
                .send()
                .await
                .map_err(|e| e.to_string())?
                .text()
                .await
                .map_err(|e| e.to_string())?;
            println!("{txt}");
            Ok(())
        }
        "diff" => {
            let bot_id = args
                .get(1)
                .ok_or_else(|| "Usage: flock-daemon diff <bot_id>".to_string())?;
            let txt = client
                .get(format!("{base}/api/bots/{bot_id}/diff"))
                .send()
                .await
                .map_err(|e| e.to_string())?
                .text()
                .await
                .map_err(|e| e.to_string())?;
            println!("{txt}");
            Ok(())
        }
        "merge" => {
            let bot_id = args
                .get(1)
                .ok_or_else(|| "Usage: flock-daemon merge <bot_id>".to_string())?;
            let txt = client
                .post(format!("{base}/api/bots/{bot_id}/merge"))
                .send()
                .await
                .map_err(|e| e.to_string())?
                .text()
                .await
                .map_err(|e| e.to_string())?;
            println!("{txt}");
            Ok(())
        }
        "pr" => {
            let bot_id = args
                .get(1)
                .ok_or_else(|| "Usage: flock-daemon pr <bot_id>".to_string())?;
            let txt = client
                .post(format!("{base}/api/bots/{bot_id}/pr"))
                .json(&serde_json::json!({}))
                .send()
                .await
                .map_err(|e| e.to_string())?
                .text()
                .await
                .map_err(|e| e.to_string())?;
            println!("{txt}");
            Ok(())
        }
        other => Err(format!(
            "Unknown subcommand `{other}`. Supported: serve, ls, spawn, msg, diff, merge, pr"
        )),
    }
}
