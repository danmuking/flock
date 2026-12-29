import React, { useCallback, useEffect, useState } from 'react'
import {
  Check,
  Copy,
  Link2,
  MessageSquare,
  Plus,
  RefreshCw,
  Trash2,
  Unlink
} from 'lucide-react'
import type {
  ChannelBinding,
  ChannelConfig,
  ChannelKind,
  CreateChannelRequest,
  UpdateChannelRequest
} from '../types/protocol'

interface ChannelsSettingsPanelProps {
  serverUrl: string
  onFetchChannels: () => Promise<ChannelConfig[]>
  onCreateChannel: (req: CreateChannelRequest) => Promise<ChannelConfig>
  onUpdateChannel: (
    id: string,
    req: UpdateChannelRequest
  ) => Promise<ChannelConfig>
  onDeleteChannel: (id: string) => Promise<void>
  onFetchBindings: (channelId: string) => Promise<ChannelBinding[]>
  onDeleteBinding: (channelId: string, chatId: string) => Promise<void>
}

const KIND_LABELS: Record<string, string> = {
  webhook: 'Webhook',
  wecom: 'WeCom (企微)',
  imessage: 'iMessage (macOS)'
}

export const ChannelsSettingsPanel: React.FC<ChannelsSettingsPanelProps> = ({
  serverUrl,
  onFetchChannels,
  onCreateChannel,
  onUpdateChannel,
  onDeleteChannel,
  onFetchBindings,
  onDeleteBinding
}) => {
  const [channels, setChannels] = useState<ChannelConfig[]>([])
  const [bindingsById, setBindingsById] = useState<
    Record<string, ChannelBinding[]>
  >({})
  const [expandedId, setExpandedId] = useState<string | null>(null)
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [copiedId, setCopiedId] = useState<string | null>(null)

  const [kind, setKind] = useState<ChannelKind>('webhook')
  const [name, setName] = useState('')
  const [secret, setSecret] = useState('')
  const [replyUrl, setReplyUrl] = useState('')
  const [wecomToken, setWecomToken] = useState('')
  const [wecomAesKey, setWecomAesKey] = useState('')
  const [wecomWebhookUrl, setWecomWebhookUrl] = useState('')
  const [allowedSenders, setAllowedSenders] = useState('')
  const [saving, setSaving] = useState(false)

  const load = useCallback(async () => {
    setLoading(true)
    setError(null)
    try {
      const list = await onFetchChannels()
      setChannels(list)
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to load channels')
    } finally {
      setLoading(false)
    }
  }, [onFetchChannels])

  useEffect(() => {
    void load()
  }, [load])

  const loadBindings = async (id: string) => {
    try {
      const list = await onFetchBindings(id)
      setBindingsById((prev) => ({ ...prev, [id]: list }))
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to load bindings')
    }
  }

  const handleToggleExpand = (id: string) => {
    if (expandedId === id) {
      setExpandedId(null)
      return
    }
    setExpandedId(id)
    void loadBindings(id)
  }

  const handleCreate = async (e: React.FormEvent) => {
    e.preventDefault()
    if (!name.trim()) return
    setSaving(true)
    setError(null)
    try {
      const config: Record<string, unknown> = {}
      const senders = allowedSenders
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean)
      if (senders.length > 0) config.allowed_senders = senders

      if (kind === 'webhook') {
        if (secret.trim()) config.secret = secret.trim()
        if (replyUrl.trim()) config.reply_url = replyUrl.trim()
      } else if (kind === 'wecom') {
        if (wecomToken.trim()) config.token = wecomToken.trim()
        if (wecomAesKey.trim()) config.encoding_aes_key = wecomAesKey.trim()
        if (wecomWebhookUrl.trim()) config.webhook_url = wecomWebhookUrl.trim()
      }

      const created = await onCreateChannel({
        kind,
        name: name.trim(),
        enabled: true,
        config
      })
      setChannels((prev) => [...prev, created])
      setName('')
      setSecret('')
      setReplyUrl('')
      setWecomToken('')
      setWecomAesKey('')
      setWecomWebhookUrl('')
      setAllowedSenders('')
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to create channel')
    } finally {
      setSaving(false)
    }
  }

  const handleToggleEnabled = async (ch: ChannelConfig) => {
    try {
      const updated = await onUpdateChannel(ch.id, { enabled: !ch.enabled })
      setChannels((prev) => prev.map((c) => (c.id === ch.id ? updated : c)))
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to update channel')
    }
  }

  const handleDelete = async (id: string) => {
    try {
      await onDeleteChannel(id)
      setChannels((prev) => prev.filter((c) => c.id !== id))
      if (expandedId === id) setExpandedId(null)
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to delete channel')
    }
  }

  const handleDeleteBinding = async (channelId: string, chatId: string) => {
    try {
      await onDeleteBinding(channelId, chatId)
      setBindingsById((prev) => ({
        ...prev,
        [channelId]: (prev[channelId] ?? []).filter(
          (b) => b.external_chat_id !== chatId
        )
      }))
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to remove binding')
    }
  }

  const endpointFor = (ch: ChannelConfig) => {
    const base = serverUrl.replace(/\/+$/, '')
    return ch.kind === 'wecom'
      ? `${base}/api/channels/${ch.id}/wecom`
      : `${base}/api/channels/${ch.id}/inbound`
  }

  const copyEndpoint = (ch: ChannelConfig) => {
    void navigator.clipboard?.writeText(endpointFor(ch))
    setCopiedId(ch.id)
    window.setTimeout(() => setCopiedId((cur) => (cur === ch.id ? null : cur)), 1500)
  }

  return (
    <div className="space-y-5">
      <div className="flex items-start justify-between gap-3">
        <div>
          <h2 className="text-sm font-semibold text-neutral-950 dark:text-neutral-100">
            Inbound Channels
          </h2>
          <p className="mt-0.5 text-xs text-neutral-500 dark:text-neutral-400">
            Accept tasks and follow-ups from Webhook, Enterprise WeChat (企微),
            and macOS iMessage.
          </p>
        </div>
        <button
          type="button"
          onClick={() => void load()}
          className="inline-flex h-7 items-center gap-1 rounded-md border border-black/[0.08] px-2 text-[11px] text-neutral-600 hover:bg-black/[0.04] dark:border-white/[0.1] dark:text-neutral-300 dark:hover:bg-white/[0.06]"
        >
          <RefreshCw className={`h-3 w-3 ${loading ? 'animate-spin' : ''}`} />
          Refresh
        </button>
      </div>

      {error && (
        <div className="rounded-lg border border-rose-500/20 bg-rose-500/[0.06] px-3 py-2 text-xs text-rose-700 dark:text-rose-300">
          {error}
        </div>
      )}

      {/* Create form */}
      <form
        onSubmit={(e) => void handleCreate(e)}
        className="space-y-3 rounded-xl border border-black/[0.08] bg-[#FAFAFA] p-4 dark:border-white/[0.08] dark:bg-[#111114]"
      >
        <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-3">
          <select
            value={kind}
            onChange={(e) => setKind(e.target.value as ChannelKind)}
            aria-label="Channel kind"
            className="rounded-lg border border-black/[0.09] bg-white px-2.5 py-1.5 text-xs text-neutral-900 dark:border-white/[0.1] dark:bg-[#0B0B0E] dark:text-neutral-100"
          >
            <option value="webhook">Webhook (JSON + HMAC)</option>
            <option value="wecom">WeCom (企微机器人/应用)</option>
            <option value="imessage">iMessage (macOS Node)</option>
          </select>
          <input
            value={name}
            onChange={(e) => setName(e.target.value)}
            placeholder="Channel name (e.g. Ops Group)"
            className="rounded-lg border border-black/[0.09] bg-white px-2.5 py-1.5 text-xs text-neutral-950 placeholder:text-neutral-400 sm:col-span-2 dark:border-white/[0.1] dark:bg-[#0B0B0E] dark:text-neutral-100"
          />
        </div>

        {kind === 'webhook' && (
          <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
            <input
              value={secret}
              onChange={(e) => setSecret(e.target.value)}
              placeholder="HMAC / Bearer secret (optional)"
              className="rounded-lg border border-black/[0.09] bg-white px-2.5 py-1.5 text-xs font-mono text-neutral-950 placeholder:text-neutral-400 dark:border-white/[0.1] dark:bg-[#0B0B0E] dark:text-neutral-100"
            />
            <input
              value={replyUrl}
              onChange={(e) => setReplyUrl(e.target.value)}
              placeholder="Outbound reply URL (optional)"
              className="rounded-lg border border-black/[0.09] bg-white px-2.5 py-1.5 text-xs font-mono text-neutral-950 placeholder:text-neutral-400 dark:border-white/[0.1] dark:bg-[#0B0B0E] dark:text-neutral-100"
            />
          </div>
        )}

        {kind === 'wecom' && (
          <div className="grid grid-cols-1 gap-2 sm:grid-cols-3">
            <input
              value={wecomToken}
              onChange={(e) => setWecomToken(e.target.value)}
              placeholder="Callback Token"
              className="rounded-lg border border-black/[0.09] bg-white px-2.5 py-1.5 text-xs font-mono text-neutral-950 placeholder:text-neutral-400 dark:border-white/[0.1] dark:bg-[#0B0B0E] dark:text-neutral-100"
            />
            <input
              value={wecomAesKey}
              onChange={(e) => setWecomAesKey(e.target.value)}
              placeholder="EncodingAESKey (optional)"
              className="rounded-lg border border-black/[0.09] bg-white px-2.5 py-1.5 text-xs font-mono text-neutral-950 placeholder:text-neutral-400 dark:border-white/[0.1] dark:bg-[#0B0B0E] dark:text-neutral-100"
            />
            <input
              value={wecomWebhookUrl}
              onChange={(e) => setWecomWebhookUrl(e.target.value)}
              placeholder="Group bot webhook URL"
              className="rounded-lg border border-black/[0.09] bg-white px-2.5 py-1.5 text-xs font-mono text-neutral-950 placeholder:text-neutral-400 dark:border-white/[0.1] dark:bg-[#0B0B0E] dark:text-neutral-100"
            />
          </div>
        )}

        <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
          <input
            value={allowedSenders}
            onChange={(e) => setAllowedSenders(e.target.value)}
            placeholder="Allowed senders whitelist (comma-separated, optional)"
            className="flex-1 rounded-lg border border-black/[0.09] bg-white px-2.5 py-1.5 text-xs text-neutral-950 placeholder:text-neutral-400 dark:border-white/[0.1] dark:bg-[#0B0B0E] dark:text-neutral-100"
          />
          <button
            type="submit"
            disabled={saving || !name.trim()}
            className="inline-flex items-center justify-center gap-1 rounded-lg bg-neutral-900 px-3 py-1.5 text-xs font-medium text-white hover:bg-neutral-800 disabled:opacity-50 dark:bg-white dark:text-neutral-950 dark:hover:bg-neutral-200"
          >
            <Plus className="h-3.5 w-3.5" />
            Add Channel
          </button>
        </div>
      </form>

      {/* Channel list */}
      <div className="space-y-2">
        {channels.length === 0 ? (
          <div className="rounded-xl border border-dashed border-black/[0.1] p-6 text-center text-xs text-neutral-400 dark:border-white/[0.1]">
            No inbound channels configured yet.
          </div>
        ) : (
          channels.map((ch) => {
            const bindings = bindingsById[ch.id] ?? []
            const isExpanded = expandedId === ch.id
            return (
              <div
                key={ch.id}
                className="rounded-xl border border-black/[0.08] bg-white p-3.5 dark:border-white/[0.08] dark:bg-[#111114]"
              >
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex min-w-0 items-center gap-2">
                    <MessageSquare className="h-3.5 w-3.5 shrink-0 text-neutral-500" />
                    <span className="truncate text-xs font-semibold text-neutral-950 dark:text-neutral-100">
                      {ch.name}
                    </span>
                    <span className="rounded bg-black/[0.05] px-1.5 py-0.5 text-[10px] font-medium text-neutral-600 dark:bg-white/[0.08] dark:text-neutral-300">
                      {KIND_LABELS[ch.kind] ?? ch.kind}
                    </span>
                  </div>
                  <div className="flex items-center gap-1.5">
                    <button
                      type="button"
                      onClick={() => handleToggleExpand(ch.id)}
                      className="inline-flex h-6 items-center gap-1 rounded-md border border-black/[0.08] px-2 text-[10px] text-neutral-600 hover:bg-black/[0.04] dark:border-white/[0.1] dark:text-neutral-300 dark:hover:bg-white/[0.06]"
                    >
                      <Link2 className="h-3 w-3" />
                      Bindings
                    </button>
                    <button
                      type="button"
                      onClick={() => void handleToggleEnabled(ch)}
                      className={`h-6 rounded-md px-2 text-[10px] font-medium transition-colors ${
                        ch.enabled
                          ? 'bg-emerald-500/10 text-emerald-700 dark:text-emerald-300'
                          : 'bg-black/[0.05] text-neutral-500 dark:bg-white/[0.08] dark:text-neutral-400'
                      }`}
                    >
                      {ch.enabled ? 'Enabled' : 'Paused'}
                    </button>
                    <button
                      type="button"
                      onClick={() => void handleDelete(ch.id)}
                      aria-label={`Delete ${ch.name}`}
                      className="flex h-6 w-6 items-center justify-center rounded-md text-neutral-400 hover:bg-black/[0.05] hover:text-rose-500 dark:hover:bg-white/[0.08]"
                    >
                      <Trash2 className="h-3.5 w-3.5" />
                    </button>
                  </div>
                </div>

                {ch.kind === 'imessage' ? (
                  <p className="mt-2 font-mono text-[10px] text-neutral-500 dark:text-neutral-400">
                    Run on Mac node: FLOCK_IMESSAGE_CHANNEL_ID={ch.id} flock-daemon node ...
                  </p>
                ) : (
                  <div className="mt-2 flex items-center gap-1.5 rounded-lg bg-[#FAFAFA] px-2.5 py-1.5 dark:bg-[#0B0B0E]">
                    <code className="min-w-0 flex-1 truncate font-mono text-[10px] text-neutral-600 dark:text-neutral-300">
                      {endpointFor(ch)}
                    </code>
                    <button
                      type="button"
                      onClick={() => copyEndpoint(ch)}
                      className="inline-flex shrink-0 items-center gap-1 rounded px-1.5 py-0.5 text-[10px] text-neutral-500 hover:bg-black/[0.05] hover:text-neutral-900 dark:hover:bg-white/[0.08] dark:hover:text-neutral-100"
                    >
                      {copiedId === ch.id ? (
                        <Check className="h-3 w-3 text-emerald-500" />
                      ) : (
                        <Copy className="h-3 w-3" />
                      )}
                      {copiedId === ch.id ? 'Copied' : 'Copy'}
                    </button>
                  </div>
                )}

                {isExpanded && (
                  <div className="mt-2.5 space-y-1 border-t border-black/[0.06] pt-2.5 dark:border-white/[0.06]">
                    {bindings.length === 0 ? (
                      <div className="text-[11px] text-neutral-400">
                        No active chat bindings yet.
                      </div>
                    ) : (
                      bindings.map((b) => (
                        <div
                          key={b.external_chat_id}
                          className="flex items-center justify-between gap-2 rounded-md bg-black/[0.025] px-2 py-1 text-[11px] dark:bg-white/[0.04]"
                        >
                          <span className="truncate font-mono text-neutral-700 dark:text-neutral-300">
                            {b.external_chat_id} → {b.bot_id}
                          </span>
                          <button
                            type="button"
                            onClick={() =>
                              void handleDeleteBinding(ch.id, b.external_chat_id)
                            }
                            className="inline-flex shrink-0 items-center gap-1 text-[10px] text-neutral-500 hover:text-rose-500"
                          >
                            <Unlink className="h-3 w-3" />
                            Unbind
                          </button>
                        </div>
                      ))
                    )}
                  </div>
                )}
              </div>
            )
          })
        )}
      </div>
    </div>
  )
}
