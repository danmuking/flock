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
    <div className="flex h-full w-full items-center justify-center bg-[#F6F8FB] px-4 dark:bg-[#0B0F17]">
      <form
        onSubmit={handleSubmit}
        className="flex w-full max-w-md flex-col gap-4 rounded-2xl border border-slate-200/90 bg-white p-6 shadow-sm dark:border-white/10 dark:bg-[#111622]"
      >
        <div className="flex items-center gap-3">
          <div className="flex h-10 w-10 items-center justify-center rounded-xl border border-blue-200 bg-blue-50 text-blue-600 dark:border-blue-500/30 dark:bg-blue-500/15 dark:text-blue-400">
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
            <Server className="h-3.5 w-3.5 text-blue-600 dark:text-blue-400" />
            Server URL
          </span>
          <input
            value={url}
            onChange={(e) => setUrl(e.target.value)}
            placeholder="https://flock.example.com"
            className="rounded-xl border border-slate-200 bg-[#F6F8FB] px-3 py-2 font-mono text-xs text-slate-900 placeholder:text-slate-400 focus:border-blue-500 focus:bg-white focus:outline-none dark:border-white/10 dark:bg-slate-950 dark:text-slate-100"
          />
        </label>

        <label className="flex flex-col gap-1.5">
          <span className="flex items-center gap-1.5 text-xs font-medium text-slate-700 dark:text-slate-300">
            <KeyRound className="h-3.5 w-3.5 text-blue-600 dark:text-blue-400" />
            Access Token (`FLOCK_AUTH_TOKEN`)
          </span>
          <input
            type="password"
            autoFocus
            value={token}
            onChange={(e) => setToken(e.target.value)}
            placeholder="Enter server access token"
            className="rounded-xl border border-slate-200 bg-[#F6F8FB] px-3 py-2 font-mono text-xs text-slate-900 placeholder:text-slate-400 focus:border-blue-500 focus:bg-white focus:outline-none dark:border-white/10 dark:bg-slate-950 dark:text-slate-100"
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
          className="mt-1 flex h-9 items-center justify-center gap-1.5 rounded-xl bg-blue-600 px-4 text-xs font-medium text-white shadow-xs transition-colors hover:bg-blue-700 disabled:opacity-40 dark:bg-blue-500 dark:hover:bg-blue-400"
        >
          Unlock &amp; Connect
          <ArrowRight className="h-3.5 w-3.5" />
        </button>
      </form>
    </div>
  )
}
