import { useCallback, useEffect, useState } from 'react'
import type { AgentRuntime, SandboxMode } from '../types/protocol'

export interface FlockSettings {
  defaultRuntime: AgentRuntime
  defaultModel: string
  defaultSandboxMode: SandboxMode
  defaultRepoPath: string
  enableCdpByDefault: boolean
  customCommand: string
}

const SETTINGS_STORAGE_KEY = 'flock:settings:v1'
const REPO_STORAGE_KEY = 'flock:last_repo_path'

export const DEFAULT_SETTINGS: FlockSettings = {
  defaultRuntime: 'claude_code',
  defaultModel: '',
  defaultSandboxMode: 'standard',
  defaultRepoPath: '',
  enableCdpByDefault: true,
  customCommand: ''
}

function loadSettings(): FlockSettings {
  try {
    const raw = window.localStorage.getItem(SETTINGS_STORAGE_KEY)
    const fallbackRepo = window.localStorage.getItem(REPO_STORAGE_KEY) ?? ''
    if (!raw) {
      return { ...DEFAULT_SETTINGS, defaultRepoPath: fallbackRepo }
    }
    const parsed = JSON.parse(raw) as Partial<FlockSettings>
    return {
      defaultRuntime:
        parsed.defaultRuntime && parsed.defaultRuntime !== 'simulated'
          ? parsed.defaultRuntime
          : DEFAULT_SETTINGS.defaultRuntime,
      defaultModel: typeof parsed.defaultModel === 'string' ? parsed.defaultModel : '',
      defaultSandboxMode:
        parsed.defaultSandboxMode === 'strict' ? 'strict' : 'standard',
      defaultRepoPath: parsed.defaultRepoPath ?? fallbackRepo,
      enableCdpByDefault:
        typeof parsed.enableCdpByDefault === 'boolean'
          ? parsed.enableCdpByDefault
          : DEFAULT_SETTINGS.enableCdpByDefault,
      customCommand: parsed.customCommand ?? ''
    }
  } catch {
    return { ...DEFAULT_SETTINGS }
  }
}

export function useSettings() {
  const [settings, setSettings] = useState<FlockSettings>(loadSettings)

  useEffect(() => {
    window.localStorage.setItem(SETTINGS_STORAGE_KEY, JSON.stringify(settings))
    if (settings.defaultRepoPath.trim()) {
      window.localStorage.setItem(
        REPO_STORAGE_KEY,
        settings.defaultRepoPath.trim()
      )
    }
  }, [settings])

  const updateSettings = useCallback((patch: Partial<FlockSettings>) => {
    setSettings((prev) => ({ ...prev, ...patch }))
  }, [])

  const resetSettings = useCallback(() => {
    setSettings({ ...DEFAULT_SETTINGS })
  }, [])

  return {
    settings,
    updateSettings,
    resetSettings
  }
}
