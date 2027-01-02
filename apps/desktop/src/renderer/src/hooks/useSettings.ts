import { useCallback, useEffect, useState } from 'react'
import type { AgentRuntime, ReasoningEffort, SandboxMode } from '../types/protocol'

export type ThemeMode = 'light' | 'dark' | 'system'
export type SendShortcut = 'cmd_enter' | 'enter'
export type TraceDisplayMode = 'smart' | 'collapsed' | 'expanded'
export type ExternalEditor = 'cursor' | 'vscode' | 'zed' | 'windsurf'
export type NotificationSound = 'chime' | 'glass' | 'muted'
export type AutoCompactThreshold = 0 | 75 | 80 | 90

export interface FlockSettings {
  themeMode: ThemeMode
  defaultRuntime: AgentRuntime
  defaultModel: string
  defaultContextWindow: number
  defaultReasoningEffort: ReasoningEffort
  defaultSandboxMode: SandboxMode
  defaultRepoPath: string
  enableCdpByDefault: boolean
  customCommand: string
  chatFontSize: number
  chatFontSyncScale: boolean
  // Chat & Editor
  sendShortcut: SendShortcut
  traceDisplayMode: TraceDisplayMode
  diffCollapsedByDefault: boolean
  codeShowLineNumbers: boolean
  codeWrapLines: boolean
  editorAutoSave: boolean
  externalEditor: ExternalEditor
  autoCleanupWorktree: boolean
  // Notifications
  notificationsEnabled: boolean
  notifyBackgroundOnly: boolean
  notifyOnComplete: boolean
  notifyOnApproval: boolean
  notifyOnError: boolean
  notificationSound: NotificationSound
  // Agents & Guardrails
  autoCompactThreshold: AutoCompactThreshold
  autoInjectMemory: boolean
  confirmDestructiveCmds: boolean
}

const SETTINGS_STORAGE_KEY = 'flock:settings:v3'
const LEGACY_V2_KEY = 'flock:settings:v2'
const LEGACY_V1_KEY = 'flock:settings:v1'
const REPO_STORAGE_KEY = 'flock:last_repo_path'
const EDITOR_AUTO_SAVE_KEY = 'flock:editor_auto_save'
const THEME_STORAGE_KEY = 'flock:theme'

export const CHAT_FONT_SIZE_MIN = 12
export const CHAT_FONT_SIZE_MAX = 19
export const CHAT_FONT_SIZE_DEFAULT = 13.5

export const DEFAULT_SETTINGS: FlockSettings = {
  themeMode: 'light',
  defaultRuntime: 'claude_code',
  defaultModel: '',
  defaultContextWindow: 0,
  defaultReasoningEffort: 'auto',
  defaultSandboxMode: 'auto_approve',
  defaultRepoPath: '',
  enableCdpByDefault: true,
  customCommand: '',
  chatFontSize: CHAT_FONT_SIZE_DEFAULT,
  chatFontSyncScale: true,
  sendShortcut: 'cmd_enter',
  traceDisplayMode: 'smart',
  diffCollapsedByDefault: true,
  codeShowLineNumbers: false,
  codeWrapLines: false,
  editorAutoSave: true,
  externalEditor: 'cursor',
  autoCleanupWorktree: true,
  notificationsEnabled: true,
  notifyBackgroundOnly: true,
  notifyOnComplete: true,
  notifyOnApproval: true,
  notifyOnError: true,
  notificationSound: 'chime',
  autoCompactThreshold: 80,
  autoInjectMemory: true,
  confirmDestructiveCmds: true
}

function normalizeChatFontSize(val: unknown): number {
  if (typeof val !== 'number' || !Number.isFinite(val)) {
    return CHAT_FONT_SIZE_DEFAULT
  }
  const clamped = Math.min(CHAT_FONT_SIZE_MAX, Math.max(CHAT_FONT_SIZE_MIN, val))
  return Math.round(clamped * 2) / 2
}

export function applyChatTypographyCssVars(
  fontSize: number,
  syncScale: boolean
): void {
  if (typeof document === 'undefined') return
  const root = document.documentElement
  const size = normalizeChatFontSize(fontSize)
  const lineHeight = size >= 16.5 ? '1.68' : size <= 13 ? '1.56' : '1.62'
  const codeSize = syncScale ? Math.max(11, +(size - 1.5).toFixed(1)) : 12
  const tableSize = syncScale ? Math.max(11.5, +(size - 1).toFixed(1)) : 12.5
  const traceSize = syncScale ? Math.max(11, +(size - 1.5).toFixed(1)) : 12

  root.style.setProperty('--chat-font-size', `${size}px`)
  root.style.setProperty('--chat-line-height', lineHeight)
  root.style.setProperty('--chat-code-size', `${codeSize}px`)
  root.style.setProperty('--chat-table-size', `${tableSize}px`)
  root.style.setProperty('--chat-trace-size', `${traceSize}px`)
}

function normalizeEffort(val: unknown): ReasoningEffort {
  if (val === 'low' || val === 'medium' || val === 'high' || val === 'max') {
    return val
  }
  return 'auto'
}

function normalizeThemeMode(val: unknown, fallback: ThemeMode): ThemeMode {
  if (val === 'light' || val === 'dark' || val === 'system') return val
  return fallback
}

function normalizeSendShortcut(val: unknown): SendShortcut {
  return val === 'enter' ? 'enter' : 'cmd_enter'
}

function normalizeTraceDisplayMode(val: unknown): TraceDisplayMode {
  if (val === 'collapsed' || val === 'expanded') return val
  return 'smart'
}

function normalizeExternalEditor(val: unknown): ExternalEditor {
  if (val === 'vscode' || val === 'zed' || val === 'windsurf') return val
  return 'cursor'
}

function normalizeNotificationSound(val: unknown): NotificationSound {
  if (val === 'glass' || val === 'muted') return val
  return 'chime'
}

function normalizeAutoCompactThreshold(val: unknown): AutoCompactThreshold {
  if (val === 0 || val === 75 || val === 80 || val === 90) return val
  return 80
}

function normalizeBoolean(val: unknown, fallback: boolean): boolean {
  return typeof val === 'boolean' ? val : fallback
}

export function normalizeSettings(
  raw: unknown,
  fallbackRepo = '',
  fallbackTheme: ThemeMode = DEFAULT_SETTINGS.themeMode,
  fallbackEditorAutoSave = DEFAULT_SETTINGS.editorAutoSave
): FlockSettings {
  const parsed =
    raw && typeof raw === 'object' ? (raw as Partial<FlockSettings>) : {}
  return {
    themeMode: normalizeThemeMode(parsed.themeMode, fallbackTheme),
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
    defaultRepoPath:
      typeof parsed.defaultRepoPath === 'string'
        ? parsed.defaultRepoPath
        : fallbackRepo,
    enableCdpByDefault: normalizeBoolean(
      parsed.enableCdpByDefault,
      DEFAULT_SETTINGS.enableCdpByDefault
    ),
    customCommand:
      typeof parsed.customCommand === 'string' ? parsed.customCommand : '',
    chatFontSize: normalizeChatFontSize(parsed.chatFontSize),
    chatFontSyncScale: normalizeBoolean(
      parsed.chatFontSyncScale,
      DEFAULT_SETTINGS.chatFontSyncScale
    ),
    sendShortcut: normalizeSendShortcut(parsed.sendShortcut),
    traceDisplayMode: normalizeTraceDisplayMode(parsed.traceDisplayMode),
    diffCollapsedByDefault: normalizeBoolean(
      parsed.diffCollapsedByDefault,
      DEFAULT_SETTINGS.diffCollapsedByDefault
    ),
    codeShowLineNumbers: normalizeBoolean(
      parsed.codeShowLineNumbers,
      DEFAULT_SETTINGS.codeShowLineNumbers
    ),
    codeWrapLines: normalizeBoolean(
      parsed.codeWrapLines,
      DEFAULT_SETTINGS.codeWrapLines
    ),
    editorAutoSave: normalizeBoolean(
      parsed.editorAutoSave,
      fallbackEditorAutoSave
    ),
    externalEditor: normalizeExternalEditor(parsed.externalEditor),
    autoCleanupWorktree: normalizeBoolean(
      parsed.autoCleanupWorktree,
      DEFAULT_SETTINGS.autoCleanupWorktree
    ),
    notificationsEnabled: normalizeBoolean(
      parsed.notificationsEnabled,
      DEFAULT_SETTINGS.notificationsEnabled
    ),
    notifyBackgroundOnly: normalizeBoolean(
      parsed.notifyBackgroundOnly,
      DEFAULT_SETTINGS.notifyBackgroundOnly
    ),
    notifyOnComplete: normalizeBoolean(
      parsed.notifyOnComplete,
      DEFAULT_SETTINGS.notifyOnComplete
    ),
    notifyOnApproval: normalizeBoolean(
      parsed.notifyOnApproval,
      DEFAULT_SETTINGS.notifyOnApproval
    ),
    notifyOnError: normalizeBoolean(
      parsed.notifyOnError,
      DEFAULT_SETTINGS.notifyOnError
    ),
    notificationSound: normalizeNotificationSound(parsed.notificationSound),
    autoCompactThreshold: normalizeAutoCompactThreshold(
      parsed.autoCompactThreshold
    ),
    autoInjectMemory: normalizeBoolean(
      parsed.autoInjectMemory,
      DEFAULT_SETTINGS.autoInjectMemory
    ),
    confirmDestructiveCmds: normalizeBoolean(
      parsed.confirmDestructiveCmds,
      DEFAULT_SETTINGS.confirmDestructiveCmds
    )
  }
}

function loadSettings(): FlockSettings {
  try {
    const rawV3 = window.localStorage.getItem(SETTINGS_STORAGE_KEY)
    const fallbackRepo = window.localStorage.getItem(REPO_STORAGE_KEY) ?? ''
    const savedTheme = window.localStorage.getItem(THEME_STORAGE_KEY)
    const fallbackTheme: ThemeMode = savedTheme === 'dark' ? 'dark' : 'light'
    const savedAutoSave = window.localStorage.getItem(EDITOR_AUTO_SAVE_KEY)
    const fallbackEditorAutoSave =
      savedAutoSave === '0' ? false : DEFAULT_SETTINGS.editorAutoSave

    if (!rawV3) {
      // One-time migration from v2/v1: preserve runtime/model/repo preferences,
      // and upgrade defaultSandboxMode to 'auto_approve' so headless CLIs can run Shell/Edit tools.
      const rawLegacy =
        window.localStorage.getItem(LEGACY_V2_KEY) ??
        window.localStorage.getItem(LEGACY_V1_KEY)
      if (!rawLegacy) {
        return {
          ...DEFAULT_SETTINGS,
          themeMode: fallbackTheme,
          defaultRepoPath: fallbackRepo,
          editorAutoSave: fallbackEditorAutoSave
        }
      }
      const parsed = JSON.parse(rawLegacy) as Partial<FlockSettings>
      return normalizeSettings(
        {
          ...parsed,
          defaultContextWindow: 0,
          defaultReasoningEffort: 'auto',
          defaultSandboxMode: 'auto_approve'
        },
        fallbackRepo,
        fallbackTheme,
        fallbackEditorAutoSave
      )
    }
    const parsed = JSON.parse(rawV3) as Partial<FlockSettings>
    return normalizeSettings(
      parsed,
      fallbackRepo,
      fallbackTheme,
      fallbackEditorAutoSave
    )
  } catch {
    return { ...DEFAULT_SETTINGS }
  }
}

export function useSettings() {
  const [settings, setSettings] = useState<FlockSettings>(loadSettings)

  useEffect(() => {
    applyChatTypographyCssVars(settings.chatFontSize, settings.chatFontSyncScale)
  }, [settings.chatFontSize, settings.chatFontSyncScale])

  useEffect(() => {
    try {
      window.localStorage.setItem(SETTINGS_STORAGE_KEY, JSON.stringify(settings))
      if (settings.defaultRepoPath.trim()) {
        window.localStorage.setItem(
          REPO_STORAGE_KEY,
          settings.defaultRepoPath.trim()
        )
      }
      window.localStorage.setItem(
        EDITOR_AUTO_SAVE_KEY,
        settings.editorAutoSave ? '1' : '0'
      )
    } catch {
      // ignore storage quota errors
    }
  }, [settings])

  const updateSettings = useCallback((patch: Partial<FlockSettings>) => {
    setSettings((prev) => ({
      ...prev,
      ...patch,
      ...(patch.chatFontSize !== undefined
        ? { chatFontSize: normalizeChatFontSize(patch.chatFontSize) }
        : {})
    }))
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
