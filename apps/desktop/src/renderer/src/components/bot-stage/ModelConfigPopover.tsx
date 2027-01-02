import React, { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { Check, ChevronDown, ChevronRight, Search } from 'lucide-react'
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

type SubmenuState =
  | null
  | { kind: 'models' }
  | { kind: 'option'; optionId: string }
  | { kind: 'fallback_context' }
  | { kind: 'fallback_effort' }

function isSameSubmenu(a: SubmenuState, b: SubmenuState): boolean {
  if (a === b) return true
  if (!a || !b) return false
  if (a.kind !== b.kind) return false
  if (a.kind === 'option' && b.kind === 'option') {
    return a.optionId === b.optionId
  }
  return true
}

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
  const [submenu, setSubmenu] = useState<SubmenuState>(null)
  const [submenuSide, setSubmenuSide] = useState<'right' | 'left'>('right')
  const [modelQuery, setModelQuery] = useState('')
  const rootRef = useRef<HTMLDivElement | null>(null)
  const menuRef = useRef<HTMLDivElement | null>(null)
  const openTimerRef = useRef<number | null>(null)
  const closeTimerRef = useRef<number | null>(null)

  const clearHoverTimers = useCallback(() => {
    if (openTimerRef.current !== null) {
      window.clearTimeout(openTimerRef.current)
      openTimerRef.current = null
    }
    if (closeTimerRef.current !== null) {
      window.clearTimeout(closeTimerRef.current)
      closeTimerRef.current = null
    }
  }, [])

  const closeAll = useCallback(() => {
    clearHoverTimers()
    setOpen(false)
    setSubmenu(null)
    setModelQuery('')
  }, [clearHoverTimers])

  const openSubmenuHover = useCallback(
    (next: Exclude<SubmenuState, null>) => {
      clearHoverTimers()
      // Switch immediately when a submenu is already visible; slight delay on initial hover
      if (submenu !== null) {
        setSubmenu(next)
        if (next.kind !== 'models') setModelQuery('')
        return
      }
      openTimerRef.current = window.setTimeout(() => {
        openTimerRef.current = null
        setSubmenu(next)
        if (next.kind !== 'models') setModelQuery('')
      }, 75)
    },
    [clearHoverTimers, submenu]
  )

  const scheduleCloseSubmenu = useCallback(() => {
    clearHoverTimers()
    closeTimerRef.current = window.setTimeout(() => {
      closeTimerRef.current = null
      setSubmenu(null)
      setModelQuery('')
    }, 160)
  }, [clearHoverTimers])

  useEffect(() => {
    return () => clearHoverTimers()
  }, [clearHoverTimers])

  useLayoutEffect(() => {
    if (!open || !submenu) return
    const rect = menuRef.current?.getBoundingClientRect()
    if (!rect) return
    const submenuWidth = submenu.kind === 'models' ? 244 : 188
    const fitsRight = rect.right + submenuWidth + 12 <= window.innerWidth
    setSubmenuSide(fitsRight ? 'right' : 'left')
  }, [open, submenu])

  useEffect(() => {
    if (!open) return
    const onDocDown = (e: MouseEvent) => {
      if (rootRef.current && !rootRef.current.contains(e.target as Node)) {
        closeAll()
      }
    }
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        if (submenu !== null) {
          clearHoverTimers()
          setSubmenu(null)
          setModelQuery('')
        } else {
          closeAll()
        }
      }
    }
    document.addEventListener('mousedown', onDocDown)
    document.addEventListener('keydown', onKeyDown)
    return () => {
      document.removeEventListener('mousedown', onDocDown)
      document.removeEventListener('keydown', onKeyDown)
    }
  }, [open, submenu, clearHoverTimers, closeAll])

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
    submenu?.kind === 'option'
      ? dynamicOptions.find((o) => o.id === submenu.optionId)
      : undefined

  const rowClass = (active: boolean) =>
    `flex h-9 w-full items-center justify-between rounded-xl px-2.5 text-[13px] transition-colors ${
      active
        ? 'bg-black/[0.06] text-neutral-950 dark:bg-white/[0.1] dark:text-white'
        : 'text-neutral-900 hover:bg-black/[0.04] dark:text-neutral-100 dark:hover:bg-white/[0.06]'
    }`

  return (
    <div ref={rootRef} className="relative">
      <button
        type="button"
        onClick={() => {
          clearHoverTimers()
          setOpen((v) => {
            if (v) {
              setSubmenu(null)
              setModelQuery('')
            }
            return !v
          })
        }}
        title="Select model, context window, and effort"
        aria-label="Select model and config"
        aria-expanded={open}
        className="inline-flex h-7 max-w-[240px] items-center gap-1 rounded-lg px-2 text-xs transition-colors hover:bg-black/[0.05] dark:hover:bg-white/[0.07]"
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
          ref={menuRef}
          role="menu"
          onMouseLeave={scheduleCloseSubmenu}
          className="flock-pop-in absolute bottom-full right-0 z-[90] mb-2 w-[236px] rounded-2xl border border-black/[0.08] bg-white p-1.5 shadow-[0_14px_40px_rgba(0,0,0,0.14)] dark:border-white/[0.1] dark:bg-[#141418] dark:shadow-[0_16px_44px_rgba(0,0,0,0.55)]"
        >
          <div className="flex flex-col">
            {fastOption && (
              <button
                type="button"
                role="menuitemcheckbox"
                aria-checked={fastEnabled}
                onMouseEnter={scheduleCloseSubmenu}
                onClick={() =>
                  setDynamicOption(fastOption.id, fastEnabled ? 'false' : 'true')
                }
                className={rowClass(false)}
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
                aria-haspopup="menu"
                aria-expanded={isSameSubmenu(submenu, {
                  kind: 'option',
                  optionId: contextOption.id
                })}
                onMouseEnter={() =>
                  openSubmenuHover({ kind: 'option', optionId: contextOption.id })
                }
                onClick={() => {
                  clearHoverTimers()
                  setSubmenu({ kind: 'option', optionId: contextOption.id })
                }}
                className={rowClass(
                  isSameSubmenu(submenu, {
                    kind: 'option',
                    optionId: contextOption.id
                  })
                )}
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
                aria-haspopup="menu"
                aria-expanded={submenu?.kind === 'fallback_context'}
                title="Flock 本地自动压缩阈值（不会修改 CLI 真实上下文窗口）"
                onMouseEnter={() => openSubmenuHover({ kind: 'fallback_context' })}
                onClick={() => {
                  clearHoverTimers()
                  setSubmenu({ kind: 'fallback_context' })
                }}
                className={rowClass(submenu?.kind === 'fallback_context')}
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
                aria-haspopup="menu"
                aria-expanded={isSameSubmenu(submenu, {
                  kind: 'option',
                  optionId: effortOption.id
                })}
                onMouseEnter={() =>
                  openSubmenuHover({ kind: 'option', optionId: effortOption.id })
                }
                onClick={() => {
                  clearHoverTimers()
                  setSubmenu({ kind: 'option', optionId: effortOption.id })
                }}
                className={rowClass(
                  isSameSubmenu(submenu, {
                    kind: 'option',
                    optionId: effortOption.id
                  })
                )}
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
                aria-haspopup="menu"
                aria-expanded={submenu?.kind === 'fallback_effort'}
                onMouseEnter={() => openSubmenuHover({ kind: 'fallback_effort' })}
                onClick={() => {
                  clearHoverTimers()
                  setSubmenu({ kind: 'fallback_effort' })
                }}
                className={rowClass(submenu?.kind === 'fallback_effort')}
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

            {extraOptions.map((opt) => {
              const active = isSameSubmenu(submenu, {
                kind: 'option',
                optionId: opt.id
              })
              return (
                <button
                  key={opt.id}
                  type="button"
                  role="menuitem"
                  aria-haspopup="menu"
                  aria-expanded={active}
                  onMouseEnter={() =>
                    openSubmenuHover({ kind: 'option', optionId: opt.id })
                  }
                  onClick={() => {
                    clearHoverTimers()
                    setSubmenu({ kind: 'option', optionId: opt.id })
                  }}
                  className={rowClass(active)}
                >
                  <span className="truncate">{cleanOptionLabel(opt.name)}</span>
                  <span className="inline-flex items-center gap-1 text-neutral-500 dark:text-neutral-400">
                    <span className="max-w-[96px] truncate">
                      {getOptionDisplay(opt)}
                    </span>
                    <ChevronRight className="h-3.5 w-3.5 shrink-0 text-neutral-400" />
                  </span>
                </button>
              )
            })}

            <div className="my-1 border-t border-black/[0.06] dark:border-white/[0.08]" />

            <button
              type="button"
              role="menuitem"
              aria-haspopup="menu"
              aria-expanded={submenu?.kind === 'models'}
              onMouseEnter={() => openSubmenuHover({ kind: 'models' })}
              onClick={() => {
                clearHoverTimers()
                setSubmenu({ kind: 'models' })
              }}
              className={rowClass(submenu?.kind === 'models')}
            >
              <span>模型</span>
              <span className="inline-flex min-w-0 items-center gap-1 text-neutral-500 dark:text-neutral-400">
                <span className="max-w-[125px] truncate">{modelDisplayName}</span>
                <ChevronRight className="h-3.5 w-3.5 shrink-0 text-neutral-400" />
              </span>
            </button>
          </div>

          {/* Hover-triggered cascading submenu (auto-flips left if near viewport edge) */}
          {submenu && (
            <div
              role="menu"
              onMouseEnter={clearHoverTimers}
              onMouseLeave={scheduleCloseSubmenu}
              className={`flock-pop-in absolute bottom-0 z-[95] rounded-2xl border border-black/[0.08] bg-white p-1.5 shadow-[0_14px_40px_rgba(0,0,0,0.16)] dark:border-white/[0.1] dark:bg-[#141418] dark:shadow-[0_16px_44px_rgba(0,0,0,0.6)] ${
                submenu.kind === 'models' ? 'w-[240px]' : 'w-[184px]'
              } ${
                submenuSide === 'right' ? 'left-full ml-1.5' : 'right-full mr-1.5'
              }`}
            >
              {/* Invisible hover bridge so moving pointer from row into submenu never drops hover */}
              <div
                aria-hidden="true"
                className={`absolute inset-y-0 w-2.5 ${
                  submenuSide === 'right' ? '-left-2.5' : '-right-2.5'
                }`}
              />

              {submenu.kind === 'option' && activeOptionObj && (
                <div className="max-h-60 overflow-y-auto">
                  {activeOptionObj.options.map((choice) => {
                    const selected =
                      getOptionValue(activeOptionObj) === choice.value
                    return (
                      <button
                        key={choice.value}
                        type="button"
                        role="menuitemradio"
                        aria-checked={selected}
                        onClick={() => {
                          setDynamicOption(activeOptionObj.id, choice.value)
                          setSubmenu(null)
                        }}
                        className="flex h-8 w-full items-center justify-between rounded-lg px-2.5 text-[12.5px] text-neutral-800 transition-colors hover:bg-black/[0.04] dark:text-neutral-200 dark:hover:bg-white/[0.06]"
                      >
                        <span className="truncate">
                          {cleanOptionLabel(choice.name)}
                        </span>
                        {selected && (
                          <Check className="h-3.5 w-3.5 shrink-0 text-neutral-900 dark:text-white" />
                        )}
                      </button>
                    )
                  })}
                </div>
              )}

              {submenu.kind === 'fallback_context' && (
                <div className="flex flex-col">
                  <button
                    type="button"
                    role="menuitemradio"
                    aria-checked={!contextWindowOverride}
                    onClick={() => {
                      void onUpdateModelConfig({ context_window: 0 })
                      setSubmenu(null)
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
                          setSubmenu(null)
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

              {submenu.kind === 'fallback_effort' && (
                <div className="flex flex-col">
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
                          setSubmenu(null)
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

              {submenu.kind === 'models' && (
                <div className="flex flex-col">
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
                            closeAll()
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
      )}
    </div>
  )
}
