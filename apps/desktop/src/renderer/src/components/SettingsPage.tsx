import React, { useCallback, useEffect, useState } from 'react'
import {
  Bot,
  Check,
  Clock,
  Copy,
  Cpu,
  ExternalLink,
  FolderGit2,
  Globe,
  Keyboard,
  Moon,
  Plug,
  Plus,
  Radio,
  RefreshCw,
  RotateCcw,
  Settings,
  Shield,
  SlidersHorizontal,
  Sparkles,
  Sun,
  Terminal,
  Trash2,
  X
} from 'lucide-react'
import type {
  AgentRuntime,
  CreateMcpServerRequest,
  CreateSkillRequest,
  McpServerConfig,
  RuntimeInfo,
  SkillConfig
} from '../types/protocol'
import type { FlockSettings } from '../hooks/useSettings'
import { getModelsForRuntime } from '../utils/models'

interface DaemonSettingsInfo {
  max_concurrency: number
  chrome_available: boolean
  version: string
  auth_required?: boolean
  web_ui_served?: boolean
}

export type SettingsTab =
  | 'general'
  | 'agents'
  | 'mcp'
  | 'skills'
  | 'orchestration'
  | 'shortcuts'

interface SettingsPageProps {
  open: boolean
  initialTab?: SettingsTab
  theme: 'light' | 'dark'
  connected: boolean
  serverUrl: string
  customServerUrl: string
  authToken: string
  runtimes: RuntimeInfo[]
  settings: FlockSettings
  onChangeTheme: (theme: 'light' | 'dark') => void
  onUpdateSettings: (patch: Partial<FlockSettings>) => void
  onResetSettings: () => void
  onSaveConnection: (serverUrl: string, token: string) => void
  onRefreshRuntimes: () => Promise<void>
  onFetchDaemonSettings: () => Promise<DaemonSettingsInfo>
  onUpdateDaemonSettings: (patch: {
    max_concurrency?: number
  }) => Promise<DaemonSettingsInfo>
  onFetchMcpServers: () => Promise<McpServerConfig[]>
  onCreateMcpServer: (req: CreateMcpServerRequest) => Promise<McpServerConfig>
  onToggleMcpServer: (id: string, enabled: boolean) => Promise<McpServerConfig>
  onDeleteMcpServer: (id: string) => Promise<void>
  onFetchSkills: () => Promise<SkillConfig[]>
  onCreateSkill: (req: CreateSkillRequest) => Promise<SkillConfig>
  onToggleSkill: (id: string, enabled: boolean) => Promise<SkillConfig>
  onDeleteSkill: (id: string) => Promise<void>
  onSkillsChanged: (skills: SkillConfig[]) => void
  onOpenRoutines: () => void
  onClose: () => void
}

const FALLBACK_RUNTIMES: RuntimeInfo[] = [
  { id: 'antigravity', label: 'Antigravity', description: 'Google Antigravity CLI', binary: 'agy', installed: false, install_cmd: 'https://antigravity.google/', docs_url: 'https://antigravity.google/' },
  { id: 'codebuddy', label: 'CodeBuddy', description: 'Tencent Cloud CodeBuddy CLI', binary: 'codebuddy', installed: false, install_cmd: 'npm install -g @tencent-ai/codebuddy-code', docs_url: 'https://www.codebuddy.ai/cli' },
  { id: 'cursor_cli', label: 'Cursor CLI', description: 'Cursor Agent CLI', binary: 'cursor-agent', installed: false, install_cmd: 'curl https://cursor.com/install -fsS | bash', docs_url: 'https://cursor.com/cli' },
  { id: 'claude_code', label: 'Claude Code', description: 'Anthropic Claude Code CLI', binary: 'claude', installed: false, install_cmd: 'npm install -g @anthropic-ai/claude-code', docs_url: 'https://docs.anthropic.com/en/docs/claude-code' },
  { id: 'codex', label: 'Codex', description: 'OpenAI Codex CLI', binary: 'codex', installed: false, install_cmd: 'npm install -g @openai/codex', docs_url: 'https://github.com/openai/codex' },
  { id: 'gemini_cli', label: 'Gemini CLI', description: 'Google Gemini CLI', binary: 'gemini', installed: false, install_cmd: 'npm install -g @google/gemini-cli', docs_url: 'https://github.com/google-gemini/gemini-cli' },
  { id: 'open_code', label: 'OpenCode', description: 'OpenCode terminal coding agent', binary: 'opencode', installed: false, install_cmd: 'curl -fsSL https://opencode.ai/install | bash', docs_url: 'https://opencode.ai' },
  { id: 'aider', label: 'Aider', description: 'AI pair programming in your terminal', binary: 'aider', installed: false, install_cmd: 'python3 -m pip install -U aider-install && aider-install', docs_url: 'https://aider.chat' },
  { id: 'shell', label: 'Shell', description: 'Interactive local shell', binary: 'bash', installed: true }
]

const SHORTCUTS: { keys: string; action: string }[] = [
  { keys: '⌘N', action: 'Open New Bot configuration modal' },
  { keys: '⌘K', action: 'Open Command Palette' },
  { keys: '⌘,', action: 'Open / Close Settings (incl. MCP & Skills)' },
  { keys: '⌘Enter', action: 'Send prompt to active Bot' },
  { keys: '@', action: 'Mention @file, @skill, @bot, @diff, or @errors' },
  { keys: 'Esc', action: 'Close modals, popovers, or Settings' }
]

export const SettingsPage: React.FC<SettingsPageProps> = ({
  open,
  initialTab = 'general',
  theme,
  connected,
  serverUrl,
  customServerUrl,
  authToken,
  runtimes,
  settings,
  onChangeTheme,
  onUpdateSettings,
  onResetSettings,
  onSaveConnection,
  onRefreshRuntimes,
  onFetchDaemonSettings,
  onUpdateDaemonSettings,
  onFetchMcpServers,
  onCreateMcpServer,
  onToggleMcpServer,
  onDeleteMcpServer,
  onFetchSkills,
  onCreateSkill,
  onToggleSkill,
  onDeleteSkill,
  onSkillsChanged,
  onOpenRoutines,
  onClose
}) => {
  const [tab, setTab] = useState<SettingsTab>(initialTab)
  const [daemonInfo, setDaemonInfo] = useState<DaemonSettingsInfo | null>(null)
  const [savingConcurrency, setSavingConcurrency] = useState(false)
  const [refreshingRuntimes, setRefreshingRuntimes] = useState(false)
  const [copiedKey, setCopiedKey] = useState<string | null>(null)
  const [draftServerUrl, setDraftServerUrl] = useState(customServerUrl)
  const [draftToken, setDraftToken] = useState(authToken)
  const [connSaved, setConnSaved] = useState(false)

  // MCP Servers & Skills state (consolidated inside Settings)
  const [mcpServers, setMcpServers] = useState<McpServerConfig[]>([])
  const [skills, setSkills] = useState<SkillConfig[]>([])
  const [mcpName, setMcpName] = useState('')
  const [mcpTransport, setMcpTransport] = useState<'stdio' | 'http'>('stdio')
  const [mcpCommand, setMcpCommand] = useState('npx')
  const [mcpArgs, setMcpArgs] = useState('')
  const [mcpUrl, setMcpUrl] = useState('')
  const [skillName, setSkillName] = useState('')
  const [skillDesc, setSkillDesc] = useState('')
  const [skillInstructions, setSkillInstructions] = useState('')
  const [extBusy, setExtBusy] = useState(false)

  const runtimeList = runtimes.length > 0 ? runtimes : FALLBACK_RUNTIMES
  const installedRuntimes = runtimeList.filter((r) => r.installed)
  const availableRuntimes = runtimeList.filter((r) => !r.installed)

  const loadExtensions = useCallback(async () => {
    if (!connected) return
    const [mcpList, skillList] = await Promise.all([
      onFetchMcpServers(),
      onFetchSkills()
    ])
    setMcpServers(mcpList)
    setSkills(skillList)
    onSkillsChanged(skillList)
  }, [connected, onFetchMcpServers, onFetchSkills, onSkillsChanged])

  useEffect(() => {
    if (open) {
      setTab(initialTab)
      void loadExtensions()
    }
  }, [open, initialTab, loadExtensions])

  const handleAddMcp = async (e: React.FormEvent) => {
    e.preventDefault()
    if (!mcpName.trim() || extBusy) return
    setExtBusy(true)
    try {
      await onCreateMcpServer({
        name: mcpName.trim(),
        transport: mcpTransport,
        command: mcpTransport === 'stdio' ? mcpCommand.trim() : undefined,
        args:
          mcpTransport === 'stdio'
            ? mcpArgs
                .trim()
                .split(/\s+/)
                .filter(Boolean)
            : [],
        url: mcpTransport === 'http' ? mcpUrl.trim() : undefined
      })
      setMcpName('')
      setMcpArgs('')
      setMcpUrl('')
      await loadExtensions()
    } finally {
      setExtBusy(false)
    }
  }

  const handleAddSkill = async (e: React.FormEvent) => {
    e.preventDefault()
    if (!skillName.trim() || !skillInstructions.trim() || extBusy) return
    setExtBusy(true)
    try {
      await onCreateSkill({
        name: skillName.trim(),
        description: skillDesc.trim() || 'Custom skill',
        instructions: skillInstructions.trim()
      })
      setSkillName('')
      setSkillDesc('')
      setSkillInstructions('')
      await loadExtensions()
    } finally {
      setExtBusy(false)
    }
  }

  const handleRefreshRuntimes = async () => {
    setRefreshingRuntimes(true)
    try {
      await onRefreshRuntimes()
    } finally {
      window.setTimeout(() => setRefreshingRuntimes(false), 300)
    }
  }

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
    badge?: number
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
      id: 'mcp',
      label: 'MCP Servers',
      badge: mcpServers.length,
      icon: <Plug className="h-3.5 w-3.5" />
    },
    {
      id: 'skills',
      label: 'Skills',
      badge: skills.length,
      icon: <Sparkles className="h-3.5 w-3.5" />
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

  if (!open) return null

  return (
    <div
      onClick={onClose}
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/30 p-4 backdrop-blur-[2px] dark:bg-black/70"
    >
      <div
        onClick={(e) => e.stopPropagation()}
        className="flex h-[600px] max-h-[84vh] w-full max-w-[820px] flex-col overflow-hidden rounded-2xl border border-black/[0.09] bg-white shadow-2xl dark:border-white/[0.09] dark:bg-[#0F0F12]"
      >
        {/* Top Header */}
        <header className="flex h-12 shrink-0 items-center justify-between border-b border-black/[0.06] px-5 dark:border-white/[0.06]">
          <div className="flex items-center gap-2">
            <Settings className="h-4 w-4 text-neutral-500 dark:text-neutral-400" />
            <h1 className="text-sm font-medium tracking-tight text-neutral-950 dark:text-neutral-100">
              Settings
            </h1>
          </div>

          <div className="flex items-center gap-1.5">
            <button
              type="button"
              onClick={onResetSettings}
              className="flex items-center gap-1 rounded-md px-2.5 py-1 text-[11px] font-medium text-neutral-500 transition-colors hover:bg-black/[0.05] hover:text-neutral-950 dark:text-neutral-400 dark:hover:bg-white/[0.06] dark:hover:text-neutral-100"
              title="Reset preferences to defaults"
            >
              <RotateCcw className="h-3 w-3" />
              Reset Defaults
            </button>
            <button
              type="button"
              onClick={onClose}
              className="flex h-7 w-7 items-center justify-center rounded-md text-neutral-500 transition-colors hover:bg-black/[0.05] hover:text-neutral-950 dark:text-neutral-400 dark:hover:bg-white/[0.06] dark:hover:text-neutral-100"
              title="Close Settings (Esc)"
            >
              <X className="h-3.5 w-3.5" />
            </button>
          </div>
        </header>

        {/* Body: Left Category Nav + Right Settings Content */}
        <div className="flex min-h-0 flex-1 overflow-hidden">
          <nav className="flex w-48 shrink-0 flex-col gap-0.5 border-r border-black/[0.06] bg-[#FAFAFA] p-2.5 dark:border-white/[0.06] dark:bg-[#0B0B0E]">
            {navItems.map((item) => {
              const active = tab === item.id
              return (
                <button
                  key={item.id}
                  type="button"
                  onClick={() => setTab(item.id)}
                  className={`flex items-center justify-between gap-2 rounded-lg px-2.5 py-1.5 text-left text-xs font-medium transition-colors ${
                    active
                      ? 'bg-black/[0.06] text-neutral-950 dark:bg-white/[0.08] dark:text-neutral-50'
                      : 'text-neutral-500 hover:bg-black/[0.035] hover:text-neutral-900 dark:text-neutral-400 dark:hover:bg-white/[0.05] dark:hover:text-neutral-100'
                  }`}
                >
                  <span className="flex items-center gap-2">
                    <span className={active ? 'opacity-100' : 'opacity-60'}>
                      {item.icon}
                    </span>
                    {item.label}
                  </span>
                  {typeof item.badge === 'number' && item.badge > 0 && (
                    <span className="rounded bg-black/[0.05] px-1.5 py-0.5 font-mono text-[10px] text-neutral-500 dark:bg-white/[0.07] dark:text-neutral-400">
                      {item.badge}
                    </span>
                  )}
                </button>
              )
            })}

            <div className="mt-4 border-t border-black/[0.06] pt-3 dark:border-white/[0.06]">
              <div className="px-2.5 pb-1.5 text-[10px] font-medium uppercase tracking-wider text-neutral-400 dark:text-neutral-500">
                Schedules
              </div>
              <button
                type="button"
                onClick={onOpenRoutines}
                className="flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-xs text-neutral-500 hover:bg-black/[0.04] hover:text-neutral-900 dark:text-neutral-400 dark:hover:bg-white/[0.05] dark:hover:text-neutral-100"
              >
                <Clock className="h-3.5 w-3.5 opacity-70" />
                Automations
              </button>
            </div>
          </nav>

          {/* Main Content Panel */}
          <div className="flex-1 overflow-y-auto bg-white p-6 dark:bg-[#0F0F12]">
            <div className="mx-auto flex max-w-2xl flex-col gap-6">
              {tab === 'general' && (
                <>
                  <section className="flex flex-col gap-3">
                    <div>
                      <h2 className="text-sm font-medium text-neutral-950 dark:text-neutral-100">
                        Appearance
                      </h2>
                      <p className="text-xs text-neutral-500 dark:text-neutral-400">
                        Choose between Geist Monochrome Light and Stealth Dark.
                      </p>
                    </div>

                    <div className="grid grid-cols-2 gap-3">
                      <button
                        type="button"
                        onClick={() => onChangeTheme('light')}
                        className={`flex items-center gap-3 rounded-xl border p-3.5 text-left transition-all ${
                          theme === 'light'
                            ? 'border-neutral-950 bg-black/[0.025] dark:border-neutral-200 dark:bg-white/[0.05]'
                            : 'border-black/[0.08] bg-white hover:border-black/20 dark:border-white/[0.08] dark:bg-[#121216] dark:hover:border-white/20'
                        }`}
                      >
                        <div className="flex h-9 w-9 items-center justify-center rounded-lg border border-black/[0.08] bg-[#FAFAFA] text-neutral-900">
                          <Sun className="h-4 w-4" />
                        </div>
                        <div>
                          <div className="text-xs font-medium text-neutral-950 dark:text-neutral-100">
                            Light · Geist
                          </div>
                          <div className="text-[11px] text-neutral-500 dark:text-neutral-400">
                            Pure monochrome white &amp; ink
                          </div>
                        </div>
                      </button>

                      <button
                        type="button"
                        onClick={() => onChangeTheme('dark')}
                        className={`flex items-center gap-3 rounded-xl border p-3.5 text-left transition-all ${
                          theme === 'dark'
                            ? 'border-neutral-950 bg-black/[0.025] dark:border-neutral-200 dark:bg-white/[0.05]'
                            : 'border-black/[0.08] bg-white hover:border-black/20 dark:border-white/[0.08] dark:bg-[#121216] dark:hover:border-white/20'
                        }`}
                      >
                        <div className="flex h-9 w-9 items-center justify-center rounded-lg border border-white/10 bg-[#09090B] text-neutral-100">
                          <Moon className="h-4 w-4" />
                        </div>
                        <div>
                          <div className="text-xs font-medium text-neutral-950 dark:text-neutral-100">
                            Dark · Stealth
                          </div>
                          <div className="text-[11px] text-neutral-500 dark:text-neutral-400">
                            Deep studio obsidian &amp; crisp white
                          </div>
                        </div>
                      </button>
                    </div>
                  </section>

                <section className="flex flex-col gap-3 border-t border-slate-200/80 pt-5 dark:border-white/8">
                  <div>
                    <h2 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
                      Workspace
                    </h2>
                    <p className="text-xs text-slate-500 dark:text-slate-400">
                      Default Git repository path used when dispatching new
                      Bots.
                    </p>
                  </div>

                  <div className="flex flex-col gap-3 rounded-xl border border-slate-200/90 bg-[#FAFAFA] p-4 dark:border-white/10 dark:bg-slate-900/40">
                    <label className="flex flex-col gap-1.5">
                      <span className="flex items-center gap-1.5 text-xs font-medium text-slate-700 dark:text-slate-300">
                        <FolderGit2 className="h-3.5 w-3.5 text-neutral-800 dark:text-neutral-200 dark:text-neutral-300" />
                        Default Git Repository Path
                      </span>
                      <input
                        value={settings.defaultRepoPath}
                        onChange={(e) =>
                          onUpdateSettings({ defaultRepoPath: e.target.value })
                        }
                        placeholder="/path/to/your/git/repo (defaults to daemon cwd)"
                        className="rounded-lg border border-slate-200 bg-white px-3 py-2 font-mono text-xs text-slate-900 placeholder:text-slate-400 focus:border-neutral-900/35 dark:focus:border-white/30 focus:outline-none dark:border-white/10 dark:bg-slate-950 dark:text-slate-100"
                      />
                    </label>
                  </div>
                </section>
              </>
            )}

            {tab === 'agents' && (
              <>
                {/* Orca-style Installed / Available to install section */}
                <section className="flex flex-col gap-3">
                  <div className="flex items-start justify-between gap-3">
                    <div>
                      <h2 className="text-sm font-medium text-neutral-950 dark:text-neutral-100">
                        Installed Agents
                      </h2>
                      <p className="text-xs text-neutral-500 dark:text-neutral-400">
                        Detected on host PATH. Click any installed agent to set
                        it as your default runtime.
                      </p>
                    </div>
                    <button
                      type="button"
                      onClick={() => void handleRefreshRuntimes()}
                      disabled={!connected || refreshingRuntimes}
                      className="flex shrink-0 items-center gap-1.5 rounded-lg px-2.5 py-1.5 text-xs font-medium text-neutral-600 transition-colors hover:bg-black/[0.05] hover:text-neutral-950 disabled:opacity-40 dark:text-neutral-400 dark:hover:bg-white/[0.06] dark:hover:text-neutral-100"
                      title="Re-scan host PATH for installed CLIs"
                    >
                      <RefreshCw
                        className={`h-3.5 w-3.5 ${
                          refreshingRuntimes ? 'animate-spin' : ''
                        }`}
                      />
                      Refresh
                    </button>
                  </div>

                  <div className="flex flex-col divide-y divide-black/[0.06] overflow-hidden rounded-xl border border-black/[0.08] bg-white dark:divide-white/[0.06] dark:border-white/[0.08] dark:bg-[#121216]">
                    {installedRuntimes.map((rt) => {
                      const isDefault = settings.defaultRuntime === rt.id
                      return (
                        <button
                          key={rt.id}
                          type="button"
                          onClick={() =>
                            onUpdateSettings({ defaultRuntime: rt.id })
                          }
                          className={`flex items-center justify-between gap-3 px-3.5 py-2.5 text-left transition-colors ${
                            isDefault
                              ? 'bg-black/[0.035] dark:bg-white/[0.06]'
                              : 'hover:bg-black/[0.02] dark:hover:bg-white/[0.03]'
                          }`}
                        >
                          <div className="flex min-w-0 items-center gap-2.5">
                            <span className="h-1.5 w-1.5 shrink-0 rounded-full bg-emerald-500" />
                            <div className="min-w-0">
                              <div className="flex items-center gap-2">
                                <span className="text-xs font-medium text-neutral-950 dark:text-neutral-100">
                                  {rt.label}
                                </span>
                                <code className="rounded bg-black/[0.045] px-1.5 py-0.5 font-mono text-[10px] text-neutral-600 dark:bg-white/[0.07] dark:text-neutral-300">
                                  {rt.binary}
                                </code>
                              </div>
                              <div className="truncate font-mono text-[10px] text-neutral-400 dark:text-neutral-500">
                                {rt.resolved_path ?? rt.description}
                              </div>
                            </div>
                          </div>

                          <div className="flex shrink-0 items-center gap-1.5">
                            {isDefault ? (
                              <span className="inline-flex items-center gap-1 rounded-md bg-neutral-950 px-2 py-0.5 text-[10px] font-medium text-white dark:bg-neutral-100 dark:text-neutral-950">
                                <Check className="h-2.5 w-2.5" />
                                Default
                              </span>
                            ) : (
                              <span className="text-[11px] text-neutral-400 dark:text-neutral-500">
                                Set default
                              </span>
                            )}
                          </div>
                        </button>
                      )
                    })}
                  </div>
                </section>

                {/* Default Model */}
                {settings.defaultRuntime !== 'shell' && (
                  <section className="flex flex-col gap-3 border-t border-black/[0.06] pt-5 dark:border-white/[0.06]">
                    <div className="flex items-center justify-between">
                      <div>
                        <h2 className="text-sm font-medium text-neutral-950 dark:text-neutral-100">
                          Default Model
                        </h2>
                        <p className="text-xs text-neutral-500 dark:text-neutral-400">
                          Passed via <code className="font-mono">--model</code>{' '}
                          when creating new Bots or Automations. Leave blank to
                          use the CLI&apos;s built-in default.
                        </p>
                      </div>
                      {settings.defaultModel && (
                        <button
                          type="button"
                          onClick={() => onUpdateSettings({ defaultModel: '' })}
                          className="rounded-md px-2 py-1 text-[11px] font-medium text-neutral-500 hover:bg-black/[0.05] hover:text-neutral-950 dark:text-neutral-400 dark:hover:bg-white/[0.06] dark:hover:text-neutral-100"
                        >
                          Use CLI Default
                        </button>
                      )}
                    </div>

                    <div className="flex flex-wrap gap-1.5">
                      <button
                        type="button"
                        onClick={() => onUpdateSettings({ defaultModel: '' })}
                        className={`rounded-lg px-2.5 py-1 text-xs font-medium transition-colors ${
                          !settings.defaultModel
                            ? 'bg-neutral-950 text-white dark:bg-neutral-100 dark:text-neutral-950'
                            : 'border border-black/[0.08] bg-white text-neutral-600 hover:text-neutral-950 dark:border-white/[0.08] dark:bg-[#141417] dark:text-neutral-400 dark:hover:text-neutral-100'
                        }`}
                      >
                        Default (Auto)
                      </button>
                      {getModelsForRuntime(
                        settings.defaultRuntime,
                        runtimeList
                      ).map((m) => (
                        <button
                          key={m}
                          type="button"
                          onClick={() => onUpdateSettings({ defaultModel: m })}
                          className={`rounded-lg px-2.5 py-1 font-mono text-xs transition-colors ${
                            settings.defaultModel === m
                              ? 'bg-neutral-950 font-medium text-white dark:bg-neutral-100 dark:text-neutral-950'
                              : 'border border-black/[0.08] bg-white text-neutral-600 hover:text-neutral-950 dark:border-white/[0.08] dark:bg-[#141417] dark:text-neutral-400 dark:hover:text-neutral-100'
                          }`}
                        >
                          {m}
                        </button>
                      ))}
                    </div>

                    <input
                      value={settings.defaultModel}
                      onChange={(e) =>
                        onUpdateSettings({ defaultModel: e.target.value })
                      }
                      placeholder="Or enter any custom model ID (e.g. claude-opus-4-6, gpt-5.3-codex)..."
                      className="rounded-xl border border-black/[0.09] bg-[#FAFAFA] px-3 py-2 font-mono text-xs text-neutral-950 placeholder:font-sans placeholder:text-neutral-400 focus:border-neutral-900/35 focus:bg-white focus:outline-none dark:border-white/[0.09] dark:bg-[#141417] dark:text-neutral-100 dark:focus:border-white/30"
                    />
                  </section>
                )}

                {availableRuntimes.length > 0 && (
                  <section className="flex flex-col gap-3 border-t border-black/[0.06] pt-5 dark:border-white/[0.06]">
                    <div>
                      <h2 className="text-sm font-medium text-neutral-950 dark:text-neutral-100">
                        Available to install
                      </h2>
                      <p className="text-xs text-neutral-500 dark:text-neutral-400">
                        Flock reuses your existing CLI subscriptions. Install in
                        your terminal and sign in once, then click Refresh.
                      </p>
                    </div>

                    <div className="flex flex-col divide-y divide-black/[0.06] overflow-hidden rounded-xl border border-black/[0.08] bg-[#FAFAFA] dark:divide-white/[0.06] dark:border-white/[0.08] dark:bg-[#0B0B0E]">
                      {availableRuntimes.map((rt) => (
                        <div
                          key={rt.id}
                          className="flex flex-col gap-2 px-3.5 py-3"
                        >
                          <div className="flex items-center justify-between gap-2">
                            <div className="flex items-center gap-2">
                              <span className="h-1.5 w-1.5 shrink-0 rounded-full bg-neutral-300 dark:bg-neutral-700" />
                              <span className="text-xs font-medium text-neutral-800 dark:text-neutral-200">
                                {rt.label}
                              </span>
                              <span className="text-[11px] text-neutral-400 dark:text-neutral-500">
                                {rt.description}
                              </span>
                            </div>

                            {rt.docs_url && (
                              <a
                                href={rt.docs_url}
                                target="_blank"
                                rel="noreferrer"
                                className="inline-flex items-center gap-1 rounded-md px-2 py-0.5 text-[11px] text-neutral-500 transition-colors hover:bg-black/[0.05] hover:text-neutral-900 dark:text-neutral-400 dark:hover:bg-white/[0.06] dark:hover:text-neutral-100"
                              >
                                Docs
                                <ExternalLink className="h-3 w-3" />
                              </a>
                            )}
                          </div>

                          {rt.install_cmd && (
                            <div className="flex items-center justify-between gap-2 rounded-lg border border-black/[0.06] bg-white px-2.5 py-1.5 dark:border-white/[0.07] dark:bg-[#121216]">
                              <code className="truncate font-mono text-[11px] text-neutral-700 dark:text-neutral-300">
                                {rt.install_cmd}
                              </code>
                              <button
                                type="button"
                                onClick={() =>
                                  copyText(`install-${rt.id}`, rt.install_cmd!)
                                }
                                className="flex shrink-0 items-center gap-1 rounded-md px-2 py-0.5 text-[10px] font-medium text-neutral-600 transition-colors hover:bg-black/[0.05] hover:text-neutral-950 dark:text-neutral-400 dark:hover:bg-white/[0.06] dark:hover:text-neutral-100"
                                title="Copy install command"
                              >
                                {copiedKey === `install-${rt.id}` ? (
                                  <>
                                    <Check className="h-3 w-3 text-emerald-600 dark:text-emerald-400" />
                                    Copied
                                  </>
                                ) : (
                                  <>
                                    <Copy className="h-3 w-3" />
                                    Copy
                                  </>
                                )}
                              </button>
                            </div>
                          )}
                        </div>
                      ))}
                    </div>
                  </section>
                )}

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

                  <div className="flex flex-col gap-3 rounded-xl border border-slate-200/90 bg-[#FAFAFA] p-4 dark:border-white/10 dark:bg-slate-900/40">
                    <div className="flex items-center justify-between gap-4">
                      <div className="flex items-start gap-2.5">
                        <Shield className="mt-0.5 h-4 w-4 text-neutral-800 dark:text-neutral-200 dark:text-neutral-300" />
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
                            ? 'bg-neutral-950 dark:bg-neutral-100'
                            : 'bg-slate-300 dark:bg-slate-700'
                        }`}
                      >
                        <span
                          className={`absolute top-0.5 left-0.5 h-4 w-4 rounded-full bg-white shadow-xs transition-transform dark:bg-neutral-950 ${
                            settings.defaultSandboxMode === 'strict'
                              ? 'translate-x-4'
                              : 'translate-x-0'
                          }`}
                        />
                      </button>
                    </div>

                    <div className="flex items-center justify-between gap-4 border-t border-slate-200/70 pt-3 dark:border-white/8">
                      <div className="flex items-start gap-2.5">
                        <Globe className="mt-0.5 h-4 w-4 text-neutral-800 dark:text-neutral-200 dark:text-neutral-300" />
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
                            ? 'bg-neutral-950 dark:bg-neutral-100'
                            : 'bg-slate-300 dark:bg-slate-700'
                        }`}
                      >
                        <span
                          className={`absolute top-0.5 left-0.5 h-4 w-4 rounded-full bg-white shadow-xs transition-transform dark:bg-neutral-950 ${
                            settings.enableCdpByDefault
                              ? 'translate-x-4'
                              : 'translate-x-0'
                          }`}
                        />
                      </button>
                    </div>

                    <label className="flex flex-col gap-1.5 border-t border-slate-200/70 pt-3 dark:border-white/8">
                      <span className="flex items-center gap-1.5 text-xs font-medium text-slate-700 dark:text-slate-300">
                        <Terminal className="h-3.5 w-3.5 text-neutral-800 dark:text-neutral-200 dark:text-neutral-300" />
                        Custom CLI Command Override (optional)
                      </span>
                      <input
                        value={settings.customCommand}
                        onChange={(e) =>
                          onUpdateSettings({ customCommand: e.target.value })
                        }
                        placeholder="Leave empty to use default binary (e.g. claude, codex, gemini)"
                        className="rounded-lg border border-slate-200 bg-white px-3 py-2 font-mono text-xs text-slate-900 placeholder:text-slate-400 focus:border-neutral-900/35 dark:focus:border-white/30 focus:outline-none dark:border-white/10 dark:bg-slate-950 dark:text-slate-100"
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

                  <div className="flex items-center justify-between rounded-xl border border-slate-200/90 bg-[#FAFAFA] p-4 dark:border-white/10 dark:bg-slate-900/40">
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
                        className="flex h-7 w-7 items-center justify-center rounded-lg border border-slate-200 bg-white text-sm font-medium text-slate-700 hover:border-black/20 dark:border-white/20 hover:text-neutral-900 dark:text-neutral-100 disabled:opacity-40 dark:border-white/10 dark:bg-slate-950 dark:text-slate-200"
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
                        className="flex h-7 w-7 items-center justify-center rounded-lg border border-slate-200 bg-white text-sm font-medium text-slate-700 hover:border-black/20 dark:border-white/20 hover:text-neutral-900 dark:text-neutral-100 disabled:opacity-40 dark:border-white/10 dark:bg-slate-950 dark:text-slate-200"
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

                  <div className="flex flex-col gap-2.5 rounded-xl border border-slate-200/90 bg-[#FAFAFA] p-4 dark:border-white/10 dark:bg-slate-900/40">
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
                            className="flex h-6 w-6 items-center justify-center rounded-md border border-slate-200 bg-white text-slate-500 hover:border-black/20 dark:border-white/20 hover:text-neutral-900 dark:text-neutral-100 dark:border-white/10 dark:bg-slate-950 dark:text-slate-400"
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

                  <div className="flex flex-col gap-3 rounded-xl border border-slate-200/90 bg-[#FAFAFA] p-4 dark:border-white/10 dark:bg-slate-900/40">
                    <label className="flex flex-col gap-1.5">
                      <span className="text-xs font-medium text-slate-700 dark:text-slate-300">
                        Remote Server URL (optional)
                      </span>
                      <input
                        value={draftServerUrl}
                        onChange={(e) => setDraftServerUrl(e.target.value)}
                        placeholder={`Auto (${serverUrl})`}
                        className="rounded-lg border border-slate-200 bg-white px-3 py-2 font-mono text-xs text-slate-900 placeholder:text-slate-400 focus:border-neutral-900/35 dark:focus:border-white/30 focus:outline-none dark:border-white/10 dark:bg-slate-950 dark:text-slate-100"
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
                        className="rounded-lg border border-slate-200 bg-white px-3 py-2 font-mono text-xs text-slate-900 placeholder:text-slate-400 focus:border-neutral-900/35 dark:focus:border-white/30 focus:outline-none dark:border-white/10 dark:bg-slate-950 dark:text-slate-100"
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
                        className="rounded-lg bg-neutral-950 px-3 py-1.5 text-xs font-medium text-white transition-colors hover:bg-neutral-800 dark:bg-neutral-100 dark:text-neutral-950 dark:hover:bg-white"
                      >
                        Save &amp; Reconnect
                      </button>
                    </div>
                  </div>
                </section>
              </>
            )}

            {tab === 'mcp' && (
              <section className="flex flex-col gap-5">
                <div>
                  <h2 className="text-sm font-medium text-neutral-950 dark:text-neutral-100">
                    MCP Servers
                  </h2>
                  <p className="text-xs text-neutral-500 dark:text-neutral-400">
                    Connect Model Context Protocol servers via stdio or HTTP.
                    Enabled servers are automatically synced to each Bot&apos;s{' '}
                    <code className="font-mono">.flock/mcp.json</code> on launch.
                  </p>
                </div>

                {/* Add MCP Server Form */}
                <form
                  onSubmit={(e) => void handleAddMcp(e)}
                  className="flex flex-col gap-2.5 rounded-xl border border-black/[0.07] bg-[#FAFAFA] p-4 dark:border-white/[0.07] dark:bg-[#141417]"
                >
                  <div className="flex items-center gap-2">
                    <input
                      value={mcpName}
                      onChange={(e) => setMcpName(e.target.value)}
                      placeholder="Server name (e.g. filesystem, postgres, github)"
                      className="flex-1 rounded-lg border border-black/[0.09] bg-white px-3 py-1.5 text-xs text-neutral-950 placeholder:text-neutral-400 focus:border-neutral-900/35 focus:outline-none dark:border-white/[0.09] dark:bg-[#0B0B0E] dark:text-neutral-100 dark:focus:border-white/30"
                    />
                    <select
                      value={mcpTransport}
                      onChange={(e) =>
                        setMcpTransport(e.target.value as 'stdio' | 'http')
                      }
                      className="rounded-lg border border-black/[0.09] bg-white px-2.5 py-1.5 text-xs text-neutral-700 focus:outline-none dark:border-white/[0.09] dark:bg-[#0B0B0E] dark:text-neutral-300"
                    >
                      <option value="stdio">stdio</option>
                      <option value="http">HTTP</option>
                    </select>
                  </div>

                  {mcpTransport === 'stdio' ? (
                    <div className="flex items-center gap-2">
                      <input
                        value={mcpCommand}
                        onChange={(e) => setMcpCommand(e.target.value)}
                        placeholder="Command (e.g. npx)"
                        className="w-28 rounded-lg border border-black/[0.09] bg-white px-3 py-1.5 font-mono text-xs text-neutral-950 focus:border-neutral-900/35 focus:outline-none dark:border-white/[0.09] dark:bg-[#0B0B0E] dark:text-neutral-100 dark:focus:border-white/30"
                      />
                      <input
                        value={mcpArgs}
                        onChange={(e) => setMcpArgs(e.target.value)}
                        placeholder="Args (e.g. -y @modelcontextprotocol/server-github)"
                        className="flex-1 rounded-lg border border-black/[0.09] bg-white px-3 py-1.5 font-mono text-xs text-neutral-950 placeholder:text-neutral-400 focus:border-neutral-900/35 focus:outline-none dark:border-white/[0.09] dark:bg-[#0B0B0E] dark:text-neutral-100 dark:focus:border-white/30"
                      />
                    </div>
                  ) : (
                    <input
                      value={mcpUrl}
                      onChange={(e) => setMcpUrl(e.target.value)}
                      placeholder="https://mcp.example.com/mcp"
                      className="rounded-lg border border-black/[0.09] bg-white px-3 py-1.5 font-mono text-xs text-neutral-950 placeholder:text-neutral-400 focus:border-neutral-900/35 focus:outline-none dark:border-white/[0.09] dark:bg-[#0B0B0E] dark:text-neutral-100 dark:focus:border-white/30"
                    />
                  )}

                  <div className="flex justify-end pt-0.5">
                    <button
                      type="submit"
                      disabled={!mcpName.trim() || extBusy}
                      className="flex items-center gap-1 rounded-lg bg-neutral-950 px-3 py-1.5 text-xs font-medium text-white transition-colors hover:bg-neutral-800 disabled:opacity-40 dark:bg-neutral-100 dark:text-neutral-950 dark:hover:bg-white"
                    >
                      <Plus className="h-3.5 w-3.5" />
                      Add MCP Server
                    </button>
                  </div>
                </form>

                {/* MCP Server List */}
                <div className="flex flex-col gap-2">
                  {mcpServers.length === 0 ? (
                    <p className="py-6 text-center text-xs text-neutral-400 dark:text-neutral-500">
                      No MCP servers configured yet.
                    </p>
                  ) : (
                    mcpServers.map((srv) => (
                      <div
                        key={srv.id}
                        className="flex flex-col gap-1.5 rounded-xl border border-black/[0.07] bg-white p-3.5 dark:border-white/[0.07] dark:bg-[#141417]"
                      >
                        <div className="flex items-center justify-between gap-2">
                          <div className="flex items-center gap-2">
                            <span
                              className={`h-1.5 w-1.5 rounded-full ${
                                srv.enabled
                                  ? 'bg-emerald-500'
                                  : 'bg-neutral-300 dark:bg-neutral-600'
                              }`}
                            />
                            <span className="text-xs font-medium text-neutral-950 dark:text-neutral-100">
                              {srv.name}
                            </span>
                            <span className="rounded bg-black/[0.05] px-1.5 py-0.5 font-mono text-[10px] text-neutral-500 dark:bg-white/[0.06] dark:text-neutral-400">
                              {srv.transport}
                            </span>
                            {srv.builtin && (
                              <span className="rounded bg-black/[0.05] px-1.5 py-0.5 text-[10px] font-medium text-neutral-700 dark:bg-white/[0.08] dark:text-neutral-300">
                                Built-in
                              </span>
                            )}
                          </div>

                          {!srv.builtin && (
                            <div className="flex items-center gap-2">
                              <button
                                type="button"
                                role="switch"
                                aria-checked={srv.enabled}
                                onClick={async () => {
                                  await onToggleMcpServer(srv.id, !srv.enabled)
                                  await loadExtensions()
                                }}
                                className={`relative inline-flex h-4 w-7 items-center rounded-full transition-colors ${
                                  srv.enabled
                                    ? 'bg-neutral-950 dark:bg-neutral-100'
                                    : 'bg-neutral-200 dark:bg-neutral-700'
                                }`}
                                title={srv.enabled ? 'Disable' : 'Enable'}
                              >
                                <span
                                  className={`inline-block h-3 w-3 transform rounded-full transition-transform ${
                                    srv.enabled
                                      ? 'translate-x-3.5 bg-white dark:bg-neutral-950'
                                      : 'translate-x-0.5 bg-white dark:bg-neutral-300'
                                  }`}
                                />
                              </button>
                              <button
                                type="button"
                                onClick={async () => {
                                  await onDeleteMcpServer(srv.id)
                                  await loadExtensions()
                                }}
                                className="rounded p-1 text-neutral-400 transition-colors hover:text-rose-500"
                                title="Delete MCP server"
                              >
                                <Trash2 className="h-3.5 w-3.5" />
                              </button>
                            </div>
                          )}
                        </div>

                        <code className="truncate rounded-md bg-[#FAFAFA] px-2.5 py-1 font-mono text-[11px] text-neutral-600 dark:bg-black/30 dark:text-neutral-400">
                          {srv.transport === 'http'
                            ? srv.url
                            : `${srv.command ?? ''} ${srv.args.join(' ')}`.trim()}
                        </code>
                      </div>
                    ))
                  )}
                </div>
              </section>
            )}

            {tab === 'skills' && (
              <section className="flex flex-col gap-5">
                <div>
                  <h2 className="text-sm font-medium text-neutral-950 dark:text-neutral-100">
                    Skills
                  </h2>
                  <p className="text-xs text-neutral-500 dark:text-neutral-400">
                    Reusable instructions invoked with{' '}
                    <code className="font-mono">@skill:&lt;name&gt;</code> in
                    chat. Also auto-discovers{' '}
                    <code className="font-mono">.flock/skills/*/SKILL.md</code>{' '}
                    in your repository.
                  </p>
                </div>

                {/* Add Skill Form */}
                <form
                  onSubmit={(e) => void handleAddSkill(e)}
                  className="flex flex-col gap-2.5 rounded-xl border border-black/[0.07] bg-[#FAFAFA] p-4 dark:border-white/[0.07] dark:bg-[#141417]"
                >
                  <div className="flex items-center gap-2">
                    <input
                      value={skillName}
                      onChange={(e) => setSkillName(e.target.value)}
                      placeholder="Skill slug (e.g. perf-audit)"
                      className="w-44 rounded-lg border border-black/[0.09] bg-white px-3 py-1.5 font-mono text-xs text-neutral-950 placeholder:text-neutral-400 focus:border-neutral-900/35 focus:outline-none dark:border-white/[0.09] dark:bg-[#0B0B0E] dark:text-neutral-100 dark:focus:border-white/30"
                    />
                    <input
                      value={skillDesc}
                      onChange={(e) => setSkillDesc(e.target.value)}
                      placeholder="Short description"
                      className="flex-1 rounded-lg border border-black/[0.09] bg-white px-3 py-1.5 text-xs text-neutral-950 placeholder:text-neutral-400 focus:border-neutral-900/35 focus:outline-none dark:border-white/[0.09] dark:bg-[#0B0B0E] dark:text-neutral-100 dark:focus:border-white/30"
                    />
                  </div>

                  <textarea
                    rows={3}
                    value={skillInstructions}
                    onChange={(e) => setSkillInstructions(e.target.value)}
                    placeholder="Markdown instructions injected when you type @skill:<name>…"
                    className="resize-none rounded-lg border border-black/[0.09] bg-white px-3 py-2 text-xs text-neutral-950 placeholder:text-neutral-400 focus:border-neutral-900/35 focus:outline-none dark:border-white/[0.09] dark:bg-[#0B0B0E] dark:text-neutral-100 dark:focus:border-white/30"
                  />

                  <div className="flex justify-end pt-0.5">
                    <button
                      type="submit"
                      disabled={
                        !skillName.trim() || !skillInstructions.trim() || extBusy
                      }
                      className="flex items-center gap-1 rounded-lg bg-neutral-950 px-3 py-1.5 text-xs font-medium text-white transition-colors hover:bg-neutral-800 disabled:opacity-40 dark:bg-neutral-100 dark:text-neutral-950 dark:hover:bg-white"
                    >
                      <Plus className="h-3.5 w-3.5" />
                      Add Skill
                    </button>
                  </div>
                </form>

                {/* Skills List */}
                <div className="flex flex-col gap-2">
                  {skills.length === 0 ? (
                    <p className="py-6 text-center text-xs text-neutral-400 dark:text-neutral-500">
                      No skills configured yet.
                    </p>
                  ) : (
                    skills.map((sk) => (
                      <div
                        key={sk.id}
                        className="flex flex-col gap-1.5 rounded-xl border border-black/[0.07] bg-white p-3.5 dark:border-white/[0.07] dark:bg-[#141417]"
                      >
                        <div className="flex items-center justify-between gap-2">
                          <div className="flex items-center gap-2">
                            <code className="rounded bg-black/[0.05] px-1.5 py-0.5 font-mono text-[11px] font-medium text-neutral-950 dark:bg-white/[0.08] dark:text-neutral-100">
                              @skill:{sk.name}
                            </code>
                            <span className="rounded bg-black/[0.04] px-1.5 py-0.5 text-[10px] text-neutral-500 dark:bg-white/[0.05] dark:text-neutral-400">
                              {sk.source}
                            </span>
                          </div>

                          {sk.source !== 'workspace' && (
                            <div className="flex items-center gap-2">
                              <button
                                type="button"
                                role="switch"
                                aria-checked={sk.enabled}
                                onClick={async () => {
                                  await onToggleSkill(sk.id, !sk.enabled)
                                  await loadExtensions()
                                }}
                                className={`relative inline-flex h-4 w-7 items-center rounded-full transition-colors ${
                                  sk.enabled
                                    ? 'bg-neutral-950 dark:bg-neutral-100'
                                    : 'bg-neutral-200 dark:bg-neutral-700'
                                }`}
                                title={sk.enabled ? 'Disable' : 'Enable'}
                              >
                                <span
                                  className={`inline-block h-3 w-3 transform rounded-full transition-transform ${
                                    sk.enabled
                                      ? 'translate-x-3.5 bg-white dark:bg-neutral-950'
                                      : 'translate-x-0.5 bg-white dark:bg-neutral-300'
                                  }`}
                                />
                              </button>
                              <button
                                type="button"
                                onClick={async () => {
                                  await onDeleteSkill(sk.id)
                                  await loadExtensions()
                                }}
                                className="rounded p-1 text-neutral-400 transition-colors hover:text-rose-500"
                                title="Delete skill"
                              >
                                <Trash2 className="h-3.5 w-3.5" />
                              </button>
                            </div>
                          )}
                        </div>

                        <p className="text-xs font-medium text-neutral-800 dark:text-neutral-200">
                          {sk.description}
                        </p>
                        <p className="line-clamp-2 text-[11px] text-neutral-500 dark:text-neutral-400">
                          {sk.instructions}
                        </p>
                      </div>
                    ))
                  )}
                </div>
              </section>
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
                      <kbd className="rounded-md border border-slate-200 bg-[#FAFAFA] px-2 py-0.5 font-mono text-[11px] font-medium text-slate-600 dark:border-white/10 dark:bg-slate-950 dark:text-slate-300">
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
    </div>
  )
}
