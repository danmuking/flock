import React, { useEffect, useRef, useState } from 'react'

const SPLASH_SEEN_KEY = 'flock:splash_seen'

export function shouldShowFlockSplash(): boolean {
  try {
    if (typeof window === 'undefined') return false
    if (window.sessionStorage.getItem(SPLASH_SEEN_KEY) === '1') return false
    if (
      typeof window.matchMedia === 'function' &&
      window.matchMedia('(prefers-reduced-motion: reduce)').matches
    ) {
      return false
    }
    return true
  } catch {
    return false
  }
}

function resolveSplashVideoUrl(theme: 'light' | 'dark'): string {
  const filename = theme === 'dark' ? 'splash-dark.mp4' : 'splash-light.mp4'
  const base = import.meta.env.BASE_URL || './'
  const normalizedBase = base.endsWith('/') ? base : `${base}/`
  return `${normalizedBase}${filename}`
}

interface FlockSplashProps {
  theme: 'light' | 'dark'
  onDone: () => void
}

/**
 * Pre-rendered cold-start Boids Murmuration -> Weave F-ribbon intro animation.
 * Hardware-decoded MP4 eliminates main-thread Canvas 2D CPU contention during
 * Electron/WebSocket cold boot. Plays once per session; click or Esc skips immediately.
 */
export const FlockSplash: React.FC<FlockSplashProps> = ({ theme, onDone }) => {
  const videoRef = useRef<HTMLVideoElement | null>(null)
  const [showWordmark, setShowWordmark] = useState(false)
  const [videoFailed, setVideoFailed] = useState(false)
  const [exiting, setExiting] = useState(false)
  const doneRef = useRef(false)
  const onDoneRef = useRef(onDone)
  const unmountTimerRef = useRef<number | null>(null)
  onDoneRef.current = onDone
  const isDark = theme === 'dark'
  const videoSrc = resolveSplashVideoUrl(theme)

  const finish = () => {
    if (doneRef.current) return
    doneRef.current = true
    try {
      window.sessionStorage.setItem(SPLASH_SEEN_KEY, '1')
    } catch {
      // Ignore storage quota errors
    }
    setExiting(true)
    if (unmountTimerRef.current !== null) {
      window.clearTimeout(unmountTimerRef.current)
    }
    unmountTimerRef.current = window.setTimeout(() => {
      unmountTimerRef.current = null
      onDoneRef.current()
    }, 420)
  }

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') finish()
    }
    window.addEventListener('keydown', onKeyDown)
    const wordmarkTimer = window.setTimeout(() => {
      setShowWordmark(true)
    }, 1240)
    const exitTimer = window.setTimeout(finish, 2150)

    const video = videoRef.current
    if (video) {
      const playPromise = video.play()
      if (playPromise && typeof playPromise.catch === 'function') {
        playPromise.catch(() => {
          // Autoplay blocked or codec unavailable — fall back cleanly
          setVideoFailed(true)
        })
      }
    }

    return () => {
      window.removeEventListener('keydown', onKeyDown)
      window.clearTimeout(wordmarkTimer)
      window.clearTimeout(exitTimer)
      if (unmountTimerRef.current !== null) {
        window.clearTimeout(unmountTimerRef.current)
        unmountTimerRef.current = null
      }
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [videoSrc])

  return (
    <div
      onClick={finish}
      role="presentation"
      style={{
        transition:
          'opacity 420ms cubic-bezier(0.22, 1, 0.36, 1), transform 420ms cubic-bezier(0.22, 1, 0.36, 1)'
      }}
      className={`fixed inset-0 z-[100] flex cursor-pointer select-none items-center justify-center overflow-hidden ${
        isDark ? 'bg-[#060608] text-neutral-50' : 'bg-[#F8F8FA] text-neutral-950'
      } ${exiting ? 'pointer-events-none scale-[1.03] opacity-0' : 'scale-100 opacity-100'}`}
    >
      {!videoFailed ? (
        <video
          ref={videoRef}
          src={videoSrc}
          autoPlay
          muted
          playsInline
          preload="auto"
          onEnded={finish}
          onError={() => setVideoFailed(true)}
          className="pointer-events-none h-[min(420px,68vmin)] w-[min(420px,68vmin)] -translate-y-4 object-contain"
        />
      ) : (
        <svg
          viewBox="0 0 256 256"
          aria-hidden="true"
          className="pointer-events-none h-24 w-24 -translate-y-6"
        >
          <defs>
            <linearGradient id="flock-fallback-grad" x1="15%" y1="85%" x2="85%" y2="15%">
              {isDark ? (
                <>
                  <stop offset="0%" stopColor="#22D3EE" />
                  <stop offset="45%" stopColor="#FFFFFF" />
                  <stop offset="75%" stopColor="#F472B6" />
                  <stop offset="100%" stopColor="#FB923C" />
                </>
              ) : (
                <>
                  <stop offset="0%" stopColor="#2563EB" />
                  <stop offset="48%" stopColor="#09090B" />
                  <stop offset="100%" stopColor="#EA580C" />
                </>
              )}
            </linearGradient>
          </defs>
          <path
            d="M 58 184 C 68 202, 98 202, 108 172 L 134 86 C 144 54, 170 46, 198 54"
            fill="none"
            stroke="url(#flock-fallback-grad)"
            strokeWidth="20"
            strokeLinecap="round"
            strokeLinejoin="round"
          />
          <path
            d="M 78 126 C 112 124, 148 116, 184 102"
            fill="none"
            stroke="url(#flock-fallback-grad)"
            strokeWidth="20"
            strokeLinecap="round"
            strokeLinejoin="round"
          />
        </svg>
      )}
      <div
        className="pointer-events-none absolute inset-x-0 flex justify-center"
        style={{ top: 'calc(50% + 52px)' }}
      >
        <div className="overflow-hidden">
          <div
            className={`text-2xl font-semibold tracking-[-0.03em] transition-all duration-500 ease-[cubic-bezier(0.16,1,0.3,1)] ${
              showWordmark
                ? 'translate-y-0 opacity-100'
                : 'translate-y-full opacity-0'
            }`}
          >
            Flock
          </div>
        </div>
      </div>
    </div>
  )
}
