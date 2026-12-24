import React, { useCallback, useEffect, useState } from 'react'
import { Blocks, Plug, Plus, Sparkles, Trash2, X } from 'lucide-react'
import type {
  CreateMcpServerRequest,
  CreateSkillRequest,
  McpServerConfig,
  SkillConfig
} from '../types/protocol'

interface ExtensionsDrawerProps {
  open: boolean
  onClose: () => void
  onFetchMcpServers: () => Promise<McpServerConfig[]>
  onCreateMcpServer: (req: CreateMcpServerRequest) => Promise<McpServerConfig>
  onToggleMcpServer: (id: string, enabled: boolean) => Promise<McpServerConfig>
  onDeleteMcpServer: (id: string) => Promise<void>
  onFetchSkills: () => Promise<SkillConfig[]>
  onCreateSkill: (req: CreateSkillRequest) => Promise<SkillConfig>
  onToggleSkill: (id: string, enabled: boolean) => Promise<SkillConfig>
  onDeleteSkill: (id: string) => Promise<void>
  onSkillsChanged: (skills: SkillConfig[]) => void
}

export const ExtensionsDrawer: React.FC<ExtensionsDrawerProps> = ({
  open,
  onClose,
  onFetchMcpServers,
  onCreateMcpServer,
  onToggleMcpServer,
  onDeleteMcpServer,
  onFetchSkills,
  onCreateSkill,
  onToggleSkill,
  onDeleteSkill,
  onSkillsChanged
}) => {
  const [tab, setTab] = useState<'mcp' | 'skills'>('mcp')
  const [servers, setServers] = useState<McpServerConfig[]>([])
  const [skills, setSkills] = useState<SkillConfig[]>([])

  // New MCP server form
  const [mcpName, setMcpName] = useState('')
  const [mcpTransport, setMcpTransport] = useState<'stdio' | 'http'>('stdio')
  const [mcpCommand, setMcpCommand] = useState('npx')
  const [mcpArgs, setMcpArgs] = useState('')
  const [mcpUrl, setMcpUrl] = useState('')
  const [busy, setBusy] = useState(false)

  // New Skill form
  const [skillName, setSkillName] = useState('')
  const [skillDesc, setSkillDesc] = useState('')
  const [skillInstructions, setSkillInstructions] = useState('')

  const loadAll = useCallback(async () => {
    const [mcpList, skillList] = await Promise.all([
      onFetchMcpServers(),
      onFetchSkills()
    ])
    setServers(mcpList)
    setSkills(skillList)
    onSkillsChanged(skillList)
  }, [onFetchMcpServers, onFetchSkills, onSkillsChanged])

  useEffect(() => {
    if (open) void loadAll()
  }, [open, loadAll])

  if (!open) return null

  const handleAddMcp = async (e: React.FormEvent) => {
    e.preventDefault()
    if (!mcpName.trim() || busy) return
    setBusy(true)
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
      await loadAll()
    } finally {
      setBusy(false)
    }
  }

  const handleAddSkill = async (e: React.FormEvent) => {
    e.preventDefault()
    if (!skillName.trim() || !skillInstructions.trim() || busy) return
    setBusy(true)
    try {
      await onCreateSkill({
        name: skillName.trim(),
        description: skillDesc.trim() || 'Custom skill',
        instructions: skillInstructions.trim()
      })
      setSkillName('')
      setSkillDesc('')
      setSkillInstructions('')
      await loadAll()
    } finally {
      setBusy(false)
    }
  }

  return (
    <div
      onClick={onClose}
      className="fixed inset-0 z-50 flex justify-end bg-zinc-900/25 backdrop-blur-xs dark:bg-black/60"
    >
      <div
        onClick={(e) => e.stopPropagation()}
        className="flex h-full w-full max-w-lg flex-col border-l border-zinc-200 bg-white shadow-2xl dark:border-white/15 dark:bg-[#09090B]"
      >
        {/* Header */}
        <div className="flex h-12 shrink-0 items-center justify-between border-b border-slate-200/80 px-4 dark:border-white/10">
          <div className="flex items-center gap-2">
            <Blocks className="h-4 w-4 text-neutral-800 dark:text-neutral-200 dark:text-neutral-300" />
            <span className="text-sm font-medium text-slate-900 dark:text-slate-100">
              MCP &amp; Skills
            </span>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="rounded-lg p-1 text-slate-400 hover:bg-slate-100 hover:text-slate-800 dark:hover:bg-white/5 dark:hover:text-slate-100"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        {/* Tab Bar */}
        <div className="flex gap-1 border-b border-slate-200/80 bg-[#FAFAFA] px-4 py-2 dark:border-white/10 dark:bg-slate-900/40">
          <button
            type="button"
            onClick={() => setTab('mcp')}
            className={`flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-medium transition-colors ${
              tab === 'mcp'
                ? 'bg-white text-neutral-900 dark:text-neutral-100 shadow-2xs dark:bg-white/[0.1] dark:text-neutral-200'
                : 'text-slate-500 hover:text-slate-800 dark:text-slate-400'
            }`}
          >
            <Plug className="h-3.5 w-3.5" />
            MCP Servers ({servers.length})
          </button>
          <button
            type="button"
            onClick={() => setTab('skills')}
            className={`flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-medium transition-colors ${
              tab === 'skills'
                ? 'bg-white text-neutral-900 dark:text-neutral-100 shadow-2xs dark:bg-white/[0.1] dark:text-neutral-200'
                : 'text-slate-500 hover:text-slate-800 dark:text-slate-400'
            }`}
          >
            <Sparkles className="h-3.5 w-3.5" />
            Skills ({skills.length})
          </button>
        </div>

        {tab === 'mcp' ? (
          <>
            {/* Add MCP Server Form */}
            <form
              onSubmit={(e) => void handleAddMcp(e)}
              className="flex flex-col gap-2 border-b border-slate-200/80 bg-[#FAFAFA] p-4 dark:border-white/10 dark:bg-slate-900/30"
            >
              <div className="flex items-center gap-2">
                <input
                  value={mcpName}
                  onChange={(e) => setMcpName(e.target.value)}
                  placeholder="Server name (e.g. filesystem, postgres, github)"
                  className="flex-1 rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-xs text-slate-900 placeholder:text-slate-400 focus:border-neutral-900/35 dark:focus:border-white/30 focus:outline-none dark:border-white/10 dark:bg-slate-900 dark:text-slate-100"
                />
                <select
                  value={mcpTransport}
                  onChange={(e) =>
                    setMcpTransport(e.target.value as 'stdio' | 'http')
                  }
                  className="rounded-lg border border-slate-200 bg-white px-2 py-1.5 text-xs text-slate-700 focus:outline-none dark:border-white/10 dark:bg-slate-900 dark:text-slate-300"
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
                    className="w-28 rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 font-mono text-xs text-slate-900 focus:border-neutral-900/35 dark:focus:border-white/30 focus:outline-none dark:border-white/10 dark:bg-slate-900 dark:text-slate-100"
                  />
                  <input
                    value={mcpArgs}
                    onChange={(e) => setMcpArgs(e.target.value)}
                    placeholder="Args (e.g. -y @modelcontextprotocol/server-github)"
                    className="flex-1 rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 font-mono text-xs text-slate-900 placeholder:text-slate-400 focus:border-neutral-900/35 dark:focus:border-white/30 focus:outline-none dark:border-white/10 dark:bg-slate-900 dark:text-slate-100"
                  />
                </div>
              ) : (
                <input
                  value={mcpUrl}
                  onChange={(e) => setMcpUrl(e.target.value)}
                  placeholder="https://mcp.example.com/mcp"
                  className="rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 font-mono text-xs text-slate-900 placeholder:text-slate-400 focus:border-neutral-900/35 dark:focus:border-white/30 focus:outline-none dark:border-white/10 dark:bg-slate-900 dark:text-slate-100"
                />
              )}

              <div className="flex items-center justify-between pt-0.5">
                <span className="text-[10px] text-slate-500">
                  Auto-synced to each Bot&apos;s{' '}
                  <code>.flock/mcp.json</code> on launch
                </span>
                <button
                  type="submit"
                  disabled={!mcpName.trim() || busy}
                  className="flex items-center gap-1 rounded-lg bg-neutral-950 dark:bg-neutral-100 dark:text-neutral-950 px-3 py-1 text-xs font-medium text-white shadow-2xs hover:bg-neutral-800 dark:hover:bg-white disabled:opacity-40"
                >
                  <Plus className="h-3.5 w-3.5" />
                  Add MCP
                </button>
              </div>
            </form>

            {/* MCP List */}
            <div className="flex-1 overflow-y-auto p-4">
              <div className="flex flex-col gap-2.5">
                {servers.map((srv) => (
                  <div
                    key={srv.id}
                    className="flex flex-col gap-1.5 rounded-xl border border-slate-200/80 bg-white p-3 shadow-2xs dark:border-white/10 dark:bg-slate-900/70"
                  >
                    <div className="flex items-center justify-between gap-2">
                      <div className="flex items-center gap-2">
                        <span
                          className={`h-1.5 w-1.5 rounded-full ${
                            srv.enabled ? 'bg-emerald-500' : 'bg-slate-300'
                          }`}
                        />
                        <span className="text-xs font-semibold text-slate-900 dark:text-slate-100">
                          {srv.name}
                        </span>
                        <span className="rounded bg-slate-100 px-1.5 py-0.5 font-mono text-[10px] text-slate-500 dark:bg-white/5 dark:text-slate-400">
                          {srv.transport}
                        </span>
                        {srv.builtin && (
                          <span className="rounded bg-black/[0.045] px-1.5 py-0.5 text-[10px] font-medium text-neutral-900 dark:text-neutral-100 dark:bg-white/[0.1] dark:text-neutral-200">
                            Built-in
                          </span>
                        )}
                      </div>

                      {!srv.builtin && (
                        <div className="flex items-center gap-1.5">
                          <button
                            type="button"
                            onClick={async () => {
                              await onToggleMcpServer(srv.id, !srv.enabled)
                              await loadAll()
                            }}
                            className={`rounded-md border px-2 py-0.5 text-[10px] font-medium ${
                              srv.enabled
                                ? 'border-black/[0.12] dark:border-white/15 bg-black/[0.045] text-neutral-900 dark:text-neutral-100 dark:border-white/20 dark:bg-white/[0.08] dark:text-neutral-200'
                                : 'border-slate-200 bg-white text-slate-400 dark:border-white/10 dark:bg-transparent'
                            }`}
                          >
                            {srv.enabled ? 'Enabled' : 'Disabled'}
                          </button>
                          <button
                            type="button"
                            onClick={async () => {
                              await onDeleteMcpServer(srv.id)
                              await loadAll()
                            }}
                            className="rounded p-1 text-slate-400 hover:text-rose-500"
                            title="Delete MCP server"
                          >
                            <Trash2 className="h-3.5 w-3.5" />
                          </button>
                        </div>
                      )}
                    </div>

                    <code className="truncate rounded bg-[#FAFAFA] px-2 py-1 font-mono text-[11px] text-slate-600 dark:bg-black/30 dark:text-slate-400">
                      {srv.transport === 'http'
                        ? srv.url
                        : `${srv.command ?? ''} ${srv.args.join(' ')}`.trim()}
                    </code>
                  </div>
                ))}
              </div>
            </div>
          </>
        ) : (
          <>
            {/* Add Skill Form */}
            <form
              onSubmit={(e) => void handleAddSkill(e)}
              className="flex flex-col gap-2 border-b border-slate-200/80 bg-[#FAFAFA] p-4 dark:border-white/10 dark:bg-slate-900/30"
            >
              <div className="flex items-center gap-2">
                <input
                  value={skillName}
                  onChange={(e) => setSkillName(e.target.value)}
                  placeholder="Skill slug (e.g. perf-audit)"
                  className="w-40 rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 font-mono text-xs text-slate-900 placeholder:text-slate-400 focus:border-neutral-900/35 dark:focus:border-white/30 focus:outline-none dark:border-white/10 dark:bg-slate-900 dark:text-slate-100"
                />
                <input
                  value={skillDesc}
                  onChange={(e) => setSkillDesc(e.target.value)}
                  placeholder="Short description"
                  className="flex-1 rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-xs text-slate-900 placeholder:text-slate-400 focus:border-neutral-900/35 dark:focus:border-white/30 focus:outline-none dark:border-white/10 dark:bg-slate-900 dark:text-slate-100"
                />
              </div>

              <textarea
                rows={3}
                value={skillInstructions}
                onChange={(e) => setSkillInstructions(e.target.value)}
                placeholder="Markdown instructions injected when you type @skill:<name>…"
                className="resize-none rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-xs text-slate-900 placeholder:text-slate-400 focus:border-neutral-900/35 dark:focus:border-white/30 focus:outline-none dark:border-white/10 dark:bg-slate-900 dark:text-slate-100"
              />

              <div className="flex items-center justify-between pt-0.5">
                <span className="text-[10px] text-slate-500">
                  Also auto-discovers <code>.flock/skills/*/SKILL.md</code>
                </span>
                <button
                  type="submit"
                  disabled={!skillName.trim() || !skillInstructions.trim() || busy}
                  className="flex items-center gap-1 rounded-lg bg-neutral-950 dark:bg-neutral-100 dark:text-neutral-950 px-3 py-1 text-xs font-medium text-white shadow-2xs hover:bg-neutral-800 dark:hover:bg-white disabled:opacity-40"
                >
                  <Plus className="h-3.5 w-3.5" />
                  Add Skill
                </button>
              </div>
            </form>

            {/* Skills List */}
            <div className="flex-1 overflow-y-auto p-4">
              <div className="flex flex-col gap-2.5">
                {skills.map((sk) => (
                  <div
                    key={sk.id}
                    className="flex flex-col gap-1.5 rounded-xl border border-slate-200/80 bg-white p-3 shadow-2xs dark:border-white/10 dark:bg-slate-900/70"
                  >
                    <div className="flex items-center justify-between gap-2">
                      <div className="flex items-center gap-2">
                        <code className="rounded bg-black/[0.045] px-1.5 py-0.5 font-mono text-[11px] font-semibold text-neutral-900 dark:text-neutral-100 dark:bg-white/[0.1] dark:text-neutral-200">
                          @skill:{sk.name}
                        </code>
                        <span className="rounded bg-slate-100 px-1.5 py-0.5 text-[10px] text-slate-500 dark:bg-white/5 dark:text-slate-400">
                          {sk.source}
                        </span>
                      </div>

                      {sk.source !== 'workspace' && (
                        <div className="flex items-center gap-1.5">
                          <button
                            type="button"
                            onClick={async () => {
                              await onToggleSkill(sk.id, !sk.enabled)
                              await loadAll()
                            }}
                            className={`rounded-md border px-2 py-0.5 text-[10px] font-medium ${
                              sk.enabled
                                ? 'border-black/[0.12] dark:border-white/15 bg-black/[0.045] text-neutral-900 dark:text-neutral-100 dark:border-white/20 dark:bg-white/[0.08] dark:text-neutral-200'
                                : 'border-slate-200 bg-white text-slate-400 dark:border-white/10 dark:bg-transparent'
                            }`}
                          >
                            {sk.enabled ? 'Enabled' : 'Disabled'}
                          </button>
                          <button
                            type="button"
                            onClick={async () => {
                              await onDeleteSkill(sk.id)
                              await loadAll()
                            }}
                            className="rounded p-1 text-slate-400 hover:text-rose-500"
                            title="Delete skill"
                          >
                            <Trash2 className="h-3.5 w-3.5" />
                          </button>
                        </div>
                      )}
                    </div>

                    <p className="text-xs font-medium text-slate-700 dark:text-slate-300">
                      {sk.description}
                    </p>
                    <p className="line-clamp-2 text-[11px] text-slate-500 dark:text-slate-400">
                      {sk.instructions}
                    </p>
                  </div>
                ))}
              </div>
            </div>
          </>
        )}
      </div>
    </div>
  )
}
