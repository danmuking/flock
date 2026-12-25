import React, { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { Check, ChevronDown, Search } from 'lucide-react'

export interface UiSelectOption {
  value: string
  label: string
  description?: string
  badge?: string
  disabled?: boolean
}

interface UiSelectProps {
  value: string
  options: UiSelectOption[]
  onChange: (value: string) => void
  placeholder?: string
  disabled?: boolean
  variant?: 'default' | 'compact' | 'ghost'
  align?: 'left' | 'right'
  side?: 'bottom' | 'top'
  searchable?: boolean
  className?: string
  menuClassName?: string
  title?: string
  ariaLabel?: string
}

export const UiSelect: React.FC<UiSelectProps> = ({
  value,
  options,
  onChange,
  placeholder = 'Select…',
  disabled = false,
  variant = 'default',
  align = 'left',
  side = 'bottom',
  searchable,
  className = '',
  menuClassName = '',
  title,
  ariaLabel
}) => {
  const [open, setOpen] = useState(false)
  const [query, setQuery] = useState('')
  const [highlightIdx, setHighlightIdx] = useState(0)
  const [menuStyle, setMenuStyle] = useState<React.CSSProperties>({})

  const triggerRef = useRef<HTMLButtonElement | null>(null)
  const menuRef = useRef<HTMLDivElement | null>(null)
  const searchInputRef = useRef<HTMLInputElement | null>(null)

  const selectedOption = useMemo(
    () => options.find((o) => o.value === value) ?? null,
    [options, value]
  )

  const showSearch = searchable ?? options.length > 8

  const filteredOptions = useMemo(() => {
    const q = query.trim().toLowerCase()
    if (!q) return options
    return options.filter(
      (o) =>
        o.label.toLowerCase().includes(q) ||
        o.value.toLowerCase().includes(q) ||
        (o.description?.toLowerCase().includes(q) ?? false) ||
        (o.badge?.toLowerCase().includes(q) ?? false)
    )
  }, [options, query])

  // Position floating menu via Portal so overflow-hidden modals/drawers never clip it
  useLayoutEffect(() => {
    if (!open || !triggerRef.current) return

    const updatePosition = () => {
      if (!triggerRef.current) return
      const rect = triggerRef.current.getBoundingClientRect()
      const viewportW = window.innerWidth
      const viewportH = window.innerHeight
      const desiredWidth = Math.max(rect.width, variant === 'ghost' ? 220 : 180)
      const menuWidth = Math.min(desiredWidth, viewportW - 16)
      const estimatedHeight = Math.min(300, options.length * 32 + (showSearch ? 44 : 12))

      const spaceBelow = viewportH - rect.bottom - 12
      const spaceAbove = rect.top - 12
      const openUpward =
        side === 'top'
          ? spaceAbove >= Math.min(180, estimatedHeight) || spaceAbove > spaceBelow
          : spaceBelow < Math.min(200, estimatedHeight) && spaceAbove > spaceBelow

      let left = align === 'right' ? rect.right - menuWidth : rect.left
      left = Math.max(8, Math.min(left, viewportW - menuWidth - 8))

      if (openUpward) {
        setMenuStyle({
          position: 'fixed',
          left,
          bottom: viewportH - rect.top + 6,
          width: menuWidth,
          maxHeight: Math.max(140, Math.min(300, spaceAbove - 8))
        })
      } else {
        setMenuStyle({
          position: 'fixed',
          left,
          top: rect.bottom + 6,
          width: menuWidth,
          maxHeight: Math.max(140, Math.min(300, spaceBelow - 8))
        })
      }
    }

    updatePosition()
    window.addEventListener('resize', updatePosition)
    window.addEventListener('scroll', updatePosition, true)
    return () => {
      window.removeEventListener('resize', updatePosition)
      window.removeEventListener('scroll', updatePosition, true)
    }
  }, [open, align, side, variant, options.length, showSearch])

  useEffect(() => {
    if (!open) {
      setQuery('')
      return
    }
    const currentIdx = filteredOptions.findIndex((o) => o.value === value)
    setHighlightIdx(currentIdx >= 0 ? currentIdx : 0)
    if (showSearch) {
      window.setTimeout(() => searchInputRef.current?.focus(), 0)
    }
  }, [open, showSearch]) // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    if (!open) return
    const onPointerDown = (e: MouseEvent) => {
      const target = e.target as Node
      if (
        triggerRef.current?.contains(target) ||
        menuRef.current?.contains(target)
      ) {
        return
      }
      setOpen(false)
    }
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault()
        setOpen(false)
        triggerRef.current?.focus()
      } else if (e.key === 'ArrowDown') {
        e.preventDefault()
        setHighlightIdx((i) =>
          filteredOptions.length === 0 ? 0 : (i + 1) % filteredOptions.length
        )
      } else if (e.key === 'ArrowUp') {
        e.preventDefault()
        setHighlightIdx((i) =>
          filteredOptions.length === 0
            ? 0
            : (i - 1 + filteredOptions.length) % filteredOptions.length
        )
      } else if (e.key === 'Enter' && open) {
        const picked = filteredOptions[highlightIdx]
        if (picked && !picked.disabled) {
          e.preventDefault()
          onChange(picked.value)
          setOpen(false)
          triggerRef.current?.focus()
        }
      }
    }
    document.addEventListener('mousedown', onPointerDown)
    window.addEventListener('keydown', onKeyDown)
    return () => {
      document.removeEventListener('mousedown', onPointerDown)
      window.removeEventListener('keydown', onKeyDown)
    }
  }, [open, filteredOptions, highlightIdx, onChange])

  const triggerVariantClasses =
    variant === 'ghost'
      ? 'h-7 gap-1 rounded-full bg-transparent px-2.5 text-xs text-neutral-500 hover:bg-black/[0.045] hover:text-neutral-900 dark:text-neutral-400 dark:hover:bg-white/[0.06] dark:hover:text-neutral-100'
      : variant === 'compact'
        ? 'h-7 gap-1.5 rounded-lg border border-black/[0.09] bg-white px-2 text-[11px] text-neutral-800 hover:border-black/[0.18] hover:bg-[#FAFAFA] dark:border-white/[0.1] dark:bg-[#09090B] dark:text-neutral-200 dark:hover:border-white/[0.2] dark:hover:bg-[#141417]'
        : 'h-9 gap-2 rounded-lg border border-black/[0.09] bg-white px-3 text-xs text-neutral-900 hover:border-black/[0.18] hover:bg-[#FAFAFA] dark:border-white/[0.1] dark:bg-[#09090B] dark:text-neutral-100 dark:hover:border-white/[0.2] dark:hover:bg-[#141417]'

  return (
    <>
      <button
        ref={triggerRef}
        type="button"
        disabled={disabled}
        title={title ?? selectedOption?.label ?? placeholder}
        aria-label={ariaLabel}
        aria-haspopup="listbox"
        aria-expanded={open}
        onClick={() => {
          if (!disabled) setOpen((v) => !v)
        }}
        className={`inline-flex min-w-0 items-center justify-between transition-colors focus:outline-none focus-visible:ring-2 focus-visible:ring-neutral-900/15 disabled:cursor-not-allowed disabled:opacity-50 dark:focus-visible:ring-white/20 ${triggerVariantClasses} ${
          open && variant !== 'ghost'
            ? 'border-neutral-900/30 dark:border-white/25'
            : ''
        } ${className}`}
      >
        <span className="truncate">
          {selectedOption ? selectedOption.label : placeholder}
        </span>
        <ChevronDown
          className={`h-3.5 w-3.5 shrink-0 text-neutral-400 transition-transform duration-150 dark:text-neutral-500 ${
            open ? 'rotate-180' : ''
          }`}
        />
      </button>

      {open &&
        createPortal(
          <div
            ref={menuRef}
            role="listbox"
            style={menuStyle}
            className={`z-[100] flex flex-col overflow-hidden rounded-xl border border-black/[0.08] bg-white/98 p-1 shadow-xl backdrop-blur-md dark:border-white/[0.1] dark:bg-[#141417]/98 ${menuClassName}`}
          >
            {showSearch && (
              <div className="mb-1 flex shrink-0 items-center gap-1.5 border-b border-black/[0.06] px-2 pb-1.5 pt-1 dark:border-white/[0.08]">
                <Search className="h-3 w-3 shrink-0 text-neutral-400" />
                <input
                  ref={searchInputRef}
                  type="text"
                  value={query}
                  onChange={(e) => {
                    setQuery(e.target.value)
                    setHighlightIdx(0)
                  }}
                  placeholder="Filter…"
                  className="min-w-0 flex-1 bg-transparent text-[11.5px] text-neutral-900 placeholder:text-neutral-400 focus:outline-none dark:text-neutral-100 dark:placeholder:text-neutral-500"
                />
              </div>
            )}

            <div className="min-h-0 flex-1 overflow-y-auto">
              {filteredOptions.length === 0 ? (
                <div className="px-2.5 py-2 text-center text-[11px] text-neutral-400 dark:text-neutral-500">
                  No matches
                </div>
              ) : (
                filteredOptions.map((opt, idx) => {
                  const isSelected = opt.value === value
                  const isHighlighted = idx === highlightIdx
                  return (
                    <button
                      key={`${opt.value}-${idx}`}
                      type="button"
                      role="option"
                      aria-selected={isSelected}
                      disabled={opt.disabled}
                      onMouseEnter={() => setHighlightIdx(idx)}
                      onClick={() => {
                        if (opt.disabled) return
                        onChange(opt.value)
                        setOpen(false)
                        triggerRef.current?.focus()
                      }}
                      className={`flex w-full items-center justify-between gap-2 rounded-lg px-2.5 py-1.5 text-left text-xs transition-colors disabled:cursor-not-allowed disabled:opacity-40 ${
                        isSelected
                          ? 'bg-black/[0.06] font-medium text-neutral-950 dark:bg-white/[0.1] dark:text-neutral-50'
                          : isHighlighted
                            ? 'bg-black/[0.04] text-neutral-900 dark:bg-white/[0.06] dark:text-neutral-100'
                            : 'text-neutral-700 hover:bg-black/[0.04] dark:text-neutral-300 dark:hover:bg-white/[0.06]'
                      }`}
                    >
                      <div className="min-w-0 flex-1">
                        <div className="flex items-center gap-1.5">
                          <span className="truncate">{opt.label}</span>
                          {opt.badge && (
                            <span className="shrink-0 rounded bg-black/[0.05] px-1 py-0.25 font-mono text-[9.5px] text-neutral-500 dark:bg-white/[0.08] dark:text-neutral-400">
                              {opt.badge}
                            </span>
                          )}
                        </div>
                        {opt.description && (
                          <p className="truncate text-[10.5px] font-normal text-neutral-400 dark:text-neutral-500">
                            {opt.description}
                          </p>
                        )}
                      </div>
                      {isSelected && (
                        <Check className="h-3.5 w-3.5 shrink-0 text-neutral-900 dark:text-neutral-100" />
                      )}
                    </button>
                  )
                })
              )}
            </div>
          </div>,
          document.body
        )}
    </>
  )
}
