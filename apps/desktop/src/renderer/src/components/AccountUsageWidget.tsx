import React, { useEffect, useMemo, useRef, useState } from 'react'
import {
  AlertTriangle,
  Gauge,
  Loader2,
  RefreshCw,
  Settings2
} from 'lucide-react'
import type {
  AccountUsageSnapshot,
  AgentRuntime,
  ProviderUsageSnapshot,
  UsageWindow
} from '../types/protocol'
import { RuntimeIcon } from './RuntimeIcon'

function formatResetCountdown(iso?: string | null): string | null {
  if (!iso) return null
  const ms = new Date(iso).getTime() - Date.now()
  if (Number.isNaN(ms)) return null
  if (ms <= 0) return 'resets soon'
  const totalMins = Math.ceil(ms / 60_000)
  const days = Math.floor(totalMins / (60 * 24))
  const hours = Math.floor((totalMins % (60 * 24)) / 60)
  const mins = totalMins % 60
  if (days > 0) return `resets in ${days}d ${hours}h`
  if (hours > 0) return `resets in ${hours}h ${mins}m`
  return `resets in ${mins}m`
}

function formatTokens(n: number): string {
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(1)}M`
  if (n >= 1_000) return `${Math.round(n / 1_000)}k`
  return `${n}`
}

function primaryWindow(p: ProviderUsageSnapshot): UsageWindow | null {
  return p.session ?? p.weekly ?? p.monthly ?? p.buckets[0] ?? null
}

function barColorClass(pct: number): string {
  if (pct >= 95) return 'bg-rose-500'
  if (pct >= 80) return 'bg-amber-500'
  return 'bg-neutral-900 dark:bg-neutral-100'
}

function statusBadge(status: string): { label: string; cls: string } {
  switch (status) {
    case 'ok':
      return {
        label: 'Active',
        cls: 'bg-emerald-500/12 text-emerald-700 dark:text-emerald-300'
      }
    case 'rate_limited':
      return {
        label: 'Rate Limited',
        cls: 'bg-rose-500/12 text-rose-700 dark:text-rose-300'
      }
    case 'auth_expired':
      return {
        label: 'Sign-in Expired',
        cls: 'bg-amber-500/15 text-amber-700 dark:text-amber-300'
      }
    case 'error':
      return {
        label: 'Error',
        cls: 'bg-rose-500/12 text-rose-700 dark:text-rose-300'
      }
    default:
      return {
        label: 'Not Signed In',
        cls: 'bg-black/[0.05] text-neutral-500 dark:bg-white/[0.07] dark:text-neutral-400'
      }
  }
}

const UsageBarRow: React.FC<{ win: UsageWindow; compact?: boolean }> = ({
  win,
  compact = false
}) => {
  const pct = Math.max(0, Math.min(100, Math.round(win.used_percent)))
  const resetText = formatResetCountdown(win.resets_at)
  return (
    <div className={compact ? 'space-y-1' : 'space-y-1.5'}>
      <div className="flex items-center justify-between gap-2 text-[11px]">
        <div className="flex min-w-0 items-center gap-1.5">
          <span className="truncate font-medium text-neutral-700 dark:text-neutral-300">
            {win.label}
          </span>
          {win.detail && (
            <span className="truncate font-mono text-[10px] text-neutral-400 dark:text-neutral-500">
              {win.detail}
            </span>
          )}
        </div>
        <div className="flex shrink-0 items-center gap-1.5 font-mono text-[10.5px]">
          {resetText && (
            <span className="text-[10px] text-neutral-400 dark:text-neutral-500">
              {resetText}
            </span>
          )}
          <span
            className={
              pct >= 95
                ? 'font-semibold text-rose-600 dark:text-rose-400'
                : pct >= 80
                  ? 'font-semibold text-amber-600 dark:text-amber-400'
                  : 'text-neutral-700 dark:text-neutral-200'
            }
          >
            {pct}%
          </span>
        </div>
      </div>
      <div className="h-1.5 w-full overflow-hidden rounded-full bg-black/[0.07] dark:bg-white/[0.08]">
        <div
          className={`h-full rounded-full transition-all ${barColorClass(pct)}`}
          style={{ width: `${pct}%` }}
        />
      </div>
    </div>
  )
}

interface SidebarUsagePillProps {
  usage: AccountUsageSnapshot | null
  onRefresh: () => Promise<AccountUsageSnapshot>
  onOpenUsageSettings: () => void
}

/**
 * Compact status-bar pill in the left sidebar footer showing the highest-used
 * signed-in CLI quota, with a click-to-open popover for all providers.
 */
export const SidebarUsagePill: React.FC<SidebarUsagePillProps> = ({
  usage,
  onRefresh,
  onOpenUsageSettings
}) => {
  const [open, setOpen] = useState(false)
  const [refreshing, setRefreshing] = useState(false)
  const containerRef = useRef<HTMLDivElement>(null)

  useEffect(() => {
    if (!open) return
    const onDocClick = (e: MouseEvent) => {
      if (
        containerRef.current &&
        !containerRef.current.contains(e.target as Node)
      ) {
        setOpen(false)
      }
    }
    document.addEventListener('mousedown', onDocClick)
    return () => document.removeEventListener('mousedown', onDocClick)
  }, [open])

  const activeProviders = useMemo(() => {
    const list = usage?.providers ?? []
    return list.filter(
      (p) =>
        p.status !== 'not_configured' || p.local_bots > 0 || p.local_tokens > 0
    )
  }, [usage])

  const headline = useMemo(() => {
    let best: { provider: ProviderUsageSnapshot; win: UsageWindow } | null = null
    for (const p of activeProviders) {
      const w = primaryWindow(p)
      if (!w) continue
      if (!best || w.used_percent > best.win.used_percent) {
        best = { provider: p, win: w }
      }
    }
    return best
  }, [activeProviders])

  const anyLimited = activeProviders.some(
    (p) => p.status === 'rate_limited' || p.any_rate_limited
  )

  const handleRefresh = async () => {
    if (refreshing) return
    setRefreshing(true)
    try {
      await onRefresh()
    } catch {
      // swallow; error shown in provider card
    } finally {
      setRefreshing(false)
    }
  }

  return (
    <div ref={containerRef} className="relative">
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        className={`flex h-6 items-center gap-1.5 rounded-md px-1.5 text-[10px] transition-colors ${
          anyLimited
            ? 'bg-rose-500/10 text-rose-700 hover:bg-rose-500/15 dark:text-rose-300'
            : 'text-neutral-500 hover:bg-black/[0.05] hover:text-neutral-950 dark:text-neutral-400 dark:hover:bg-white/[0.06] dark:hover:text-neutral-100'
        }`}
        title="CLI Account Usage & Quota"
      >
        {anyLimited ? (
          <AlertTriangle className="h-3 w-3 shrink-0 text-rose-500" />
        ) : (
          <Gauge className="h-3 w-3 shrink-0" />
        )}
        {headline ? (
          <span className="font-mono font-medium">
            {Math.round(headline.win.used_percent)}%
          </span>
        ) : (
          <span className="hidden sm:inline">Usage</span>
        )}
      </button>

      {open && (
        <div className="absolute bottom-8 left-0 z-50 w-72 overflow-hidden rounded-xl border border-black/[0.09] bg-white shadow-xl dark:border-white/[0.1] dark:bg-[#111114]">
          <div className="flex items-center justify-between border-b border-black/[0.06] px-3 py-2 dark:border-white/[0.06]">
            <span className="text-[11px] font-semibold text-neutral-900 dark:text-neutral-100">
              CLI Account Usage
            </span>
            <div className="flex items-center gap-1">
              <button
                type="button"
                disabled={refreshing}
                onClick={() => void handleRefresh()}
                className="flex h-5 w-5 items-center justify-center rounded text-neutral-400 hover:bg-black/[0.05] hover:text-neutral-900 disabled:opacity-40 dark:hover:bg-white/[0.08] dark:hover:text-neutral-100"
                title="Refresh quota now"
              >
                <RefreshCw
                  className={`h-3 w-3 ${refreshing ? 'animate-spin' : ''}`}
                />
              </button>
              <button
                type="button"
                onClick={() => {
                  setOpen(false)
                  onOpenUsageSettings()
                }}
                className="flex h-5 w-5 items-center justify-center rounded text-neutral-400 hover:bg-black/[0.05] hover:text-neutral-900 dark:hover:bg-white/[0.08] dark:hover:text-neutral-100"
                title="Open Usage settings"
              >
                <Settings2 className="h-3 w-3" />
              </button>
            </div>
          </div>

          <div className="max-h-80 space-y-2.5 overflow-y-auto p-3">
            {activeProviders.length === 0 ? (
              <p className="py-3 text-center text-[11px] text-neutral-400 dark:text-neutral-500">
                No signed-in CLI quota detected yet. Sign in via Claude Code,
                Codex, Cursor, or Gemini CLI.
              </p>
            ) : (
              activeProviders.map((p) => {
                const badge = statusBadge(p.status)
                const windows = [p.session, p.weekly, p.monthly].filter(
                  (w): w is UsageWindow => Boolean(w)
                )
                return (
                  <div
                    key={p.provider}
                    className="space-y-1.5 rounded-lg border border-black/[0.06] bg-[#FAFAFA] p-2 dark:border-white/[0.06] dark:bg-[#16161A]"
                  >
                    <div className="flex items-center justify-between gap-2">
                      <div className="flex min-w-0 items-center gap-1.5">
                        <RuntimeIcon
                          runtime={p.provider as AgentRuntime}
                          className="h-3.5 w-3.5 shrink-0"
                        />
                        <span className="truncate text-[11.5px] font-medium text-neutral-900 dark:text-neutral-100">
                          {p.label}
                        </span>
                        {p.plan_type && (
                          <span className="truncate rounded bg-black/[0.05] px-1 py-0.25 text-[9.5px] text-neutral-500 dark:bg-white/[0.08] dark:text-neutral-400">
                            {p.plan_type}
                          </span>
                        )}
                      </div>
                      <span
                        className={`shrink-0 rounded px-1.5 py-0.25 text-[9.5px] font-medium ${badge.cls}`}
                      >
                        {badge.label}
                      </span>
                    </div>

                    {windows.map((w) => (
                      <UsageBarRow key={w.label} win={w} compact />
                    ))}

                    {windows.length === 0 && p.local_tokens > 0 && (
                      <div className="flex items-center justify-between text-[10.5px] text-neutral-500 dark:text-neutral-400">
                        <span>Flock session tokens</span>
                        <span className="font-mono">
                          {formatTokens(p.local_tokens)} ({p.local_bots} bots)
                        </span>
                      </div>
                    )}

                    {p.error && (
                      <p className="text-[10px] text-rose-600 dark:text-rose-400">
                        {p.error}
                      </p>
                    )}
                  </div>
                )
              })
            )}
          </div>
        </div>
      )}
    </div>
  )
}

interface SettingsUsageSectionProps {
  usage: AccountUsageSnapshot | null
  onRefresh: () => Promise<AccountUsageSnapshot>
}

export const SettingsUsageSection: React.FC<SettingsUsageSectionProps> = ({
  usage,
  onRefresh
}) => {
  const [refreshing, setRefreshing] = useState(false)

  const handleRefresh = async () => {
    if (refreshing) return
    setRefreshing(true)
    try {
      await onRefresh()
    } finally {
      setRefreshing(false)
    }
  }

  const providers = usage?.providers ?? []

  return (
    <div className="space-y-4">
      <div className="flex items-center justify-between gap-3">
        <div>
          <h3 className="text-sm font-semibold text-neutral-950 dark:text-neutral-50">
            CLI Account Usage & Quotas
          </h3>
          <p className="mt-0.5 text-xs text-neutral-500 dark:text-neutral-400">
            Live plan quotas read directly from locally authenticated CLIs
            (tokens stay on-device and are never exposed).
          </p>
        </div>
        <button
          type="button"
          disabled={refreshing}
          onClick={() => void handleRefresh()}
          className="flex items-center gap-1.5 rounded-lg border border-black/[0.09] bg-white px-3 py-1.5 text-xs font-medium text-neutral-700 transition-colors hover:bg-black/[0.04] hover:text-neutral-950 disabled:opacity-50 dark:border-white/[0.1] dark:bg-[#141417] dark:text-neutral-200 dark:hover:bg-white/[0.08]"
        >
          {refreshing ? (
            <Loader2 className="h-3.5 w-3.5 animate-spin" />
          ) : (
            <RefreshCw className="h-3.5 w-3.5" />
          )}
          Refresh All
        </button>
      </div>

      {providers.length === 0 ? (
        <div className="rounded-xl border border-black/[0.07] bg-[#FAFAFA] p-6 text-center text-xs text-neutral-500 dark:border-white/[0.08] dark:bg-[#111114] dark:text-neutral-400">
          Loading CLI usage snapshots…
        </div>
      ) : (
        <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
          {providers.map((p) => {
            const badge = statusBadge(p.status)
            const windows = [p.session, p.weekly, p.monthly].filter(
              (w): w is UsageWindow => Boolean(w)
            )
            return (
              <div
                key={p.provider}
                className="flex flex-col justify-between gap-3 rounded-xl border border-black/[0.07] bg-[#FAFAFA] p-4 dark:border-white/[0.08] dark:bg-[#111114]"
              >
                <div className="space-y-3">
                  <div className="flex items-center justify-between gap-2">
                    <div className="flex min-w-0 items-center gap-2">
                      <RuntimeIcon
                        runtime={p.provider as AgentRuntime}
                        className="h-4 w-4 shrink-0"
                      />
                      <span className="truncate text-xs font-semibold text-neutral-900 dark:text-neutral-100">
                        {p.label}
                      </span>
                      {p.plan_type && (
                        <span className="rounded bg-black/[0.06] px-1.5 py-0.5 text-[10px] font-medium text-neutral-600 dark:bg-white/[0.08] dark:text-neutral-300">
                          {p.plan_type}
                        </span>
                      )}
                    </div>
                    <span
                      className={`shrink-0 rounded-full px-2 py-0.5 text-[10px] font-medium ${badge.cls}`}
                    >
                      {badge.label}
                    </span>
                  </div>

                  {windows.length > 0 && (
                    <div className="space-y-2.5">
                      {windows.map((w) => (
                        <UsageBarRow key={w.label} win={w} />
                      ))}
                    </div>
                  )}

                  {p.buckets.length > 0 && (
                    <div className="space-y-1.5 border-t border-black/[0.05] pt-2 dark:border-white/[0.06]">
                      <div className="text-[10px] font-medium uppercase tracking-wider text-neutral-400">
                        Buckets
                      </div>
                      {p.buckets.slice(0, 4).map((b) => (
                        <UsageBarRow key={b.label} win={b} compact />
                      ))}
                    </div>
                  )}

                  {p.error && (
                    <p className="rounded-lg bg-rose-500/8 px-2.5 py-1.5 text-[11px] text-rose-700 dark:text-rose-300">
                      {p.error}
                    </p>
                  )}
                </div>

                <div className="flex items-center justify-between border-t border-black/[0.05] pt-2 text-[10.5px] text-neutral-400 dark:border-white/[0.06] dark:text-neutral-500">
                  <span>
                    Flock local: {formatTokens(p.local_tokens)} tokens ·{' '}
                    {p.local_bots} bots
                  </span>
                  <span className="font-mono">
                    {new Date(p.updated_at).toLocaleTimeString([], {
                      hour: '2-digit',
                      minute: '2-digit'
                    })}
                  </span>
                </div>
              </div>
            )
          })}
        </div>
      )}
    </div>
  )
}
