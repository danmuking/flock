import React, { useEffect, useState } from 'react'
import {
  AlertCircle,
  Check,
  ChevronDown,
  ChevronRight,
  Code2,
  KeyRound,
  Pencil,
  Plug,
  Plus,
  RefreshCw,
  Trash2,
  Wrench,
  X
} from 'lucide-react'
import type {
  CreateMcpServerRequest,
  McpProbeResult,
  McpServerConfig,
  UpdateMcpServerRequest
} from '../types/protocol'
import { UiSelect } from './UiSelect'

interface McpSettingsPanelProps {
  servers: McpServerConfig[]
  connected: boolean
  onRefresh: () => Promise<void>
  onCreateMcpServer: (req: CreateMcpServerRequest) => Promise<McpServerConfig>
  onUpdateMcpServer: (
    id: string,
    req: UpdateMcpServerRequest
  ) => Promise<McpServerConfig>
  onDeleteMcpServer: (id: string) => Promise<void>
  onFetchMcpJson: () => Promise<Record<string, unknown>>
  onSaveMcpJson: (doc: Record<string, unknown>) => Promise<McpServerConfig[]>
  onProbeMcpServer: (id: string) => Promise<McpProbeResult>
}

interface EnvRow {
  key: string
  value: string
}

interface McpPreset {
  name: string
  label: string
  description: string
  transport: 'stdio' | 'http'
  command?: string
  args?: string[]
  url?: string
  envKeys?: string[]
}

const MCP_PRESETS: McpPreset[] = [
  {
    name: 'filesystem',
    label: 'Filesystem',
    description: 'Read/write local directories',
    transport: 'stdio',
    command: 'npx',
    args: ['-y', '@modelcontextprotocol/server-filesystem', '.']
  },
  {
    name: 'github',
    label: 'GitHub',
    description: 'Issues, PRs & repo search',
    transport: 'stdio',
    command: 'npx',
    args: ['-y', '@modelcontextprotocol/server-github'],
    envKeys: ['GITHUB_PERSONAL_ACCESS_TOKEN']
  },
  {
    name: 'playwright',
    label: 'Playwright',
    description: 'Browser automation & DOM tools',
    transport: 'stdio',
    command: 'npx',
    args: ['-y', '@playwright/mcp@latest']
  },
  {
    name: 'postgres',
    label: 'PostgreSQL',
    description: 'Read-only SQL schema & queries',
    transport: 'stdio',
    command: 'npx',
    args: ['-y', '@modelcontextprotocol/server-postgres', 'postgresql://localhost/mydb']
  },
  {
    name: 'fetch',
    label: 'Fetch',
    description: 'Web page & API fetching',
    transport: 'stdio',
    command: 'uvx',
    args: ['mcp-server-fetch']
  },
  {
    name: 'memory',
    label: 'Memory',
    description: 'Knowledge graph persistence',
    transport: 'stdio',
    command: 'npx',
    args: ['-y', '@modelcontextprotocol/server-memory']
  }
]

export const McpSettingsPanel: React.FC<McpSettingsPanelProps> = ({
  servers,
  connected,
  onRefresh,
  onCreateMcpServer,
  onUpdateMcpServer,
  onDeleteMcpServer,
  onFetchMcpJson,
  onSaveMcpJson,
  onProbeMcpServer
}) => {
  const [mode, setMode] = useState<'list' | 'json'>('list')
  const [editing, setEditing] = useState<'new' | McpServerConfig | null>(null)
  const [busy, setBusy] = useState(false)

  // Form state (Add / Edit Server)
  const [name, setName] = useState('')
  const [transport, setTransport] = useState<'stdio' | 'http'>('stdio')
  const [command, setCommand] = useState('npx')
  const [argsText, setArgsText] = useState('')
  const [url, setUrl] = useState('')
  const [envRows, setEnvRows] = useState<EnvRow[]>([])
  const [headerRows, setHeaderRows] = useState<EnvRow[]>([])
  const [formError, setFormError] = useState<string | null>(null)

  // Raw mcp.json state
  const [jsonText, setJsonText] = useState('{\n  "mcpServers": {}\n}')
  const [jsonError, setJsonError] = useState<string | null>(null)
  const [jsonSaved, setJsonSaved] = useState(false)

  // Live probe & tool discovery state
  const [probes, setProbes] = useState<Record<string, McpProbeResult>>({})
  const [probingId, setProbingId] = useState<string | null>(null)
  const [expandedToolsId, setExpandedToolsId] = useState<string | null>(null)

  // Auto-probe built-in flock-core once on open so tool count is immediately visible
  useEffect(() => {
    if (!connected) return
    const builtin = servers.find((s) => s.builtin)
    if (builtin && !probes[builtin.id]) {
      void onProbeMcpServer(builtin.id)
        .then((res) =>
          setProbes((prev) => ({ ...prev, [builtin.id]: res }))
        )
        .catch(() => {})
    }
  }, [connected, servers, probes, onProbeMcpServer])

  const openJsonEditor = async () => {
    setMode('json')
    setEditing(null)
    setJsonError(null)
    setJsonSaved(false)
    try {
      const doc = await onFetchMcpJson()
      setJsonText(JSON.stringify(doc, null, 2))
    } catch {
      setJsonText('{\n  "mcpServers": {}\n}')
    }
  }

  const openNewForm = (preset?: McpPreset) => {
    setMode('list')
    setFormError(null)
    setName(preset?.name ?? '')
    setTransport(preset?.transport ?? 'stdio')
    setCommand(preset?.command ?? 'npx')
    setArgsText(preset?.args?.join(' ') ?? '')
    setUrl(preset?.url ?? '')
    setEnvRows(
      (preset?.envKeys ?? []).map((key) => ({ key, value: '' }))
    )
    setHeaderRows([])
    setEditing('new')
  }

  const openEditForm = (srv: McpServerConfig) => {
    setMode('list')
    setFormError(null)
    setName(srv.name)
    setTransport(srv.transport === 'http' ? 'http' : 'stdio')
    setCommand(srv.command ?? '')
    setArgsText(srv.args.join(' '))
    setUrl(srv.url ?? '')
    setEnvRows(
      Object.entries(srv.env ?? {}).map(([key, value]) => ({ key, value }))
    )
    setHeaderRows(
      Object.entries(srv.headers ?? {}).map(([key, value]) => ({ key, value }))
    )
    setEditing(srv)
  }

  const handleSaveForm = async (e: React.FormEvent) => {
    e.preventDefault()
    if (!name.trim()) {
      setFormError('Server name is required.')
      return
    }
    if (transport === 'stdio' && !command.trim()) {
      setFormError('Command is required for stdio transport.')
      return
    }
    if (transport === 'http' && !url.trim()) {
      setFormError('Endpoint URL is required for HTTP transport.')
      return
    }

    const env: Record<string, string> = {}
    for (const row of envRows) {
      if (row.key.trim()) {
        env[row.key.trim()] = row.value
      }
    }

    const headers: Record<string, string> = {}
    for (const row of headerRows) {
      if (row.key.trim()) {
        headers[row.key.trim()] = row.value
      }
    }

    setBusy(true)
    setFormError(null)
    try {
      const args =
        transport === 'stdio'
          ? argsText
              .trim()
              .split(/\s+/)
              .filter(Boolean)
          : []

      if (editing === 'new') {
        await onCreateMcpServer({
          name: name.trim(),
          transport,
          command: transport === 'stdio' ? command.trim() : undefined,
          args,
          url: transport === 'http' ? url.trim() : undefined,
          env,
          headers: transport === 'http' ? headers : {}
        })
      } else if (editing) {
        await onUpdateMcpServer(editing.id, {
          name: name.trim(),
          transport,
          command: transport === 'stdio' ? command.trim() : '',
          args,
          url: transport === 'http' ? url.trim() : '',
          env,
          headers: transport === 'http' ? headers : {}
        })
      }
      setEditing(null)
      await onRefresh()
    } catch (err) {
      setFormError(err instanceof Error ? err.message : 'Failed to save MCP server')
    } finally {
      setBusy(false)
    }
  }

  const handleSaveJson = async () => {
    setJsonError(null)
    setJsonSaved(false)
    let parsed: unknown
    try {
      parsed = JSON.parse(jsonText)
    } catch (err) {
      setJsonError(
        `Invalid JSON: ${err instanceof Error ? err.message : 'syntax error'}`
      )
      return
    }
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      setJsonError('Root value must be a JSON object (e.g. { "mcpServers": { ... } }).')
      return
    }
    setBusy(true)
    try {
      await onSaveMcpJson(parsed as Record<string, unknown>)
      await onRefresh()
      setJsonSaved(true)
      window.setTimeout(() => setJsonSaved(false), 2000)
    } catch (err) {
      setJsonError(err instanceof Error ? err.message : 'Failed to apply mcp.json')
    } finally {
      setBusy(false)
    }
  }

  const handleFormatJson = () => {
    try {
      const parsed = JSON.parse(jsonText)
      setJsonText(JSON.stringify(parsed, null, 2))
      setJsonError(null)
    } catch (err) {
      setJsonError(
        `Invalid JSON: ${err instanceof Error ? err.message : 'syntax error'}`
      )
    }
  }

  const handleProbe = async (id: string) => {
    setProbingId(id)
    try {
      const res = await onProbeMcpServer(id)
      setProbes((prev) => ({ ...prev, [id]: res }))
      if (res.ok && res.tools.length > 0) {
        setExpandedToolsId(id)
      }
    } catch (err) {
      setProbes((prev) => ({
        ...prev,
        [id]: {
          ok: false,
          status: 'error',
          tool_count: 0,
          tools: [],
          error: err instanceof Error ? err.message : 'Probe failed'
        }
      }))
    } finally {
      setProbingId(null)
    }
  }

  return (
    <section className="flex flex-col gap-5">
      {/* Header + Mode Switcher + Add Server */}
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h2 className="text-sm font-medium text-neutral-950 dark:text-neutral-100">
            MCP Servers
          </h2>
          <p className="text-xs text-neutral-500 dark:text-neutral-400">
            Standard <code className="font-mono">mcp.json</code> configuration
            synced to every Bot&apos;s{' '}
            <code className="font-mono">.flock/mcp.json</code>.
          </p>
        </div>

        <div className="flex items-center gap-2">
          <div className="flex items-center rounded-lg border border-black/[0.08] bg-[#FAFAFA] p-0.5 text-[11px] dark:border-white/[0.08] dark:bg-[#141417]">
            <button
              type="button"
              onClick={() => setMode('list')}
              className={`flex items-center gap-1 rounded-md px-2.5 py-1 font-medium transition-colors ${
                mode === 'list'
                  ? 'bg-white text-neutral-950 shadow-2xs dark:bg-white/[0.1] dark:text-neutral-50'
                  : 'text-neutral-500 hover:text-neutral-900 dark:text-neutral-400 dark:hover:text-neutral-100'
              }`}
            >
              <Plug className="h-3 w-3" />
              Servers
            </button>
            <button
              type="button"
              onClick={() => void openJsonEditor()}
              className={`flex items-center gap-1 rounded-md px-2.5 py-1 font-medium transition-colors ${
                mode === 'json'
                  ? 'bg-white text-neutral-950 shadow-2xs dark:bg-white/[0.1] dark:text-neutral-50'
                  : 'text-neutral-500 hover:text-neutral-900 dark:text-neutral-400 dark:hover:text-neutral-100'
              }`}
            >
              <Code2 className="h-3 w-3" />
              mcp.json
            </button>
          </div>

          <button
            type="button"
            onClick={() => openNewForm()}
            className="flex h-7 items-center gap-1 rounded-lg bg-neutral-950 px-2.5 text-xs font-medium text-white transition-colors hover:bg-neutral-800 dark:bg-neutral-100 dark:text-neutral-950 dark:hover:bg-white"
          >
            <Plus className="h-3.5 w-3.5" />
            Add Server
          </button>
        </div>
      </div>

      {/* RAW mcp.json EDITOR VIEW (Cursor / Claude Desktop Standard) */}
      {mode === 'json' ? (
        <div className="flex flex-col gap-3">
          <div className="overflow-hidden rounded-xl border border-black/[0.08] bg-[#FAFAFA] dark:border-white/[0.08] dark:bg-[#0B0B0E]">
            <div className="flex items-center justify-between border-b border-black/[0.06] px-3.5 py-2 dark:border-white/[0.06]">
              <span className="font-mono text-[11px] text-neutral-500 dark:text-neutral-400">
                ~/.flock/mcp.json
              </span>
              <button
                type="button"
                onClick={handleFormatJson}
                className="rounded-md px-2 py-0.5 text-[11px] font-medium text-neutral-500 hover:bg-black/[0.05] hover:text-neutral-900 dark:text-neutral-400 dark:hover:bg-white/[0.06] dark:hover:text-neutral-100"
              >
                Format JSON
              </button>
            </div>
            <textarea
              rows={13}
              spellCheck={false}
              value={jsonText}
              onChange={(e) => {
                setJsonText(e.target.value)
                if (jsonError) setJsonError(null)
              }}
              placeholder={`{\n  "mcpServers": {\n    "github": {\n      "command": "npx",\n      "args": ["-y", "@modelcontextprotocol/server-github"],\n      "env": { "GITHUB_PERSONAL_ACCESS_TOKEN": "..." }\n    }\n  }\n}`}
              className="w-full resize-none bg-transparent p-3.5 font-mono text-xs leading-relaxed text-neutral-900 focus:outline-none dark:text-neutral-100"
            />
          </div>

          {jsonError && (
            <div className="flex items-center gap-2 rounded-lg border border-rose-500/25 bg-rose-500/10 px-3 py-2 text-xs text-rose-600 dark:text-rose-400">
              <AlertCircle className="h-3.5 w-3.5 shrink-0" />
              <span>{jsonError}</span>
            </div>
          )}

          <div className="flex items-center justify-between gap-2">
            <span className="text-[11px] text-neutral-400 dark:text-neutral-500">
              Paste any Cursor / Claude Desktop <code>mcpServers</code> snippet
              directly.
            </span>
            <div className="flex items-center gap-2">
              {jsonSaved && (
                <span className="flex items-center gap-1 text-xs text-emerald-600 dark:text-emerald-400">
                  <Check className="h-3.5 w-3.5" />
                  Saved
                </span>
              )}
              <button
                type="button"
                disabled={busy}
                onClick={() => void handleSaveJson()}
                className="rounded-lg bg-neutral-950 px-3.5 py-1.5 text-xs font-medium text-white transition-colors hover:bg-neutral-800 disabled:opacity-40 dark:bg-neutral-100 dark:text-neutral-950 dark:hover:bg-white"
              >
                {busy ? 'Saving…' : 'Save mcp.json'}
              </button>
            </div>
          </div>
        </div>
      ) : (
        <>
          {/* ADD / EDIT FORM CARD */}
          {editing !== null && (
            <form
              onSubmit={(e) => void handleSaveForm(e)}
              className="flex flex-col gap-3 rounded-xl border border-black/[0.1] bg-[#FAFAFA] p-4 dark:border-white/[0.1] dark:bg-[#141417]"
            >
              <div className="flex items-center justify-between">
                <span className="text-xs font-semibold text-neutral-900 dark:text-neutral-100">
                  {editing === 'new'
                    ? 'Add MCP Server'
                    : `Edit · ${editing.name}`}
                </span>
                <button
                  type="button"
                  onClick={() => setEditing(null)}
                  className="rounded p-1 text-neutral-400 hover:bg-black/[0.05] hover:text-neutral-800 dark:hover:bg-white/[0.06] dark:hover:text-neutral-100"
                >
                  <X className="h-3.5 w-3.5" />
                </button>
              </div>

              <div className="grid grid-cols-1 gap-2 sm:grid-cols-3">
                <input
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                  placeholder="Server name (e.g. github)"
                  className="sm:col-span-2 rounded-lg border border-black/[0.09] bg-white px-3 py-1.5 text-xs text-neutral-950 placeholder:text-neutral-400 focus:border-neutral-900/35 focus:outline-none dark:border-white/[0.09] dark:bg-[#0B0B0E] dark:text-neutral-100"
                />
                <UiSelect
                  value={transport}
                  options={[
                    { value: 'stdio', label: 'stdio (local CLI)' },
                    { value: 'http', label: 'HTTP / Streamable' }
                  ]}
                  onChange={(val) => setTransport(val as 'stdio' | 'http')}
                  variant="compact"
                  align="right"
                  ariaLabel="MCP Transport"
                  className="h-[30px]"
                />
              </div>

              {transport === 'stdio' ? (
                <div className="flex items-center gap-2">
                  <input
                    value={command}
                    onChange={(e) => setCommand(e.target.value)}
                    placeholder="Command (npx)"
                    className="w-28 rounded-lg border border-black/[0.09] bg-white px-3 py-1.5 font-mono text-xs text-neutral-950 focus:border-neutral-900/35 focus:outline-none dark:border-white/[0.09] dark:bg-[#0B0B0E] dark:text-neutral-100"
                  />
                  <input
                    value={argsText}
                    onChange={(e) => setArgsText(e.target.value)}
                    placeholder="Args (e.g. -y @modelcontextprotocol/server-github)"
                    className="flex-1 rounded-lg border border-black/[0.09] bg-white px-3 py-1.5 font-mono text-xs text-neutral-950 placeholder:text-neutral-400 focus:border-neutral-900/35 focus:outline-none dark:border-white/[0.09] dark:bg-[#0B0B0E] dark:text-neutral-100"
                  />
                </div>
              ) : (
                <input
                  value={url}
                  onChange={(e) => setUrl(e.target.value)}
                  placeholder="https://mcp.example.com/mcp"
                  className="rounded-lg border border-black/[0.09] bg-white px-3 py-1.5 font-mono text-xs text-neutral-950 placeholder:text-neutral-400 focus:border-neutral-900/35 focus:outline-none dark:border-white/[0.09] dark:bg-[#0B0B0E] dark:text-neutral-100"
                />
              )}

              {/* Environment Variables Editor */}
              {transport === 'stdio' && (
                <div className="flex flex-col gap-1.5 pt-1">
                  <div className="flex items-center justify-between">
                    <span className="flex items-center gap-1 text-[11px] font-medium text-neutral-600 dark:text-neutral-400">
                      <KeyRound className="h-3 w-3" />
                      Environment Variables
                    </span>
                    <button
                      type="button"
                      onClick={() =>
                        setEnvRows((rows) => [...rows, { key: '', value: '' }])
                      }
                      className="rounded px-1.5 py-0.5 text-[10px] font-medium text-neutral-500 hover:bg-black/[0.05] hover:text-neutral-900 dark:text-neutral-400 dark:hover:bg-white/[0.06] dark:hover:text-neutral-100"
                    >
                      + Add Env Var
                    </button>
                  </div>

                  {envRows.map((row, idx) => (
                    <div key={idx} className="flex items-center gap-1.5">
                      <input
                        value={row.key}
                        onChange={(e) =>
                          setEnvRows((prev) =>
                            prev.map((r, i) =>
                              i === idx ? { ...r, key: e.target.value } : r
                            )
                          )
                        }
                        placeholder="KEY (e.g. GITHUB_TOKEN)"
                        className="w-44 rounded-lg border border-black/[0.09] bg-white px-2.5 py-1 font-mono text-[11px] text-neutral-950 focus:outline-none dark:border-white/[0.09] dark:bg-[#0B0B0E] dark:text-neutral-100"
                      />
                      <input
                        type="password"
                        value={row.value}
                        onChange={(e) =>
                          setEnvRows((prev) =>
                            prev.map((r, i) =>
                              i === idx ? { ...r, value: e.target.value } : r
                            )
                          )
                        }
                        placeholder="Value"
                        className="flex-1 rounded-lg border border-black/[0.09] bg-white px-2.5 py-1 font-mono text-[11px] text-neutral-950 focus:outline-none dark:border-white/[0.09] dark:bg-[#0B0B0E] dark:text-neutral-100"
                      />
                      <button
                        type="button"
                        onClick={() =>
                          setEnvRows((prev) => prev.filter((_, i) => i !== idx))
                        }
                        className="rounded p-1 text-neutral-400 hover:text-rose-500"
                        title="Remove variable"
                      >
                        <X className="h-3 w-3" />
                      </button>
                    </div>
                  ))}
                </div>
              )}

              {/* HTTP Auth Headers Editor */}
              {transport === 'http' && (
                <div className="flex flex-col gap-1.5 pt-1">
                  <div className="flex items-center justify-between">
                    <span className="flex items-center gap-1 text-[11px] font-medium text-neutral-600 dark:text-neutral-400">
                      <KeyRound className="h-3 w-3" />
                      HTTP Headers
                    </span>
                    <button
                      type="button"
                      onClick={() =>
                        setHeaderRows((rows) => [
                          ...rows,
                          {
                            key: rows.length === 0 ? 'Authorization' : '',
                            value: ''
                          }
                        ])
                      }
                      className="rounded px-1.5 py-0.5 text-[10px] font-medium text-neutral-500 hover:bg-black/[0.05] hover:text-neutral-900 dark:text-neutral-400 dark:hover:bg-white/[0.06] dark:hover:text-neutral-100"
                    >
                      + Add Header
                    </button>
                  </div>

                  {headerRows.map((row, idx) => (
                    <div key={idx} className="flex items-center gap-1.5">
                      <input
                        value={row.key}
                        onChange={(e) =>
                          setHeaderRows((prev) =>
                            prev.map((r, i) =>
                              i === idx ? { ...r, key: e.target.value } : r
                            )
                          )
                        }
                        placeholder="Header (e.g. Authorization)"
                        className="w-44 rounded-lg border border-black/[0.09] bg-white px-2.5 py-1 font-mono text-[11px] text-neutral-950 focus:outline-none dark:border-white/[0.09] dark:bg-[#0B0B0E] dark:text-neutral-100"
                      />
                      <input
                        type="password"
                        value={row.value}
                        onChange={(e) =>
                          setHeaderRows((prev) =>
                            prev.map((r, i) =>
                              i === idx ? { ...r, value: e.target.value } : r
                            )
                          )
                        }
                        placeholder="Bearer <token>"
                        className="flex-1 rounded-lg border border-black/[0.09] bg-white px-2.5 py-1 font-mono text-[11px] text-neutral-950 focus:outline-none dark:border-white/[0.09] dark:bg-[#0B0B0E] dark:text-neutral-100"
                      />
                      <button
                        type="button"
                        onClick={() =>
                          setHeaderRows((prev) =>
                            prev.filter((_, i) => i !== idx)
                          )
                        }
                        className="rounded p-1 text-neutral-400 hover:text-rose-500"
                        title="Remove header"
                      >
                        <X className="h-3 w-3" />
                      </button>
                    </div>
                  ))}
                </div>
              )}

              {formError && (
                <div className="flex items-center gap-1.5 text-xs text-rose-600 dark:text-rose-400">
                  <AlertCircle className="h-3.5 w-3.5 shrink-0" />
                  <span>{formError}</span>
                </div>
              )}

              <div className="flex justify-end gap-2 pt-1">
                <button
                  type="button"
                  onClick={() => setEditing(null)}
                  className="rounded-lg px-3 py-1.5 text-xs font-medium text-neutral-600 hover:bg-black/[0.05] dark:text-neutral-400 dark:hover:bg-white/[0.06]"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={busy}
                  className="rounded-lg bg-neutral-950 px-3.5 py-1.5 text-xs font-medium text-white transition-colors hover:bg-neutral-800 disabled:opacity-40 dark:bg-neutral-100 dark:text-neutral-950 dark:hover:bg-white"
                >
                  {busy
                    ? 'Saving…'
                    : editing === 'new'
                      ? 'Add Server'
                      : 'Save Changes'}
                </button>
              </div>
            </form>
          )}

          {/* SERVER LIST */}
          <div className="flex flex-col gap-2">
            {servers.map((srv) => {
              const probe = probes[srv.id]
              const isProbing = probingId === srv.id
              const envCount = Object.keys(srv.env ?? {}).length
              const isExpanded = expandedToolsId === srv.id

              const statusColor = probe
                ? probe.ok
                  ? 'bg-emerald-500'
                  : 'bg-rose-500'
                : srv.enabled
                  ? 'bg-emerald-500'
                  : 'bg-neutral-300 dark:bg-neutral-600'

              return (
                <div
                  key={srv.id}
                  className="flex flex-col gap-2 rounded-xl border border-black/[0.07] bg-white p-3.5 dark:border-white/[0.07] dark:bg-[#141417]"
                >
                  <div className="flex items-center justify-between gap-2">
                    <div className="flex min-w-0 items-center gap-2">
                      <span
                        className={`h-1.5 w-1.5 shrink-0 rounded-full ${statusColor}`}
                        title={
                          probe
                            ? probe.ok
                              ? `Connected · ${probe.tool_count} tools`
                              : probe.error ?? 'Error'
                            : srv.enabled
                              ? 'Enabled'
                              : 'Disabled'
                        }
                      />
                      <span className="truncate text-xs font-medium text-neutral-950 dark:text-neutral-100">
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
                      {envCount > 0 && (
                        <span className="inline-flex items-center gap-0.5 rounded bg-black/[0.04] px-1.5 py-0.5 text-[10px] text-neutral-500 dark:bg-white/[0.05] dark:text-neutral-400">
                          <KeyRound className="h-2.5 w-2.5" />
                          {envCount} env
                        </span>
                      )}
                      {probe?.ok && (
                        <button
                          type="button"
                          onClick={() =>
                            setExpandedToolsId(isExpanded ? null : srv.id)
                          }
                          className="inline-flex items-center gap-1 rounded-md bg-emerald-500/10 px-1.5 py-0.5 text-[10px] font-medium text-emerald-700 transition-colors hover:bg-emerald-500/15 dark:text-emerald-400"
                        >
                          <Wrench className="h-2.5 w-2.5" />
                          {probe.tool_count} tools
                          {isExpanded ? (
                            <ChevronDown className="h-2.5 w-2.5" />
                          ) : (
                            <ChevronRight className="h-2.5 w-2.5" />
                          )}
                        </button>
                      )}
                    </div>

                    <div className="flex shrink-0 items-center gap-1.5">
                      <button
                        type="button"
                        disabled={isProbing}
                        onClick={() => void handleProbe(srv.id)}
                        className="flex h-6 items-center gap-1 rounded-md px-2 text-[11px] font-medium text-neutral-500 transition-colors hover:bg-black/[0.05] hover:text-neutral-950 disabled:opacity-40 dark:text-neutral-400 dark:hover:bg-white/[0.06] dark:hover:text-neutral-100"
                        title="Test connection & discover tools"
                      >
                        <RefreshCw
                          className={`h-3 w-3 ${isProbing ? 'animate-spin' : ''}`}
                        />
                        Test
                      </button>

                      {!srv.builtin && (
                        <>
                          <button
                            type="button"
                            onClick={() => openEditForm(srv)}
                            className="flex h-6 w-6 items-center justify-center rounded-md text-neutral-400 hover:bg-black/[0.05] hover:text-neutral-900 dark:hover:bg-white/[0.06] dark:hover:text-neutral-100"
                            title="Edit server"
                          >
                            <Pencil className="h-3 w-3" />
                          </button>

                          <button
                            type="button"
                            role="switch"
                            aria-checked={srv.enabled}
                            onClick={async () => {
                              await onUpdateMcpServer(srv.id, {
                                enabled: !srv.enabled
                              })
                              await onRefresh()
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
                              await onRefresh()
                            }}
                            className="flex h-6 w-6 items-center justify-center rounded-md text-neutral-400 hover:text-rose-500"
                            title="Delete MCP server"
                          >
                            <Trash2 className="h-3.5 w-3.5" />
                          </button>
                        </>
                      )}
                    </div>
                  </div>

                  <code className="truncate rounded-md bg-[#FAFAFA] px-2.5 py-1 font-mono text-[11px] text-neutral-600 dark:bg-black/30 dark:text-neutral-400">
                    {srv.transport === 'http'
                      ? srv.url
                      : `${srv.command ?? ''} ${srv.args.join(' ')}`.trim()}
                  </code>

                  {probe && !probe.ok && probe.error && (
                    <div className="flex items-center gap-1.5 rounded-md bg-rose-500/10 px-2.5 py-1 text-[11px] text-rose-600 dark:text-rose-400">
                      <AlertCircle className="h-3 w-3 shrink-0" />
                      <span className="truncate">{probe.error}</span>
                    </div>
                  )}

                  {isExpanded && probe?.ok && probe.tools.length > 0 && (
                    <div className="grid grid-cols-1 gap-1 border-t border-black/[0.05] pt-2 sm:grid-cols-2 dark:border-white/[0.06]">
                      {probe.tools.map((tool) => (
                        <div
                          key={tool.name}
                          className="rounded-md bg-[#FAFAFA] px-2.5 py-1.5 dark:bg-[#0B0B0E]"
                        >
                          <div className="font-mono text-[11px] font-medium text-neutral-900 dark:text-neutral-100">
                            {tool.name}
                          </div>
                          {tool.description && (
                            <div className="line-clamp-1 text-[10px] text-neutral-500 dark:text-neutral-400">
                              {tool.description}
                            </div>
                          )}
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              )
            })}
          </div>

          {/* QUICK ADD POPULAR PRESETS */}
          <div className="flex flex-col gap-2 border-t border-black/[0.06] pt-4 dark:border-white/[0.06]">
            <span className="text-[11px] font-medium text-neutral-500 dark:text-neutral-400">
              Popular MCP Presets
            </span>
            <div className="grid grid-cols-2 gap-2 sm:grid-cols-3">
              {MCP_PRESETS.map((preset) => {
                const alreadyAdded = servers.some(
                  (s) => s.name.toLowerCase() === preset.name.toLowerCase()
                )
                return (
                  <button
                    key={preset.name}
                    type="button"
                    disabled={alreadyAdded}
                    onClick={() => openNewForm(preset)}
                    className="flex items-center justify-between gap-2 rounded-xl border border-black/[0.07] bg-[#FAFAFA] px-3 py-2 text-left transition-colors hover:border-black/[0.16] hover:bg-black/[0.025] disabled:opacity-45 dark:border-white/[0.07] dark:bg-[#141417] dark:hover:border-white/[0.16] dark:hover:bg-white/[0.04]"
                  >
                    <div className="min-w-0">
                      <div className="truncate text-xs font-medium text-neutral-900 dark:text-neutral-100">
                        {preset.label}
                      </div>
                      <div className="truncate text-[10px] text-neutral-500 dark:text-neutral-400">
                        {preset.description}
                      </div>
                    </div>
                    {alreadyAdded ? (
                      <Check className="h-3.5 w-3.5 shrink-0 text-emerald-500" />
                    ) : (
                      <Plus className="h-3.5 w-3.5 shrink-0 text-neutral-400" />
                    )}
                  </button>
                )
              })}
            </div>
          </div>
        </>
      )}
    </section>
  )
}
