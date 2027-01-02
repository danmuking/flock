import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { motion } from 'framer-motion'
import { SPRING_SNAPPY } from '../utils/motion'
import {
  Archive,
  Bell,
  Bot,
  Check,
  ChevronRight,
  Clock,
  Code2,
  Copy,
  Cpu,
  Download,
  ExternalLink,
  FolderGit2,
  Gauge,
  Globe,
  Info,
  Keyboard,
  Monitor,
  Moon,
  Plug,
  Plus,
  Radio,
  RefreshCw,
  RotateCcw,
  Search,
  Settings,
  Shield,
  SlidersHorizontal,
  Sparkles,
  Sun,
  Terminal,
  Trash2,
  Upload,
  X
} from 'lucide-react'
import {
  CONTEXT_WINDOW_PRESETS,
  REASONING_EFFORT_OPTIONS,
  supportsNativeReasoningEffort,
  type AccountUsageSnapshot,
  type ChannelBinding,
  type ChannelConfig,
  type CreateChannelRequest,
  type CreateMcpServerRequest,
  type CreateSkillRequest,
  type McpProbeResult,
  type McpServerConfig,
  type RuntimeInfo,
  type SkillConfig,
  type UpdateChannelRequest,
  type UpdateMcpServerRequest
} from '../types/protocol'
import {
  CHAT_FONT_SIZE_DEFAULT,
  CHAT_FONT_SIZE_MAX,
  CHAT_FONT_SIZE_MIN,
  normalizeSettings,
  type AutoCompactThreshold,
  type ExternalEditor,
  type FlockSettings,
  type NotificationSound,
  type SendShortcut,
  type ThemeMode,
  type TraceDisplayMode
} from '../hooks/useSettings'
import { FALLBACK_RUNTIMES, getModelsForRuntime } from '../utils/models'
import { SettingsUsageSection } from './AccountUsageWidget'
import { ChannelsSettingsPanel } from './ChannelsSettingsPanel'
import { McpSettingsPanel } from './McpSettingsPanel'

interface DaemonSettingsInfo {
  max_concurrency: number
  idle_hibernate_minutes: number
  acp_idle_timeout_secs?: number
  chrome_available: boolean
  version: string
  auth_required?: boolean
  web_ui_served?: boolean
}

export type SettingsTab =
  | 'general'
  | 'chat_editor'
  | 'notifications'
  | 'agents'
  | 'usage'
  | 'mcp'
  | 'skills'
  | 'channels'
  | 'orchestration'
  | 'shortcuts'
  | 'backup_about'

interface SettingsPageProps {
  open: boolean
  initialTab?: SettingsTab
  theme: 'light' | 'dark'
  themeMode?: ThemeMode
  connected: boolean
  serverUrl: string
  customServerUrl: string
  authToken: string
  runtimes: RuntimeInfo[]
  settings: FlockSettings
  onChangeTheme?: (theme: 'light' | 'dark') => void
  onChangeThemeMode?: (mode: ThemeMode) => void
  onUpdateSettings: (patch: Partial<FlockSettings>) => void
  onResetSettings: () => void
  onSaveConnection: (serverUrl: string, token: string) => void
  onRefreshRuntimes: () => Promise<void>
  onFetchDaemonSettings: () => Promise<DaemonSettingsInfo>
  onUpdateDaemonSettings: (patch: {
    max_concurrency?: number
    idle_hibernate_minutes?: number
    acp_idle_timeout_secs?: number
  }) => Promise<DaemonSettingsInfo>
  onFetchMcpServers: () => Promise<McpServerConfig[]>
  onCreateMcpServer: (req: CreateMcpServerRequest) => Promise<McpServerConfig>
  onUpdateMcpServer: (
    id: string,
    req: UpdateMcpServerRequest
  ) => Promise<McpServerConfig>
  onDeleteMcpServer: (id: string) => Promise<void>
  onFetchMcpJson: () => Promise<Record<string, unknown>>
  onSaveMcpJson: (doc: Record<string, unknown>) => Promise<McpServerConfig[]>
  onProbeMcpServer: (id: string) => Promise<McpProbeResult>
  onFetchSkills: () => Promise<SkillConfig[]>
  onCreateSkill: (req: CreateSkillRequest) => Promise<SkillConfig>
  onToggleSkill: (id: string, enabled: boolean) => Promise<SkillConfig>
  onDeleteSkill: (id: string) => Promise<void>
  onSkillsChanged: (skills: SkillConfig[]) => void
  accountUsage?: AccountUsageSnapshot | null
  onRefreshAccountUsage?: () => Promise<AccountUsageSnapshot>
  onFetchChannels?: () => Promise<ChannelConfig[]>
  onCreateChannel?: (req: CreateChannelRequest) => Promise<ChannelConfig>
  onUpdateChannel?: (
    id: string,
    req: UpdateChannelRequest
  ) => Promise<ChannelConfig>
  onDeleteChannel?: (id: string) => Promise<void>
  onFetchChannelBindings?: (channelId: string) => Promise<ChannelBinding[]>
  onDeleteChannelBinding?: (channelId: string, chatId: string) => Promise<void>
  onOpenRoutines: () => void
  onClose: () => void
}

interface SearchIndexEntry {
  tab: SettingsTab
  tabLabel: string
  title: string
  description: string
  keywords: string
}

const SEARCH_INDEX: SearchIndexEntry[] = [
  {
    tab: 'general',
    tabLabel: 'General',
    title: 'Appearance & Theme',
    description: 'Light Geist, Stealth Dark, or Follow System appearance',
    keywords: 'theme dark light system appearance 主题 浅色 深色 跟随系统 外观'
  },
  {
    tab: 'general',
    tabLabel: 'General',
    title: 'Chat Font Size & Scale',
    description: 'Reading density for messages, tables, and code blocks',
    keywords: 'font size typography scale chat text 字号 字体 大小 排版 代码缩放'
  },
  {
    tab: 'general',
    tabLabel: 'General',
    title: 'Default Git Repository Path',
    description: 'Default workspace path used when dispatching new Bots',
    keywords: 'repo git workspace path directory 仓库 路径 默认目录'
  },
  {
    tab: 'chat_editor',
    tabLabel: 'Chat & Editor',
    title: 'Send Message Shortcut',
    description: 'Choose between ⌘Enter or Enter to send prompts',
    keywords: 'send enter cmd shortcut key composer 发送 快捷键 回车'
  },
  {
    tab: 'chat_editor',
    tabLabel: 'Chat & Editor',
    title: 'Thinking Process Display',
    description: 'Smart high-signal trace, always collapsed, or expanded',
    keywords: 'thinking trace reasoning disclosure process 思考 过程 折叠 展开'
  },
  {
    tab: 'chat_editor',
    tabLabel: 'Chat & Editor',
    title: 'Collapse File Diff Cards by Default',
    description: 'Keep file edit diff cards folded until clicked',
    keywords: 'diff card collapse edit patch 代码变更 差异 默认收起'
  },
  {
    tab: 'chat_editor',
    tabLabel: 'Chat & Editor',
    title: 'Code Block Line Numbers & Line Wrap',
    description: 'Show line numbers and wrap long lines in Markdown code blocks',
    keywords: 'code block line numbers wrap syntax highlight 代码块 行号 自动换行'
  },
  {
    tab: 'chat_editor',
    tabLabel: 'Chat & Editor',
    title: 'Editor Auto-Save & External Editor',
    description: 'Auto-save workspace files and choose Cursor, VS Code, Zed, or Windsurf',
    keywords: 'editor auto save cursor vscode zed windsurf 编辑器 自动保存 外部编辑器'
  },
  {
    tab: 'chat_editor',
    tabLabel: 'Chat & Editor',
    title: 'Auto-Cleanup Git Worktree on Archive',
    description: 'Remove isolated Git worktree directories when deleting a Bot',
    keywords: 'git worktree cleanup archive delete 清理 归档 工作树'
  },
  {
    tab: 'notifications',
    tabLabel: 'Notifications',
    title: 'Desktop Notifications & Sound',
    description: 'System alerts for completed turns, approvals, and errors',
    keywords: 'notification alert sound chime glass muted background 通知 提醒 声音 静音 后台'
  },
  {
    tab: 'agents',
    tabLabel: 'Agents & Defaults',
    title: 'Installed Agents & Default Runtime',
    description: 'Choose default Agent CLI (Claude Code, Codex, Gemini, Shell)',
    keywords: 'agent runtime cli claude codex gemini shell 智能体 默认引擎 安装'
  },
  {
    tab: 'agents',
    tabLabel: 'Agents & Defaults',
    title: 'Default Model, Context Window & Reasoning Effort',
    description: 'Model ID override, context denominator, and reasoning effort',
    keywords: 'model context window reasoning effort 模型 上下文 推理强度'
  },
  {
    tab: 'agents',
    tabLabel: 'Agents & Defaults',
    title: 'Auto-Compact Context & Memory Injection',
    description: 'Threshold to auto-compact long threads and SOUL.md / MEMORY.md injection',
    keywords: 'compact threshold memory soul md inject 自动压缩 记忆注入 上下文阈值'
  },
  {
    tab: 'agents',
    tabLabel: 'Agents & Defaults',
    title: 'Security, Auto-Approve & Destructive Command Guard',
    description: 'Auto-approve flags, confirm destructive commands, CDP preview, CLI override',
    keywords: 'security sandbox auto approve destructive cdp browser cli 安全 沙箱 自动批准 高危命令 浏览器'
  },
  {
    tab: 'usage',
    tabLabel: 'Usage & Quotas',
    title: 'Account Usage & Quotas',
    description: 'Inspect CLI subscription rate limits and token usage snapshots',
    keywords: 'usage quota rate limit token billing 用量 配额 限额'
  },
  {
    tab: 'mcp',
    tabLabel: 'MCP Servers',
    title: 'MCP Servers Configuration',
    description: 'Manage Model Context Protocol servers, probes, and JSON config',
    keywords: 'mcp server tools protocol json probe 工具服务 插件'
  },
  {
    tab: 'skills',
    tabLabel: 'Skills',
    title: 'Custom Slash Skills',
    description: 'Create and toggle /<skill> instructions and workspace SKILL.md',
    keywords: 'skills slash command instructions prompt 技能 斜杠命令'
  },
  {
    tab: 'channels',
    tabLabel: 'Channels',
    title: 'External Messaging Channels',
    description: 'Connect Slack, Telegram, Discord, or webhook bindings',
    keywords: 'channels slack telegram discord webhook bindings 频道 绑定'
  },
  {
    tab: 'orchestration',
    tabLabel: 'Orchestration & Core',
    title: 'Max Concurrent Bots & Session Hibernation',
    description: 'Rust daemon parallel execution queue limit and idle hibernation',
    keywords: 'concurrency parallel queue hibernate idle daemon 并发 队列 休眠 后台进程'
  },
  {
    tab: 'orchestration',
    tabLabel: 'Orchestration & Core',
    title: 'Daemon Endpoints & Remote Server Connection',
    description: 'REST API, MCP, WebSocket endpoints and FLOCK_AUTH_TOKEN',
    keywords: 'remote server url token auth endpoint websocket rest 远程服务器 令牌 接口'
  },
  {
    tab: 'shortcuts',
    tabLabel: 'Shortcuts',
    title: 'Keyboard Shortcuts Reference',
    description: 'All global and chat navigation shortcuts',
    keywords: 'keyboard shortcuts hotkeys keybindings 快捷键 热键'
  },
  {
    tab: 'backup_about',
    tabLabel: 'Backup & About',
    title: 'Export / Import Settings & Local Cache',
    description: 'Backup preferences as JSON, clear renderer cache, view version info',
    keywords: 'export import json backup cache clear version about 导出 导入 备份 缓存 版本 关于'
  }
]

const ToggleSwitch: React.FC<{
  checked: boolean
  disabled?: boolean
  ariaLabel: string
  onChange: (next: boolean) => void
}> = ({ checked, disabled = false, ariaLabel, onChange }) => (
  <button
    type="button"
    role="switch"
    aria-label={ariaLabel}
    aria-checked={checked}
    disabled={disabled}
    onClick={() => onChange(!checked)}
    className={`relative h-5 w-9 shrink-0 rounded-full transition-colors disabled:opacity-40 ${
      checked
        ? 'bg-neutral-950 dark:bg-neutral-100'
        : 'bg-neutral-300 dark:bg-neutral-700'
    }`}
  >
    <span
      className={`absolute top-0.5 left-0.5 h-4 w-4 rounded-full bg-white shadow-xs transition-transform dark:bg-neutral-950 ${
        checked ? 'translate-x-4' : 'translate-x-0'
      }`}
    />
  </button>
)

function SegmentedControl<T extends string | number>({
  value,
  options,
  onChange
}: {
  value: T
  options: { value: T; label: string }[]
  onChange: (next: T) => void
}) {
  return (
    <div className="inline-flex shrink-0 items-center rounded-lg border border-black/[0.08] bg-black/[0.03] p-0.5 dark:border-white/[0.08] dark:bg-white/[0.04]">
      {options.map((opt) => {
        const active = value === opt.value
        return (
          <button
            key={String(opt.value)}
            type="button"
            onClick={() => onChange(opt.value)}
            className={`rounded-md px-2.5 py-1 text-[11px] font-medium transition-colors ${
              active
                ? 'bg-white text-neutral-950 shadow-xs dark:bg-neutral-100 dark:text-neutral-950'
                : 'text-neutral-500 hover:text-neutral-900 dark:text-neutral-400 dark:hover:text-neutral-100'
            }`}
          >
            {opt.label}
          </button>
        )
      })}
    </div>
  )
}

const SettingRow: React.FC<{
  title: string
  description?: React.ReactNode
  control: React.ReactNode
}> = ({ title, description, control }) => (
  <div className="flex items-center justify-between gap-4 px-4 py-3.5">
    <div className="min-w-0 flex-1">
      <div className="text-xs font-medium text-neutral-900 dark:text-neutral-100">
        {title}
      </div>
      {description && (
        <div className="mt-0.5 text-[11px] leading-relaxed text-neutral-500 dark:text-neutral-400">
          {description}
        </div>
      )}
    </div>
    <div className="shrink-0">{control}</div>
  </div>
)

const SectionCard: React.FC<{
  children: React.ReactNode
}> = ({ children }) => (
  <div className="divide-y divide-black/[0.06] overflow-hidden rounded-xl border border-black/[0.08] bg-[#FAFAFA]/70 dark:divide-white/[0.06] dark:border-white/[0.08] dark:bg-[#121216]">
    {children}
  </div>
)

export const SettingsPage: React.FC<SettingsPageProps> = ({
  open,
  initialTab = 'general',
  theme,
  themeMode,
  connected,
  serverUrl,
  customServerUrl,
  authToken,
  runtimes,
  settings,
  onChangeTheme,
  onChangeThemeMode,
  onUpdateSettings,
  onResetSettings,
  onSaveConnection,
  onRefreshRuntimes,
  onFetchDaemonSettings,
  onUpdateDaemonSettings,
  onFetchMcpServers,
  onCreateMcpServer,
  onUpdateMcpServer,
  onDeleteMcpServer,
  onFetchMcpJson,
  onSaveMcpJson,
  onProbeMcpServer,
  onFetchSkills,
  onCreateSkill,
  onToggleSkill,
  onDeleteSkill,
  onSkillsChanged,
  accountUsage = null,
  onRefreshAccountUsage,
  onFetchChannels,
  onCreateChannel,
  onUpdateChannel,
  onDeleteChannel,
  onFetchChannelBindings,
  onDeleteChannelBinding,
  onOpenRoutines,
  onClose
}) => {
  const [tab, setTab] = useState<SettingsTab>(initialTab)
  const [searchQuery, setSearchQuery] = useState('')
  const [daemonInfo, setDaemonInfo] = useState<DaemonSettingsInfo | null>(null)
  const [savingConcurrency, setSavingConcurrency] = useState(false)
  const [refreshingRuntimes, setRefreshingRuntimes] = useState(false)
  const [copiedKey, setCopiedKey] = useState<string | null>(null)
  const [draftServerUrl, setDraftServerUrl] = useState(customServerUrl)
  const [draftToken, setDraftToken] = useState(authToken)
  const [connSaved, setConnSaved] = useState(false)

  // MCP Servers & Skills state
  const [mcpServers, setMcpServers] = useState<McpServerConfig[]>([])
  const [skills, setSkills] = useState<SkillConfig[]>([])
  const [skillName, setSkillName] = useState('')
  const [skillDesc, setSkillDesc] = useState('')
  const [skillInstructions, setSkillInstructions] = useState('')
  const [extBusy, setExtBusy] = useState(false)

  // Notifications test feedback
  const [testAlertStatus, setTestAlertStatus] = useState<string | null>(null)

  // Backup & About state
  const [importOpen, setImportOpen] = useState(false)
  const [importText, setImportText] = useState('')
  const [importFeedback, setImportFeedback] = useState<{
    kind: 'ok' | 'err'
    msg: string
  } | null>(null)
  const [cacheCleared, setCacheCleared] = useState(false)

  const resolvedThemeMode: ThemeMode =
    themeMode ?? settings.themeMode ?? theme

  const handleSelectThemeMode = (mode: ThemeMode) => {
    if (onChangeThemeMode) {
      onChangeThemeMode(mode)
    } else {
      onUpdateSettings({ themeMode: mode })
      if (mode !== 'system' && onChangeTheme) {
        onChangeTheme(mode)
      }
    }
  }

  const runtimeList = runtimes.length > 0 ? runtimes : FALLBACK_RUNTIMES
  const installedRuntimes = runtimeList.filter((r) => r.installed)
  const availableRuntimes = runtimeList.filter((r) => !r.installed)

  const extCallbacksRef = useRef({
    onFetchMcpServers,
    onFetchSkills,
    onSkillsChanged
  })
  extCallbacksRef.current = {
    onFetchMcpServers,
    onFetchSkills,
    onSkillsChanged
  }

  const loadExtensions = useCallback(async () => {
    if (!connected) return
    const {
      onFetchMcpServers: fetchMcp,
      onFetchSkills: fetchSk,
      onSkillsChanged: notifySkills
    } = extCallbacksRef.current
    const [mcpList, skillList] = await Promise.all([fetchMcp(), fetchSk()])
    setMcpServers(mcpList)
    setSkills(skillList)
    notifySkills(skillList)
  }, [connected])

  useEffect(() => {
    if (open) {
      setTab(initialTab)
      setSearchQuery('')
    }
  }, [open, initialTab])

  useEffect(() => {
    if (open) {
      void loadExtensions()
    }
  }, [open, loadExtensions])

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

  const handleIdleHibernateChange = async (minutes: number) => {
    setSavingConcurrency(true)
    try {
      const updated = await onUpdateDaemonSettings({
        idle_hibernate_minutes: minutes
      })
      setDaemonInfo(updated)
    } finally {
      setSavingConcurrency(false)
    }
  }

  const handleAcpIdleTimeoutChange = async (secs: number) => {
    setSavingConcurrency(true)
    try {
      const updated = await onUpdateDaemonSettings({
        acp_idle_timeout_secs: secs
      })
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

  const handleSendTestAlert = async () => {
    if (!settings.notificationsEnabled) {
      setTestAlertStatus('Notifications are currently disabled')
      window.setTimeout(() => setTestAlertStatus(null), 2500)
      return
    }
    try {
      if (typeof Notification !== 'undefined') {
        if (Notification.permission === 'default') {
          await Notification.requestPermission()
        }
        if (Notification.permission === 'granted') {
          new Notification('Flock Test Alert', {
            body: `Desktop notifications are active (sound: ${settings.notificationSound}).`
          })
          setTestAlertStatus('Test notification sent')
          window.setTimeout(() => setTestAlertStatus(null), 2500)
          return
        }
      }
      setTestAlertStatus('Permission not granted — in-app alert active')
    } catch {
      setTestAlertStatus('Test alert triggered')
    }
    window.setTimeout(() => setTestAlertStatus(null), 2500)
  }

  const handleDownloadSettingsJson = () => {
    const payload = JSON.stringify(settings, null, 2)
    const blob = new Blob([payload], { type: 'application/json' })
    const url = URL.createObjectURL(blob)
    const a = document.createElement('a')
    a.href = url
    a.download = 'flock-settings.json'
    a.click()
    URL.revokeObjectURL(url)
  }

  const handleApplyImportJson = () => {
    try {
      const parsed: unknown = JSON.parse(importText)
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
        setImportFeedback({
          kind: 'err',
          msg: 'JSON must be a settings object.'
        })
        return
      }
      const normalized = normalizeSettings(parsed, settings.defaultRepoPath)
      onUpdateSettings(normalized)
      setImportFeedback({
        kind: 'ok',
        msg: 'Settings imported and applied.'
      })
      setImportText('')
      window.setTimeout(() => {
        setImportFeedback(null)
        setImportOpen(false)
      }, 1500)
    } catch {
      setImportFeedback({
        kind: 'err',
        msg: 'Invalid JSON syntax. Please check and try again.'
      })
    }
  }

  const handleClearLocalCache = () => {
    try {
      const keysToRemove = [
        'flock:bots_cache',
        'flock:open_tab_ids',
        'flock:opened_task_ids'
      ]
      for (const k of keysToRemove) {
        window.localStorage.removeItem(k)
      }
    } catch {
      // ignore storage errors
    }
    setCacheCleared(true)
    window.setTimeout(() => setCacheCleared(false), 2500)
  }

  const navGroups: {
    label: string
    items: {
      id: SettingsTab
      label: string
      badge?: number
      icon: React.ReactNode
    }[]
  }[] = [
    {
      label: 'Workspace',
      items: [
        {
          id: 'general',
          label: 'General',
          icon: <SlidersHorizontal className="h-3.5 w-3.5" />
        },
        {
          id: 'chat_editor',
          label: 'Chat & Editor',
          icon: <Code2 className="h-3.5 w-3.5" />
        },
        {
          id: 'notifications',
          label: 'Notifications',
          icon: <Bell className="h-3.5 w-3.5" />
        }
      ]
    },
    {
      label: 'Agents & Context',
      items: [
        {
          id: 'agents',
          label: 'Agents & Defaults',
          icon: <Bot className="h-3.5 w-3.5" />
        },
        {
          id: 'usage',
          label: 'Usage & Quotas',
          icon: <Gauge className="h-3.5 w-3.5" />
        }
      ]
    },
    {
      label: 'Extensions',
      items: [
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
          id: 'channels',
          label: 'Channels',
          icon: <Radio className="h-3.5 w-3.5" />
        }
      ]
    },
    {
      label: 'System',
      items: [
        {
          id: 'orchestration',
          label: 'Orchestration & Core',
          icon: <Cpu className="h-3.5 w-3.5" />
        },
        {
          id: 'shortcuts',
          label: 'Shortcuts',
          icon: <Keyboard className="h-3.5 w-3.5" />
        },
        {
          id: 'backup_about',
          label: 'Backup & About',
          icon: <Archive className="h-3.5 w-3.5" />
        }
      ]
    }
  ]

  const searchResults = useMemo(() => {
    const q = searchQuery.trim().toLowerCase()
    if (!q) return []
    return SEARCH_INDEX.filter(
      (entry) =>
        entry.title.toLowerCase().includes(q) ||
        entry.description.toLowerCase().includes(q) ||
        entry.tabLabel.toLowerCase().includes(q) ||
        entry.keywords.toLowerCase().includes(q)
    )
  }, [searchQuery])

  const shortcutsList = useMemo(
    () => [
      { keys: '⌘N', action: 'Open New Bot configuration modal' },
      { keys: '⌘K', action: 'Open Command Palette' },
      { keys: '⌘,', action: 'Open / Close Settings (incl. MCP & Skills)' },
      {
        keys: settings.sendShortcut === 'enter' ? 'Enter' : '⌘Enter',
        action: 'Send prompt to active Bot'
      },
      {
        keys: settings.sendShortcut === 'enter' ? '⇧Enter' : 'Enter',
        action: 'Insert newline in chat composer'
      },
      { keys: '⌘B', action: 'Toggle left Bot sidebar' },
      { keys: '⌘\\', action: 'Toggle right Inspector pane' },
      { keys: '/', action: 'Run /compact or invoke /<skill-name>' },
      { keys: '@', action: 'Mention @file, @bot, @diff, or @errors' },
      { keys: 'Esc', action: 'Close modals, popovers, or Settings' }
    ],
    [settings.sendShortcut]
  )

  if (!open) return null

  return (
    <div
      onClick={onClose}
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/30 p-4 backdrop-blur-[1px] dark:bg-black/70"
    >
      <div
        onClick={(e) => e.stopPropagation()}
        className="flex h-[680px] max-h-[88vh] w-full max-w-[960px] flex-col overflow-hidden rounded-2xl border border-black/[0.09] bg-white shadow-2xl dark:border-white/[0.09] dark:bg-[#0F0F12]"
      >
        {/* Top Header with Bilingual Real-Time Search */}
        <header className="flex h-13 shrink-0 items-center justify-between gap-3 border-b border-black/[0.06] px-5 dark:border-white/[0.06]">
          <div className="flex items-center gap-2">
            <Settings className="h-4 w-4 text-neutral-500 dark:text-neutral-400" />
            <h1 className="text-sm font-medium tracking-tight text-neutral-950 dark:text-neutral-100">
              Settings
            </h1>
          </div>

          <div className="relative flex w-full max-w-xs items-center">
            <Search className="pointer-events-none absolute left-2.5 h-3.5 w-3.5 text-neutral-400 dark:text-neutral-500" />
            <input
              type="text"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder="Search settings / 搜索设置…"
              aria-label="Search settings"
              className="w-full rounded-lg border border-black/[0.08] bg-[#FAFAFA] py-1.5 pr-7 pl-8 text-xs text-neutral-900 placeholder:text-neutral-400 focus:border-neutral-900/30 focus:bg-white focus:outline-none dark:border-white/[0.08] dark:bg-[#141418] dark:text-neutral-100 dark:placeholder:text-neutral-500 dark:focus:border-white/25"
            />
            {searchQuery && (
              <button
                type="button"
                onClick={() => setSearchQuery('')}
                className="absolute right-2 rounded p-0.5 text-neutral-400 hover:text-neutral-700 dark:hover:text-neutral-200"
                title="Clear search"
              >
                <X className="h-3 w-3" />
              </button>
            )}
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

        {/* Body: Left 4-Group Sidebar + Right Linear-Style Content */}
        <div className="flex min-h-0 flex-1 overflow-hidden">
          <nav className="flex w-56 shrink-0 flex-col gap-4 overflow-y-auto border-r border-black/[0.06] bg-[#FAFAFA] px-2.5 py-3 dark:border-white/[0.06] dark:bg-[#0B0B0E]">
            {navGroups.map((group) => (
              <div key={group.label} className="flex flex-col gap-0.5">
                <div className="px-2.5 pb-1 text-[10px] font-medium uppercase tracking-wider text-neutral-400 dark:text-neutral-500">
                  {group.label}
                </div>
                {group.items.map((item) => {
                  const active = !searchQuery.trim() && tab === item.id
                  return (
                    <button
                      key={item.id}
                      type="button"
                      onClick={() => {
                        setSearchQuery('')
                        setTab(item.id)
                      }}
                      className={`flock-press relative flex items-center justify-between gap-2 rounded-lg px-2.5 py-1.5 text-left text-xs font-medium transition-colors ${
                        active
                          ? 'text-neutral-950 dark:text-neutral-50'
                          : 'text-neutral-500 hover:bg-black/[0.035] hover:text-neutral-900 dark:text-neutral-400 dark:hover:bg-white/[0.05] dark:hover:text-neutral-100'
                      }`}
                    >
                      {active && (
                        <motion.span
                          layoutId="settings-nav-pill"
                          transition={SPRING_SNAPPY}
                          className="pointer-events-none absolute inset-0 rounded-lg bg-black/[0.06] dark:bg-white/[0.08]"
                        />
                      )}
                      <span className="relative z-10 flex items-center gap-2">
                        <span className={active ? 'opacity-100' : 'opacity-65'}>
                          {item.icon}
                        </span>
                        {item.label}
                      </span>
                      {typeof item.badge === 'number' && item.badge > 0 && (
                        <span className="relative z-10 rounded bg-black/[0.05] px-1.5 py-0.5 font-mono text-[10px] text-neutral-500 dark:bg-white/[0.07] dark:text-neutral-400">
                          {item.badge}
                        </span>
                      )}
                    </button>
                  )
                })}

                {group.label === 'Extensions' && (
                  <button
                    type="button"
                    onClick={onOpenRoutines}
                    className="flex items-center justify-between gap-2 rounded-lg px-2.5 py-1.5 text-left text-xs font-medium text-neutral-500 transition-colors hover:bg-black/[0.035] hover:text-neutral-900 dark:text-neutral-400 dark:hover:bg-white/[0.05] dark:hover:text-neutral-100"
                  >
                    <span className="flex items-center gap-2">
                      <Clock className="h-3.5 w-3.5 opacity-65" />
                      Automations
                    </span>
                    <ExternalLink className="h-3 w-3 opacity-45" />
                  </button>
                )}
              </div>
            ))}
          </nav>

          {/* Main Content Panel */}
          <div className="flex-1 overflow-y-auto bg-white px-7 py-6 dark:bg-[#0F0F12]">
            <div className="mx-auto flex max-w-2xl flex-col gap-6">
              {/* Real-Time Search Results View */}
              {searchQuery.trim() ? (
                <section className="flex flex-col gap-3">
                  <div>
                    <h2 className="text-sm font-medium text-neutral-950 dark:text-neutral-100">
                      Search Results
                    </h2>
                    <p className="text-xs text-neutral-500 dark:text-neutral-400">
                      {searchResults.length > 0
                        ? `Found ${searchResults.length} matching setting${searchResults.length === 1 ? '' : 's'} for "${searchQuery.trim()}".`
                        : `No settings matched "${searchQuery.trim()}".`}
                    </p>
                  </div>

                  {searchResults.length > 0 ? (
                    <SectionCard>
                      {searchResults.map((entry) => (
                        <button
                          key={`${entry.tab}-${entry.title}`}
                          type="button"
                          onClick={() => {
                            setTab(entry.tab)
                            setSearchQuery('')
                          }}
                          className="flex w-full items-center justify-between gap-4 px-4 py-3 text-left transition-colors hover:bg-black/[0.025] dark:hover:bg-white/[0.03]"
                        >
                          <div className="min-w-0">
                            <div className="flex items-center gap-2">
                              <span className="text-xs font-medium text-neutral-900 dark:text-neutral-100">
                                {entry.title}
                              </span>
                              <span className="rounded bg-black/[0.05] px-1.5 py-0.5 text-[10px] font-medium text-neutral-500 dark:bg-white/[0.07] dark:text-neutral-400">
                                {entry.tabLabel}
                              </span>
                            </div>
                            <p className="mt-0.5 text-[11px] text-neutral-500 dark:text-neutral-400">
                              {entry.description}
                            </p>
                          </div>
                          <ChevronRight className="h-3.5 w-3.5 shrink-0 text-neutral-400" />
                        </button>
                      ))}
                    </SectionCard>
                  ) : (
                    <div className="rounded-xl border border-dashed border-black/[0.1] px-6 py-10 text-center text-xs text-neutral-400 dark:border-white/[0.1] dark:text-neutral-500">
                      Try searching for &ldquo;theme&rdquo;, &ldquo;font&rdquo;,
                      &ldquo;diff&rdquo;, &ldquo;notifications&rdquo;,
                      &ldquo;compact&rdquo;, or &ldquo;字号 / 通知 / 快捷键&rdquo;.
                    </div>
                  )}
                </section>
              ) : (
                <>
                  {/* 1. GENERAL */}
                  {tab === 'general' && (
                    <>
                      <section className="flex flex-col gap-3">
                        <div>
                          <h2 className="text-sm font-medium text-neutral-950 dark:text-neutral-100">
                            Appearance
                          </h2>
                          <p className="text-xs text-neutral-500 dark:text-neutral-400">
                            Choose Geist Monochrome Light, Stealth Dark, or follow
                            your macOS system appearance.
                          </p>
                        </div>

                        <div className="grid grid-cols-3 gap-2.5">
                          {(
                            [
                              {
                                id: 'light' as ThemeMode,
                                title: 'Light · Geist',
                                desc: 'Pure monochrome white',
                                icon: <Sun className="h-4 w-4" />,
                                swatchClass:
                                  'border-black/[0.08] bg-[#FAFAFA] text-neutral-900'
                              },
                              {
                                id: 'dark' as ThemeMode,
                                title: 'Dark · Stealth',
                                desc: 'Deep studio obsidian',
                                icon: <Moon className="h-4 w-4" />,
                                swatchClass:
                                  'border-white/10 bg-[#09090B] text-neutral-100'
                              },
                              {
                                id: 'system' as ThemeMode,
                                title: 'System · Auto',
                                desc: 'Match OS appearance',
                                icon: <Monitor className="h-4 w-4" />,
                                swatchClass:
                                  'border-black/[0.08] bg-gradient-to-br from-[#FAFAFA] to-[#18181B] text-neutral-700 dark:border-white/10 dark:text-neutral-200'
                              }
                            ] as const
                          ).map((opt) => {
                            const active = resolvedThemeMode === opt.id
                            return (
                              <button
                                key={opt.id}
                                type="button"
                                onClick={() => handleSelectThemeMode(opt.id)}
                                className={`flex items-center gap-3 rounded-xl border p-3 text-left transition-all ${
                                  active
                                    ? 'border-neutral-950 bg-black/[0.025] dark:border-neutral-200 dark:bg-white/[0.05]'
                                    : 'border-black/[0.08] bg-white hover:border-black/20 dark:border-white/[0.08] dark:bg-[#121216] dark:hover:border-white/20'
                                }`}
                              >
                                <div
                                  className={`flex h-8 w-8 shrink-0 items-center justify-center rounded-lg border ${opt.swatchClass}`}
                                >
                                  {opt.icon}
                                </div>
                                <div className="min-w-0">
                                  <div className="truncate text-xs font-medium text-neutral-950 dark:text-neutral-100">
                                    {opt.title}
                                  </div>
                                  <div className="truncate text-[11px] text-neutral-500 dark:text-neutral-400">
                                    {opt.desc}
                                  </div>
                                </div>
                              </button>
                            )
                          })}
                        </div>
                      </section>

                      <section className="flex flex-col gap-3 border-t border-black/[0.06] pt-5 dark:border-white/[0.06]">
                        <div className="flex items-start justify-between gap-3">
                          <div>
                            <h2 className="text-sm font-medium text-neutral-950 dark:text-neutral-100">
                              Chat Font Size
                            </h2>
                            <p className="text-xs text-neutral-500 dark:text-neutral-400">
                              Adjust reading density for messages, Markdown tables,
                              and code blocks.
                            </p>
                          </div>
                          <div className="flex shrink-0 items-center gap-2">
                            <span className="rounded-md bg-black/[0.05] px-2 py-0.5 font-mono text-[11px] font-medium tabular-nums text-neutral-800 dark:bg-white/[0.08] dark:text-neutral-200">
                              {settings.chatFontSize}px
                            </span>
                            {(settings.chatFontSize !== CHAT_FONT_SIZE_DEFAULT ||
                              !settings.chatFontSyncScale) && (
                              <button
                                type="button"
                                onClick={() =>
                                  onUpdateSettings({
                                    chatFontSize: CHAT_FONT_SIZE_DEFAULT,
                                    chatFontSyncScale: true
                                  })
                                }
                                className="rounded-md px-2 py-0.5 text-[11px] font-medium text-neutral-500 transition-colors hover:bg-black/[0.05] hover:text-neutral-950 dark:text-neutral-400 dark:hover:bg-white/[0.06] dark:hover:text-neutral-100"
                              >
                                Reset
                              </button>
                            )}
                          </div>
                        </div>

                        <div className="flex flex-col gap-3.5 rounded-xl border border-black/[0.08] bg-[#FAFAFA]/70 p-4 dark:border-white/[0.08] dark:bg-[#121216]">
                          <div className="grid grid-cols-4 gap-2">
                            {[
                              { label: 'Compact', size: 13 },
                              { label: 'Default', size: 14 },
                              { label: 'Comfortable', size: 15.5 },
                              { label: 'Large', size: 17 }
                            ].map((preset) => {
                              const active = settings.chatFontSize === preset.size
                              return (
                                <button
                                  key={preset.label}
                                  type="button"
                                  onClick={() =>
                                    onUpdateSettings({ chatFontSize: preset.size })
                                  }
                                  className={`flex flex-col items-center justify-center rounded-lg border px-2.5 py-2 text-center transition-colors ${
                                    active
                                      ? 'border-neutral-950 bg-neutral-950 text-white dark:border-neutral-100 dark:bg-neutral-100 dark:text-neutral-950'
                                      : 'border-black/[0.08] bg-white text-neutral-700 hover:border-black/20 hover:text-neutral-950 dark:border-white/[0.08] dark:bg-[#18181C] dark:text-neutral-300 dark:hover:border-white/20 dark:hover:text-white'
                                  }`}
                                >
                                  <span className="text-xs font-medium">
                                    {preset.label}
                                  </span>
                                  <span
                                    className={`font-mono text-[10px] tabular-nums ${
                                      active
                                        ? 'opacity-75'
                                        : 'text-neutral-400 dark:text-neutral-500'
                                    }`}
                                  >
                                    {preset.size}px
                                  </span>
                                </button>
                              )
                            })}
                          </div>

                          <div className="flex items-center gap-3">
                            <span className="text-[11px] font-medium text-neutral-400">
                              A
                            </span>
                            <input
                              type="range"
                              aria-label="Chat font size"
                              min={CHAT_FONT_SIZE_MIN}
                              max={CHAT_FONT_SIZE_MAX}
                              step={0.5}
                              value={settings.chatFontSize}
                              onChange={(e) =>
                                onUpdateSettings({
                                  chatFontSize: Number(e.target.value)
                                })
                              }
                              className="h-1.5 flex-1 cursor-pointer accent-neutral-950 dark:accent-neutral-100"
                            />
                            <span className="text-sm font-medium text-neutral-600 dark:text-neutral-300">
                              A
                            </span>
                          </div>

                          <div className="flex items-center justify-between gap-4 border-t border-black/[0.06] pt-3 dark:border-white/[0.06]">
                            <div>
                              <div className="text-xs font-medium text-neutral-900 dark:text-neutral-100">
                                Scale code &amp; tables together
                              </div>
                              <div className="text-[11px] text-neutral-500 dark:text-neutral-400">
                                Keep monospace code blocks and tables proportional
                                to body text.
                              </div>
                            </div>
                            <ToggleSwitch
                              ariaLabel="Scale code and tables together"
                              checked={settings.chatFontSyncScale}
                              onChange={(next) =>
                                onUpdateSettings({ chatFontSyncScale: next })
                              }
                            />
                          </div>

                          <div className="rounded-lg border border-black/[0.06] bg-white px-3.5 py-2.5 dark:border-white/[0.07] dark:bg-[#0D0D10]">
                            <div className="mb-1 text-[10px] font-medium uppercase tracking-wider text-neutral-400 dark:text-neutral-500">
                              Preview
                            </div>
                            <p
                              style={{
                                fontSize: 'var(--chat-font-size, 14px)',
                                lineHeight: 'var(--chat-line-height, 1.65)'
                              }}
                              className="text-neutral-800 dark:text-neutral-200"
                            >
                              Updated{' '}
                              <code
                                style={{
                                  fontSize:
                                    'calc(var(--chat-code-size, 12.5px) * 0.94)'
                                }}
                                className="rounded-[5px] border border-black/[0.06] bg-black/[0.04] px-1.5 py-[1px] font-mono text-neutral-900 dark:border-white/[0.08] dark:bg-white/[0.07] dark:text-neutral-100"
                              >
                                ProcessTraceDisclosure.tsx
                              </code>{' '}
                              to show high-signal edits inline and fold routine
                              file reads.
                            </p>
                          </div>
                        </div>
                      </section>

                      <section className="flex flex-col gap-3 border-t border-black/[0.06] pt-5 dark:border-white/[0.06]">
                        <div>
                          <h2 className="text-sm font-medium text-neutral-950 dark:text-neutral-100">
                            Workspace
                          </h2>
                          <p className="text-xs text-neutral-500 dark:text-neutral-400">
                            Default Git repository path used when dispatching new
                            Bots.
                          </p>
                        </div>

                        <div className="rounded-xl border border-black/[0.08] bg-[#FAFAFA]/70 p-4 dark:border-white/[0.08] dark:bg-[#121216]">
                          <label className="flex flex-col gap-1.5">
                            <span className="flex items-center gap-1.5 text-xs font-medium text-neutral-800 dark:text-neutral-200">
                              <FolderGit2 className="h-3.5 w-3.5 text-neutral-500 dark:text-neutral-400" />
                              Default Git Repository Path
                            </span>
                            <input
                              value={settings.defaultRepoPath}
                              onChange={(e) =>
                                onUpdateSettings({
                                  defaultRepoPath: e.target.value
                                })
                              }
                              placeholder="/path/to/your/git/repo (defaults to daemon cwd)"
                              className="rounded-lg border border-black/[0.09] bg-white px-3 py-2 font-mono text-xs text-neutral-900 placeholder:text-neutral-400 focus:border-neutral-900/35 focus:outline-none dark:border-white/[0.09] dark:bg-[#0B0B0E] dark:text-neutral-100 dark:focus:border-white/30"
                            />
                          </label>
                        </div>
                      </section>
                    </>
                  )}

                  {/* 2. CHAT & EDITOR */}
                  {tab === 'chat_editor' && (
                    <>
                      <section className="flex flex-col gap-3">
                        <div>
                          <h2 className="text-sm font-medium text-neutral-950 dark:text-neutral-100">
                            Chat Interaction &amp; Trace
                          </h2>
                          <p className="text-xs text-neutral-500 dark:text-neutral-400">
                            Control message submission, thinking process
                            disclosure, and inline diff cards.
                          </p>
                        </div>

                        <SectionCard>
                          <SettingRow
                            title="Send Message Key"
                            description="Keybinding to submit a prompt from the chat composer."
                            control={
                              <SegmentedControl<SendShortcut>
                                value={settings.sendShortcut}
                                options={[
                                  { value: 'cmd_enter', label: '⌘Enter' },
                                  { value: 'enter', label: 'Enter' }
                                ]}
                                onChange={(sendShortcut) =>
                                  onUpdateSettings({ sendShortcut })
                                }
                              />
                            }
                          />

                          <SettingRow
                            title="Thinking Process Display"
                            description="Smart keeps edits & commands visible while folding routine reads."
                            control={
                              <SegmentedControl<TraceDisplayMode>
                                value={settings.traceDisplayMode}
                                options={[
                                  { value: 'smart', label: 'Smart' },
                                  { value: 'collapsed', label: 'Collapsed' },
                                  { value: 'expanded', label: 'Expanded' }
                                ]}
                                onChange={(traceDisplayMode) =>
                                  onUpdateSettings({ traceDisplayMode })
                                }
                              />
                            }
                          />

                          <SettingRow
                            title="Collapse file diff cards by default"
                            description="Show compact filename + line delta headers until expanded."
                            control={
                              <ToggleSwitch
                                ariaLabel="Collapse file diff cards by default"
                                checked={settings.diffCollapsedByDefault}
                                onChange={(diffCollapsedByDefault) =>
                                  onUpdateSettings({ diffCollapsedByDefault })
                                }
                              />
                            }
                          />
                        </SectionCard>
                      </section>

                      <section className="flex flex-col gap-3 border-t border-black/[0.06] pt-5 dark:border-white/[0.06]">
                        <div>
                          <h2 className="text-sm font-medium text-neutral-950 dark:text-neutral-100">
                            Code Blocks &amp; Workspace Editor
                          </h2>
                          <p className="text-xs text-neutral-500 dark:text-neutral-400">
                            Configure Markdown code rendering, built-in editor
                            auto-save, and Git worktree lifecycle.
                          </p>
                        </div>

                        <SectionCard>
                          <SettingRow
                            title="Show code block line numbers"
                            description="Display line numbers in fenced code blocks inside chat."
                            control={
                              <ToggleSwitch
                                ariaLabel="Show code block line numbers"
                                checked={settings.codeShowLineNumbers}
                                onChange={(codeShowLineNumbers) =>
                                  onUpdateSettings({ codeShowLineNumbers })
                                }
                              />
                            }
                          />

                          <SettingRow
                            title="Wrap long code lines"
                            description="Soft-wrap overflowing code lines instead of horizontal scrolling."
                            control={
                              <ToggleSwitch
                                ariaLabel="Wrap long code lines"
                                checked={settings.codeWrapLines}
                                onChange={(codeWrapLines) =>
                                  onUpdateSettings({ codeWrapLines })
                                }
                              />
                            }
                          />

                          <SettingRow
                            title="Editor Auto-Save"
                            description="Automatically persist file edits in the Code Workspace pane."
                            control={
                              <ToggleSwitch
                                ariaLabel="Editor Auto-Save"
                                checked={settings.editorAutoSave}
                                onChange={(editorAutoSave) =>
                                  onUpdateSettings({ editorAutoSave })
                                }
                              />
                            }
                          />

                          <SettingRow
                            title="Default External Editor"
                            description="Application used when opening files or worktrees externally."
                            control={
                              <select
                                aria-label="Default External Editor"
                                value={settings.externalEditor}
                                onChange={(e) =>
                                  onUpdateSettings({
                                    externalEditor: e.target
                                      .value as ExternalEditor
                                  })
                                }
                                className="rounded-lg border border-black/[0.09] bg-white px-2.5 py-1.5 text-xs font-medium text-neutral-800 outline-none hover:border-black/20 dark:border-white/[0.09] dark:bg-[#0B0B0E] dark:text-neutral-200 dark:hover:border-white/20"
                              >
                                <option value="cursor">Cursor</option>
                                <option value="vscode">VS Code</option>
                                <option value="zed">Zed</option>
                                <option value="windsurf">Windsurf</option>
                              </select>
                            }
                          />

                          <SettingRow
                            title="Auto-cleanup Git worktree on archive"
                            description="Remove temporary Git worktree folders when removing a Bot."
                            control={
                              <ToggleSwitch
                                ariaLabel="Auto-cleanup Git worktree on archive"
                                checked={settings.autoCleanupWorktree}
                                onChange={(autoCleanupWorktree) =>
                                  onUpdateSettings({ autoCleanupWorktree })
                                }
                              />
                            }
                          />
                        </SectionCard>
                      </section>
                    </>
                  )}

                  {/* 3. NOTIFICATIONS */}
                  {tab === 'notifications' && (
                    <>
                      <section className="flex flex-col gap-3">
                        <div className="flex items-start justify-between gap-3">
                          <div>
                            <h2 className="text-sm font-medium text-neutral-950 dark:text-neutral-100">
                              Desktop Alerts
                            </h2>
                            <p className="text-xs text-neutral-500 dark:text-neutral-400">
                              Stay notified when long-running parallel Bots finish
                              or pause for approval.
                            </p>
                          </div>
                          <div className="flex items-center gap-2">
                            {testAlertStatus && (
                              <span className="text-[11px] font-medium text-emerald-600 dark:text-emerald-400">
                                {testAlertStatus}
                              </span>
                            )}
                            <button
                              type="button"
                              onClick={() => void handleSendTestAlert()}
                              className="flex shrink-0 items-center gap-1.5 rounded-lg border border-black/[0.09] bg-white px-2.5 py-1.5 text-xs font-medium text-neutral-700 transition-colors hover:border-black/20 hover:text-neutral-950 dark:border-white/[0.09] dark:bg-[#141418] dark:text-neutral-200 dark:hover:border-white/20"
                            >
                              <Bell className="h-3.5 w-3.5" />
                              Send Test Alert
                            </button>
                          </div>
                        </div>

                        <SectionCard>
                          <SettingRow
                            title="Enable Desktop Notifications"
                            description="Send native OS notifications for Bot activity."
                            control={
                              <ToggleSwitch
                                ariaLabel="Enable Desktop Notifications"
                                checked={settings.notificationsEnabled}
                                onChange={(notificationsEnabled) =>
                                  onUpdateSettings({ notificationsEnabled })
                                }
                              />
                            }
                          />

                          <SettingRow
                            title="Only notify when window is unfocused"
                            description="Suppress OS banners while you are actively viewing Flock."
                            control={
                              <ToggleSwitch
                                ariaLabel="Only notify when window is unfocused"
                                disabled={!settings.notificationsEnabled}
                                checked={settings.notifyBackgroundOnly}
                                onChange={(notifyBackgroundOnly) =>
                                  onUpdateSettings({ notifyBackgroundOnly })
                                }
                              />
                            }
                          />

                          <SettingRow
                            title="Notification Sound"
                            description="Audio cue played alongside desktop alerts."
                            control={
                              <select
                                aria-label="Notification Sound"
                                disabled={!settings.notificationsEnabled}
                                value={settings.notificationSound}
                                onChange={(e) =>
                                  onUpdateSettings({
                                    notificationSound: e.target
                                      .value as NotificationSound
                                  })
                                }
                                className="rounded-lg border border-black/[0.09] bg-white px-2.5 py-1.5 text-xs font-medium text-neutral-800 outline-none hover:border-black/20 disabled:opacity-40 dark:border-white/[0.09] dark:bg-[#0B0B0E] dark:text-neutral-200 dark:hover:border-white/20"
                              >
                                <option value="chime">Chime</option>
                                <option value="glass">Glass</option>
                                <option value="muted">Muted</option>
                              </select>
                            }
                          />
                        </SectionCard>
                      </section>

                      <section className="flex flex-col gap-3 border-t border-black/[0.06] pt-5 dark:border-white/[0.06]">
                        <div>
                          <h2 className="text-sm font-medium text-neutral-950 dark:text-neutral-100">
                            Trigger Events
                          </h2>
                          <p className="text-xs text-neutral-500 dark:text-neutral-400">
                            Choose which Bot lifecycle events trigger a
                            notification.
                          </p>
                        </div>

                        <SectionCard>
                          <SettingRow
                            title="Bot finishes a turn"
                            description="Alert when an agent completes its response or task."
                            control={
                              <ToggleSwitch
                                ariaLabel="Notify when Bot finishes a turn"
                                disabled={!settings.notificationsEnabled}
                                checked={settings.notifyOnComplete}
                                onChange={(notifyOnComplete) =>
                                  onUpdateSettings({ notifyOnComplete })
                                }
                              />
                            }
                          />

                          <SettingRow
                            title="Approval required"
                            description="Alert immediately when a Bot waits for command approval."
                            control={
                              <ToggleSwitch
                                ariaLabel="Notify when approval is required"
                                disabled={!settings.notificationsEnabled}
                                checked={settings.notifyOnApproval}
                                onChange={(notifyOnApproval) =>
                                  onUpdateSettings({ notifyOnApproval })
                                }
                              />
                            }
                          />

                          <SettingRow
                            title="Error or Guard block"
                            description="Alert when a CLI exits unexpectedly or hits a guardrail."
                            control={
                              <ToggleSwitch
                                ariaLabel="Notify on error or guard block"
                                disabled={!settings.notificationsEnabled}
                                checked={settings.notifyOnError}
                                onChange={(notifyOnError) =>
                                  onUpdateSettings({ notifyOnError })
                                }
                              />
                            }
                          />
                        </SectionCard>
                      </section>
                    </>
                  )}

                  {/* 4. AGENTS & DEFAULTS */}
                  {tab === 'agents' && (
                    <>
                      <section className="flex flex-col gap-3">
                        <div className="flex items-start justify-between gap-3">
                          <div>
                            <h2 className="text-sm font-medium text-neutral-950 dark:text-neutral-100">
                              Installed Agents
                            </h2>
                            <p className="text-xs text-neutral-500 dark:text-neutral-400">
                              Detected on host PATH. Click any installed agent to
                              set it as your default runtime.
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

                      {settings.defaultRuntime !== 'shell' && (
                        <section className="flex flex-col gap-3 border-t border-black/[0.06] pt-5 dark:border-white/[0.06]">
                          <div className="flex items-center justify-between">
                            <div>
                              <h2 className="text-sm font-medium text-neutral-950 dark:text-neutral-100">
                                Default Model &amp; Reasoning
                              </h2>
                              <p className="text-xs text-neutral-500 dark:text-neutral-400">
                                Passed via{' '}
                                <code className="font-mono">--model</code> when
                                creating new Bots or Automations.
                              </p>
                            </div>
                            {settings.defaultModel && (
                              <button
                                type="button"
                                onClick={() =>
                                  onUpdateSettings({ defaultModel: '' })
                                }
                                className="rounded-md px-2 py-1 text-[11px] font-medium text-neutral-500 hover:bg-black/[0.05] hover:text-neutral-950 dark:text-neutral-400 dark:hover:bg-white/[0.06] dark:hover:text-neutral-100"
                              >
                                Use CLI Default
                              </button>
                            )}
                          </div>

                          <div className="flex flex-wrap gap-1.5">
                            <button
                              type="button"
                              onClick={() =>
                                onUpdateSettings({ defaultModel: '' })
                              }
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
                                onClick={() =>
                                  onUpdateSettings({ defaultModel: m })
                                }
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

                          <div className="grid grid-cols-1 gap-4 rounded-xl border border-black/[0.08] bg-[#FAFAFA]/70 p-3.5 sm:grid-cols-2 dark:border-white/[0.08] dark:bg-[#121216]">
                            <div className="flex flex-col gap-2">
                              <div>
                                <div className="text-xs font-medium text-neutral-900 dark:text-neutral-100">
                                  Default Context Window
                                </div>
                                <p className="text-[11px] text-neutral-500 dark:text-neutral-400">
                                  Capacity denominator shown in the Context Usage
                                  bar.
                                </p>
                              </div>
                              <div className="flex flex-wrap gap-1.5">
                                {CONTEXT_WINDOW_PRESETS.map((preset) => (
                                  <button
                                    key={preset.value}
                                    type="button"
                                    onClick={() =>
                                      onUpdateSettings({
                                        defaultContextWindow: preset.value
                                      })
                                    }
                                    className={`rounded-lg px-2.5 py-1 font-mono text-xs transition-colors ${
                                      settings.defaultContextWindow ===
                                      preset.value
                                        ? 'bg-neutral-950 font-medium text-white dark:bg-neutral-100 dark:text-neutral-950'
                                        : 'border border-black/[0.08] bg-white text-neutral-600 hover:text-neutral-950 dark:border-white/[0.08] dark:bg-[#141417] dark:text-neutral-400 dark:hover:text-neutral-100'
                                    }`}
                                  >
                                    {preset.label}
                                  </button>
                                ))}
                              </div>
                            </div>

                            <div className="flex flex-col gap-2">
                              <div>
                                <div className="text-xs font-medium text-neutral-900 dark:text-neutral-100">
                                  Default Reasoning Effort
                                </div>
                                <p className="text-[11px] text-neutral-500 dark:text-neutral-400">
                                  {supportsNativeReasoningEffort(
                                    settings.defaultRuntime
                                  )
                                    ? settings.defaultRuntime === 'claude_code'
                                      ? 'Passed directly to Claude Code via --effort.'
                                      : 'Passed directly to Codex via -c model_reasoning_effort.'
                                    : 'Native CLI flag supported on Claude Code & Codex; this runtime uses model defaults.'}
                                </p>
                              </div>
                              <div className="flex flex-wrap gap-1.5">
                                {REASONING_EFFORT_OPTIONS.map((opt) => (
                                  <button
                                    key={opt.value}
                                    type="button"
                                    onClick={() =>
                                      onUpdateSettings({
                                        defaultReasoningEffort: opt.value
                                      })
                                    }
                                    title={opt.description}
                                    className={`rounded-lg px-2.5 py-1 text-xs transition-colors ${
                                      settings.defaultReasoningEffort ===
                                      opt.value
                                        ? 'bg-neutral-950 font-medium text-white dark:bg-neutral-100 dark:text-neutral-950'
                                        : 'border border-black/[0.08] bg-white text-neutral-600 hover:text-neutral-950 dark:border-white/[0.08] dark:bg-[#141417] dark:text-neutral-400 dark:hover:text-neutral-100'
                                    }`}
                                  >
                                    {opt.label}
                                  </button>
                                ))}
                              </div>
                            </div>
                          </div>
                        </section>
                      )}

                      <section className="flex flex-col gap-3 border-t border-black/[0.06] pt-5 dark:border-white/[0.06]">
                        <div>
                          <h2 className="text-sm font-medium text-neutral-950 dark:text-neutral-100">
                            Context &amp; Memory Defaults
                          </h2>
                          <p className="text-xs text-neutral-500 dark:text-neutral-400">
                            Configure automatic context compaction and persistent
                            persona injection.
                          </p>
                        </div>

                        <SectionCard>
                          <SettingRow
                            title="Auto-Compact Context Threshold"
                            description="Automatically summarize older messages when context usage reaches this limit."
                            control={
                              <SegmentedControl<AutoCompactThreshold>
                                value={settings.autoCompactThreshold}
                                options={[
                                  { value: 0, label: 'Off' },
                                  { value: 75, label: '75%' },
                                  { value: 80, label: '80%' },
                                  { value: 90, label: '90%' }
                                ]}
                                onChange={(autoCompactThreshold) =>
                                  onUpdateSettings({ autoCompactThreshold })
                                }
                              />
                            }
                          />

                          <SettingRow
                            title="Auto-inject SOUL.md & MEMORY.md"
                            description="Include each Bot's persona and memory files at session startup."
                            control={
                              <ToggleSwitch
                                ariaLabel="Auto-inject SOUL.md and MEMORY.md"
                                checked={settings.autoInjectMemory}
                                onChange={(autoInjectMemory) =>
                                  onUpdateSettings({ autoInjectMemory })
                                }
                              />
                            }
                          />
                        </SectionCard>
                      </section>

                      {availableRuntimes.length > 0 && (
                        <section className="flex flex-col gap-3 border-t border-black/[0.06] pt-5 dark:border-white/[0.06]">
                          <div>
                            <h2 className="text-sm font-medium text-neutral-950 dark:text-neutral-100">
                              Available to install
                            </h2>
                            <p className="text-xs text-neutral-500 dark:text-neutral-400">
                              Flock reuses your existing CLI subscriptions. Install
                              in your terminal and sign in once, then click
                              Refresh.
                            </p>
                          </div>

                          <div className="flex flex-col divide-y divide-black/[0.06] overflow-hidden rounded-xl border border-black/[0.08] bg-[#FAFAFA]/70 dark:divide-white/[0.06] dark:border-white/[0.08] dark:bg-[#0B0B0E]">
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
                                        copyText(
                                          `install-${rt.id}`,
                                          rt.install_cmd!
                                        )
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

                      <section className="flex flex-col gap-3 border-t border-black/[0.06] pt-5 dark:border-white/[0.06]">
                        <div>
                          <h2 className="text-sm font-medium text-neutral-950 dark:text-neutral-100">
                            Security &amp; Guardrails
                          </h2>
                          <p className="text-xs text-neutral-500 dark:text-neutral-400">
                            Control default OS sandboxing, destructive command
                            guards, browser perception, and CLI overrides.
                          </p>
                        </div>

                        <SectionCard>
                          <SettingRow
                            title="Auto-Approve by Default"
                            description="Pass native CLI auto-approve flags (--force / --full-auto) inside each Bot's isolated Git worktree."
                            control={
                              <ToggleSwitch
                                ariaLabel="Auto-Approve by Default"
                                checked={
                                  settings.defaultSandboxMode === 'auto_approve'
                                }
                                onChange={(enabled) =>
                                  onUpdateSettings({
                                    defaultSandboxMode: enabled
                                      ? 'auto_approve'
                                      : 'standard'
                                  })
                                }
                              />
                            }
                          />

                          <SettingRow
                            title="Confirm Destructive Commands"
                            description="Require explicit confirmation before rm -rf, git push --force, or database drops."
                            control={
                              <ToggleSwitch
                                ariaLabel="Confirm Destructive Commands"
                                checked={settings.confirmDestructiveCmds}
                                onChange={(confirmDestructiveCmds) =>
                                  onUpdateSettings({ confirmDestructiveCmds })
                                }
                              />
                            }
                          />

                          <SettingRow
                            title="Enable Headless Browser Preview (CDP)"
                            description="Attach live Chromium screencast & visual annotation when a Preview URL is set."
                            control={
                              <ToggleSwitch
                                ariaLabel="Enable Headless Browser Preview"
                                checked={settings.enableCdpByDefault}
                                onChange={(enableCdpByDefault) =>
                                  onUpdateSettings({ enableCdpByDefault })
                                }
                              />
                            }
                          />

                          <div className="px-4 py-3.5">
                            <label className="flex flex-col gap-1.5">
                              <span className="flex items-center gap-1.5 text-xs font-medium text-neutral-800 dark:text-neutral-200">
                                <Terminal className="h-3.5 w-3.5 text-neutral-500 dark:text-neutral-400" />
                                Custom CLI Command Override (optional)
                              </span>
                              <input
                                value={settings.customCommand}
                                onChange={(e) =>
                                  onUpdateSettings({
                                    customCommand: e.target.value
                                  })
                                }
                                placeholder="Leave empty to use default binary (e.g. claude, codex, gemini)"
                                className="rounded-lg border border-black/[0.09] bg-white px-3 py-2 font-mono text-xs text-neutral-900 placeholder:text-neutral-400 focus:border-neutral-900/35 focus:outline-none dark:border-white/[0.09] dark:bg-[#0B0B0E] dark:text-neutral-100 dark:focus:border-white/30"
                              />
                            </label>
                          </div>
                        </SectionCard>
                      </section>
                    </>
                  )}

                  {/* 5. USAGE & QUOTAS */}
                  {tab === 'usage' && onRefreshAccountUsage && (
                    <SettingsUsageSection
                      usage={accountUsage}
                      onRefresh={onRefreshAccountUsage}
                    />
                  )}

                  {/* 6. MCP SERVERS */}
                  {tab === 'mcp' && (
                    <McpSettingsPanel
                      servers={mcpServers}
                      connected={connected}
                      onRefresh={loadExtensions}
                      onCreateMcpServer={onCreateMcpServer}
                      onUpdateMcpServer={onUpdateMcpServer}
                      onDeleteMcpServer={onDeleteMcpServer}
                      onFetchMcpJson={onFetchMcpJson}
                      onSaveMcpJson={onSaveMcpJson}
                      onProbeMcpServer={onProbeMcpServer}
                    />
                  )}

                  {/* 7. SKILLS */}
                  {tab === 'skills' && (
                    <section className="flex flex-col gap-5">
                      <div>
                        <h2 className="text-sm font-medium text-neutral-950 dark:text-neutral-100">
                          Skills
                        </h2>
                        <p className="text-xs text-neutral-500 dark:text-neutral-400">
                          Reusable instructions invoked with{' '}
                          <code className="font-mono">/&lt;name&gt;</code> in
                          chat. Also auto-discovers{' '}
                          <code className="font-mono">
                            .flock/skills/*/SKILL.md
                          </code>{' '}
                          in your repository.
                        </p>
                      </div>

                      <form
                        onSubmit={(e) => void handleAddSkill(e)}
                        className="flex flex-col gap-2.5 rounded-xl border border-black/[0.08] bg-[#FAFAFA]/70 p-4 dark:border-white/[0.08] dark:bg-[#121216]"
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
                          placeholder="Markdown instructions injected when you type /<name>…"
                          className="resize-none rounded-lg border border-black/[0.09] bg-white px-3 py-2 text-xs text-neutral-950 placeholder:text-neutral-400 focus:border-neutral-900/35 focus:outline-none dark:border-white/[0.09] dark:bg-[#0B0B0E] dark:text-neutral-100 dark:focus:border-white/30"
                        />

                        <div className="flex justify-end pt-0.5">
                          <button
                            type="submit"
                            disabled={
                              !skillName.trim() ||
                              !skillInstructions.trim() ||
                              extBusy
                            }
                            className="flex items-center gap-1 rounded-lg bg-neutral-950 px-3 py-1.5 text-xs font-medium text-white transition-colors hover:bg-neutral-800 disabled:opacity-40 dark:bg-neutral-100 dark:text-neutral-950 dark:hover:bg-white"
                          >
                            <Plus className="h-3.5 w-3.5" />
                            Add Skill
                          </button>
                        </div>
                      </form>

                      <div className="flex flex-col gap-2">
                        {skills.length === 0 ? (
                          <p className="py-6 text-center text-xs text-neutral-400 dark:text-neutral-500">
                            No skills configured yet.
                          </p>
                        ) : (
                          skills.map((sk) => (
                            <div
                              key={sk.id}
                              className="flex flex-col gap-1.5 rounded-xl border border-black/[0.08] bg-white p-3.5 dark:border-white/[0.08] dark:bg-[#121216]"
                            >
                              <div className="flex items-center justify-between gap-2">
                                <div className="flex items-center gap-2">
                                  <code className="rounded bg-black/[0.05] px-1.5 py-0.5 font-mono text-[11px] font-medium text-neutral-950 dark:bg-white/[0.08] dark:text-neutral-100">
                                    /{sk.name}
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

                  {/* 8. CHANNELS */}
                  {tab === 'channels' &&
                    onFetchChannels &&
                    onCreateChannel &&
                    onUpdateChannel &&
                    onDeleteChannel &&
                    onFetchChannelBindings &&
                    onDeleteChannelBinding && (
                      <ChannelsSettingsPanel
                        serverUrl={serverUrl}
                        onFetchChannels={onFetchChannels}
                        onCreateChannel={onCreateChannel}
                        onUpdateChannel={onUpdateChannel}
                        onDeleteChannel={onDeleteChannel}
                        onFetchBindings={onFetchChannelBindings}
                        onDeleteBinding={onDeleteChannelBinding}
                      />
                    )}

                  {/* 9. ORCHESTRATION & CORE */}
                  {tab === 'orchestration' && (
                    <>
                      <section className="flex flex-col gap-3">
                        <div>
                          <h2 className="text-sm font-medium text-neutral-950 dark:text-neutral-100">
                            Parallel Execution Queue
                          </h2>
                          <p className="text-xs text-neutral-500 dark:text-neutral-400">
                            Limit how many Bots run concurrently on this machine.
                            Additional Bots queue automatically in FIFO order.
                          </p>
                        </div>

                        <SectionCard>
                          <SettingRow
                            title="Max Concurrent Bots"
                            description="Applied live to the Rust core daemon (1 – 16)."
                            control={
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
                                  className="flex h-7 w-7 items-center justify-center rounded-lg border border-black/[0.09] bg-white text-sm font-medium text-neutral-700 hover:border-black/20 hover:text-neutral-950 disabled:opacity-40 dark:border-white/[0.09] dark:bg-[#0B0B0E] dark:text-neutral-200 dark:hover:border-white/20"
                                >
                                  -
                                </button>
                                <span className="w-8 text-center font-mono text-sm font-semibold tabular-nums text-neutral-900 dark:text-neutral-100">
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
                                  className="flex h-7 w-7 items-center justify-center rounded-lg border border-black/[0.09] bg-white text-sm font-medium text-neutral-700 hover:border-black/20 hover:text-neutral-950 disabled:opacity-40 dark:border-white/[0.09] dark:bg-[#0B0B0E] dark:text-neutral-200 dark:hover:border-white/20"
                                >
                                  +
                                </button>
                              </div>
                            }
                          />

                          <SettingRow
                            title="Idle Session Hibernation"
                            description="Stop idle CLI/ACP processes while preserving session IDs for seamless resume."
                            control={
                              <select
                                aria-label="Idle Session Hibernation"
                                disabled={!connected || savingConcurrency}
                                value={daemonInfo?.idle_hibernate_minutes ?? 30}
                                onChange={(e) =>
                                  void handleIdleHibernateChange(
                                    Number(e.target.value)
                                  )
                                }
                                className="rounded-lg border border-black/[0.09] bg-white px-2.5 py-1.5 text-xs font-medium text-neutral-800 outline-none hover:border-black/20 disabled:opacity-40 dark:border-white/[0.09] dark:bg-[#0B0B0E] dark:text-neutral-200 dark:hover:border-white/20"
                              >
                                <option value={15}>15 min</option>
                                <option value={30}>30 min (default)</option>
                                <option value={60}>1 hour</option>
                                <option value={120}>2 hours</option>
                                <option value={240}>4 hours</option>
                                <option value={480}>8 hours</option>
                                <option value={1440}>24 hours</option>
                                <option value={0}>Never</option>
                              </select>
                            }
                          />

                          <SettingRow
                            title="ACP Stall Timeout"
                            description="Terminate an active CLI/ACP turn if no streaming output arrives within this window."
                            control={
                              <select
                                aria-label="ACP Stall Timeout"
                                disabled={!connected || savingConcurrency}
                                value={daemonInfo?.acp_idle_timeout_secs ?? 600}
                                onChange={(e) =>
                                  void handleAcpIdleTimeoutChange(
                                    Number(e.target.value)
                                  )
                                }
                                className="rounded-lg border border-black/[0.09] bg-white px-2.5 py-1.5 text-xs font-medium text-neutral-800 outline-none hover:border-black/20 disabled:opacity-40 dark:border-white/[0.09] dark:bg-[#0B0B0E] dark:text-neutral-200 dark:hover:border-white/20"
                              >
                                <option value={180}>3 min</option>
                                <option value={300}>5 min</option>
                                <option value={600}>10 min (default)</option>
                                <option value={900}>15 min</option>
                                <option value={1200}>20 min</option>
                                <option value={1800}>30 min</option>
                                <option value={3600}>60 min</option>
                              </select>
                            }
                          />
                        </SectionCard>
                      </section>

                      <section className="flex flex-col gap-3 border-t border-black/[0.06] pt-5 dark:border-white/[0.06]">
                        <div>
                          <h2 className="text-sm font-medium text-neutral-950 dark:text-neutral-100">
                            Rust Core Daemon &amp; Endpoints
                          </h2>
                          <p className="text-xs text-neutral-500 dark:text-neutral-400">
                            Local orchestration engine status and MCP server
                            endpoint for external agents.
                          </p>
                        </div>

                        <SectionCard>
                          <div className="flex items-center justify-between px-4 py-3 text-xs">
                            <span className="flex items-center gap-2 font-medium text-neutral-700 dark:text-neutral-300">
                              <span
                                className={`h-2 w-2 rounded-full ${
                                  connected ? 'bg-emerald-500' : 'bg-rose-500'
                                }`}
                              />
                              Status
                            </span>
                            <span className="font-mono text-[11px] text-neutral-600 dark:text-neutral-400">
                              {connected
                                ? `Connected · v${daemonInfo?.version ?? '0.2.0'}`
                                : 'Offline'}
                            </span>
                          </div>

                          <div className="flex items-center justify-between px-4 py-3 text-xs">
                            <span className="flex items-center gap-2 font-medium text-neutral-700 dark:text-neutral-300">
                              <Globe className="h-3.5 w-3.5 text-neutral-400" />
                              Headless Chromium (CDP)
                            </span>
                            <span className="font-mono text-[11px] text-neutral-600 dark:text-neutral-400">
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
                              className="flex items-center justify-between px-4 py-2.5 text-xs"
                            >
                              <span className="text-neutral-600 dark:text-neutral-400">
                                {ep.label}
                              </span>
                              <div className="flex items-center gap-1.5">
                                <code className="rounded border border-black/[0.06] bg-white px-2 py-0.5 font-mono text-[11px] text-neutral-700 dark:border-white/[0.07] dark:bg-[#0B0B0E] dark:text-neutral-300">
                                  {ep.value}
                                </code>
                                <button
                                  type="button"
                                  onClick={() => copyText(ep.key, ep.value)}
                                  className="flex h-6 w-6 items-center justify-center rounded-md border border-black/[0.08] bg-white text-neutral-500 hover:border-black/20 hover:text-neutral-900 dark:border-white/[0.08] dark:bg-[#0B0B0E] dark:text-neutral-400 dark:hover:border-white/20 dark:hover:text-neutral-100"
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
                        </SectionCard>
                      </section>

                      <section className="flex flex-col gap-3 border-t border-black/[0.06] pt-5 dark:border-white/[0.06]">
                        <div>
                          <h2 className="text-sm font-medium text-neutral-950 dark:text-neutral-100">
                            Remote Server Connection
                          </h2>
                          <p className="text-xs text-neutral-500 dark:text-neutral-400">
                            Connect this UI to a self-hosted remote Flock server.
                            Leave Server URL empty to auto-detect local daemon.
                          </p>
                        </div>

                        <div className="flex flex-col gap-3 rounded-xl border border-black/[0.08] bg-[#FAFAFA]/70 p-4 dark:border-white/[0.08] dark:bg-[#121216]">
                          <label className="flex flex-col gap-1.5">
                            <span className="text-xs font-medium text-neutral-800 dark:text-neutral-200">
                              Remote Server URL (optional)
                            </span>
                            <input
                              value={draftServerUrl}
                              onChange={(e) => setDraftServerUrl(e.target.value)}
                              placeholder={`Auto (${serverUrl})`}
                              className="rounded-lg border border-black/[0.09] bg-white px-3 py-2 font-mono text-xs text-neutral-900 placeholder:text-neutral-400 focus:border-neutral-900/35 focus:outline-none dark:border-white/[0.09] dark:bg-[#0B0B0E] dark:text-neutral-100 dark:focus:border-white/30"
                            />
                          </label>

                          <label className="flex flex-col gap-1.5">
                            <span className="text-xs font-medium text-neutral-800 dark:text-neutral-200">
                              Access Token (FLOCK_AUTH_TOKEN)
                            </span>
                            <input
                              type="password"
                              value={draftToken}
                              onChange={(e) => setDraftToken(e.target.value)}
                              placeholder="Leave empty if server has no token"
                              className="rounded-lg border border-black/[0.09] bg-white px-3 py-2 font-mono text-xs text-neutral-900 placeholder:text-neutral-400 focus:border-neutral-900/35 focus:outline-none dark:border-white/[0.09] dark:bg-[#0B0B0E] dark:text-neutral-100 dark:focus:border-white/30"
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
                                window.setTimeout(
                                  () => setConnSaved(false),
                                  2000
                                )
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

                  {/* 10. SHORTCUTS */}
                  {tab === 'shortcuts' && (
                    <section className="flex flex-col gap-3">
                      <div>
                        <h2 className="text-sm font-medium text-neutral-950 dark:text-neutral-100">
                          Keyboard Shortcuts
                        </h2>
                        <p className="text-xs text-neutral-500 dark:text-neutral-400">
                          Navigate parallel Bots and dispatch tasks without
                          leaving the keyboard.
                        </p>
                      </div>

                      <SectionCard>
                        {shortcutsList.map((sc) => (
                          <div
                            key={`${sc.keys}-${sc.action}`}
                            className="flex items-center justify-between px-4 py-2.5 text-xs"
                          >
                            <span className="text-neutral-700 dark:text-neutral-300">
                              {sc.action}
                            </span>
                            <kbd className="rounded-md border border-black/[0.08] bg-white px-2 py-0.5 font-mono text-[11px] font-medium text-neutral-600 dark:border-white/[0.09] dark:bg-[#0B0B0E] dark:text-neutral-300">
                              {sc.keys}
                            </kbd>
                          </div>
                        ))}
                      </SectionCard>
                    </section>
                  )}

                  {/* 11. BACKUP & ABOUT */}
                  {tab === 'backup_about' && (
                    <>
                      <section className="flex flex-col gap-3">
                        <div>
                          <h2 className="text-sm font-medium text-neutral-950 dark:text-neutral-100">
                            Settings Backup &amp; Storage
                          </h2>
                          <p className="text-xs text-neutral-500 dark:text-neutral-400">
                            Export or restore your local Flock preferences as JSON,
                            or clear cached UI state.
                          </p>
                        </div>

                        <SectionCard>
                          <SettingRow
                            title="Export Settings JSON"
                            description="Copy or download all current Flock preferences."
                            control={
                              <div className="flex items-center gap-1.5">
                                <button
                                  type="button"
                                  onClick={() =>
                                    copyText(
                                      'settings-json',
                                      JSON.stringify(settings, null, 2)
                                    )
                                  }
                                  className="flex items-center gap-1.5 rounded-lg border border-black/[0.09] bg-white px-2.5 py-1.5 text-xs font-medium text-neutral-700 transition-colors hover:border-black/20 hover:text-neutral-950 dark:border-white/[0.09] dark:bg-[#0B0B0E] dark:text-neutral-200 dark:hover:border-white/20"
                                >
                                  {copiedKey === 'settings-json' ? (
                                    <>
                                      <Check className="h-3.5 w-3.5 text-emerald-600" />
                                      Copied
                                    </>
                                  ) : (
                                    <>
                                      <Copy className="h-3.5 w-3.5" />
                                      Copy JSON
                                    </>
                                  )}
                                </button>
                                <button
                                  type="button"
                                  onClick={handleDownloadSettingsJson}
                                  className="flex items-center gap-1.5 rounded-lg border border-black/[0.09] bg-white px-2.5 py-1.5 text-xs font-medium text-neutral-700 transition-colors hover:border-black/20 hover:text-neutral-950 dark:border-white/[0.09] dark:bg-[#0B0B0E] dark:text-neutral-200 dark:hover:border-white/20"
                                >
                                  <Download className="h-3.5 w-3.5" />
                                  Download
                                </button>
                              </div>
                            }
                          />

                          <div className="flex flex-col gap-3 px-4 py-3.5">
                            <div className="flex items-center justify-between gap-4">
                              <div>
                                <div className="text-xs font-medium text-neutral-900 dark:text-neutral-100">
                                  Import Settings JSON
                                </div>
                                <div className="mt-0.5 text-[11px] text-neutral-500 dark:text-neutral-400">
                                  Paste a previously exported settings JSON
                                  object to apply immediately.
                                </div>
                              </div>
                              <button
                                type="button"
                                onClick={() => {
                                  setImportOpen((v) => !v)
                                  setImportFeedback(null)
                                }}
                                className="flex shrink-0 items-center gap-1.5 rounded-lg border border-black/[0.09] bg-white px-2.5 py-1.5 text-xs font-medium text-neutral-700 transition-colors hover:border-black/20 hover:text-neutral-950 dark:border-white/[0.09] dark:bg-[#0B0B0E] dark:text-neutral-200 dark:hover:border-white/20"
                              >
                                <Upload className="h-3.5 w-3.5" />
                                {importOpen ? 'Cancel' : 'Import JSON'}
                              </button>
                            </div>

                            {importOpen && (
                              <div className="flex flex-col gap-2">
                                <textarea
                                  rows={5}
                                  value={importText}
                                  onChange={(e) => setImportText(e.target.value)}
                                  placeholder='{"themeMode": "dark", "chatFontSize": 14, ...}'
                                  className="resize-none rounded-lg border border-black/[0.09] bg-white px-3 py-2 font-mono text-[11px] text-neutral-900 placeholder:text-neutral-400 focus:border-neutral-900/35 focus:outline-none dark:border-white/[0.09] dark:bg-[#0B0B0E] dark:text-neutral-100 dark:focus:border-white/30"
                                />
                                <div className="flex items-center justify-between gap-2">
                                  {importFeedback ? (
                                    <span
                                      className={`text-[11px] font-medium ${
                                        importFeedback.kind === 'ok'
                                          ? 'text-emerald-600 dark:text-emerald-400'
                                          : 'text-rose-600 dark:text-rose-400'
                                      }`}
                                    >
                                      {importFeedback.msg}
                                    </span>
                                  ) : (
                                    <span />
                                  )}
                                  <button
                                    type="button"
                                    disabled={!importText.trim()}
                                    onClick={handleApplyImportJson}
                                    className="rounded-lg bg-neutral-950 px-3 py-1.5 text-xs font-medium text-white transition-colors hover:bg-neutral-800 disabled:opacity-40 dark:bg-neutral-100 dark:text-neutral-950 dark:hover:bg-white"
                                  >
                                    Apply Settings
                                  </button>
                                </div>
                              </div>
                            )}
                          </div>

                          <SettingRow
                            title="Clear Local Renderer Cache"
                            description="Clears cached Bot list snapshots and saved tab layout without affecting your Bots or Git repos."
                            control={
                              <div className="flex items-center gap-2">
                                {cacheCleared && (
                                  <span className="text-[11px] font-medium text-emerald-600 dark:text-emerald-400">
                                    Cleared
                                  </span>
                                )}
                                <button
                                  type="button"
                                  onClick={handleClearLocalCache}
                                  className="flex items-center gap-1.5 rounded-lg border border-black/[0.09] bg-white px-2.5 py-1.5 text-xs font-medium text-neutral-700 transition-colors hover:border-rose-300 hover:text-rose-600 dark:border-white/[0.09] dark:bg-[#0B0B0E] dark:text-neutral-200 dark:hover:border-rose-500/40 dark:hover:text-rose-400"
                                >
                                  <Trash2 className="h-3.5 w-3.5" />
                                  Clear Cache
                                </button>
                              </div>
                            }
                          />
                        </SectionCard>
                      </section>

                      <section className="flex flex-col gap-3 border-t border-black/[0.06] pt-5 dark:border-white/[0.06]">
                        <div>
                          <h2 className="text-sm font-medium text-neutral-950 dark:text-neutral-100">
                            About Flock
                          </h2>
                          <p className="text-xs text-neutral-500 dark:text-neutral-400">
                            Multi-agent desktop orchestration workspace.
                          </p>
                        </div>

                        <SectionCard>
                          <div className="flex items-center justify-between px-4 py-3 text-xs">
                            <span className="flex items-center gap-2 font-medium text-neutral-700 dark:text-neutral-300">
                              <Info className="h-3.5 w-3.5 text-neutral-400" />
                              Core Daemon Version
                            </span>
                            <span className="font-mono text-[11px] text-neutral-600 dark:text-neutral-400">
                              v{daemonInfo?.version ?? '0.2.0'}
                            </span>
                          </div>
                          <div className="flex items-center justify-between px-4 py-3 text-xs">
                            <span className="flex items-center gap-2 font-medium text-neutral-700 dark:text-neutral-300">
                              <Shield className="h-3.5 w-3.5 text-neutral-400" />
                              Installed Agent Runtimes
                            </span>
                            <span className="font-mono text-[11px] text-neutral-600 dark:text-neutral-400">
                              {installedRuntimes.length} / {runtimeList.length}
                            </span>
                          </div>
                          <div className="flex items-center justify-between px-4 py-3 text-xs">
                            <span className="font-medium text-neutral-700 dark:text-neutral-300">
                              Active Server Endpoint
                            </span>
                            <code className="font-mono text-[11px] text-neutral-500 dark:text-neutral-400">
                              {serverUrl}
                            </code>
                          </div>
                        </SectionCard>
                      </section>
                    </>
                  )}
                </>
              )}
            </div>
          </div>
        </div>
      </div>
    </div>
  )
}
