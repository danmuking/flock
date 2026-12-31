import React, { useEffect, useRef, useState } from 'react'

const SPLASH_SEEN_KEY = 'flock:splash_seen'
const SPECTRUM = [
  '#22D3EE',
  '#3B82F6',
  '#A855F7',
  '#EC4899',
  '#F43F5E',
  '#FB923C',
  '#FDE047'
]

type Pt = [number, number]

function sampleCubic(p0: Pt, p1: Pt, p2: Pt, p3: Pt, n: number): Pt[] {
  const pts: Pt[] = []
  for (let i = 0; i <= n; i++) {
    const t = i / n
    const u = 1 - t
    pts.push([
      u * u * u * p0[0] +
        3 * u * u * t * p1[0] +
        3 * u * t * t * p2[0] +
        t * t * t * p3[0],
      u * u * u * p0[1] +
        3 * u * u * t * p1[1] +
        3 * u * t * t * p2[1] +
        t * t * t * p3[1]
    ])
  }
  return pts
}

function sampleLine(a: Pt, b: Pt, n: number): Pt[] {
  const pts: Pt[] = []
  for (let i = 0; i <= n; i++) {
    const t = i / n
    pts.push([a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t])
  }
  return pts
}

// Exact Flock brand F Bezier strokes (sampled in 0..256 icon space)
const STROKE_1: Pt[] = [
  ...sampleCubic([58, 184], [68, 202], [98, 202], [108, 172], 24),
  ...sampleLine([108, 172], [134, 86], 20),
  ...sampleCubic([134, 86], [144, 54], [170, 46], [198, 54], 18)
]
const STROKE_2: Pt[] = sampleCubic([78, 126], [112, 124], [148, 116], [184, 102], 28)

const clamp01 = (v: number) => Math.max(0, Math.min(1, v))
const lerp = (a: number, b: number, t: number) => a + (b - a) * t
const easeOutCubic = (t: number) => 1 - Math.pow(1 - t, 3)
const easeInOutCubic = (t: number) =>
  t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2
const easeOutExpo = (t: number) => (t >= 1 ? 1 : 1 - Math.pow(2, -10 * t))

function mapPt(pt: Pt, size: number, cx: number, cy: number): Pt {
  return [
    cx + (pt[0] - 128) * (size / 256),
    cy + (pt[1] - 128) * (size / 256)
  ]
}

interface Agent {
  x: number
  y: number
  vx: number
  vy: number
  tx: number
  ty: number
  color: string
  trail: Pt[]
}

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

interface FlockSplashProps {
  theme: 'light' | 'dark'
  onDone: () => void
}

/**
 * Cold-start Boids Murmuration -> seamless Weave F-ribbon intro animation.
 * Plays once per session alongside daemon/WS init, click or Esc skips immediately.
 */
export const FlockSplash: React.FC<FlockSplashProps> = ({ theme, onDone }) => {
  const canvasRef = useRef<HTMLCanvasElement | null>(null)
  const [showWordmark, setShowWordmark] = useState(false)
  const [exiting, setExiting] = useState(false)
  const doneRef = useRef(false)
  const onDoneRef = useRef(onDone)
  const unmountTimerRef = useRef<number | null>(null)
  onDoneRef.current = onDone
  const isDark = theme === 'dark'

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
    return () => {
      window.removeEventListener('keydown', onKeyDown)
      if (unmountTimerRef.current !== null) {
        window.clearTimeout(unmountTimerRef.current)
        unmountTimerRef.current = null
      }
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  useEffect(() => {
    const canvas = canvasRef.current
    if (!canvas) return
    const ctx = canvas.getContext('2d')
    if (!ctx) return

    let dpr = Math.min(window.devicePixelRatio || 1, 2)
    let W = window.innerWidth
    let H = window.innerHeight
    const resize = () => {
      dpr = Math.min(window.devicePixelRatio || 1, 2)
      W = window.innerWidth
      H = window.innerHeight
      canvas.width = Math.max(1, Math.floor(W * dpr))
      canvas.height = Math.max(1, Math.floor(H * dpr))
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0)
    }
    resize()
    window.addEventListener('resize', resize)

    const cx = W / 2
    const cy = H / 2 - 22
    const iconSize = Math.min(128, Math.max(96, Math.round(Math.min(W, H) * 0.16)))
    const COUNT = 64
    const s1Count = 42
    const s2Count = COUNT - s1Count

    const agents: Agent[] = Array.from({ length: COUNT }, (_, i) => {
      const inS1 = i < s1Count
      const srcArr = inS1 ? STROKE_1 : STROKE_2
      const localIdx = inS1 ? i : i - s1Count
      const localCount = inS1 ? s1Count : s2Count
      const ptIdx = Math.min(
        srcArr.length - 1,
        Math.floor((localIdx / (localCount - 1)) * (srcArr.length - 1))
      )
      const [tx, ty] = mapPt(srcArr[ptIdx], iconSize, cx, cy)
      const ang = (i / COUNT) * Math.PI * 2
      const rad = 120 + (i % 5) * 30
      return {
        x: cx + Math.cos(ang) * rad - 42 + Math.random() * 34,
        y: cy + Math.sin(ang) * (rad * 0.62) + Math.random() * 28,
        vx: Math.cos(ang + 1.35) * (2.4 + Math.random() * 1.1),
        vy: Math.sin(ang + 1.35) * (2.0 + Math.random() * 1.0),
        tx,
        ty,
        color: SPECTRUM[i % SPECTRUM.length],
        trail: []
      }
    })

    const drawLuminousStroke = (
      pts: Pt[],
      progress: number,
      alpha: number,
      widthPx: number,
      glowStrength: number
    ) => {
      if (progress <= 0.005 || alpha <= 0.005) return
      const mapped = pts.map((p) => mapPt(p, iconSize, cx, cy))
      const maxIdx = Math.max(1, progress * (mapped.length - 1))
      const whole = Math.floor(maxIdx)
      const frac = maxIdx - whole

      const grad = ctx.createLinearGradient(
        cx - iconSize * 0.38,
        cy + iconSize * 0.38,
        cx + iconSize * 0.38,
        cy - iconSize * 0.38
      )
      if (isDark) {
        grad.addColorStop(0, '#22D3EE')
        grad.addColorStop(0.45, '#FFFFFF')
        grad.addColorStop(0.75, '#F472B6')
        grad.addColorStop(1, '#FB923C')
      } else {
        grad.addColorStop(0, '#2563EB')
        grad.addColorStop(0.48, '#09090B')
        grad.addColorStop(1, '#EA580C')
      }

      ctx.save()
      ctx.globalAlpha = alpha
      ctx.lineCap = 'round'
      ctx.lineJoin = 'round'
      ctx.strokeStyle = grad
      ctx.lineWidth = widthPx
      if (isDark && glowStrength > 0) {
        ctx.shadowColor = '#A855F7'
        ctx.shadowBlur = glowStrength
      }
      ctx.beginPath()
      ctx.moveTo(mapped[0][0], mapped[0][1])
      for (let i = 1; i <= whole && i < mapped.length; i++) {
        ctx.lineTo(mapped[i][0], mapped[i][1])
      }
      if (whole < mapped.length - 1 && frac > 0) {
        const a = mapped[whole]
        const b = mapped[whole + 1]
        ctx.lineTo(lerp(a[0], b[0], frac), lerp(a[1], b[1], frac))
      }
      ctx.stroke()
      ctx.restore()
    }

    let rafId = 0
    let wordmarkTriggered = false
    const start = performance.now()

    const frame = (now: number) => {
      if (doneRef.current) return
      const t = (now - start) / 1000
      ctx.clearRect(0, 0, W, H)

      // Continuous Weave phases (zero hard cut):
      // 0.00–0.52s murmuration swirl
      // 0.52–1.24s magnetic arrival onto exact F Bezier sample points
      // 0.86–1.42s delicate energy threads connect adjacent birds & thicken into F ribbon
      // 1.06–1.54s birds smoothly dissolve INTO the luminous stroke
      const arrive = easeInOutCubic(clamp01((t - 0.52) / 0.72))
      const bridge = easeOutCubic(clamp01((t - 0.86) / 0.56))
      const thicken = easeOutExpo(clamp01((t - 1.02) / 0.52))
      const birdDissolve = 1 - easeInOutCubic(clamp01((t - 1.06) / 0.48))
      const trailDissolve = 1 - easeOutCubic(clamp01((t - 0.94) / 0.36))

      const bloomR = lerp(165, 225, thicken)
      const bloomA = (isDark ? 0.24 : 0.11) * lerp(0.45, 1.05, thicken)
      const bg = ctx.createRadialGradient(cx, cy, 4, cx, cy, bloomR)
      bg.addColorStop(0, `rgba(168, 85, 247, ${bloomA})`)
      bg.addColorStop(0.5, `rgba(34, 211, 238, ${bloomA * 0.55})`)
      bg.addColorStop(1, 'rgba(0,0,0,0)')
      ctx.fillStyle = bg
      ctx.fillRect(0, 0, W, H)

      for (const a of agents) {
        if (arrive < 0.995) {
          const dx = cx - a.x
          const dy = cy - a.y
          const dist = Math.hypot(dx, dy) || 1
          const swirlX = (-dy / dist) * 0.19 + (dx / dist) * 0.08
          const swirlY = (dx / dist) * 0.19 + (dy / dist) * 0.08
          const pullX = (a.tx - a.x) * lerp(0.015, 0.26, arrive)
          const pullY = (a.ty - a.y) * lerp(0.015, 0.26, arrive)
          const damp = lerp(0.97, 0.78, arrive)
          a.vx = (a.vx + swirlX * (1 - arrive) + pullX * arrive) * damp
          a.vy = (a.vy + swirlY * (1 - arrive) + pullY * arrive) * damp
          a.x += a.vx
          a.y += a.vy
          if (arrive > 0.78) {
            const snap = (arrive - 0.78) / 0.22
            a.x = lerp(a.x, a.tx, snap * 0.5)
            a.y = lerp(a.y, a.ty, snap * 0.5)
          }
        } else {
          a.x = a.tx
          a.y = a.ty
        }

        a.trail.push([a.x, a.y])
        const maxTrail = Math.max(2, Math.round(lerp(9, 2, 1 - trailDissolve)))
        while (a.trail.length > maxTrail) a.trail.shift()

        const trailAlpha = (0.24 + arrive * 0.25) * trailDissolve
        if (a.trail.length > 1 && trailAlpha > 0.01) {
          ctx.save()
          ctx.strokeStyle = a.color
          ctx.globalAlpha = trailAlpha
          ctx.lineWidth = lerp(1.6, 2.4, arrive)
          ctx.lineCap = 'round'
          ctx.beginPath()
          ctx.moveTo(a.trail[0][0], a.trail[0][1])
          for (let k = 1; k < a.trail.length; k++) {
            ctx.lineTo(a.trail[k][0], a.trail[k][1])
          }
          ctx.stroke()
          ctx.restore()
        }

        const birdAlpha = 0.94 * birdDissolve
        if (birdAlpha > 0.01) {
          const ang = Math.atan2(a.vy, a.vx)
          const scale = lerp(1, 0.72, 1 - birdDissolve)
          ctx.save()
          ctx.translate(a.x, a.y)
          ctx.rotate(ang)
          ctx.scale(scale, scale)
          ctx.globalAlpha = birdAlpha
          const chevron = clamp01(1 - arrive * 1.35)
          ctx.fillStyle = arrive > 0.55 ? (isDark ? '#FFFFFF' : '#09090B') : a.color
          if (chevron > 0.15) {
            ctx.beginPath()
            ctx.moveTo(5.2, 0)
            ctx.lineTo(-3.2 * chevron, 2.6 * chevron)
            ctx.lineTo(-1.3 * chevron, 0)
            ctx.lineTo(-3.2 * chevron, -2.6 * chevron)
            ctx.closePath()
            ctx.fill()
          } else {
            ctx.beginPath()
            ctx.arc(0, 0, 2.6, 0, Math.PI * 2)
            ctx.fill()
          }
          ctx.restore()
        }
      }

      if (bridge > 0.01) {
        const s1 = agents.slice(0, s1Count)
        const s2 = agents.slice(s1Count)
        const threadAlpha = bridge * (1 - thicken * 0.85)
        if (threadAlpha > 0.02) {
          for (const group of [s1, s2]) {
            ctx.save()
            ctx.globalAlpha = threadAlpha
            ctx.strokeStyle = isDark ? 'rgba(255,255,255,0.75)' : 'rgba(9,9,11,0.55)'
            ctx.lineWidth = lerp(1.1, 4.5, thicken)
            ctx.lineCap = 'round'
            ctx.lineJoin = 'round'
            ctx.beginPath()
            ctx.moveTo(group[0].x, group[0].y)
            for (let k = 1; k < group.length; k++) ctx.lineTo(group[k].x, group[k].y)
            ctx.stroke()
            ctx.restore()
          }
        }
        const ribbonW = lerp(2.2, (iconSize / 256) * 20, thicken)
        const glow = isDark ? lerp(4, 18, thicken) : 0
        drawLuminousStroke(STROKE_1, bridge, thicken, ribbonW, glow)
        drawLuminousStroke(
          STROKE_2,
          clamp01((bridge - 0.12) / 0.88),
          thicken,
          ribbonW,
          glow
        )
      }

      if (t > 1.24 && !wordmarkTriggered) {
        wordmarkTriggered = true
        setShowWordmark(true)
      }

      if (t < 2.25) {
        rafId = requestAnimationFrame(frame)
      }
    }

    rafId = requestAnimationFrame(frame)
    const exitTimer = window.setTimeout(finish, 2150)

    return () => {
      window.removeEventListener('resize', resize)
      window.clearTimeout(exitTimer)
      if (rafId) cancelAnimationFrame(rafId)
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isDark])

  return (
    <div
      onClick={finish}
      role="presentation"
      style={{
        transition: 'opacity 420ms cubic-bezier(0.22, 1, 0.36, 1), transform 420ms cubic-bezier(0.22, 1, 0.36, 1)'
      }}
      className={`fixed inset-0 z-[100] cursor-pointer select-none overflow-hidden ${
        isDark ? 'bg-[#060608] text-neutral-50' : 'bg-[#F8F8FA] text-neutral-950'
      } ${exiting ? 'pointer-events-none scale-[1.03] opacity-0' : 'scale-100 opacity-100'}`}
    >
      <canvas ref={canvasRef} className="absolute inset-0 h-full w-full" />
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
