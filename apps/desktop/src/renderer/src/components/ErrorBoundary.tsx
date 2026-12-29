import React from 'react'
import { AlertTriangle, RotateCcw } from 'lucide-react'

interface ErrorBoundaryProps {
  label?: string
  resetKey?: string | number | null
  children: React.ReactNode
}

interface ErrorBoundaryState {
  error: Error | null
}

/**
 * Isolates runtime render exceptions to a single pane or modal so a fault in
 * CodeMirror, DiffViewer, Preview, or a Drawer never white-screens the app.
 */
export class ErrorBoundary extends React.Component<
  ErrorBoundaryProps,
  ErrorBoundaryState
> {
  state: ErrorBoundaryState = { error: null }

  static getDerivedStateFromError(error: Error): ErrorBoundaryState {
    return { error }
  }

  componentDidUpdate(prevProps: ErrorBoundaryProps): void {
    if (this.state.error && prevProps.resetKey !== this.props.resetKey) {
      this.setState({ error: null })
    }
  }

  componentDidCatch(error: Error, info: React.ErrorInfo): void {
    console.error(`[ErrorBoundary:${this.props.label ?? 'Pane'}]`, error, info)
  }

  render(): React.ReactNode {
    if (this.state.error) {
      return (
        <div className="flex h-full w-full flex-col items-center justify-center gap-3 bg-white p-6 text-center dark:bg-[#09090B]">
          <div className="flex h-9 w-9 items-center justify-center rounded-xl border border-rose-200/80 bg-rose-50 text-rose-600 dark:border-rose-500/30 dark:bg-rose-500/15 dark:text-rose-400">
            <AlertTriangle className="h-4 w-4" />
          </div>
          <div className="max-w-sm">
            <p className="text-xs font-semibold text-neutral-900 dark:text-neutral-100">
              {this.props.label ? `${this.props.label} encountered an error` : 'View encountered an error'}
            </p>
            <p className="mt-1 break-words font-mono text-[11px] text-neutral-500 dark:text-neutral-400">
              {this.state.error.message || 'Unexpected rendering error'}
            </p>
          </div>
          <button
            type="button"
            onClick={() => this.setState({ error: null })}
            className="inline-flex items-center gap-1.5 rounded-lg border border-black/[0.1] bg-white px-3 py-1.5 text-xs font-medium text-neutral-800 transition-colors hover:bg-neutral-50 dark:border-white/[0.12] dark:bg-[#141417] dark:text-neutral-200 dark:hover:bg-[#1C1C20]"
          >
            <RotateCcw className="h-3 w-3" />
            Reload pane
          </button>
        </div>
      )
    }
    return this.props.children
  }
}
