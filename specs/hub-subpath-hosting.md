# Spec: Hub Subpath Hosting

- Status: Implemented
- Owner: Flock

## 1. Goal & Background

Flock Hub currently is reachable at a dedicated port, for example `http://host:17424`. On shared hosts the public entry is often a domain on port 80/443. This change lets the Hub Web UI, REST API, browser WebSocket, node reverse tunnel, and MCP endpoint be served under a URL prefix such as:

`http://ethanylin-any27.devcloud.woa.com/flock`

The daemon itself continues to listen on localhost. Nginx strips the `/flock` prefix and proxies to the Hub.

## 2. Non-Goals & Constraints

- Do not change daemon route paths (`/api/*`, `/ws`, `/ws/node`, `/mcp`).
- Do not require TLS certificates inside `flock-daemon`. HTTPS, if present, is terminated by the outer proxy.
- After `/flock` is live, remove the public `:17424` reverse proxy so the Hub is reached through the domain path.
- Do not remount the portal site or reuse `/api/` on the domain root. The portal already proxies `/api/` to another service.

## 3. Contract / Interface

### Reverse proxy

Public URL prefix: `/flock`

| Public path | Upstream |
| --- | --- |
| `GET /flock` | `301` to `/flock/` |
| `/flock/` | Hub `/` (Web UI) |
| `/flock/api/*` | Hub `/api/*` |
| `/flock/ws` | Hub `/ws` |
| `/flock/ws/node` | Hub `/ws/node` |
| `/flock/mcp` | Hub `/mcp` |

Nginx `location /flock/` uses `proxy_pass http://127.0.0.1:17423/;` so the prefix is stripped. WebSocket upgrade headers and long read/send timeouts are required.

### Frontend

When the Web UI is opened from a same-origin Hub page and Remote Server URL is empty:

- Root hosting (`/` or `/index.html`) keeps using `window.location.origin`.
- Subpath hosting (`/flock/`) uses `window.location.origin + '/flock'`.
- API calls become `${base}/api/...`.
- Browser WebSocket becomes `ws(s)://host/flock/ws`.

Vite `base: './'` already emits relative static assets. `/flock` without a trailing slash must redirect to `/flock/` so `./assets/...` resolves under the prefix.

PWA `manifest.webmanifest` uses relative `start_url` and icon paths so Add to Home Screen stays inside `/flock/`.

Mac / remote nodes join with `--hub http://host/flock`. Existing node URL builder appends `/ws/node`, producing `/flock/ws/node`.

### Backend

No daemon route changes. Auth token behavior is unchanged.

## 4. Edge Cases & Security

- `/flock` and `/flock/` both land on the Hub UI.
- Portal routes `/`, `/api/`, `/files`, `/drawio/`, `/pa-ops/` stay unchanged.
- Prefix stripping must not expose Hub paths on the domain root.
- Token query params on `/flock/ws` and `/flock/ws/node` continue to work through the proxy.
- Desktop Vite ports `5173`/`5174` still default to the local daemon.

## 5. Acceptance Criteria & Verification

- [ ] `http://ethanylin-any27.devcloud.woa.com/flock` redirects to `/flock/`.
- [ ] `/flock/` serves the Flock Web UI.
- [ ] `/flock/api/health` returns Hub health JSON.
- [ ] Browser login and Devices list work at `/flock/`.
- [ ] Mac node can join using `--hub http://ethanylin-any27.devcloud.woa.com/flock`.
- [ ] Domain root `/` still serves the existing portal.
- [ ] Public `:17424` no longer serves the Hub.
- [ ] `pnpm --filter @flock/desktop typecheck` and `pnpm --filter @flock/desktop test:unit` pass.
- [ ] `pnpm --filter @flock/desktop build:web` passes.
