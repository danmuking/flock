import type { AgentRuntime, RuntimeInfo } from '../types/protocol'

const FALLBACK_MODELS: Partial<Record<AgentRuntime, string[]>> = {
  antigravity: [
    'gemini-3.1-pro',
    'gemini-3-flash',
    'claude-sonnet-4-6',
    'claude-opus-4-6'
  ],
  codebuddy: ['claude-sonnet-4-6', 'deepseek-v3', 'hunyuan-turbo', 'gpt-5'],
  cursor_cli: [
    'auto',
    'claude-4.6-sonnet',
    'claude-4.6-opus',
    'gpt-5.3-codex',
    'gemini-2.5-pro'
  ],
  claude_code: [
    'claude-sonnet-4-6',
    'claude-opus-4-6',
    'claude-haiku-4-5',
    'sonnet',
    'opus'
  ],
  codex: ['gpt-5.3-codex', 'gpt-5.2-codex', 'o3', 'o4-mini', 'gpt-4.1'],
  gemini_cli: ['gemini-2.5-pro', 'gemini-2.5-flash', 'gemini-3-pro-preview'],
  open_code: [
    'anthropic/claude-sonnet-4-6',
    'openai/gpt-5',
    'google/gemini-2.5-pro'
  ],
  aider: ['sonnet', 'opus', 'o3-mini', 'deepseek', 'gemini/gemini-2.5-pro'],
  shell: [],
  simulated: []
}

export function getModelsForRuntime(
  runtime: AgentRuntime,
  runtimes: RuntimeInfo[]
): string[] {
  const fromDaemon = runtimes.find((r) => r.id === runtime)?.models
  if (fromDaemon && fromDaemon.length > 0) return fromDaemon
  return FALLBACK_MODELS[runtime] ?? []
}
