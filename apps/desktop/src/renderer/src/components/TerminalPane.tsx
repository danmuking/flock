import React, { useEffect, useRef } from 'react'
import { Terminal } from '@xterm/xterm'
import { FitAddon } from '@xterm/addon-fit'
import '@xterm/xterm/css/xterm.css'

interface TerminalPaneProps {
  log: string
  onInput: (data: string) => void
  onResize: (cols: number, rows: number) => void
}

/**
 * Interactive ANSI terminal mounted strictly on-demand when the user toggles `CLI` view.
 * Keeps the main Bot UI clean by default while providing full keyboard/arrow-key PTY access.
 */
export const TerminalPane: React.FC<TerminalPaneProps> = ({
  log,
  onInput,
  onResize
}) => {
  const hostRef = useRef<HTMLDivElement | null>(null)
  const termRef = useRef<Terminal | null>(null)
  const writtenLenRef = useRef(0)

  useEffect(() => {
    const host = hostRef.current
    if (!host) return

    const term = new Terminal({
      cursorBlink: true,
      fontSize: 12,
      fontFamily:
        'ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace',
      theme: {
        background: '#09090b',
        foreground: '#e4e4e7',
        cursor: '#818cf8',
        selectionBackground: 'rgba(99, 102, 241, 0.35)'
      },
      convertEol: true
    })

    const fit = new FitAddon()
    term.loadAddon(fit)
    term.open(host)
    fit.fit()

    termRef.current = term
    writtenLenRef.current = 0

    if (log.length > 0) {
      term.write(log)
      writtenLenRef.current = log.length
    } else {
      term.writeln('\x1b[90mConnected to Bot PTY. Type directly to interact…\x1b[0m')
    }

    onResize(term.cols, term.rows)

    const disposable = term.onData((data) => {
      onInput(data)
    })

    const observer = new ResizeObserver(() => {
      try {
        fit.fit()
        onResize(term.cols, term.rows)
      } catch {
        // Ignore transient zero-size layout transitions
      }
    })
    observer.observe(host)

    return () => {
      observer.disconnect()
      disposable.dispose()
      term.dispose()
      termRef.current = null
    }
    // Mount once per CLI toggle; incremental log updates are handled below
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  useEffect(() => {
    const term = termRef.current
    if (!term) return

    if (log.length < writtenLenRef.current) {
      term.reset()
      term.write(log)
      writtenLenRef.current = log.length
    } else if (log.length > writtenLenRef.current) {
      term.write(log.slice(writtenLenRef.current))
      writtenLenRef.current = log.length
    }
  }, [log])

  return <div ref={hostRef} className="h-full w-full overflow-hidden p-2" />
}
