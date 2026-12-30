import React, { useEffect, useState } from 'react'
import {
  ArrowUpRight,
  Brain,
  Minimize2,
  Settings2,
  Shield,
  SlidersHorizontal
} from 'lucide-react'
import { BotMemoryPane } from './BotMemoryPane'
import { RuntimeIcon } from './RuntimeIcon'
import { UiSelect, type UiSelectOption } from './UiSelect'
import {
  REASONING_EFFORT_OPTIONS,
  type BotMemoryHistoryEntry,
  type BotMemorySnapshot,
  type BotState,
  type CoordinatorMode,
  type ReasoningEffort,
  type TidyResponse
} from '../types/protocol'

interface BotSettingsPaneProps {
  bot: BotState
  parentBotName?: string
  onOpenParentBot?: () => void
  modelOptions: UiSelectOption[]
  memoryRevision?: number
  onFetchMemory: (botId: string) => Promise<BotMemorySnapshot>
  onSaveFile: (
    botId: string,
    path: string,
    content: string
  ) => Promise<BotMemorySnapshot>
  onDeleteFile: (botId: string, path: string) => Promise<BotMemorySnapshot>
  onTriggerTidy: (botId: string) => Promise<TidyResponse>
  onFetchHistory: (
    botId: string,
    limit?: number
  ) => Promise<BotMemoryHistoryEntry[]>
  onUndo: (botId: string, historyId?: string) => Promise<BotMemorySnapshot>
  onUpdateModel: (model: string | null) => Promise<void>
  onUpdateModelConfig: (patch: {
    context_window?: number
    reasoning_effort?: ReasoningEffort
    config_options?: Record<string, string>
  }) => Promise<void>
  onUpdateSandbox: (mode: 'standard' | 'auto_approve') => Promise<void>
  onUpdateCoordinatorMode: (mode: CoordinatorMode) => Promise<void>
  onSetPreviewUrl: (url: string) => void
  onCompact: () => Promise<void>
  onOpenGlobalMemorySettings?: () => void
}

type BotSettingsSubTab = 'memory' | 'config'

const COORDINATOR_OPTIONS: Array<{
  value: CoordinatorMode
  label: string
  hint: string
}> = [
  {
    value: 'strict',
    label: 'Strict Manager',
    hint: '仅协调与派发子任务，不直接改代码'
  },
  {
    value: 'coordinator_first',
    label: 'Coordinator First',
    hint: '优先派发子任务，小改动可直接处理'
  },
  {
    value: 'direct',
    label: 'Direct',
    hint: '直接执行任务，不注入协调器约束'
  }
]

export const BotSettingsPane: React.FC<BotSettingsPaneProps> = ({
  bot,
  parentBotName,
  onOpenParentBot,
  modelOptions,
  memoryRevision,
  onFetchMemory,
  onSaveFile,
  onDeleteFile,
  onTriggerTidy,
  onFetchHistory,
  onUndo,
  onUpdateModel,
  onUpdateModelConfig,
  onUpdateSandbox,
  onUpdateCoordinatorMode,
  onSetPreviewUrl,
  onCompact,
  onOpenGlobalMemorySettings
}) => {
  const [subTab, setSubTab] = useState<BotSettingsSubTab>('memory')
  const [previewDraft, setPreviewDraft] = useState(bot.preview_url ?? '')
  const [compactBusy, setCompactBusy] = useState(false)
  const [savingKey, setSavingKey] = useState<string | null>(null)

  useEffect(() => {
    setPreviewDraft(bot.preview_url ?? '')
  }, [bot.id, bot.preview_url])

  const isChildTask = Boolean(bot.parent_bot_id)
  const coordinatorMode: CoordinatorMode = bot.coordinator_mode ?? 'strict'
  const reasoningEffort: ReasoningEffort = bot.reasoning_effort ?? 'auto'
  const isAutoApprove = bot.sandbox_mode === 'auto_approve'

  const runUpdate = async (key: string, fn: () => Promise<void>) => {
    setSavingKey(key)
    try {
      await fn()
    } finally {
      setSavingKey(null)
    }
  }

  if (isChildTask) {
    const parentLabel = parentBotName || '主 Bot'
    return (
      <div className="flex h-full min-h-0 flex-col bg-white dark:bg-[#0D0D10]">
        <div className="flex shrink-0 items-center justify-between gap-2 border-b border-black/[0.06] px-3 py-2 dark:border-white/[0.07]">
          <span className="text-[11px] font-medium text-neutral-500 dark:text-neutral-400">
            子任务 · 只读概览
          </span>
          <div className="flex min-w-0 items-center gap-1.5 text-[11px] text-neutral-500 dark:text-neutral-400">
            <RuntimeIcon runtime={bot.runtime} className="h-3 w-3 shrink-0" />
            <span className="truncate font-medium text-neutral-700 dark:text-neutral-200">
              {bot.name}
            </span>
          </div>
        </div>
        <div className="flex-1 overflow-y-auto p-4">
          <div className="flock-fade-up rounded-xl border border-black/[0.07] bg-[#FAFAFA] p-4 dark:border-white/[0.08] dark:bg-[#141417]">
            <div className="flex items-start gap-2.5">
              <div className="mt-0.5 flex h-7 w-7 shrink-0 items-center justify-center rounded-lg bg-black/[0.05] text-neutral-600 dark:bg-white/[0.08] dark:text-neutral-300">
                <Brain className="h-3.5 w-3.5" />
              </div>
              <div className="min-w-0 flex-1 space-y-1.5">
                <h3 className="text-[12.5px] font-medium text-neutral-900 dark:text-neutral-100">
                  子任务无独立记忆与配置
                </h3>
                <p className="text-[11.5px] leading-relaxed text-neutral-500 dark:text-neutral-400">
                  派发的子 Task 仅根据主 Bot 传入的提示词执行任务，不创建独立记忆目录，不注入记忆上下文，也不参与夜间 Tidy-up 整理。长期记忆与配置请在主 Bot「{parentLabel}」中管理。
                </p>
                {onOpenParentBot && (
                  <button
                    type="button"
                    onClick={onOpenParentBot}
                    className="flock-press mt-2 inline-flex items-center gap-1 rounded-lg bg-neutral-950 px-2.5 py-1.5 text-[11px] font-medium text-white transition-colors hover:bg-neutral-800 dark:bg-neutral-100 dark:text-neutral-950 dark:hover:bg-white"
                  >
                    <span>前往主 Bot「{parentLabel}」</span>
                    <ArrowUpRight className="h-3 w-3" />
                  </button>
                )}
              </div>
            </div>
          </div>

          <div className="mt-3 rounded-xl border border-black/[0.06] bg-white p-3.5 text-[11.5px] dark:border-white/[0.07] dark:bg-[#111114]">
            <div className="mb-2 text-[10.5px] font-medium uppercase tracking-wider text-neutral-400 dark:text-neutral-500">
              本次运行参数（只读）
            </div>
            <dl className="space-y-1.5 text-neutral-600 dark:text-neutral-300">
              <div className="flex items-center justify-between gap-2">
                <dt className="text-neutral-400 dark:text-neutral-500">Runtime</dt>
                <dd className="inline-flex items-center gap-1.5 font-mono text-[11px]">
                  <RuntimeIcon runtime={bot.runtime} className="h-3 w-3" />
                  <span>{bot.runtime}</span>
                </dd>
              </div>
              <div className="flex items-center justify-between gap-2">
                <dt className="text-neutral-400 dark:text-neutral-500">Model</dt>
                <dd className="truncate font-mono text-[11px]">
                  {bot.model || 'Default'}
                </dd>
              </div>
              <div className="flex items-center justify-between gap-2">
                <dt className="text-neutral-400 dark:text-neutral-500">Sandbox</dt>
                <dd className="font-mono text-[11px]">
                  {isAutoApprove ? 'Auto-Approve' : 'Standard'}
                </dd>
              </div>
            </dl>
          </div>
        </div>
      </div>
    )
  }

  return (
    <div className="flex h-full min-h-0 flex-col bg-white dark:bg-[#0D0D10]">
      {/* Segmented header */}
      <div className="flex shrink-0 items-center justify-between gap-2 border-b border-black/[0.06] px-3 py-2 dark:border-white/[0.07]">
        <div className="inline-flex rounded-lg bg-black/[0.045] p-0.5 dark:bg-white/[0.06]">
          <button
            type="button"
            onClick={() => setSubTab('memory')}
            className={`inline-flex items-center gap-1 rounded-md px-2.5 py-1 text-[11px] font-medium transition-colors ${
              subTab === 'memory'
                ? 'bg-white text-neutral-950 shadow-[0_1px_2px_rgba(0,0,0,0.06)] dark:bg-[#19191E] dark:text-neutral-100'
                : 'text-neutral-500 hover:text-neutral-900 dark:text-neutral-400 dark:hover:text-neutral-100'
            }`}
          >
            <Brain className="h-3 w-3" />
            记忆
          </button>
          <button
            type="button"
            onClick={() => setSubTab('config')}
            className={`inline-flex items-center gap-1 rounded-md px-2.5 py-1 text-[11px] font-medium transition-colors ${
              subTab === 'config'
                ? 'bg-white text-neutral-950 shadow-[0_1px_2px_rgba(0,0,0,0.06)] dark:bg-[#19191E] dark:text-neutral-100'
                : 'text-neutral-500 hover:text-neutral-900 dark:text-neutral-400 dark:hover:text-neutral-100'
            }`}
          >
            <SlidersHorizontal className="h-3 w-3" />
            配置
          </button>
        </div>

        <div className="flex min-w-0 items-center gap-1.5 text-[11px] text-neutral-500 dark:text-neutral-400">
          <RuntimeIcon runtime={bot.runtime} className="h-3 w-3 shrink-0" />
          <span className="truncate font-medium text-neutral-700 dark:text-neutral-200">
            {bot.name}
          </span>
        </div>
      </div>

      {/* Body */}
      {subTab === 'memory' ? (
        <div className="min-h-0 flex-1 overflow-hidden">
          <BotMemoryPane
            botId={bot.id}
            botName={bot.name}
            memoryRevision={memoryRevision}
            onFetchMemory={onFetchMemory}
            onSaveFile={onSaveFile}
            onDeleteFile={onDeleteFile}
            onTriggerTidy={onTriggerTidy}
            onFetchHistory={onFetchHistory}
            onUndo={onUndo}
          />
        </div>
      ) : (
        <div className="flex-1 overflow-y-auto px-3 py-3">
          <div className="flex flex-col gap-4">
            {/* Identity */}
            <section className="flex flex-col gap-2 rounded-xl border border-black/[0.07] bg-[#FAFAFA] p-3 dark:border-white/[0.08] dark:bg-white/[0.02]">
              <div className="flex items-center gap-2">
                <RuntimeIcon runtime={bot.runtime} className="h-4 w-4 shrink-0" />
                <div className="min-w-0 flex-1">
                  <div className="truncate text-[12px] font-semibold text-neutral-950 dark:text-neutral-100">
                    {bot.name}
                  </div>
                  <div className="truncate font-mono text-[10px] text-neutral-400 dark:text-neutral-500">
                    {bot.runtime}
                    {bot.node_id ? ` · ${bot.node_id}` : ''}
                    {bot.branch ? ` · ${bot.branch}` : ''}
                  </div>
                </div>
              </div>
              {bot.repo_path && (
                <div
                  className="truncate rounded-md bg-black/[0.035] px-2 py-1 font-mono text-[10px] text-neutral-600 dark:bg-white/[0.05] dark:text-neutral-400"
                  title={bot.repo_path}
                >
                  {bot.repo_path}
                </div>
              )}
            </section>

            {/* Model & Reasoning */}
            <section className="flex flex-col gap-2.5">
              <div className="text-[10.5px] font-medium uppercase tracking-wider text-neutral-400 dark:text-neutral-500">
                模型与推理
              </div>
              <div className="flex flex-col gap-1">
                <label className="text-[11px] font-medium text-neutral-600 dark:text-neutral-300">
                  Model
                </label>
                <UiSelect
                  value={bot.model ?? ''}
                  options={modelOptions}
                  disabled={savingKey === 'model'}
                  onChange={(val) => {
                    void runUpdate('model', () => onUpdateModel(val || null))
                  }}
                />
              </div>

              <div className="flex flex-col gap-1">
                <label className="text-[11px] font-medium text-neutral-600 dark:text-neutral-300">
                  Reasoning Effort
                </label>
                <UiSelect
                  value={reasoningEffort}
                  options={REASONING_EFFORT_OPTIONS.map((opt) => ({
                    value: opt.value,
                    label: opt.label
                  }))}
                  disabled={savingKey === 'effort'}
                  onChange={(val) => {
                    void runUpdate('effort', () =>
                      onUpdateModelConfig({
                        reasoning_effort: val as ReasoningEffort
                      })
                    )
                  }}
                />
              </div>
            </section>

            {/* Coordinator Mode */}
            <section className="flex flex-col gap-2">
              <div className="text-[10.5px] font-medium uppercase tracking-wider text-neutral-400 dark:text-neutral-500">
                协调模式
              </div>
              <div className="flex flex-col gap-1">
                {COORDINATOR_OPTIONS.map((opt) => {
                  const active = coordinatorMode === opt.value
                  return (
                    <button
                      key={opt.value}
                      type="button"
                      disabled={savingKey === 'coordinator'}
                      onClick={() => {
                        void runUpdate('coordinator', () =>
                          onUpdateCoordinatorMode(opt.value)
                        )
                      }}
                      className={`flex flex-col rounded-lg border px-2.5 py-2 text-left transition-colors ${
                        active
                          ? 'border-neutral-900/20 bg-neutral-950/[0.04] dark:border-white/20 dark:bg-white/[0.07]'
                          : 'border-black/[0.06] bg-white hover:bg-black/[0.025] dark:border-white/[0.07] dark:bg-transparent dark:hover:bg-white/[0.03]'
                      }`}
                    >
                      <span className="text-[11.5px] font-medium text-neutral-900 dark:text-neutral-100">
                        {opt.label}
                      </span>
                      <span className="text-[10.5px] text-neutral-500 dark:text-neutral-400">
                        {opt.hint}
                      </span>
                    </button>
                  )
                })}
              </div>
            </section>

            {/* Execution & Preview */}
            <section className="flex flex-col gap-2.5">
              <div className="text-[10.5px] font-medium uppercase tracking-wider text-neutral-400 dark:text-neutral-500">
                执行与预览
              </div>
              <div className="flex items-center justify-between gap-3 rounded-xl border border-black/[0.07] bg-[#FAFAFA] px-3 py-2.5 dark:border-white/[0.08] dark:bg-white/[0.02]">
                <div className="flex items-start gap-2">
                  <Shield className="mt-0.5 h-3.5 w-3.5 shrink-0 text-neutral-600 dark:text-neutral-300" />
                  <div>
                    <div className="text-[11.5px] font-medium text-neutral-900 dark:text-neutral-100">
                      Auto-Approve
                    </div>
                    <div className="text-[10.5px] text-neutral-500 dark:text-neutral-400">
                      自动批准工具调用（在独立 worktree 内执行）
                    </div>
                  </div>
                </div>
                <button
                  type="button"
                  disabled={savingKey === 'sandbox'}
                  onClick={() => {
                    void runUpdate('sandbox', () =>
                      onUpdateSandbox(isAutoApprove ? 'standard' : 'auto_approve')
                    )
                  }}
                  className={`relative h-5 w-9 shrink-0 rounded-full transition-colors ${
                    isAutoApprove
                      ? 'bg-neutral-950 dark:bg-neutral-100'
                      : 'bg-neutral-300 dark:bg-neutral-700'
                  }`}
                >
                  <span
                    className={`absolute left-0.5 top-0.5 h-4 w-4 rounded-full bg-white shadow-xs transition-transform dark:bg-neutral-950 ${
                      isAutoApprove ? 'translate-x-4' : 'translate-x-0'
                    }`}
                  />
                </button>
              </div>

              <form
                onSubmit={(e) => {
                  e.preventDefault()
                  onSetPreviewUrl(previewDraft.trim())
                }}
                className="flex flex-col gap-1"
              >
                <label className="text-[11px] font-medium text-neutral-600 dark:text-neutral-300">
                  Preview URL
                </label>
                <div className="flex gap-1.5">
                  <input
                    value={previewDraft}
                    onChange={(e) => setPreviewDraft(e.target.value)}
                    placeholder="http://localhost:5173"
                    className="min-w-0 flex-1 rounded-lg border border-black/[0.08] bg-white px-2.5 py-1.5 font-mono text-[11px] text-neutral-900 placeholder:text-neutral-400 focus:border-neutral-900/35 focus:outline-none dark:border-white/[0.1] dark:bg-[#141418] dark:text-neutral-100 dark:focus:border-white/30"
                  />
                  <button
                    type="submit"
                    className="shrink-0 rounded-lg border border-black/[0.08] bg-white px-2.5 py-1.5 text-[11px] font-medium text-neutral-700 transition-colors hover:bg-black/[0.04] dark:border-white/[0.1] dark:bg-[#141418] dark:text-neutral-200 dark:hover:bg-white/[0.06]"
                  >
                    保存
                  </button>
                </div>
              </form>
            </section>

            {/* Quick actions */}
            <section className="flex flex-col gap-1.5 border-t border-black/[0.06] pt-3 dark:border-white/[0.07]">
              <button
                type="button"
                disabled={compactBusy}
                onClick={() => {
                  setCompactBusy(true)
                  void onCompact().finally(() => setCompactBusy(false))
                }}
                className="flex w-full items-center justify-center gap-1.5 rounded-lg border border-black/[0.08] bg-white px-3 py-1.5 text-[11.5px] font-medium text-neutral-700 transition-colors hover:bg-black/[0.04] disabled:opacity-50 dark:border-white/[0.1] dark:bg-[#141418] dark:text-neutral-200 dark:hover:bg-white/[0.06]"
              >
                <Minimize2 className="h-3.5 w-3.5" />
                {compactBusy ? '正在压缩…' : '压缩上下文 (Compact)'}
              </button>
              {onOpenGlobalMemorySettings && (
                <button
                  type="button"
                  onClick={onOpenGlobalMemorySettings}
                  className="flex w-full items-center justify-center gap-1.5 rounded-lg px-3 py-1.5 text-[11px] text-neutral-500 transition-colors hover:bg-black/[0.04] hover:text-neutral-900 dark:text-neutral-400 dark:hover:bg-white/[0.06] dark:hover:text-neutral-100"
                >
                  <Settings2 className="h-3.5 w-3.5" />
                  在全局设置中管理所有 Bot 记忆
                </button>
              )}
            </section>
          </div>
        </div>
      )}
    </div>
  )
}
