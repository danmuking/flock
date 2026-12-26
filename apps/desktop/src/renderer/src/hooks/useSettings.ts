import { useCallback, useEffect, useState } from 'react'
import type { AgentRuntime, ReasoningEffort, SandboxMode } from '../types/protocol'

export interface FlockSettings {
  defaultRuntime: AgentRuntime
  defaultModel: string
  defaultContextWindow: number
  defaultReasoningEffort: ReasoningEffort
  defaultSandboxMode: SandboxMode
  defaultRepoPath: string
  enableCdpByDefault: boolean
  customCommand: string
}

const SETTINGS_STORAGE_KEY = 'flock:settings:v3'
const LEGACY_V2_KEY = 'flock:settings:v2'
const LEGACY_V1_KEY = 'flock:settings:v1'
const REPO_STORAGE_KEY = 'flock:last_repo_path'

export const DEFAULT_SETTINGS: FlockSettings = {
  defaultRuntime: 'claude_code',
  defaultModel: '',
  defaultContextWindow: 0,
  defaultReasoningEffort: 'auto',
  defaultSandboxMode: 'auto_approve',
  defaultRepoPath: '',
  enableCdpByDefault: true,
  customCommand: ''
}

function normalizeEffort(val: unknown): ReasoningEffort {
  if (
    val === 'low' ||
    val === 'medium' ||
    val === 'high' ||
    val === 'max'
  ) {
    return val
  }
  return 'auto'
}

function loadSettings(): FlockSettings {
  try {
    const rawV3 = window.localStorage.getItem(SETTINGS_STORAGE_KEY)
    const fallbackRepo = window.localStorage.getItem(REPO_STORAGE_KEY) ?? ''
    if (!rawV3) {
      // One-time migration from v2/v1: preserve runtime/model/repo preferences,
      // and upgrade defaultSandboxMode to 'auto_approve' so headless CLIs can run Shell/Edit tools.
      const rawLegacy =
        window.localStorage.getItem(LEGACY_V2_KEY) ??
        window.localStorage.getItem(LEGACY_V1_KEY)
      if (!rawLegacy) {
        return { ...DEFAULT_SETTINGS, defaultRepoPath: fallbackRepo }
      }
      const parsed = JSON.parse(rawLegacy) as Partial<FlockSettings>
      return {
        defaultRuntime:
          parsed.defaultRuntime && parsed.defaultRuntime !== 'simulated'
            ? parsed.defaultRuntime
            : DEFAULT_SETTINGS.defaultRuntime,
        defaultModel:
          typeof parsed.defaultModel === 'string' ? parsed.defaultModel : '',
        defaultContextWindow: 0,
        defaultReasoningEffort: 'auto',
        defaultSandboxMode: 'auto_approve',
        defaultRepoPath: parsed.defaultRepoPath ?? fallbackRepo,
        enableCdpByDefault:
          typeof parsed.enableCdpByDefault === 'boolean'
            ? parsed.enableCdpByDefault
            : DEFAULT_SETTINGS.enableCdpByDefault,
        customCommand: parsed.customCommand ?? ''
      }
    }
    const parsed = JSON.parse(rawV3) as Partial<FlockSettings>
    return {
      defaultRuntime:
        parsed.defaultRuntime && parsed.defaultRuntime !== 'simulated'
          ? parsed.defaultRuntime
          : DEFAULT_SETTINGS.defaultRuntime,
      defaultModel:
        typeof parsed.defaultModel === 'string' ? parsed.defaultModel : '',
      defaultContextWindow:
        typeof parsed.defaultContextWindow === 'number' &&
        Number.isFinite(parsed.defaultContextWindow) &&
        parsed.defaultContextWindow >= 0
          ? parsed.defaultContextWindow
          : 0,
      defaultReasoningEffort: normalizeEffort(parsed.defaultReasoningEffort),
      defaultSandboxMode:
        parsed.defaultSandboxMode === 'standard' ? 'standard' : 'auto_approve',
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
