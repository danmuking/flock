import React, { useEffect, useMemo, useRef, useState } from 'react'
import { Check, ChevronDown, ChevronLeft, ChevronRight, Search } from 'lucide-react'
import {
  CONTEXT_WINDOW_PRESETS,
  REASONING_EFFORT_OPTIONS,
  supportsNativeReasoningEffort,
  type AgentRuntime,
  type ModelCapability,
  type ModelConfigOption,
  type ReasoningEffort,
  type RuntimeInfo
} from '../../types/protocol'
import { formatModelDisplayLabel, getModelsForRuntime } from '../../utils/models'

interface ModelConfigPopoverProps {
  runtime: AgentRuntime
  runtimes: RuntimeInfo[]
  model: string | null | undefined
  reasoningEffort?: ReasoningEffort
  contextWindowOverride?: number | null
  modelConfigValues?: Record<string, string>
  onUpdateModel: (model: string | null) => Promise<void> | void
  onUpdateModelConfig: (patch: {
    context_window?: number
    reasoning_effort?: ReasoningEffort
    config_options?: Record<string, string>
  }) => Promise<void> | void
}

type PopoverView =
  | { kind: 'root' }
  | { kind: 'models' }
  | { kind: 'option'; optionId: string }
  | { kind: 'fallback_context' }
  | { kind: 'fallback_effort' }

function cleanOptionLabel(label: string): string {
  // Strip zero-width spaces returned by some cursor-agent option names (e.g. "Fast\u200b\u200b")
  return label.replace(/[\u200B-\u200D\uFEFF]/g, '').trim()
}

function formatContextOverride(val?: number | null): string {
  if (!val) return 'Default'
  if (val >= 1_000_000) return `${(val / 1_000_000).toFixed(val % 1_000_000 === 0 ? 0 : 1)}M`
  return `${Math.round(val / 1000)}K`
}

export const ModelConfigPopover: React.FC<ModelConfigPopoverProps> = ({
  runtime,
  runtimes,
  model,
  reasoningEffort = 'auto',
  contextWindowOverride = null,
  modelConfigValues = {},
  onUpdateModel,
  onUpdateModelConfig
}) => {
  const [open, setOpen] = useState(false)
  const [view, setView] = useState<PopoverView>({ kind: 'root' })
  const [modelQuery, setModelQuery] = useState('')
  const rootRef = useRef<HTMLDivElement | null>(null)

  useEffect(() => {
    if (!open) return
    const onDocDown = (e: MouseEvent) => {
      if (rootRef.current && !rootRef.current.contains(e.target as Node)) {
        setOpen(false)
        setView({ kind: 'root' })
        setModelQuery('')
      }
    }
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        if (view.kind !== 'root') {
          setView({ kind: 'root' })
        } else {
          setOpen(false)
          setModelQuery('')
        }
      }
    }
    document.addEventListener('mousedown', onDocDown)
    document.addEventListener('keydown', onKeyDown)
    return () => {
      document.removeEventListener('mousedown', onDocDown)
      document.removeEventListener('keydown', onKeyDown)
    }
  }, [open, view.kind])

  const runtimeInfo = useMemo(
    () => runtimes.find((r) => r.id === runtime),
    [runtimes, runtime]
  )
  const runtimeModels = useMemo(
    () => getModelsForRuntime(runtime, runtimes),
    [runtime, runtimes]
  )
  const capabilities = runtimeInfo?.model_capabilities ?? []

  const activeBaseModel = useMemo(() => {
    if (!model) return ''
    const idx = model.indexOf('[')
    return idx >= 0 ? model.slice(0, idx) : model
  }, [model])

  const activeCapability: ModelCapability | undefined = useMemo(() => {
    if (!capabilities.length) return undefined
    return (
      capabilities.find((c) => c.value === model) ??
      capabilities.find((c) => c.value === activeBaseModel)
    )
  }, [capabilities, model, activeBaseModel])

  const dynamicOptions: ModelConfigOption[] = activeCapability?.configOptions ?? []
  const fastOption = dynamicOptions.find((o) => o.id === 'fast')
  const contextOption = dynamicOptions.find((o) => o.id === 'context')
  const effortOption = dynamicOptions.find(
    (o) => o.id === 'reasoning_effort' || o.id === 'reasoning' || o.id === 'effort'
  )
  const extraOptions = dynamicOptions.filter(
    (o) => o !== fastOption && o !== contextOption && o !== effortOption
  )

  const getOptionValue = (opt: ModelConfigOption): string =>
    modelConfigValues[opt.id] ?? opt.currentValue ?? opt.options[0]?.value ?? ''

  const getOptionDisplay = (opt: ModelConfigOption): string => {
    const val = getOptionValue(opt)
    const found = opt.options.find((c) => c.value === val)
    return cleanOptionLabel(found?.name ?? val)
  }

  const setDynamicOption = (optionId: string, value: string) => {
    void onUpdateModelConfig({
      config_options: {
        [optionId]: value
      }
    })
  }

  const fastEnabled = fastOption ? getOptionValue(fastOption) === 'true' : false

  const modelDisplayName = activeCapability?.name
    ? cleanOptionLabel(activeCapability.name)
    : model
      ? formatModelDisplayLabel(model)
      : 'Default'

  const triggerMetaParts: string[] = []
  if (effortOption) {
    const lbl = getOptionDisplay(effortOption)
    if (lbl) triggerMetaParts.push(lbl)
  } else if (
    supportsNativeReasoningEffort(runtime) &&
    reasoningEffort &&
    reasoningEffort !== 'auto'
  ) {
    const found = REASONING_EFFORT_OPTIONS.find((o) => o.value === reasoningEffort)
    if (found) triggerMetaParts.push(found.label)
  }
  if (fastOption && fastEnabled) {
    triggerMetaParts.push('Fast')
  }

  const allModelChoices = useMemo(() => {
    const list: Array<{ value: string; label: string }> = [
      { value: '', label: 'Default' }
    ]
    const seen = new Set<string>([''])
    const pushChoice = (value: string, label: string) => {
      if (!value || seen.has(value)) return
      seen.add(value)
      list.push({ value, label: cleanOptionLabel(label) })
    }
    if (model && !seen.has(model)) {
      pushChoice(model, modelDisplayName)
    }
    if (capabilities.length > 0) {
      for (const cap of capabilities) {
        pushChoice(cap.value, cap.name || cap.value)
      }
    }
    for (const m of runtimeModels) {
      pushChoice(m, formatModelDisplayLabel(m))
    }
    return list
  }, [model, modelDisplayName, capabilities, runtimeModels])

  const filteredModels = useMemo(() => {
    const q = modelQuery.trim().toLowerCase()
    if (!q) return allModelChoices
    return allModelChoices.filter(
      (m) =>
        m.label.toLowerCase().includes(q) || m.value.toLowerCase().includes(q)
    )
  }, [allModelChoices, modelQuery])

  const activeOptionObj =
    view.kind === 'option'
      ? dynamicOptions.find((o) => o.id === view.optionId)
      : undefined

  return (
    <div ref={rootRef} className="relative">
      <button
        type="button"
        onClick={() => {
          setOpen((v) => {
            if (!v) setView({ kind: 'root' })
            return !v
          })
        }}
        title="Select model, context window, and effort"
        aria-label="Select model and config"
        aria-expanded={open}
        className="inline-flex h-8 max-w-[260px] items-center gap-1.5 rounded-full bg-black/[0.045] px-3 text-[12px] transition-colors hover:bg-black/[0.08] dark:bg-white/[0.07] dark:hover:bg-white/[0.12]"
      >
        <span className="truncate font-medium text-neutral-900 dark:text-neutral-100">
          {modelDisplayName}
        </span>
        {triggerMetaParts.length > 0 && (
          <span className="truncate text-neutral-500 dark:text-neutral-400">
            {triggerMetaParts.join(' ')}
          </span>
        )}
        <ChevronDown
          className={`h-3 w-3 shrink-0 text-neutral-400 transition-transform duration-150 ${
            open ? 'rotate-180' : ''
          }`}
        />
      </button>

      {open && (
        <div
          role="menu"
          className="flock-pop-in absolute bottom-full right-0 z-[90] mb-2 w-[236px] overflow-hidden rounded-2xl border border-black/[0.08] bg-white p-1.5 shadow-[0_14px_40px_rgba(0,0,0,0.14)] dark:border-white/[0.1] dark:bg-[#141418] dark:shadow-[0_16px_44px_rgba(0,0,0,0.55)]"
        >
          {view.kind === 'root' && (
            <div className="flex flex-col">
              {fastOption && (
                <button
                  type="button"
                  role="menuitemcheckbox"
                  aria-checked={fastEnabled}
                  onClick={() =>
                    setDynamicOption(fastOption.id, fastEnabled ? 'false' : 'true')
                  }
                  className="flex h-9 w-full items-center justify-between rounded-xl px-2.5 text-[13px] text-neutral-900 transition-colors hover:bg-black/[0.04] dark:text-neutral-100 dark:hover:bg-white/[0.06]"
                >
                  <span className="font-normal">Fast</span>
                  <span
                    className={`relative inline-flex h-[20px] w-[36px] shrink-0 items-center rounded-full transition-colors duration-200 ${
                      fastEnabled
                        ? 'bg-[#007AFF]'
                        : 'bg-black/[0.16] dark:bg-white/[0.2]'
                    }`}
                  >
                    <span
                      className={`inline-block h-[16px] w-[16px] rounded-full bg-white shadow-sm transition-transform duration-200 ${
                        fastEnabled ? 'translate-x-[18px]' : 'translate-x-[2px]'
                      }`}
                    />
                  </span>
                </button>
              )}

              {contextOption ? (
                <button
                  type="button"
                  role="menuitem"
                  onClick={() =>
                    setView({ kind: 'option', optionId: contextOption.id })
                  }
                  className="flex h-9 w-full items-center justify-between rounded-xl px-2.5 text-[13px] text-neutral-900 transition-colors hover:bg-black/[0.04] dark:text-neutral-100 dark:hover:bg-white/[0.06]"
                >
                  <span>Context</span>
                  <span className="inline-flex items-center gap-1 text-neutral-500 dark:text-neutral-400">
                    <span>{getOptionDisplay(contextOption)}</span>
                    <ChevronRight className="h-3.5 w-3.5 text-neutral-400" />
                  </span>
                </button>
              ) : (
                <button
                  type="button"
                  role="menuitem"
                  title="Flock 本地自动压缩阈值（不会修改 CLI 真实上下文窗口）"
                  onClick={() => setView({ kind: 'fallback_context' })}
                  className="flex h-9 w-full items-center justify-between rounded-xl px-2.5 text-[13px] text-neutral-900 transition-colors hover:bg-black/[0.04] dark:text-neutral-100 dark:hover:bg-white/[0.06]"
                >
                  <span>Auto-Compact</span>
                  <span className="inline-flex items-center gap-1 text-neutral-500 dark:text-neutral-400">
                    <span>{formatContextOverride(contextWindowOverride)}</span>
                    <ChevronRight className="h-3.5 w-3.5 text-neutral-400" />
                  </span>
                </button>
              )}

              {effortOption ? (
                <button
                  type="button"
                  role="menuitem"
                  onClick={() =>
                    setView({ kind: 'option', optionId: effortOption.id })
                  }
                  className="flex h-9 w-full items-center justify-between rounded-xl px-2.5 text-[13px] text-neutral-900 transition-colors hover:bg-black/[0.04] dark:text-neutral-100 dark:hover:bg-white/[0.06]"
                >
                  <span>Effort</span>
                  <span className="inline-flex items-center gap-1 text-neutral-500 dark:text-neutral-400">
                    <span>{getOptionDisplay(effortOption)}</span>
                    <ChevronRight className="h-3.5 w-3.5 text-neutral-400" />
                  </span>
                </button>
              ) : supportsNativeReasoningEffort(runtime) ? (
                <button
                  type="button"
                  role="menuitem"
                  onClick={() => setView({ kind: 'fallback_effort' })}
                  className="flex h-9 w-full items-center justify-between rounded-xl px-2.5 text-[13px] text-neutral-900 transition-colors hover:bg-black/[0.04] dark:text-neutral-100 dark:hover:bg-white/[0.06]"
                >
                  <span>Effort</span>
                  <span className="inline-flex items-center gap-1 text-neutral-500 dark:text-neutral-400">
                    <span>
                      {REASONING_EFFORT_OPTIONS.find(
                        (o) => o.value === reasoningEffort
                      )?.label ?? 'Auto'}
                    </span>
                    <ChevronRight className="h-3.5 w-3.5 text-neutral-400" />
                  </span>
                </button>
              ) : null}

              {extraOptions.map((opt) => (
                <button
                  key={opt.id}
                  type="button"
                  role="menuitem"
                  onClick={() => setView({ kind: 'option', optionId: opt.id })}
                  className="flex h-9 w-full items-center justify-between rounded-xl px-2.5 text-[13px] text-neutral-900 transition-colors hover:bg-black/[0.04] dark:text-neutral-100 dark:hover:bg-white/[0.06]"
                >
                  <span className="truncate">{cleanOptionLabel(opt.name)}</span>
                  <span className="inline-flex items-center gap-1 text-neutral-500 dark:text-neutral-400">
                    <span className="truncate max-w-[96px]">
                      {getOptionDisplay(opt)}
                    </span>
                    <ChevronRight className="h-3.5 w-3.5 shrink-0 text-neutral-400" />
                  </span>
                </button>
              ))}

              <div className="my-1 border-t border-black/[0.06] dark:border-white/[0.08]" />

              <button
                type="button"
                role="menuitem"
                onClick={() => setView({ kind: 'models' })}
                className="flex h-9 w-full items-center justify-between rounded-xl px-2.5 text-[13px] text-neutral-900 transition-colors hover:bg-black/[0.04] dark:text-neutral-100 dark:hover:bg-white/[0.06]"
              >
                <span>模型</span>
                <span className="inline-flex min-w-0 items-center gap-1 text-neutral-500 dark:text-neutral-400">
                  <span className="max-w-[125px] truncate">{modelDisplayName}</span>
                  <ChevronRight className="h-3.5 w-3.5 shrink-0 text-neutral-400" />
                </span>
              </button>
            </div>
          )}

          {view.kind === 'option' && activeOptionObj && (
            <div className="flex flex-col">
              <button
                type="button"
                onClick={() => setView({ kind: 'root' })}
                className="mb-1 flex h-8 w-full items-center gap-1 rounded-lg px-2 text-[12px] font-medium text-neutral-500 hover:bg-black/[0.04] hover:text-neutral-900 dark:text-neutral-400 dark:hover:bg-white/[0.06] dark:hover:text-neutral-100"
              >
                <ChevronLeft className="h-3.5 w-3.5" />
                <span>{cleanOptionLabel(activeOptionObj.name)}</span>
              </button>
              <div className="max-h-60 overflow-y-auto">
                {activeOptionObj.options.map((choice) => {
                  const selected = getOptionValue(activeOptionObj) === choice.value
                  return (
                    <button
                      key={choice.value}
                      type="button"
                      role="menuitemradio"
                      aria-checked={selected}
                      onClick={() => {
                        setDynamicOption(activeOptionObj.id, choice.value)
                        setView({ kind: 'root' })
                      }}
                      className="flex h-8 w-full items-center justify-between rounded-lg px-2.5 text-[12.5px] text-neutral-800 transition-colors hover:bg-black/[0.04] dark:text-neutral-200 dark:hover:bg-white/[0.06]"
                    >
                      <span className="truncate">{cleanOptionLabel(choice.name)}</span>
                      {selected && (
                        <Check className="h-3.5 w-3.5 shrink-0 text-neutral-900 dark:text-white" />
                      )}
                    </button>
                  )
                })}
              </div>
            </div>
          )}

          {view.kind === 'fallback_context' && (
            <div className="flex flex-col">
              <button
                type="button"
                onClick={() => setView({ kind: 'root' })}
                className="mb-1 flex h-8 w-full items-center gap-1 rounded-lg px-2 text-[12px] font-medium text-neutral-500 hover:bg-black/[0.04] hover:text-neutral-900 dark:text-neutral-400 dark:hover:bg-white/[0.06] dark:hover:text-neutral-100"
              >
                <ChevronLeft className="h-3.5 w-3.5" />
                <span>Auto-Compact</span>
              </button>
              <button
                type="button"
                role="menuitemradio"
                aria-checked={!contextWindowOverride}
                onClick={() => {
                  void onUpdateModelConfig({ context_window: 0 })
                  setView({ kind: 'root' })
                }}
                className="flex h-8 w-full items-center justify-between rounded-lg px-2.5 text-[12.5px] text-neutral-800 hover:bg-black/[0.04] dark:text-neutral-200 dark:hover:bg-white/[0.06]"
              >
                <span>Default</span>
                {!contextWindowOverride && (
                  <Check className="h-3.5 w-3.5 text-neutral-900 dark:text-white" />
                )}
              </button>
              {CONTEXT_WINDOW_PRESETS.map((p) => {
                const selected = contextWindowOverride === p.value
                return (
                  <button
                    key={p.value}
                    type="button"
                    role="menuitemradio"
                    aria-checked={selected}
                    onClick={() => {
                      void onUpdateModelConfig({ context_window: p.value })
                      setView({ kind: 'root' })
                    }}
                    className="flex h-8 w-full items-center justify-between rounded-lg px-2.5 text-[12.5px] text-neutral-800 hover:bg-black/[0.04] dark:text-neutral-200 dark:hover:bg-white/[0.06]"
                  >
                    <span>{p.label}</span>
                    {selected && (
                      <Check className="h-3.5 w-3.5 text-neutral-900 dark:text-white" />
                    )}
                  </button>
                )
              })}
            </div>
          )}

          {view.kind === 'fallback_effort' && (
            <div className="flex flex-col">
              <button
                type="button"
                onClick={() => setView({ kind: 'root' })}
                className="mb-1 flex h-8 w-full items-center gap-1 rounded-lg px-2 text-[12px] font-medium text-neutral-500 hover:bg-black/[0.04] hover:text-neutral-900 dark:text-neutral-400 dark:hover:bg-white/[0.06] dark:hover:text-neutral-100"
              >
                <ChevronLeft className="h-3.5 w-3.5" />
                <span>Effort</span>
              </button>
              {REASONING_EFFORT_OPTIONS.map((o) => {
                const selected = reasoningEffort === o.value
                return (
                  <button
                    key={o.value}
                    type="button"
                    role="menuitemradio"
                    aria-checked={selected}
                    onClick={() => {
                      void onUpdateModelConfig({ reasoning_effort: o.value })
                      setView({ kind: 'root' })
                    }}
                    className="flex h-8 w-full items-center justify-between rounded-lg px-2.5 text-[12.5px] text-neutral-800 hover:bg-black/[0.04] dark:text-neutral-200 dark:hover:bg-white/[0.06]"
                  >
                    <span>{o.label}</span>
                    {selected && (
                      <Check className="h-3.5 w-3.5 text-neutral-900 dark:text-white" />
                    )}
                  </button>
                )
              })}
            </div>
          )}

          {view.kind === 'models' && (
            <div className="flex flex-col">
              <button
                type="button"
                onClick={() => {
                  setView({ kind: 'root' })
                  setModelQuery('')
                }}
                className="mb-1 flex h-8 w-full items-center gap-1 rounded-lg px-2 text-[12px] font-medium text-neutral-500 hover:bg-black/[0.04] hover:text-neutral-900 dark:text-neutral-400 dark:hover:bg-white/[0.06] dark:hover:text-neutral-100"
              >
                <ChevronLeft className="h-3.5 w-3.5" />
                <span>模型</span>
              </button>
              {allModelChoices.length > 8 && (
                <div className="relative mb-1 px-1">
                  <Search className="pointer-events-none absolute left-3 top-1/2 h-3 w-3 -translate-y-1/2 text-neutral-400" />
                  <input
                    autoFocus
                    type="text"
                    value={modelQuery}
                    onChange={(e) => setModelQuery(e.target.value)}
                    placeholder="Filter models..."
                    className="h-7 w-full rounded-lg border border-black/[0.08] bg-black/[0.02] pl-7 pr-2 text-[12px] text-neutral-900 outline-none placeholder:text-neutral-400 focus:border-black/[0.2] dark:border-white/[0.1] dark:bg-white/[0.04] dark:text-neutral-100 dark:focus:border-white/[0.25]"
                  />
                </div>
              )}
              <div className="max-h-64 overflow-y-auto">
                {filteredModels.map((choice) => {
                  const selected = (model ?? '') === choice.value
                  return (
                    <button
                      key={choice.value || '__default'}
                      type="button"
                      role="menuitemradio"
                      aria-checked={selected}
                      onClick={() => {
                        void onUpdateModel(choice.value || null)
                        setView({ kind: 'root' })
                        setModelQuery('')
                      }}
                      className="flex h-8 w-full items-center justify-between rounded-lg px-2.5 text-[12.5px] text-neutral-800 transition-colors hover:bg-black/[0.04] dark:text-neutral-200 dark:hover:bg-white/[0.06]"
                    >
                      <span className="truncate">{choice.label}</span>
                      {selected && (
                        <Check className="h-3.5 w-3.5 shrink-0 text-neutral-900 dark:text-white" />
                      )}
                    </button>
                  )
                })}
                {filteredModels.length === 0 && (
                  <div className="px-2.5 py-2 text-[11.5px] text-neutral-400">
                    No matching models
                  </div>
                )}
              </div>
            </div>
          )}
        </div>
      )}
    </div>
  )
}
