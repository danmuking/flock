import React from 'react'
import {
  ExternalLink,
  Film,
  GitMerge,
  GitPullRequest,
  Pause,
  Play,
  RefreshCw
} from 'lucide-react'
import type {
  BotDiffSummary,
  DiffCommentRequest,
  HookRunResult,
  MergeResult,
  PrResult,
  VisualTraceFrame
} from '../../../types/protocol'

const DiffViewer = React.lazy(() =>
  import('../../DiffViewer').then((m) => ({ default: m.DiffViewer }))
)

export interface ReviewInspectorPaneProps {
  diffSummary: BotDiffSummary | null
  diffLoading: boolean
  traceFrames: VisualTraceFrame[]
  traceIdx: number
  tracePlaying: boolean
  setTraceIdx: (idx: number) => void
  setTracePlaying: React.Dispatch<React.SetStateAction<boolean>>
  verifyResult: HookRunResult | null
  prResult: PrResult | null
  prBusy: boolean
  mergeResult: MergeResult | null
  mergeBusy: boolean
  onRefresh: () => Promise<void>
  onSendDiffComment: (req: DiffCommentRequest) => Promise<void>
  onOpenFile: (path: string) => void
  onCreatePr: () => Promise<void>
  onMerge: () => Promise<void>
}

export const ReviewInspectorPane: React.FC<ReviewInspectorPaneProps> = ({
  diffSummary,
  diffLoading,
  traceFrames,
  traceIdx,
  tracePlaying,
  setTraceIdx,
  setTracePlaying,
  verifyResult,
  prResult,
  prBusy,
  mergeResult,
  mergeBusy,
  onRefresh,
  onSendDiffComment,
  onOpenFile,
  onCreatePr,
  onMerge
}) => {
  return (
    <div className="flex h-full flex-col bg-white dark:bg-[#09090B]">
      <div className="flex shrink-0 items-center justify-between gap-2 border-b border-black/[0.05] px-3 py-2 dark:border-white/[0.06]">
        <div className="flex min-w-0 items-center gap-1.5">
          {diffSummary?.branch ? (
            <span className="truncate rounded bg-black/[0.04] px-1.5 py-0.5 font-mono text-[10px] text-neutral-600 dark:bg-white/[0.06] dark:text-neutral-300">
              {diffSummary.branch}
            </span>
          ) : (
            <span className="text-[11px] text-neutral-500">
              Workspace changes
            </span>
          )}
        </div>
        <button
          type="button"
          disabled={diffLoading}
          onClick={() => void onRefresh()}
          className="flex h-6 items-center gap-1 rounded-md px-1.5 text-[11px] text-neutral-500 transition-colors hover:bg-black/[0.05] hover:text-neutral-900 disabled:opacity-50 dark:text-neutral-400 dark:hover:bg-white/[0.06] dark:hover:text-neutral-100"
          title="Refresh diff & visual trace"
        >
          <RefreshCw
            className={`h-3 w-3 ${diffLoading ? 'animate-spin' : ''}`}
          />
          Refresh
        </button>
      </div>

      <div className="flex-1 overflow-y-auto p-3">
        {traceFrames.length > 0 && (
          <div className="mb-4 overflow-hidden rounded-xl border border-black/[0.08] bg-[#FAFAFA] dark:border-white/[0.08] dark:bg-[#121216]">
            <div className="flex items-center justify-between border-b border-black/[0.06] px-3 py-1.5 dark:border-white/[0.06]">
              <span className="flex items-center gap-1.5 text-[11px] font-medium text-neutral-700 dark:text-neutral-300">
                <Film className="h-3.5 w-3.5 text-neutral-500" />
                Visual Trace ({traceIdx + 1}/{traceFrames.length})
              </span>
              <button
                type="button"
                onClick={() => setTracePlaying((p) => !p)}
                className="flex items-center gap-1 rounded-md border border-black/[0.08] bg-white px-2 py-0.5 text-[10px] font-medium text-neutral-700 hover:bg-neutral-50 dark:border-white/[0.1] dark:bg-white/[0.06] dark:text-neutral-200"
              >
                {tracePlaying ? (
                  <>
                    <Pause className="h-2.5 w-2.5" /> Pause
                  </>
                ) : (
                  <>
                    <Play className="h-2.5 w-2.5" /> Replay
                  </>
                )}
              </button>
            </div>
            <div className="bg-neutral-100 dark:bg-black">
              <img
                src={`data:${traceFrames[traceIdx].mime};base64,${traceFrames[traceIdx].data_base64}`}
                alt="Visual trace frame"
                className="max-h-52 w-full object-contain"
              />
            </div>
            {traceFrames.length > 1 && (
              <div className="px-3 py-2">
                <input
                  type="range"
                  min={0}
                  max={traceFrames.length - 1}
                  value={traceIdx}
                  onChange={(e) => {
                    setTracePlaying(false)
                    setTraceIdx(Number(e.target.value))
                  }}
                  className="w-full accent-neutral-900 dark:accent-neutral-100"
                />
              </div>
            )}
          </div>
        )}

        {diffLoading ? (
          <p className="text-xs text-neutral-500">Inspecting changes…</p>
        ) : !diffSummary || !diffSummary.has_changes ? (
          <p className="text-xs text-neutral-500">
            No file changes detected in this Bot&apos;s workspace yet.
          </p>
        ) : (
          <div className="flex flex-col gap-3">
            <div className="flex flex-col gap-1">
              {diffSummary.files.map((f) => (
                <div
                  key={f.path}
                  className="flex items-center justify-between rounded-lg border border-black/[0.06] bg-[#FAFAFA] px-2.5 py-1.5 text-[11px] dark:border-white/[0.08] dark:bg-[#121216]"
                >
                  <span className="truncate font-mono text-neutral-800 dark:text-neutral-200">
                    {f.path}
                  </span>
                  <span className="ml-3 shrink-0 font-mono text-[10px]">
                    <span className="text-emerald-600 dark:text-emerald-400">
                      +{f.additions}
                    </span>{' '}
                    <span className="text-rose-600 dark:text-rose-400">
                      -{f.deletions}
                    </span>
                  </span>
                </div>
              ))}
            </div>

            {diffSummary.unified_diff && (
              <DiffViewer
                unifiedDiff={diffSummary.unified_diff}
                onSubmitComment={onSendDiffComment}
                onOpenFile={onOpenFile}
              />
            )}
          </div>
        )}

        {verifyResult && (
          <div
            className={`mt-3 rounded-xl border p-2.5 text-xs ${
              verifyResult.passed
                ? 'border-emerald-300 bg-emerald-50 text-emerald-800 dark:border-emerald-500/40 dark:bg-emerald-500/10 dark:text-emerald-200'
                : 'border-rose-300 bg-rose-50 text-rose-800 dark:border-rose-500/40 dark:bg-rose-500/10 dark:text-rose-200'
            }`}
          >
            <div className="font-medium">
              {!verifyResult.ran
                ? 'Verify Hooks'
                : verifyResult.passed
                  ? `Verify passed (${verifyResult.commands.join(', ')})`
                  : `Verify failed — sent to Bot to self-heal`}
            </div>
            {verifyResult.output && (
              <pre className="mt-1.5 max-h-36 overflow-auto whitespace-pre-wrap font-mono text-[11px] opacity-90">
                {verifyResult.output}
              </pre>
            )}
          </div>
        )}

        {prResult && (
          <div
            className={`mt-3 rounded-xl border p-2.5 text-xs ${
              prResult.created
                ? 'border-violet-300 bg-violet-50 text-violet-900 dark:border-violet-500/40 dark:bg-violet-500/10 dark:text-violet-200'
                : 'border-amber-300 bg-amber-50 text-amber-800 dark:border-amber-500/40 dark:bg-amber-500/10 dark:text-amber-200'
            }`}
          >
            <div>{prResult.message}</div>
            {prResult.url && (
              <a
                href={prResult.url}
                target="_blank"
                rel="noreferrer"
                className="mt-1 inline-flex items-center gap-1 font-medium underline"
              >
                <ExternalLink className="h-3 w-3" />
                Open Pull Request
              </a>
            )}
          </div>
        )}

        {mergeResult && (
          <div
            className={`mt-3 rounded-xl border p-2.5 text-xs ${
              mergeResult.merged
                ? 'border-emerald-300 bg-emerald-50 text-emerald-800 dark:border-emerald-500/40 dark:bg-emerald-500/10 dark:text-emerald-200'
                : 'border-amber-300 bg-amber-50 text-amber-800 dark:border-amber-500/40 dark:bg-amber-500/10 dark:text-amber-200'
            }`}
          >
            {mergeResult.message}
          </div>
        )}
      </div>

      <div className="flex shrink-0 items-center justify-end gap-2 border-t border-black/[0.06] px-3 py-2.5 dark:border-white/[0.08]">
        <button
          type="button"
          disabled={prBusy || !diffSummary?.has_changes}
          onClick={() => void onCreatePr()}
          className="flex items-center gap-1.5 rounded-lg border border-black/[0.1] bg-white px-2.5 py-1.5 text-xs font-medium text-neutral-700 hover:border-black/25 hover:text-neutral-950 disabled:opacity-40 dark:border-white/[0.12] dark:bg-[#141417] dark:text-neutral-200"
        >
          <GitPullRequest className="h-3.5 w-3.5" />
          {prBusy ? 'Creating PR…' : 'Create PR'}
        </button>
        <button
          type="button"
          disabled={mergeBusy || !diffSummary?.has_changes}
          onClick={() => void onMerge()}
          className="flex items-center gap-1.5 rounded-lg bg-neutral-950 px-3 py-1.5 text-xs font-medium text-white shadow-xs hover:bg-neutral-800 disabled:opacity-40 dark:bg-neutral-100 dark:text-neutral-950 dark:hover:bg-white"
        >
          <GitMerge className="h-3.5 w-3.5" />
          {mergeBusy ? 'Merging…' : 'Merge to Main'}
        </button>
      </div>
    </div>
  )
}
