import React, { useState } from 'react'
import { ArrowRight, KeyRound, Lock, Server } from 'lucide-react'

interface RemoteAuthGateProps {
  serverUrl: string
  customServerUrl: string
  initialToken: string
  error: string | null
  onConnect: (serverUrl: string, token: string) => void
}

export const RemoteAuthGate: React.FC<RemoteAuthGateProps> = ({
  serverUrl,
  customServerUrl,
  initialToken,
  error,
  onConnect
}) => {
  const [url, setUrl] = useState(customServerUrl || serverUrl)
  const [token, setToken] = useState(initialToken)

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault()
    if (!token.trim()) return
    onConnect(url.trim(), token.trim())
  }

  return (
    <div className="flex h-full w-full items-center justify-center bg-[#FAFAFA] px-4 dark:bg-[#09090B]">
      <form
        onSubmit={handleSubmit}
        className="flex w-full max-w-md flex-col gap-4 rounded-2xl border border-slate-200/90 bg-white p-6 shadow-sm dark:border-white/10 dark:bg-[#121216]"
      >
        <div className="flex items-center gap-3">
          <div className="flex h-10 w-10 items-center justify-center rounded-xl border border-black/[0.12] dark:border-white/15 bg-black/[0.045] text-neutral-800 dark:text-neutral-200 dark:border-white/20 dark:bg-white/[0.08] dark:text-neutral-300">
            <Lock className="h-5 w-5" />
          </div>
          <div>
            <h1 className="text-base font-semibold tracking-tight text-slate-900 dark:text-slate-100">
              Connect to Flock Server
            </h1>
            <p className="text-xs text-slate-500 dark:text-slate-400">
              This remote Flock daemon requires an access token.
            </p>
          </div>
        </div>

        <label className="flex flex-col gap-1.5">
          <span className="flex items-center gap-1.5 text-xs font-medium text-slate-700 dark:text-slate-300">
            <Server className="h-3.5 w-3.5 text-neutral-800 dark:text-neutral-200 dark:text-neutral-300" />
            Server URL
          </span>
          <input
            value={url}
            onChange={(e) => setUrl(e.target.value)}
            placeholder="https://flock.example.com"
            className="rounded-xl border border-slate-200 bg-[#FAFAFA] px-3 py-2 font-mono text-xs text-slate-900 placeholder:text-slate-400 focus:border-neutral-900/35 dark:focus:border-white/30 focus:bg-white focus:outline-none dark:border-white/10 dark:bg-slate-950 dark:text-slate-100"
          />
        </label>

        <label className="flex flex-col gap-1.5">
          <span className="flex items-center gap-1.5 text-xs font-medium text-slate-700 dark:text-slate-300">
            <KeyRound className="h-3.5 w-3.5 text-neutral-800 dark:text-neutral-200 dark:text-neutral-300" />
            Access Token (`FLOCK_AUTH_TOKEN`)
          </span>
          <input
            type="password"
            autoFocus
            value={token}
            onChange={(e) => setToken(e.target.value)}
            placeholder="Enter server access token"
            className="rounded-xl border border-slate-200 bg-[#FAFAFA] px-3 py-2 font-mono text-xs text-slate-900 placeholder:text-slate-400 focus:border-neutral-900/35 dark:focus:border-white/30 focus:bg-white focus:outline-none dark:border-white/10 dark:bg-slate-950 dark:text-slate-100"
          />
        </label>

        {error && (
          <div className="rounded-lg border border-rose-200 bg-rose-50 px-3 py-2 text-xs text-rose-700 dark:border-rose-500/30 dark:bg-rose-500/10 dark:text-rose-300">
            {error}
          </div>
        )}

        <button
          type="submit"
          disabled={!token.trim()}
          className="mt-1 flex h-9 items-center justify-center gap-1.5 rounded-xl bg-neutral-950 px-4 text-xs font-medium text-white transition-colors hover:bg-neutral-800 disabled:opacity-35 dark:bg-neutral-100 dark:text-neutral-950 dark:hover:bg-white"
        >
          Unlock &amp; Connect
          <ArrowRight className="h-3.5 w-3.5" />
        </button>
      </form>
    </div>
  )
}
