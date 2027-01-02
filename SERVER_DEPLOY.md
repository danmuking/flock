# Flock Server Edition — 远程服务器部署指南

Flock 支持**纯服务端单进程模式**：由单个 Rust 二进制 `flock-daemon` 同时托管：
- **Web UI**（React SPA 静态资源，同源零跨域）
- **REST API** (`/api/*`)
- **WebSocket 实时流** (`/ws`，PTY 终端 + Bot 状态 + CDP 实时预览)
- **MCP Server** (`/mcp`)
- **Bearer / Query Token 鉴权** (`FLOCK_AUTH_TOKEN`)

只需开放 **1 个端口（默认 `17420`）**，即可在任意设备浏览器中远程访问，或在本地 Flock 桌面端 `Settings → Orchestration & Core → Remote Server Connection` 中直连远程服务器。

---

## 方式一：Docker Compose 一键部署（推荐）

```bash
git clone https://github.com/danmuking/flock.git
cd flock

# 设置访问令牌和宿主机代码仓库目录
export FLOCK_AUTH_TOKEN="your-strong-secret-token"
export FLOCK_WORKSPACES_DIR="/path/to/your/repos"

docker compose up -d --build
```

启动后在浏览器访问：
- `http://<你的服务器IP>:17420`
- 输入 `FLOCK_AUTH_TOKEN` 即可解锁进入 Flock ADE。

---

## 方式二：Linux 服务器裸机运行（直接复用宿主机已安装的 `claude` / `codex` / `gemini` / `gh` / Chromium）

裸机部署最适合在已装好 AI CLI 与 Git 凭证的云主机 / 内网开发机上运行：

```bash
git clone https://github.com/danmuking/flock.git
cd flock
pnpm install

export FLOCK_HOST=0.0.0.0
export FLOCK_PORT=17420
export FLOCK_AUTH_TOKEN="your-strong-secret-token"
export FLOCK_DB_PATH="$HOME/.flock/flock.db"

chmod +x scripts/start-server.sh
./scripts/start-server.sh
```

> 若后续更新了代码，执行 `FLOCK_REBUILD=1 ./scripts/start-server.sh` 即可重新编译前端和 Rust 服务端。

---

## 方式三：搭配 Caddy / Nginx 开启 HTTPS + WebSocket

建议公网访问时套一层反向代理自动签发 TLS 证书（例如 Caddy）：

```caddyfile
flock.yourdomain.com {
    reverse_proxy 127.0.0.1:17420
}
```

浏览器访问 `https://flock.yourdomain.com` 时，前端会自动识别 `https://` 与 `wss://` 同源地址，无需手动配置端口。

若只能挂在已有站点的子路径下（例如 `https://yourdomain.com/flock/`），反向代理需要剥掉前缀后再转给 Hub：

```nginx
location = /flock {
    return 301 /flock/;
}
location /flock/ {
    proxy_pass http://127.0.0.1:17420/;
    proxy_http_version 1.1;
    proxy_set_header Upgrade $http_upgrade;
    proxy_set_header Connection "upgrade";
    proxy_set_header Host $host;
    proxy_read_timeout 86400;
    proxy_send_timeout 86400;
}
```

前端会把当前页面的子路径当作 Hub base，因此 `/flock/api/*`、`/flock/ws`、`/flock/ws/node` 都会打到同一前缀。

---

## 环境变量说明

| 变量 | 默认值 | 说明 |
| --- | --- | --- |
| `FLOCK_HOST` | `127.0.0.1` | 监听地址，远程部署设为 `0.0.0.0` |
| `FLOCK_PORT` | `17420` | 服务端口（Web UI + API + WS + MCP 共用） |
| `FLOCK_WEB_DIR` | 空 | 构建后的 Web UI 目录（`apps/desktop/dist-web`） |
| `FLOCK_AUTH_TOKEN` | 空（不鉴权） | 访问令牌，设置后所有 `/api/*`、`/ws`、`/mcp` 均需校验 |
| `FLOCK_DB_PATH` | `~/.flock/flock.db` | SQLite 持久化数据库路径 |
| `FLOCK_MAX_CONCURRENCY` | `4` | 默认最大并行 Bot 数（可在 Settings 页实时调整） |
