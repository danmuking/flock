import React, { useEffect, useState } from 'react'
import {
  Blocks,
  Bot,
  Check,
  Clock,
  Copy,
  Cpu,
  FolderGit2,
  Globe,
  Keyboard,
  Moon,
  Radio,
  RotateCcw,
  Settings,
  Shield,
  SlidersHorizontal,
  Sun,
  Terminal,
  X
} from 'lucide-react'
import type { AgentRuntime } from '../types/protocol'
import type { FlockSettings, PreferredEditor } from '../hooks/useSettings'

interface DaemonSettingsInfo {
  max_concurrency: number
  chrome_available: boolean
  version: string
  auth_required?: boolean
  web_ui_served?: boolean
}

interface SettingsPageProps {
  theme: 'light' | 'dark'
  connected: boolean
  serverUrl: string
  customServerUrl: string
  authToken: string
  settings: FlockSettings
  onChangeTheme: (theme: 'light' | 'dark') => void
  onUpdateSettings: (patch: Partial<FlockSettings>) => void
  onResetSettings: () => void
  onSaveConnection: (serverUrl: string, token: string) => void
  onFetchDaemonSettings: () => Promise<DaemonSettingsInfo>
  onUpdateDaemonSettings: (patch: {
    max_concurrency?: number
  }) => Promise<DaemonSettingsInfo>
  onOpenExtensions: () => void
  onOpenRoutines: () => void
  onClose: () => void
}

type SettingsTab = 'general' | 'agents' | 'orchestration' | 'shortcuts'

const RUNTIMES: { id: AgentRuntime; label: string; desc: string }[] = [
  { id: 'antigravity', label: 'Antigravity', desc: 'Google Antigravity CLI (agy)' },
  { id: 'codebuddy', label: 'CodeBuddy', desc: 'Tencent Cloud CLI (codebuddy)' },
  { id: 'claude_code', label: 'Claude Code', desc: 'Anthropic CLI (claude)' },
  { id: 'codex', label: 'Codex', desc: 'OpenAI CLI (codex)' },
  { id: 'gemini_cli', label: 'Gemini CLI', desc: 'Google CLI (gemini)' },
  { id: 'open_code', label: 'OpenCode', desc: 'OpenCode CLI (opencode)' },
  { id: 'aider', label: 'Aider', desc: 'Aider CLI (aider)' },
  { id: 'shell', label: 'Shell', desc: 'Interactive local shell ($SHELL)' }
]

const EDITORS: { id: PreferredEditor; label: string }[] = [
  { id: 'auto', label: 'Auto-detect (Cursor / VS Code / Zed)' },
  { id: 'cursor', label: 'Cursor' },
  { id: 'code', label: 'VS Code' },
  { id: 'zed', label: 'Zed' }
]

const SHORTCUTS: { keys: string; action: string }[] = [
  { keys: '⌘N', action: 'New Bot canvas & focus Bot Name' },
  { keys: '⌘K', action: 'Open Command Palette' },
  { keys: '⌘,', action: 'Open / Close Settings' },
  { keys: '⌘Enter', action: 'Dispatch Bot or send follow-up prompt' },
  { keys: '@', action: 'Mention @file, @skill, @bot, @diff, or @errors' },
  { keys: 'Esc', action: 'Close drawers, popovers, or Settings' }
]

export const SettingsPage: React.FC<SettingsPageProps> = ({
  theme,
  connected,
  serverUrl,
  customServerUrl,
  authToken,
  settings,
  onChangeTheme,
  onUpdateSettings,
  onResetSettings,
  onSaveConnection,
  onFetchDaemonSettings,
  onUpdateDaemonSettings,
  onOpenExtensions,
  onOpenRoutines,
  onClose
}) => {
  const [tab, setTab] = useState<SettingsTab>('general')
  const [daemonInfo, setDaemonInfo] = useState<DaemonSettingsInfo | null>(null)
  const [savingConcurrency, setSavingConcurrency] = useState(false)
  const [copiedKey, setCopiedKey] = useState<string | null>(null)
  const [draftServerUrl, setDraftServerUrl] = useState(customServerUrl)
  const [draftToken, setDraftToken] = useState(authToken)
  const [connSaved, setConnSaved] = useState(false)

  useEffect(() => {
    setDraftServerUrl(customServerUrl)
    setDraftToken(authToken)
  }, [customServerUrl, authToken])

  useEffect(() => {
    if (!connected) return
    void onFetchDaemonSettings()
      .then(setDaemonInfo)
      .catch(() => setDaemonInfo(null))
  }, [connected, onFetchDaemonSettings])

  const handleConcurrencyChange = async (next: number) => {
    const clamped = Math.max(1, Math.min(16, next))
    setSavingConcurrency(true)
    try {
      const updated = await onUpdateDaemonSettings({ max_concurrency: clamped })
      setDaemonInfo(updated)
    } finally {
      setSavingConcurrency(false)
    }
  }

  const copyText = (key: string, value: string) => {
    void navigator.clipboard?.writeText(value)
    setCopiedKey(key)
    window.setTimeout(() => setCopiedKey(null), 1500)
  }

  const navItems: {
    id: SettingsTab
    label: string
    icon: React.ReactNode
  }[] = [
    {
      id: 'general',
      label: 'General',
      icon: <SlidersHorizontal className="h-3.5 w-3.5" />
    },
    {
      id: 'agents',
      label: 'Agents & Defaults',
      icon: <Bot className="h-3.5 w-3.5" />
    },
    {
      id: 'orchestration',
      label: 'Orchestration & Core',
      icon: <Cpu className="h-3.5 w-3.5" />
    },
    {
      id: 'shortcuts',
      label: 'Shortcuts',
      icon: <Keyboard className="h-3.5 w-3.5" />
    }
  ]

  return (
    <div className="flex h-full w-full flex-col bg-white dark:bg-[#0B0F17]">
      {/* Top Header */}
      <header className="flex h-12 shrink-0 items-center justify-between border-b border-slate-200/80 px-5 dark:border-white/8">
        <div className="flex items-center gap-2">
          <Settings className="h-4 w-4 text-blue-600 dark:text-blue-400" />
          <h1 className="text-sm font-semibold tracking-tight text-slate-900 dark:text-slate-100">
            Settings
          </h1>
          <span className="rounded-md bg-slate-100 px-1.5 py-0.5 text-[10px] font-medium text-slate-500 dark:bg-white/8 dark:text-slate-400">
            Flock ADE
          </span>
        </div>

        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={onResetSettings}
            className="flex items-center gap-1 rounded-lg border border-slate-200/90 bg-white px-2.5 py-1 text-[11px] font-medium text-slate-600 transition-colors hover:border-blue-300 hover:text-blue-700 dark:border-white/10 dark:bg-white/5 dark:text-slate-400 dark:hover:text-blue-300"
            title="Reset preferences to defaults"
          >
            <RotateCcw className="h-3 w-3" />
            Reset Defaults
          </button>
          <button
            type="button"
            onClick={onClose}
            className="flex h-7 w-7 items-center justify-center rounded-lg border border-slate-200/90 text-slate-500 transition-colors hover:border-blue-300 hover:text-blue-700 dark:border-white/10 dark:text-slate-400 dark:hover:text-blue-300"
            title="Close Settings (Esc)"
          >
            <X className="h-3.5 w-3.5" />
          </button>
        </div>
      </header>

      {/* Body: Left Category Nav + Right Settings Content */}
      <div className="flex min-h-0 flex-1 overflow-hidden">
        <nav className="flex w-52 shrink-0 flex-col gap-1 border-r border-slate-200/80 bg-[#F6F8FB]/70 p-3 dark:border-white/8 dark:bg-[#0E1117]/60">
          {navItems.map((item) => {
            const active = tab === item.id
            return (
              <button
                key={item.id}
                type="button"
                onClick={() => setTab(item.id)}
                className={`flex items-center gap-2 rounded-lg px-3 py-2 text-left text-xs font-medium transition-colors ${
                  active
                    ? 'bg-blue-50 text-blue-700 dark:bg-blue-500/15 dark:text-blue-300'
                    : 'text-slate-600 hover:bg-slate-200/50 hover:text-slate-900 dark:text-slate-400 dark:hover:bg-white/5 dark:hover:text-slate-100'
                }`}
              >
                <span
                  className={
                    active
                      ? 'text-blue-600 dark:text-blue-400'
                      : 'text-slate-400 dark:text-slate-500'
                  }
                >
                  {item.icon}
                </span>
                {item.label}
              </button>
            )
          })}

          <div className="mt-4 border-t border-slate-200/80 pt-3 dark:border-white/8">
            <div className="px-3 pb-1.5 text-[10px] font-medium uppercase tracking-wider text-slate-400 dark:text-slate-500">
              Extensions
            </div>
            <button
              type="button"
              onClick={onOpenExtensions}
              className="flex w-full items-center gap-2 rounded-lg px-3 py-1.5 text-left text-xs text-slate-600 hover:bg-slate-200/50 hover:text-slate-900 dark:text-slate-400 dark:hover:bg-white/5 dark:hover:text-slate-100"
            >
              <Blocks className="h-3.5 w-3.5 text-blue-600 dark:text-blue-400" />
              MCP &amp; Skills
            </button>
            <button
              type="button"
              onClick={onOpenRoutines}
              className="flex w-full items-center gap-2 rounded-lg px-3 py-1.5 text-left text-xs text-slate-600 hover:bg-slate-200/50 hover:text-slate-900 dark:text-slate-400 dark:hover:bg-white/5 dark:hover:text-slate-100"
            >
              <Clock className="h-3.5 w-3.5 text-blue-600 dark:text-blue-400" />
              Scheduled Routines
            </button>
          </div>
        </nav>

        {/* Main Content Panel */}
        <div className="flex-1 overflow-y-auto p-6">
          <div className="mx-auto flex max-w-2xl flex-col gap-6">
            {tab === 'general' && (
              <>
                <section className="flex flex-col gap-3">
                  <div>
                    <h2 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
                      Appearance
                    </h2>
                    <p className="text-xs text-slate-500 dark:text-slate-400">
                      Choose your workspace surface theme.
                    </p>
                  </div>

                  <div className="grid grid-cols-2 gap-3">
                    <button
                      type="button"
                      onClick={() => onChangeTheme('light')}
                      className={`flex items-center gap-3 rounded-xl border p-3.5 text-left transition-all ${
                        theme === 'light'
                          ? 'border-blue-600 bg-blue-50/50 ring-1 ring-blue-600/20 dark:border-blue-500 dark:bg-blue-500/10'
                          : 'border-slate-200/90 bg-white hover:border-blue-300 dark:border-white/10 dark:bg-slate-900/50'
                      }`}
                    >
                      <div className="flex h-9 w-9 items-center justify-center rounded-lg border border-slate-200 bg-[#F6F8FB] text-blue-600">
                        <Sun className="h-4 w-4" />
                      </div>
                      <div>
                        <div className="text-xs font-semibold text-slate-900 dark:text-slate-100">
                          Light (Cool Slate)
                        </div>
                        <div className="text-[11px] text-slate-500 dark:text-slate-400">
                          Clean white canvas + cobalt accent
                        </div>
                      </div>
                    </button>

                    <button
                      type="button"
                      onClick={() => onChangeTheme('dark')}
                      className={`flex items-center gap-3 rounded-xl border p-3.5 text-left transition-all ${
                        theme === 'dark'
                          ? 'border-blue-600 bg-blue-50/50 ring-1 ring-blue-600/20 dark:border-blue-500 dark:bg-blue-500/10'
                          : 'border-slate-200/90 bg-white hover:border-blue-300 dark:border-white/10 dark:bg-slate-900/50'
                      }`}
                    >
                      <div className="flex h-9 w-9 items-center justify-center rounded-lg border border-slate-700 bg-[#0E1117] text-blue-400">
                        <Moon className="h-4 w-4" />
                      </div>
                      <div>
                        <div className="text-xs font-semibold text-slate-900 dark:text-slate-100">
                          Dark (Deep Slate)
                        </div>
                        <div className="text-[11px] text-slate-500 dark:text-slate-400">
                          Low-glare dark workspace
                        </div>
                      </div>
                    </button>
                  </div>
                </section>

                <section className="flex flex-col gap-3 border-t border-slate-200/80 pt-5 dark:border-white/8">
                  <div>
                    <h2 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
                      Workspace &amp; External Editor
                    </h2>
                    <p className="text-xs text-slate-500 dark:text-slate-400">
                      Default repository path for new Bots and preferred external
                      IDE when clicking Open in IDE.
                    </p>
                  </div>

                  <div className="flex flex-col gap-3 rounded-xl border border-slate-200/90 bg-[#F6F8FB]/60 p-4 dark:border-white/10 dark:bg-slate-900/40">
                    <label className="flex flex-col gap-1.5">
                      <span className="flex items-center gap-1.5 text-xs font-medium text-slate-700 dark:text-slate-300">
                        <FolderGit2 className="h-3.5 w-3.5 text-blue-600 dark:text-blue-400" />
                        Default Git Repository Path
                      </span>
                      <input
                        value={settings.defaultRepoPath}
                        onChange={(e) =>
                          onUpdateSettings({ defaultRepoPath: e.target.value })
                        }
                        placeholder="/path/to/your/git/repo (defaults to daemon cwd)"
                        className="rounded-lg border border-slate-200 bg-white px-3 py-2 font-mono text-xs text-slate-900 placeholder:text-slate-400 focus:border-blue-500 focus:outline-none dark:border-white/10 dark:bg-slate-950 dark:text-slate-100"
                      />
                    </label>

                    <label className="flex flex-col gap-1.5">
                      <span className="text-xs font-medium text-slate-700 dark:text-slate-300">
                        Preferred External Editor
                      </span>
                      <select
                        value={settings.preferredEditor}
                        onChange={(e) =>
                          onUpdateSettings({
                            preferredEditor: e.target.value as PreferredEditor
                          })
                        }
                        className="rounded-lg border border-slate-200 bg-white px-3 py-2 text-xs text-slate-800 focus:border-blue-500 focus:outline-none dark:border-white/10 dark:bg-slate-950 dark:text-slate-200"
                      >
                        {EDITORS.map((ed) => (
                          <option key={ed.id} value={ed.id}>
                            {ed.label}
                          </option>
                        ))}
                      </select>
                    </label>
                  </div>
                </section>
              </>
            )}

            {tab === 'agents' && (
              <>
                <section className="flex flex-col gap-3">
                  <div>
                    <h2 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
                      Default Agent Runtime
                    </h2>
                    <p className="text-xs text-slate-500 dark:text-slate-400">
                      Selected automatically when dispatching a new Bot or
                      creating a Scheduled Routine.
                    </p>
                  </div>

                  <div className="grid grid-cols-2 gap-2.5">
                    {RUNTIMES.map((rt) => {
                      const active = settings.defaultRuntime === rt.id
                      return (
                        <button
                          key={rt.id}
                          type="button"
                          onClick={() =>
                            onUpdateSettings({ defaultRuntime: rt.id })
                          }
                          className={`flex flex-col gap-0.5 rounded-xl border p-3 text-left transition-all ${
                            active
                              ? 'border-blue-600 bg-blue-50/50 ring-1 ring-blue-600/20 dark:border-blue-500 dark:bg-blue-500/10'
                              : 'border-slate-200/90 bg-white hover:border-blue-300 dark:border-white/10 dark:bg-slate-900/50'
                          }`}
                        >
                          <div className="flex items-center justify-between">
                            <span className="text-xs font-semibold text-slate-900 dark:text-slate-100">
                              {rt.label}
                            </span>
                            {active && (
                              <Check className="h-3.5 w-3.5 text-blue-600 dark:text-blue-400" />
                            )}
                          </div>
                          <span className="text-[11px] text-slate-500 dark:text-slate-400">
                            {rt.desc}
                          </span>
                        </button>
                      )
                    })}
                  </div>
                </section>

                <section className="flex flex-col gap-3 border-t border-slate-200/80 pt-5 dark:border-white/8">
                  <div>
                    <h2 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
                      Security &amp; Execution Defaults
                    </h2>
                    <p className="text-xs text-slate-500 dark:text-slate-400">
                      Control default OS sandboxing, browser perception, and CLI
                      command overrides.
                    </p>
                  </div>

                  <div className="flex flex-col gap-3 rounded-xl border border-slate-200/90 bg-[#F6F8FB]/60 p-4 dark:border-white/10 dark:bg-slate-900/40">
                    <div className="flex items-center justify-between gap-4">
                      <div className="flex items-start gap-2.5">
                        <Shield className="mt-0.5 h-4 w-4 text-blue-600 dark:text-blue-400" />
                        <div>
                          <div className="text-xs font-medium text-slate-900 dark:text-slate-100">
                            Strict OS Sandbox by Default
                          </div>
                          <div className="text-[11px] text-slate-500 dark:text-slate-400">
                            Confine Bot file writes to its isolated Git worktree
                            using Seatbelt / Bubblewrap.
                          </div>
                        </div>
                      </div>
                      <button
                        type="button"
                        onClick={() =>
                          onUpdateSettings({
                            defaultSandboxMode:
                              settings.defaultSandboxMode === 'strict'
                                ? 'standard'
                                : 'strict'
                          })
                        }
                        className={`relative h-5 w-9 shrink-0 rounded-full transition-colors ${
                          settings.defaultSandboxMode === 'strict'
                            ? 'bg-blue-600'
                            : 'bg-slate-300 dark:bg-slate-700'
                        }`}
                      >
                        <span
                          className={`absolute top-0.5 left-0.5 h-4 w-4 rounded-full bg-white shadow-xs transition-transform ${
                            settings.defaultSandboxMode === 'strict'
                              ? 'translate-x-4'
                              : 'translate-x-0'
                          }`}
                        />
                      </button>
                    </div>

                    <div className="flex items-center justify-between gap-4 border-t border-slate-200/70 pt-3 dark:border-white/8">
                      <div className="flex items-start gap-2.5">
                        <Globe className="mt-0.5 h-4 w-4 text-blue-600 dark:text-blue-400" />
                        <div>
                          <div className="text-xs font-medium text-slate-900 dark:text-slate-100">
                            Enable Headless Browser Preview (CDP)
                          </div>
                          <div className="text-[11px] text-slate-500 dark:text-slate-400">
                            Attach live Chromium screencast &amp; visual
                            annotation when a Preview URL is set.
                          </div>
                        </div>
                      </div>
                      <button
                        type="button"
                        onClick={() =>
                          onUpdateSettings({
                            enableCdpByDefault: !settings.enableCdpByDefault
                          })
                        }
                        className={`relative h-5 w-9 shrink-0 rounded-full transition-colors ${
                          settings.enableCdpByDefault
                            ? 'bg-blue-600'
                            : 'bg-slate-300 dark:bg-slate-700'
                        }`}
                      >
                        <span
                          className={`absolute top-0.5 left-0.5 h-4 w-4 rounded-full bg-white shadow-xs transition-transform ${
                            settings.enableCdpByDefault
                              ? 'translate-x-4'
                              : 'translate-x-0'
                          }`}
                        />
                      </button>
                    </div>

                    <label className="flex flex-col gap-1.5 border-t border-slate-200/70 pt-3 dark:border-white/8">
                      <span className="flex items-center gap-1.5 text-xs font-medium text-slate-700 dark:text-slate-300">
                        <Terminal className="h-3.5 w-3.5 text-blue-600 dark:text-blue-400" />
                        Custom CLI Command Override (optional)
                      </span>
                      <input
                        value={settings.customCommand}
                        onChange={(e) =>
                          onUpdateSettings({ customCommand: e.target.value })
                        }
                        placeholder="Leave empty to use default binary (e.g. claude, codex, gemini)"
                        className="rounded-lg border border-slate-200 bg-white px-3 py-2 font-mono text-xs text-slate-900 placeholder:text-slate-400 focus:border-blue-500 focus:outline-none dark:border-white/10 dark:bg-slate-950 dark:text-slate-100"
                      />
                    </label>
                  </div>
                </section>
              </>
            )}

            {tab === 'orchestration' && (
              <>
                <section className="flex flex-col gap-3">
                  <div>
                    <h2 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
                      Parallel Execution Queue
                    </h2>
                    <p className="text-xs text-slate-500 dark:text-slate-400">
                      Limit how many Bots run concurrently on this machine.
                      Additional Bots queue automatically in FIFO order.
                    </p>
                  </div>

                  <div className="flex items-center justify-between rounded-xl border border-slate-200/90 bg-[#F6F8FB]/60 p-4 dark:border-white/10 dark:bg-slate-900/40">
                    <div>
                      <div className="text-xs font-semibold text-slate-900 dark:text-slate-100">
                        Max Concurrent Bots
                      </div>
                      <div className="text-[11px] text-slate-500 dark:text-slate-400">
                        Applied live to the Rust core daemon (1 – 16).
                      </div>
                    </div>

                    <div className="flex items-center gap-2">
                      <button
                        type="button"
                        disabled={
                          !connected ||
                          savingConcurrency ||
                          (daemonInfo?.max_concurrency ?? 4) <= 1
                        }
                        onClick={() =>
                          void handleConcurrencyChange(
                            (daemonInfo?.max_concurrency ?? 4) - 1
                          )
                        }
                        className="flex h-7 w-7 items-center justify-center rounded-lg border border-slate-200 bg-white text-sm font-medium text-slate-700 hover:border-blue-300 hover:text-blue-700 disabled:opacity-40 dark:border-white/10 dark:bg-slate-950 dark:text-slate-200"
                      >
                        -
                      </button>
                      <span className="w-8 text-center font-mono text-sm font-semibold text-slate-900 dark:text-slate-100">
                        {daemonInfo?.max_concurrency ?? '—'}
                      </span>
                      <button
                        type="button"
                        disabled={
                          !connected ||
                          savingConcurrency ||
                          (daemonInfo?.max_concurrency ?? 4) >= 16
                        }
                        onClick={() =>
                          void handleConcurrencyChange(
                            (daemonInfo?.max_concurrency ?? 4) + 1
                          )
                        }
                        className="flex h-7 w-7 items-center justify-center rounded-lg border border-slate-200 bg-white text-sm font-medium text-slate-700 hover:border-blue-300 hover:text-blue-700 disabled:opacity-40 dark:border-white/10 dark:bg-slate-950 dark:text-slate-200"
                      >
                        +
                      </button>
                    </div>
                  </div>
                </section>

                <section className="flex flex-col gap-3 border-t border-slate-200/80 pt-5 dark:border-white/8">
                  <div>
                    <h2 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
                      Rust Core Daemon &amp; Endpoints
                    </h2>
                    <p className="text-xs text-slate-500 dark:text-slate-400">
                      Local orchestration engine status and MCP server endpoint
                      for external agents.
                    </p>
                  </div>

                  <div className="flex flex-col gap-2.5 rounded-xl border border-slate-200/90 bg-[#F6F8FB]/60 p-4 dark:border-white/10 dark:bg-slate-900/40">
                    <div className="flex items-center justify-between text-xs">
                      <span className="flex items-center gap-2 font-medium text-slate-700 dark:text-slate-300">
                        <Radio
                          className={`h-3.5 w-3.5 ${
                            connected
                              ? 'text-emerald-500'
                              : 'text-rose-500'
                          }`}
                        />
                        Status
                      </span>
                      <span className="font-mono text-[11px] text-slate-600 dark:text-slate-400">
                        {connected
                          ? `Connected · v${daemonInfo?.version ?? '0.2.0'}`
                          : 'Offline'}
                      </span>
                    </div>

                    <div className="flex items-center justify-between text-xs">
                      <span className="font-medium text-slate-700 dark:text-slate-300">
                        Headless Chromium (CDP)
                      </span>
                      <span className="font-mono text-[11px] text-slate-600 dark:text-slate-400">
                        {daemonInfo
                          ? daemonInfo.chrome_available
                            ? 'Available'
                            : 'Not detected'
                          : '—'}
                      </span>
                    </div>

                    {[
                      {
                        key: 'http',
                        label: 'REST API',
                        value: serverUrl
                      },
                      {
                        key: 'mcp',
                        label: 'MCP Server',
                        value: `${serverUrl}/mcp`
                      },
                      {
                        key: 'ws',
                        label: 'WebSocket Stream',
                        value: `${serverUrl.replace(/^http/i, 'ws')}/ws`
                      }
                    ].map((ep) => (
                      <div
                        key={ep.key}
                        className="flex items-center justify-between border-t border-slate-200/70 pt-2.5 text-xs dark:border-white/8"
                      >
                        <span className="text-slate-600 dark:text-slate-400">
                          {ep.label}
                        </span>
                        <div className="flex items-center gap-1.5">
                          <code className="rounded bg-white px-2 py-0.5 font-mono text-[11px] text-slate-700 dark:bg-slate-950 dark:text-slate-300">
                            {ep.value}
                          </code>
                          <button
                            type="button"
                            onClick={() => copyText(ep.key, ep.value)}
                            className="flex h-6 w-6 items-center justify-center rounded-md border border-slate-200 bg-white text-slate-500 hover:border-blue-300 hover:text-blue-700 dark:border-white/10 dark:bg-slate-950 dark:text-slate-400"
                            title="Copy URL"
                          >
                            {copiedKey === ep.key ? (
                              <Check className="h-3 w-3 text-emerald-600" />
                            ) : (
                              <Copy className="h-3 w-3" />
                            )}
                          </button>
                        </div>
                      </div>
                    ))}
                  </div>
                </section>

                <section className="flex flex-col gap-3 border-t border-slate-200/80 pt-5 dark:border-white/8">
                  <div>
                    <h2 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
                      Remote Server Connection
                    </h2>
                    <p className="text-xs text-slate-500 dark:text-slate-400">
                      Connect this UI to a self-hosted remote Flock server. Leave
                      Server URL empty to auto-detect same-origin or local
                      daemon.
                    </p>
                  </div>

                  <div className="flex flex-col gap-3 rounded-xl border border-slate-200/90 bg-[#F6F8FB]/60 p-4 dark:border-white/10 dark:bg-slate-900/40">
                    <label className="flex flex-col gap-1.5">
                      <span className="text-xs font-medium text-slate-700 dark:text-slate-300">
                        Remote Server URL (optional)
                      </span>
                      <input
                        value={draftServerUrl}
                        onChange={(e) => setDraftServerUrl(e.target.value)}
                        placeholder={`Auto (${serverUrl})`}
                        className="rounded-lg border border-slate-200 bg-white px-3 py-2 font-mono text-xs text-slate-900 placeholder:text-slate-400 focus:border-blue-500 focus:outline-none dark:border-white/10 dark:bg-slate-950 dark:text-slate-100"
                      />
                    </label>

                    <label className="flex flex-col gap-1.5">
                      <span className="text-xs font-medium text-slate-700 dark:text-slate-300">
                        Access Token (FLOCK_AUTH_TOKEN)
                      </span>
                      <input
                        type="password"
                        value={draftToken}
                        onChange={(e) => setDraftToken(e.target.value)}
                        placeholder="Leave empty if server has no token"
                        className="rounded-lg border border-slate-200 bg-white px-3 py-2 font-mono text-xs text-slate-900 placeholder:text-slate-400 focus:border-blue-500 focus:outline-none dark:border-white/10 dark:bg-slate-950 dark:text-slate-100"
                      />
                    </label>

                    <div className="flex items-center justify-end gap-2 pt-1">
                      {connSaved && (
                        <span className="text-[11px] font-medium text-emerald-600 dark:text-emerald-400">
                          Reconnecting…
                        </span>
                      )}
                      <button
                        type="button"
                        onClick={() => {
                          onSaveConnection(draftServerUrl, draftToken)
                          setConnSaved(true)
                          window.setTimeout(() => setConnSaved(false), 2000)
                        }}
                        className="rounded-lg bg-blue-600 px-3 py-1.5 text-xs font-medium text-white shadow-xs transition-colors hover:bg-blue-700 dark:bg-blue-500 dark:hover:bg-blue-400"
                      >
                        Save &amp; Reconnect
                      </button>
                    </div>
                  </div>
                </section>
              </>
            )}

            {tab === 'shortcuts' && (
              <section className="flex flex-col gap-3">
                <div>
                  <h2 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
                    Keyboard Shortcuts
                  </h2>
                  <p className="text-xs text-slate-500 dark:text-slate-400">
                    Navigate parallel Bots and dispatch tasks without leaving
                    the keyboard.
                  </p>
                </div>

                <div className="overflow-hidden rounded-xl border border-slate-200/90 dark:border-white/10">
                  {SHORTCUTS.map((sc, idx) => (
                    <div
                      key={sc.keys}
                      className={`flex items-center justify-between px-4 py-2.5 text-xs ${
                        idx > 0
                          ? 'border-t border-slate-200/70 dark:border-white/8'
                          : ''
                      } bg-white dark:bg-slate-900/40`}
                    >
                      <span className="text-slate-700 dark:text-slate-300">
                        {sc.action}
                      </span>
                      <kbd className="rounded-md border border-slate-200 bg-[#F6F8FB] px-2 py-0.5 font-mono text-[11px] font-medium text-slate-600 dark:border-white/10 dark:bg-slate-950 dark:text-slate-300">
                        {sc.keys}
                      </kbd>
                    </div>
                  ))}
                </div>
              </section>
            )}
          </div>
        </div>
      </div>
    </div>
  )
}
