export const SERVER_URL_KEY = 'flock:server_url'
export const AUTH_TOKEN_KEY = 'flock:auth_token'
const LOCAL_DEFAULT_HTTP = 'http://127.0.0.1:17420'

export function detectDefaultServerUrl(
  loc: Pick<Location, 'protocol' | 'hostname' | 'port' | 'origin' | 'pathname'> | undefined =
    typeof window === 'undefined' ? undefined : window.location
): string {
  if (!loc) return LOCAL_DEFAULT_HTTP
  const { protocol, hostname, port, origin, pathname } = loc
  // When served directly by flock-daemon (remote server or Docker) over http/https,
  // connect to the same origin automatically (skipping Vite dev ports 5173/5174).
  if (
    (protocol === 'http:' || protocol === 'https:') &&
    port !== '5173' &&
    port !== '5174' &&
    hostname !== ''
  ) {
    const originBase = origin.replace(/\/+$/, '')
    const prefix = publicPathPrefix(pathname)
    return prefix ? `${originBase}${prefix}` : originBase
  }
  return LOCAL_DEFAULT_HTTP
}

export function publicPathPrefix(pathname: string): string {
  const trimmed = pathname.trim()
  if (!trimmed || trimmed === '/') return ''
  const withoutTrailing = trimmed.replace(/\/+$/, '')
  if (!withoutTrailing || withoutTrailing === '/') return ''
  if (/\.html?$/i.test(withoutTrailing)) {
    const dir = withoutTrailing.replace(/\/[^/]+$/, '')
    return !dir || dir === '/' ? '' : dir
  }
  return withoutTrailing.startsWith('/') ? withoutTrailing : `/${withoutTrailing}`
}

export function normalizeServerUrl(raw: string): string {
  const trimmed = raw.trim().replace(/\/+$/, '')
  if (!trimmed) return detectDefaultServerUrl()
  if (/^https?:\/\//i.test(trimmed)) return trimmed
  return `http://${trimmed}`
}

export function toWebSocketUrl(
  httpBase: string,
  token: string,
  activeBotId?: string
): string {
  const wsBase = httpBase.replace(/^http/i, 'ws')
  const params = new URLSearchParams()
  if (token) params.set('token', token)
  if (activeBotId?.trim()) params.set('active_bot_id', activeBotId.trim())
  const query = params.toString()
  return query ? `${wsBase}/ws?${query}` : `${wsBase}/ws`
}
