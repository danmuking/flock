import React from 'react'
import {
  CONTEXT_WINDOW_PRESETS,
  REASONING_EFFORT_OPTIONS,
  type BotState,
  type ModelCapability,
  type ReasoningEffort,
  type SkillConfig
} from '../../types/protocol'
import { getModelFastParam, setModelFastParam } from '../../utils/models'

interface ContextUsagePopoverProps {
  bot: BotState
  skills: SkillConfig[]
  childTasksCount: number
  estimated: number
  cap: number
  pct: number
  activeOverride: number
  activeEffort: ReasoningEffort
  nativeEffortSupported: boolean
  availableModels?: string[]
  modelCapability?: ModelCapability | null
  fmt: (n: number) => string
  onUpdateModel?: (model: string | null) => Promise<void>
  onUpdateModelConfig: (patch: {
    context_window?: number
    reasoning_effort?: ReasoningEffort
    config_options?: Record<string, string>
  }) => Promise<void>
  onToast: (msg: string) => void
  onClose: () => void
}

export const ContextUsagePopover: React.FC<ContextUsagePopoverProps> = ({
  bot,
  skills,
  childTasksCount,
  estimated,
  cap,
  pct,
  activeOverride,
  activeEffort,
  nativeEffortSupported,
  availableModels = [],
  modelCapability = null,
  fmt,
  onUpdateModel,
  onUpdateModelConfig,
  onToast,
  onClose
}) => {
  const fmtZh = (n: number) =>
    n >= 10_000
      ? `${(n / 10_000).toFixed(n % 10_000 === 0 ? 0 : 1)}万`
      : n.toLocaleString()

  const hasContent = estimated > 0
  const isStrictOrCoord = (bot.coordinator_mode ?? 'strict') !== 'direct'
  const toolStepsCount = bot.steps.filter(
    (s) => s.kind === 'tool' || s.kind === 'command'
  ).length

  const rawSys = hasContent ? Math.round(isStrictOrCoord ? 2800 : 1600) : 0
  const rawTools = hasContent
    ? Math.round(Math.min(estimated * 0.14, 12000 + toolStepsCount * 120))
    : 0
  const rawRules = hasContent ? Math.round(isStrictOrCoord ? 550 : 220) : 0
  const enabledSkillsCount = skills.filter((s) => s.enabled !== false).length
  const rawSkills = hasContent ? Math.round(enabledSkillsCount * 420) : 0
  const rawMcp = hasContent ? Math.round(toolStepsCount > 0 ? 4700 : 1800) : 0
  const rawSubagents = hasContent
    ? Math.round(childTasksCount > 0 ? Math.min(2400, 180 + childTasksCount * 40) : 215)
    : 0

  const overheadSum =
    rawSys + rawTools + rawRules + rawSkills + rawMcp + rawSubagents
  const scale =
    overheadSum > estimated && overheadSum > 0
      ? (estimated * 0.7) / overheadSum
      : 1

  const sysTokens = Math.round(rawSys * scale)
  const toolTokens = Math.round(rawTools * scale)
  const rulesTokens = Math.round(rawRules * scale)
  const skillTokens = Math.round(rawSkills * scale)
  const mcpTokens = Math.round(rawMcp * scale)
  const subagentTokens = Math.round(rawSubagents * scale)
  const chatTokens = Math.max(
    0,
    estimated -
      (sysTokens +
        toolTokens +
        rulesTokens +
        skillTokens +
        mcpTokens +
        subagentTokens)
  )

  const segments = [
    { key: 'system', label: '系统提示词', color: '#6B7280', value: sysTokens },
    { key: 'tools', label: '工具定义', color: '#7C3AED', value: toolTokens },
    { key: 'rules', label: '规则', color: '#059669', value: rulesTokens },
    { key: 'skills', label: '技能', color: '#B45309', value: skillTokens },
    { key: 'mcp', label: 'MCP 和动态工具', color: '#DB2777', value: mcpTokens },
    {
      key: 'subagents',
      label: '子智能体定义',
      color: '#0284C7',
      value: subagentTokens
    },
    { key: 'chat', label: '对话', color: '#C2410C', value: chatTokens }
  ]

  return (
    <>
      <div className="fixed inset-0 z-30" onClick={onClose} />
      <div className="absolute bottom-7 right-0 z-40 w-[320px] rounded-2xl border border-black/[0.08] bg-white p-3.5 shadow-[0_12px_36px_rgba(0,0,0,0.12)] dark:border-white/[0.1] dark:bg-[#141417] dark:shadow-[0_12px_36px_rgba(0,0,0,0.5)]">
        <div className="flex items-center justify-between">
          <span className="text-[13px] font-semibold text-neutral-900 dark:text-neutral-100">
            上下文用量
          </span>
          <button
            type="button"
            onClick={onClose}
            className="flex h-6 w-6 items-center justify-center rounded-md text-neutral-400 transition-colors hover:bg-black/[0.05] hover:text-neutral-700 dark:hover:bg-white/[0.08] dark:hover:text-neutral-200"
            title="收起"
            aria-label="收起上下文用量"
          >
            <span className="h-[1.5px] w-2.5 rounded-full bg-current" />
          </button>
        </div>

        <div className="mt-1.5 flex items-baseline justify-between text-[12px]">
          <span className="font-medium text-neutral-600 dark:text-neutral-300">
            已用 {pct}%
          </span>
          <span className="font-mono text-[11.5px] text-neutral-500 dark:text-neutral-400">
            ~{fmtZh(estimated)} / {fmtZh(cap)} token
          </span>
        </div>

        <div className="mt-2.5 flex h-1.5 w-full overflow-hidden rounded-full bg-black/[0.06] dark:bg-white/[0.08]">
          {segments.map((seg) => {
            if (seg.value <= 0 || cap <= 0) return null
            const widthPct = Math.max(1.2, (seg.value / Math.max(1, cap)) * 100)
            return (
              <div
                key={seg.key}
                style={{ width: `${widthPct}%`, backgroundColor: seg.color }}
                title={`${seg.label}: ${fmtZh(seg.value)} token`}
                className="h-full shrink-0 border-r border-white last:border-r-0 dark:border-[#141417]"
              />
            )
          })}
        </div>

        <div className="mt-2.5 flex flex-col gap-0.5">
          {segments.map((seg) => (
            <div
              key={seg.key}
              className="flex items-center justify-between rounded-lg px-1.5 py-1.5 text-[12.5px] transition-colors hover:bg-black/[0.035] dark:hover:bg-white/[0.05]"
            >
              <div className="flex min-w-0 items-center gap-2.5">
                <span
                  className="h-2.5 w-2.5 shrink-0 rounded-[3px]"
                  style={{ backgroundColor: seg.color }}
                />
                <span className="truncate text-neutral-800 dark:text-neutral-200">
                  {seg.label}
                </span>
              </div>
              <span className="ml-3 shrink-0 font-mono text-[12px] tabular-nums text-neutral-500 dark:text-neutral-400">
                {fmtZh(seg.value)}
              </span>
            </div>
          ))}
        </div>

        <details
          open={Boolean(modelCapability?.configOptions?.length)}
          className="mt-2 border-t border-black/[0.06] pt-2 dark:border-white/[0.08]"
        >
          <summary className="cursor-pointer select-none list-none text-[11px] font-medium text-neutral-400 transition-colors hover:text-neutral-700 dark:text-neutral-500 dark:hover:text-neutral-200">
            {modelCapability?.configOptions?.length
              ? `模型参数 (${modelCapability.name})`
              : nativeEffortSupported
                ? '调整窗口上限 / 推理强度'
                : '调整压缩阈值'}{' '}
            ({activeOverride === 0 ? `Auto · ${fmt(cap)}` : fmt(activeOverride)})
          </summary>
          <div className="mt-2.5 flex flex-col gap-2.5">
            {modelCapability?.configOptions?.length ? (
              modelCapability.configOptions.map((opt) => {
                const activeVal =
                  bot.model_config_values?.[opt.id] ?? opt.currentValue ?? ''
                const activeLabel =
                  opt.options.find((c) => c.value === activeVal)?.name ??
                  activeVal
                return (
                  <div key={opt.id} className="flex flex-col gap-1">
                    <div className="flex items-center justify-between text-[10.5px]">
                      <span
                        className="font-medium text-neutral-700 dark:text-neutral-300"
                        title={opt.description}
                      >
                        {opt.name}
                      </span>
                      <span className="font-mono text-[10px] text-neutral-400">
                        {activeLabel}
                      </span>
                    </div>
                    <div className="flex flex-wrap gap-1">
                      {opt.options.map((choice) => (
                        <button
                          key={choice.value}
                          type="button"
                          title={opt.description}
                          onClick={() => {
                            void onUpdateModelConfig({
                              config_options: { [opt.id]: choice.value }
                            })
                              .then(() =>
                                onToast(`${opt.name}: ${choice.name}`)
                              )
                              .catch((err) =>
                                onToast(
                                  err instanceof Error
                                    ? err.message
                                    : `Failed to update ${opt.name}`
                                )
                              )
                          }}
                          className={`rounded-md px-2 py-0.5 text-[10px] transition-colors ${
                            activeVal === choice.value
                              ? 'bg-neutral-950 font-medium text-white dark:bg-neutral-100 dark:text-neutral-950'
                              : 'border border-black/[0.08] bg-[#FAFAFA] text-neutral-600 hover:text-neutral-950 dark:border-white/[0.08] dark:bg-[#0F0F12] dark:text-neutral-300 dark:hover:text-white'
                          }`}
                        >
                          {choice.name}
                        </button>
                      ))}
                    </div>
                  </div>
                )
              })
            ) : null}

            <div className="flex flex-col gap-1">
              <div className="flex items-center justify-between text-[10.5px]">
                <span className="font-medium text-neutral-700 dark:text-neutral-300">
                  {nativeEffortSupported && !modelCapability?.configOptions?.length
                    ? 'Context Window'
                    : '自动压缩阈值（Flock 本地）'}
                </span>
                <span className="font-mono text-[10px] text-neutral-400">
                  {activeOverride === 0 ? `Auto (${fmt(cap)})` : fmt(activeOverride)}
                </span>
              </div>
              <div className="flex flex-wrap gap-1">
                {CONTEXT_WINDOW_PRESETS.map((p) => (
                  <button
                    key={p.value}
                    type="button"
                    onClick={() => {
                      void onUpdateModelConfig({ context_window: p.value })
                        .then(() =>
                          onToast(
                            p.value === 0
                              ? 'Context window set to Auto'
                              : `Context window set to ${p.label}`
                          )
                        )
                        .catch((err) =>
                          onToast(
                            err instanceof Error
                              ? err.message
                              : 'Failed to update context window'
                          )
                        )
                    }}
                    className={`rounded-md px-2 py-0.5 font-mono text-[10px] transition-colors ${
                      activeOverride === p.value
                        ? 'bg-neutral-950 font-medium text-white dark:bg-neutral-100 dark:text-neutral-950'
                        : 'border border-black/[0.08] bg-[#FAFAFA] text-neutral-600 hover:text-neutral-950 dark:border-white/[0.08] dark:bg-[#0F0F12] dark:text-neutral-300 dark:hover:text-white'
                    }`}
                  >
                    {p.label}
                  </button>
                ))}
              </div>
            </div>

            {nativeEffortSupported && (
              <div className="flex flex-col gap-1">
                <div className="flex items-center justify-between text-[10.5px]">
                  <span className="font-medium text-neutral-700 dark:text-neutral-300">
                    Reasoning Effort
                  </span>
                  <span className="font-mono text-[10px] text-neutral-400">
                    {bot.runtime === 'claude_code' ? '--effort' : 'codex config'}
                  </span>
                </div>
                <div className="flex flex-wrap gap-1">
                  {REASONING_EFFORT_OPTIONS.map((opt) => (
                    <button
                      key={opt.value}
                      type="button"
                      title={opt.description}
                      onClick={() => {
                        void onUpdateModelConfig({ reasoning_effort: opt.value })
                          .then(() =>
                            onToast(`Reasoning effort: ${opt.label}`)
                          )
                          .catch((err) =>
                            onToast(
                              err instanceof Error
                                ? err.message
                                : 'Failed to update reasoning effort'
                            )
                          )
                      }}
                      className={`rounded-md px-2 py-0.5 text-[10px] transition-colors ${
                        activeEffort === opt.value
                          ? 'bg-neutral-950 font-medium text-white dark:bg-neutral-100 dark:text-neutral-950'
                          : 'border border-black/[0.08] bg-[#FAFAFA] text-neutral-600 hover:text-neutral-950 dark:border-white/[0.08] dark:bg-[#0F0F12] dark:text-neutral-300 dark:hover:text-white'
                      }`}
                    >
                      {opt.label}
                    </button>
                  ))}
                </div>
              </div>
            )}

            {onUpdateModel &&
              bot.model &&
              (() => {
                const fastVal = getModelFastParam(bot.model)
                if (fastVal === null) return null
                const nextModel = setModelFastParam(bot.model, !fastVal)
                if (!availableModels.includes(nextModel)) return null
                return (
                  <div className="flex items-center justify-between border-t border-black/[0.05] pt-2 dark:border-white/[0.06]">
                    <div className="flex flex-col">
                      <span className="text-[10.5px] font-medium text-neutral-700 dark:text-neutral-300">
                        Fast Mode
                      </span>
                      <span className="font-mono text-[9.5px] text-neutral-400">
                        ACP model param
                      </span>
                    </div>
                    <button
                      type="button"
                      onClick={() => {
                        void onUpdateModel(nextModel)
                          .then(() =>
                            onToast(`Fast mode: ${!fastVal ? 'ON' : 'OFF'}`)
                          )
                          .catch((err) =>
                            onToast(
                              err instanceof Error
                                ? err.message
                                : 'Failed to toggle fast mode'
                            )
                          )
                      }}
                      className={`flock-press rounded-md px-2.5 py-0.5 font-mono text-[10px] font-medium transition-colors ${
                        fastVal
                          ? 'bg-emerald-600 text-white dark:bg-emerald-500'
                          : 'border border-black/[0.08] bg-[#FAFAFA] text-neutral-600 hover:text-neutral-950 dark:border-white/[0.08] dark:bg-[#0F0F12] dark:text-neutral-300 dark:hover:text-white'
                      }`}
                    >
                      {fastVal ? 'ON' : 'OFF'}
                    </button>
                  </div>
                )
              })()}
          </div>
        </details>
      </div>
    </>
  )
}
