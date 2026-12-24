import React, { useRef, useState } from 'react'
import { Send, Sparkles, X } from 'lucide-react'
import type {
  BotOverlayHighlight,
  NormalizedRect,
  VisualAnnotation
} from '../types/protocol'

interface AnnotationCanvasProps {
  active: boolean
  annotations: VisualAnnotation[]
  botHighlights?: BotOverlayHighlight[]
  onSubmit: (rect: NormalizedRect, note: string) => void
  onClearHighlights?: () => void
}

const HIGHLIGHT_STYLES: Record<string, { border: string; badge: string }> = {
  emerald: {
    border: 'border-emerald-400 bg-emerald-500/12',
    badge: 'bg-emerald-500 text-zinc-950'
  },
  amber: {
    border: 'border-amber-400 bg-amber-500/12',
    badge: 'bg-amber-400 text-zinc-950'
  },
  sky: {
    border: 'border-sky-400 bg-sky-500/12',
    badge: 'bg-sky-400 text-zinc-950'
  },
  rose: {
    border: 'border-rose-400 bg-rose-500/12',
    badge: 'bg-rose-500 text-white'
  }
}

export const AnnotationCanvas: React.FC<AnnotationCanvasProps> = ({
  active,
  annotations,
  botHighlights = [],
  onSubmit,
  onClearHighlights
}) => {
  const containerRef = useRef<HTMLDivElement | null>(null)
  const [dragging, setDragging] = useState(false)
  const [startPt, setStartPt] = useState<{ x: number; y: number } | null>(null)
  const [draftRect, setDraftRect] = useState<NormalizedRect | null>(null)
  const [pendingRect, setPendingRect] = useState<NormalizedRect | null>(null)
  const [note, setNote] = useState('')

  const toNormalized = (clientX: number, clientY: number) => {
    const el = containerRef.current
    if (!el) return { x: 0, y: 0 }
    const bounds = el.getBoundingClientRect()
    return {
      x: Math.min(1, Math.max(0, (clientX - bounds.left) / bounds.width)),
      y: Math.min(1, Math.max(0, (clientY - bounds.top) / bounds.height))
    }
  }

  const handleMouseDown = (e: React.MouseEvent) => {
    if (!active || pendingRect) return
    const pt = toNormalized(e.clientX, e.clientY)
    setDragging(true)
    setStartPt(pt)
    setDraftRect({ x: pt.x, y: pt.y, width: 0, height: 0 })
  }

  const handleMouseMove = (e: React.MouseEvent) => {
    if (!dragging || !startPt) return
    const pt = toNormalized(e.clientX, e.clientY)
    setDraftRect({
      x: Math.min(startPt.x, pt.x),
      y: Math.min(startPt.y, pt.y),
      width: Math.abs(pt.x - startPt.x),
      height: Math.abs(pt.y - startPt.y)
    })
  }

  const handleMouseUp = () => {
    if (!dragging || !draftRect) return
    setDragging(false)
    const normalized: NormalizedRect =
      draftRect.width < 0.015 && draftRect.height < 0.015
        ? {
            x: Math.max(0, draftRect.x - 0.03),
            y: Math.max(0, draftRect.y - 0.03),
            width: 0.06,
            height: 0.06
          }
        : draftRect

    setDraftRect(null)
    setPendingRect(normalized)
  }

  const handleSend = (e: React.FormEvent) => {
    e.preventDefault()
    if (!pendingRect || !note.trim()) return
    onSubmit(pendingRect, note.trim())
    setPendingRect(null)
    setNote('')
  }

  return (
    <div
      ref={containerRef}
      onMouseDown={handleMouseDown}
      onMouseMove={handleMouseMove}
      onMouseUp={handleMouseUp}
      className={`absolute inset-0 z-20 ${
        active
          ? 'cursor-crosshair pointer-events-auto'
          : 'pointer-events-none'
      }`}
    >
      {/* Bot-authored Skydive guidance highlights */}
      {botHighlights.map((hl) => {
        const style = HIGHLIGHT_STYLES[hl.color] ?? HIGHLIGHT_STYLES.emerald
        return (
          <div
            key={hl.id}
            style={{
              left: `${hl.rect.x * 100}%`,
              top: `${hl.rect.y * 100}%`,
              width: `${hl.rect.width * 100}%`,
              height: `${hl.rect.height * 100}%`
            }}
            className={`absolute rounded-lg border-2 border-dashed pointer-events-none ${style.border}`}
          >
            <span
              className={`absolute -top-6 left-0 inline-flex items-center gap-1 whitespace-nowrap rounded-md px-2 py-0.5 text-[10px] font-semibold shadow-lg ${style.badge}`}
            >
              <Sparkles className="h-2.5 w-2.5" />
              {hl.label}
            </span>
          </div>
        )
      })}

      {/* Floating clear button when Bot highlights exist */}
      {botHighlights.length > 0 && onClearHighlights && (
        <button
          type="button"
          onMouseDown={(e) => e.stopPropagation()}
          onClick={onClearHighlights}
          className="pointer-events-auto absolute right-3 bottom-3 z-30 flex items-center gap-1 rounded-full border border-zinc-200 bg-white/95 px-2.5 py-1 text-[11px] font-medium text-zinc-700 shadow-lg backdrop-blur-md hover:text-zinc-950 dark:border-white/15 dark:bg-zinc-950/90 dark:text-zinc-300 dark:hover:text-white"
        >
          <X className="h-3 w-3" />
          Clear Bot Marks
        </button>
      )}

      {/* Existing user annotations rendered as subtle translucent pins */}
      {annotations.slice(-6).map((ann, idx) => (
        <div
          key={ann.id}
          title={ann.note}
          style={{
            left: `${ann.rect.x * 100}%`,
            top: `${ann.rect.y * 100}%`,
            width: `${ann.rect.width * 100}%`,
            height: `${ann.rect.height * 100}%`
          }}
          className="absolute rounded-md border border-indigo-500/70 bg-indigo-500/10 pointer-events-none transition-opacity"
        >
          <span className="absolute -top-2.5 -left-2.5 flex h-5 w-5 items-center justify-center rounded-full bg-indigo-600 text-[10px] font-semibold text-white shadow">
            {idx + 1}
          </span>
        </div>
      ))}

      {/* Active drag rectangle */}
      {draftRect && (
        <div
          style={{
            left: `${draftRect.x * 100}%`,
            top: `${draftRect.y * 100}%`,
            width: `${draftRect.width * 100}%`,
            height: `${draftRect.height * 100}%`
          }}
          className="absolute rounded-md border-2 border-indigo-500 bg-indigo-500/15 shadow-[0_0_24px_rgba(99,102,241,0.28)]"
        />
      )}

      {/* Pending annotation with inline glassmorphic input bubble */}
      {pendingRect && (
        <>
          <div
            style={{
              left: `${pendingRect.x * 100}%`,
              top: `${pendingRect.y * 100}%`,
              width: `${pendingRect.width * 100}%`,
              height: `${pendingRect.height * 100}%`
            }}
            className="absolute rounded-md border-2 border-indigo-500 bg-indigo-500/15"
          />
          <form
            onSubmit={handleSend}
            onMouseDown={(e) => e.stopPropagation()}
            style={{
              left: `${Math.min(68, Math.max(2, pendingRect.x * 100))}%`,
              top: `${Math.min(80, (pendingRect.y + pendingRect.height) * 100 + 2)}%`
            }}
            className="absolute z-30 flex w-72 items-center gap-1.5 rounded-xl border border-zinc-200 bg-white/95 p-1.5 shadow-2xl backdrop-blur-xl pointer-events-auto dark:border-white/15 dark:bg-zinc-900/95"
          >
            <input
              autoFocus
              value={note}
              onChange={(e) => setNote(e.target.value)}
              placeholder="Tell this Bot what to fix here…"
              className="flex-1 bg-transparent px-2 py-1 text-xs text-zinc-900 placeholder:text-zinc-400 focus:outline-none dark:text-zinc-100 dark:placeholder:text-zinc-500"
            />
            <button
              type="submit"
              disabled={!note.trim()}
              className="flex h-7 w-7 items-center justify-center rounded-lg bg-indigo-600 text-white hover:bg-indigo-500 disabled:opacity-40"
            >
              <Send className="h-3.5 w-3.5" />
            </button>
            <button
              type="button"
              onClick={() => {
                setPendingRect(null)
                setNote('')
              }}
              className="flex h-7 w-7 items-center justify-center rounded-lg text-zinc-400 hover:bg-zinc-100 hover:text-zinc-700 dark:hover:bg-white/10 dark:hover:text-zinc-200"
            >
              <X className="h-3.5 w-3.5" />
            </button>
          </form>
        </>
      )}
    </div>
  )
}
