import type { AgentRuntime, RuntimeInfo } from '../types/protocol'

export const FALLBACK_RUNTIMES: RuntimeInfo[] = [
  {
    id: 'antigravity',
    label: 'Antigravity',
    description: 'Google Antigravity CLI',
    binary: 'agy',
    installed: false,
    install_cmd: 'https://antigravity.google/',
    docs_url: 'https://antigravity.google/',
    models: [
      'gemini-3.1-pro',
      'gemini-3-flash',
      'claude-sonnet-4-6',
      'claude-opus-4-6'
    ]
  },
  {
    id: 'codebuddy',
    label: 'CodeBuddy',
    description: 'Tencent Cloud CodeBuddy CLI',
    binary: 'codebuddy',
    installed: false,
    install_cmd: 'npm install -g @tencent-ai/codebuddy-code',
    docs_url: 'https://www.codebuddy.ai/cli',
    models: ['claude-sonnet-4-6', 'deepseek-v3', 'hunyuan-turbo', 'gpt-5']
  },
  {
    id: 'cursor_cli',
    label: 'Cursor CLI',
    description: 'Cursor Agent CLI',
    binary: 'cursor-agent',
    installed: false,
    install_cmd: 'curl https://cursor.com/install -fsS | bash',
    docs_url: 'https://cursor.com/cli',
    models: [
      'auto',
      'claude-4.6-sonnet',
      'claude-4.6-opus',
      'gpt-5.3-codex',
      'gemini-2.5-pro'
    ]
  },
  {
    id: 'claude_code',
    label: 'Claude Code',
    description: 'Anthropic Claude Code CLI',
    binary: 'claude',
    installed: false,
    install_cmd: 'npm install -g @anthropic-ai/claude-code',
    docs_url: 'https://docs.anthropic.com/en/docs/claude-code',
    models: [
      'claude-sonnet-4-6',
      'claude-opus-4-6',
      'claude-haiku-4-5',
      'sonnet',
      'opus'
    ]
  },
  {
    id: 'codex',
    label: 'Codex',
    description: 'OpenAI Codex CLI',
    binary: 'codex',
    installed: false,
    install_cmd: 'npm install -g @openai/codex',
    docs_url: 'https://github.com/openai/codex',
    models: ['gpt-5.3-codex', 'gpt-5.2-codex', 'o3', 'o4-mini', 'gpt-4.1']
  },
  {
    id: 'gemini_cli',
    label: 'Gemini CLI',
    description: 'Google Gemini CLI',
    binary: 'gemini',
    installed: false,
    install_cmd: 'npm install -g @google/gemini-cli',
    docs_url: 'https://github.com/google-gemini/gemini-cli',
    models: ['gemini-2.5-pro', 'gemini-2.5-flash', 'gemini-3-pro-preview']
  },
  {
    id: 'open_code',
    label: 'OpenCode',
    description: 'OpenCode terminal coding agent',
    binary: 'opencode',
    installed: false,
    install_cmd: 'curl -fsSL https://opencode.ai/install | bash',
    docs_url: 'https://opencode.ai',
    models: [
      'anthropic/claude-sonnet-4-6',
      'openai/gpt-5',
      'google/gemini-2.5-pro'
    ]
  },
  {
    id: 'aider',
    label: 'Aider',
    description: 'AI pair programming in your terminal',
    binary: 'aider',
    installed: false,
    install_cmd: 'python3 -m pip install -U aider-install && aider-install',
    docs_url: 'https://aider.chat',
    models: ['sonnet', 'opus', 'o3-mini', 'deepseek', 'gemini/gemini-2.5-pro']
  },
  {
    id: 'shell',
    label: 'Shell',
    description: 'Interactive local shell',
    binary: 'bash',
    installed: true,
    models: []
  }
]

export function getModelsForRuntime(
  runtime: AgentRuntime,
  runtimes: RuntimeInfo[]
): string[] {
  const fromDaemon = runtimes.find((r) => r.id === runtime)?.models
  if (fromDaemon && fromDaemon.length > 0) return fromDaemon
  return FALLBACK_RUNTIMES.find((r) => r.id === runtime)?.models ?? []
}

/**
 * Formats parameterized ACP model IDs like
 * `gemini-helium[context=300k,reasoning_effort=high,fast=true]`
 * into a concise human-readable label while callers keep the exact raw ID as `value`.
 */
export function formatModelDisplayLabel(modelId: string): string {
  const match = modelId.match(/^([^\[]+)\[([^\]]+)\]$/)
  if (!match) return modelId
  const [, base, rawParams] = match
  const parts: string[] = []
  for (const entry of rawParams.split(',')) {
    const [rawKey, rawVal] = entry.split('=').map((s) => s.trim())
    if (!rawKey || !rawVal) continue
    if (rawKey === 'fast') {
      if (rawVal === 'true') parts.push('fast')
      continue
    }
    parts.push(rawVal)
  }
  return parts.length > 0 ? `${base} (${parts.join(' · ')})` : base
}

/** Reads `fast=true|false` from a parameterized ACP model ID, or `null` if absent. */
export function getModelFastParam(modelId?: string | null): boolean | null {
  if (!modelId) return null
  const match = modelId.match(/^[^\[]+\[([^\]]+)\]$/)
  if (!match) return null
  for (const entry of match[1].split(',')) {
    const [rawKey, rawVal] = entry.split('=').map((s) => s.trim().toLowerCase())
    if (rawKey === 'fast') {
      if (rawVal === 'true') return true
      if (rawVal === 'false') return false
    }
  }
  return null
}

/** Rewrites `fast=true|false` inside a parameterized ACP model ID, preserving all other keys. */
export function setModelFastParam(modelId: string, fast: boolean): string {
  const match = modelId.match(/^([^\[]+)\[([^\]]+)\]$/)
  if (!match) return modelId
  const [, base, rawParams] = match
  const updated = rawParams.split(',').map((entry) => {
    const eqIdx = entry.indexOf('=')
    if (eqIdx < 0) return entry.trim()
    const key = entry.slice(0, eqIdx).trim()
    if (key.toLowerCase() === 'fast') {
      return `${key}=${fast ? 'true' : 'false'}`
    }
    return `${key}=${entry.slice(eqIdx + 1).trim()}`
  })
  return `${base}[${updated.join(',')}]`
}
