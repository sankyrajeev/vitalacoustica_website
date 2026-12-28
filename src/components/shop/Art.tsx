import { useEffect, useRef, type CSSProperties, type ReactNode } from 'react'
import lockup from '../../brand/logo-lockup.webp'
import { useInView, useMediaQuery } from '../../hooks/useMedia'
import type { AudioPack, Loop, Merch, Software } from '../../content/shop'
import { VA_MARK_PATH } from '../../brand/vaMarkPath'

// Artwork for shop products that don't have photos yet: generated covers for software and audio
// packs, live previews for VJ loops and garment mock-ups for merch. Real images replace them later.

const BRASS = '#b8a47b'
const IVORY = '#f0ede5'


/** Repeatable random numbers from a product id, so each cover always looks the same. */
function seeded(id: string) {
  let s = 0
  for (const c of id) s = (Math.imul(s, 31) + c.charCodeAt(0)) | 0
  return () => {
    s = (s + 0x6d2b79f5) | 0
    let t = Math.imul(s ^ (s >>> 15), 1 | s)
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

/* ─────────────── Software covers ─────────────── */

const wave = (x0: number, y0: number, w: number, amp: number, f: number, ph: number, harm = 0.35) =>
  Array.from({ length: 61 }, (_, k) => {
    const x = (k / 60) * w
    const y = Math.sin(x * f + ph) + harm * Math.sin(x * f * 2.03 + ph * 1.7) + harm * 0.5 * Math.sin(x * f * 3.1 + ph)
    return `${k ? 'L' : 'M'}${(x0 + x).toFixed(1)},${(y0 - y * amp).toFixed(1)}`
  }).join(' ')

const SOFTWARE_ART: Record<Software['art'], () => ReactNode> = {
  // SINEW's mark: two rounded bars, one signal passing from one to the other
  sinew: () => (
    <g fill={IVORY}>
      <path d="M150,92 L300,92 L196,182 Q188,189 178,189 L150,189 Q118,189 136,168 Z" />
      <path d="M250,211 L222,211 Q212,211 204,218 L100,308 L250,308 Q282,308 264,287 Z" />
    </g>
  ),
  // an LED pixel matrix with a ring of light travelling across it: a pixel-mapped effect
  pixelforge: () => (
    <>
      {Array.from({ length: 13 * 18 }, (_, k) => {
        const col = k % 18
        const row = Math.floor(k / 18)
        const x = 48 + col * 17.5
        const y = 66 + row * 17.5
        const d = Math.hypot(col - 6.5, (row - 5.5) * 1.15)
        const glow = Math.max(0, 1 - Math.abs(d - 5) / 2.2)
        const core = Math.max(0, 1 - d / 2.4)
        const on = Math.max(glow, core * 0.8)
        return <circle key={k} cx={x} cy={y} r={on > 0.55 ? 4.6 : 3.4} fill={on > 0.8 && core < 0.5 ? IVORY : BRASS} opacity={0.1 + on * 0.9} />
      })}
    </>
  ),
  // a sound on the left, rebuilt as a stack of wavetable frames receding to the right
  vanta: () => (
    <>
      <path d={wave(36, 205, 120, 26, 0.11, 0.4, 0.6)} fill="none" stroke={IVORY} strokeWidth="1.6" opacity="0.85" />
      {Array.from({ length: 16 }, (_, i) => (
        <path
          key={i}
          d={wave(150 + i * 9, 230 - i * 9, 170, 22 - i * 0.6, 0.06 + i * 0.002, i * 0.35, 0.3 + i * 0.02)}
          fill="none"
          stroke={i === 0 ? IVORY : BRASS}
          strokeWidth={i === 0 ? 1.6 : 0.8}
          opacity={1 - i * 0.05}
        />
      ))}
    </>
  ),
  // a compressor's curve: unity, the knee, and the meters beside it
  'vanta-dynamics': () => (
    <>
      {Array.from({ length: 7 }, (_, i) => (
        <g key={i} stroke={IVORY} opacity="0.08">
          <line x1={70 + i * 40} y1="70" x2={70 + i * 40} y2="310" />
          <line x1="70" y1={70 + i * 40} x2="310" y2={70 + i * 40} />
        </g>
      ))}
      <line x1="70" y1="310" x2="310" y2="70" stroke={IVORY} strokeDasharray="4 6" opacity="0.35" />
      <path d="M70,310 L190,190 Q215,166 250,160 L310,148" fill="none" stroke={BRASS} strokeWidth="2.4" />
      <path d="M70,250 Q120,235 160,215" fill="none" stroke={IVORY} strokeWidth="1.2" opacity="0.6" />
      {Array.from({ length: 12 }, (_, i) => (
        <rect key={i} x="334" y={300 - i * 19} width="12" height="14" fill={i < 9 ? BRASS : IVORY} opacity={i < 7 ? 0.85 : 0.3} />
      ))}
    </>
  ),
  // the Master at the centre, Nodes circling it on tilted orbits
  orbit: () => (
    <>
      <defs>
        <radialGradient id="orbit-core" cx="40%" cy="38%" r="60%">
          <stop offset="0" stopColor={IVORY} />
          <stop offset="0.55" stopColor={BRASS} />
          <stop offset="1" stopColor="#4a4231" />
        </radialGradient>
      </defs>
      {[
        [130, 44, -18],
        [150, 62, 24],
        [112, 90, 70],
      ].map(([rx, ry, rot], i) => (
        <g key={i} transform={`rotate(${rot} 200 200)`}>
          <ellipse cx="200" cy="200" rx={rx} ry={ry} fill="none" stroke={BRASS} strokeWidth="0.9" opacity="0.6" />
          {[0.3, 2.2, 4.1].map((a, k) => (
            <circle key={k} cx={200 + rx * Math.cos(a + i)} cy={200 + ry * Math.sin(a + i)} r={k === 0 ? 6 : 4} fill={k === 0 ? IVORY : BRASS} />
          ))}
        </g>
      ))}
      <circle cx="200" cy="200" r="34" fill="url(#orbit-core)" />
    </>
  ),
  // beams fanning down over a phrase timeline: build, then the drop
  lumiere: () => (
    <>
      {[-0.42, -0.21, 0, 0.21, 0.42].map((a, i) => (
        <path
          key={i}
          d={`M198,60 L${200 + Math.tan(a) * 230 - 16},290 L${200 + Math.tan(a) * 230 + 16},290 Z`}
          fill={i % 2 ? IVORY : BRASS}
          opacity={i === 2 ? 0.4 : 0.22}
        />
      ))}
      <circle cx="200" cy="58" r="5" fill={IVORY} />
      {Array.from({ length: 32 }, (_, i) => {
        const build = i >= 16 && i < 24
        const drop = i >= 24
        const h = drop ? 30 : build ? 8 + (i - 16) * 2.6 : 10
        return <rect key={i} x={40 + i * 10} y={330 - h} width="6" height={h} fill={drop ? BRASS : IVORY} opacity={drop ? 0.95 : 0.4} />
      })}
      <line x1="280" y1="290" x2="280" y2="338" stroke={IVORY} strokeWidth="1.2" />
    </>
  ),
  // the box: a small unit with a status light, DMX out and the beams it runs
  resident: () => (
    <>
      {[-0.35, 0, 0.35].map((a, i) => (
        <path key={i} d={`M200,40 L${200 + Math.tan(a) * 150 - 12},190 L${200 + Math.tan(a) * 150 + 12},190 Z`} fill={BRASS} opacity="0.16" />
      ))}
      <path d="M110,230 L200,196 L290,230 L200,264 Z" fill="#26231d" stroke={BRASS} strokeWidth="1.2" />
      <path d="M110,230 L110,282 L200,316 L200,264 Z" fill="#191815" stroke={BRASS} strokeWidth="1.2" />
      <path d="M290,230 L290,282 L200,316 L200,264 Z" fill="#141311" stroke={BRASS} strokeWidth="1.2" />
      <circle cx="132" cy="258" r="3.5" fill={BRASS} />
      <path d="M150,262 L184,275" stroke={IVORY} strokeWidth="2" opacity="0.6" />
      {[0, 1].map((i) => (
        <circle key={i} cx={228 + i * 28} cy={275 - i * 10.5} r="8" fill="none" stroke={IVORY} strokeWidth="1.4" opacity="0.7" />
      ))}
    </>
  ),
}

export function SoftwareCover({ p }: { p: Software }) {
  if (p.logo)
    return (
      <div className={`cover cover--software cover--logo cover--${p.art}`}>
        <span className="cover__kicker">Vital Acoustica</span>
        <div className="cover__logo">
          <img src={`${import.meta.env.BASE_URL}${p.logo.src}`} alt={p.name} loading="lazy" />
          {p.logo.name && <span className="cover__logo-name">{p.logo.name}</span>}
        </div>
      </div>
    )
  return (
    <div className={`cover cover--software cover--${p.art}`}>
      <svg viewBox="0 0 400 400" preserveAspectRatio="xMidYMid slice" aria-hidden>
        <defs>
          <radialGradient id={`glow-${p.id}`} cx="50%" cy="45%" r="65%">
            <stop offset="0" stopColor="#2a261d" />
            <stop offset="1" stopColor="#0d0d0c" />
          </radialGradient>
        </defs>
        <rect width="400" height="400" fill={`url(#glow-${p.id})`} />
        {/* the artwork keeps to the upper part, clear of the wordmark */}
        <g transform="translate(56 18) scale(0.72)">{SOFTWARE_ART[p.art]()}</g>
      </svg>
      <span className="cover__kicker">Vital Acoustica</span>
      <span className="cover__name cover__name--software">
        {p.name.startsWith('Lumière') ? (
          <>
            Lumi<em>è</em>re <span>{p.name.slice('Lumière '.length)}</span>
          </>
        ) : (
          p.name
        )}
      </span>
    </div>
  )
}

/* ─────────────── Audio pack covers ─────────────── */

export function AudioCover({ p }: { p: AudioPack }) {
  const rnd = seeded(p.id)
  let art
  if (p.art === 'rings') {
    art = Array.from({ length: 14 }, (_, i) => (
      <circle
        key={i}
        cx="200"
        cy="230"
        r={18 + i * 15}
        fill="none"
        stroke={BRASS}
        strokeWidth={i % 4 === 0 ? 1.6 : 0.7}
        opacity={1 - i / 15}
      />
    ))
  } else if (p.art === 'bars') {
    art = Array.from({ length: 40 }, (_, i) => {
      const h = 20 + Math.pow(rnd(), 1.6) * 170 * (0.5 + 0.5 * Math.sin(i / 6))
      return (
        <rect
          key={i}
          x={40 + i * 8}
          y={300 - h}
          width="3.2"
          height={h}
          fill={i % 9 === 0 ? IVORY : BRASS}
          opacity={0.35 + rnd() * 0.65}
        />
      )
    })
  } else if (p.art === 'drift') {
    art = Array.from({ length: 18 }, (_, i) => {
      const a = 6 + rnd() * 14
      const f = 0.012 + rnd() * 0.01
      const ph = rnd() * 6
      const y0 = 110 + i * 12
      const d = Array.from(
        { length: 41 },
        (_, k) => `${k ? 'L' : 'M'}${k * 10},${(y0 + Math.sin(k * 10 * f + ph) * a).toFixed(1)}`,
      ).join(' ')
      return <path key={i} d={d} fill="none" stroke={BRASS} strokeWidth="0.8" opacity={0.25 + (i / 18) * 0.7} />
    })
  } else {
    art = Array.from({ length: 22 }, (_, i) => {
      const y = 330 - Math.pow(i / 22, 1.8) * 250
      return (
        <line
          key={i}
          x1={60 - i * 1.5}
          x2={340 + i * 1.5}
          y1={y}
          y2={y}
          stroke={i === 21 ? IVORY : BRASS}
          strokeWidth={0.6 + (i / 22) * 1.4}
          opacity={0.3 + (i / 22) * 0.7}
        />
      )
    })
  }
  return (
    <div className="cover cover--audio">
      <svg viewBox="0 0 400 400" preserveAspectRatio="xMidYMid slice" aria-hidden>
        <defs>
          <radialGradient id={`glow-${p.id}`} cx="50%" cy="58%" r="60%">
            <stop offset="0" stopColor="#2a261d" />
            <stop offset="1" stopColor="#0d0d0c" />
          </radialGradient>
        </defs>
        <rect width="400" height="400" fill={`url(#glow-${p.id})`} />
        {art}
      </svg>
      <span className="cover__kicker">Vital Acoustica · Audio</span>
      <span className="cover__name">{p.name}</span>
    </div>
  )
}

/* ─────────────── VJ loop previews ─────────────── */

type Draw = (c: CanvasRenderingContext2D, w: number, h: number, t: number) => void

const DRAW: Record<Loop['visual'], Draw> = {
  // ripples spreading over a floor, seen in perspective
  rings(c, w, h, t) {
    c.lineWidth = Math.max(1, w / 500)
    for (let i = 0; i < 16; i++) {
      const k = (((t * 0.12 + i / 16) % 1) + 1) % 1
      const r = k * w * 0.75
      c.strokeStyle = `rgba(184,164,123,${(1 - k) * 0.9})`
      c.beginPath()
      c.ellipse(w / 2, h * 0.62, r, r * 0.32, 0, 0, Math.PI * 2)
      c.stroke()
    }
    const pulse = 0.5 + 0.5 * Math.sin(t * Math.PI * 2 * 1.03)
    const g = c.createRadialGradient(w / 2, h * 0.62, 0, w / 2, h * 0.62, w * 0.12)
    g.addColorStop(0, `rgba(240,237,229,${0.5 + pulse * 0.4})`)
    g.addColorStop(1, 'rgba(240,237,229,0)')
    c.fillStyle = g
    c.fillRect(0, 0, w, h)
  },
  // beams from the floor sweeping through haze
  beams(c, w, h, t) {
    c.globalCompositeOperation = 'lighter'
    for (let i = 0; i < 5; i++) {
      const x = w * (0.18 + i * 0.16)
      const a = Math.sin(t * 0.9 + i * 1.3) * 0.55 + (i - 2) * 0.08
      const len = h * 1.3
      const tipX = x + Math.sin(a) * len
      const tipY = h - Math.cos(a) * len
      const spread = w * 0.035
      const g = c.createLinearGradient(x, h, tipX, tipY)
      g.addColorStop(0, i % 2 ? 'rgba(240,237,229,0.55)' : 'rgba(184,164,123,0.6)')
      g.addColorStop(1, 'rgba(184,164,123,0)')
      c.fillStyle = g
      c.beginPath()
      c.moveTo(x - 2, h)
      c.lineTo(tipX - spread, tipY)
      c.lineTo(tipX + spread, tipY)
      c.lineTo(x + 2, h)
      c.fill()
    }
    c.globalCompositeOperation = 'source-over'
  },
  // a dot-matrix panel running a scan
  grid(c, w, h, t) {
    const cols = 32
    const rows = 18
    const s = w / cols
    for (let y = 0; y < rows; y++) {
      for (let x = 0; x < cols; x++) {
        const v = Math.sin(x * 0.45 - t * 2.4) * Math.cos(y * 0.6 + t * 1.3) + Math.sin((x + y) * 0.2 + t)
        const b = Math.max(0, Math.min(1, (v + 0.6) / 2))
        c.fillStyle = b > 0.82 ? `rgba(240,237,229,${b})` : `rgba(184,164,123,${0.08 + b * 0.8})`
        c.beginPath()
        c.arc(x * s + s / 2, y * s + s / 2 + (h - rows * s) / 2, s * 0.32 * (0.4 + b * 0.6), 0, Math.PI * 2)
        c.fill()
      }
    }
  },
  // glowing waveforms
  scope(c, w, h, t) {
    c.globalCompositeOperation = 'lighter'
    c.lineWidth = Math.max(1.2, w / 400)
    for (let k = 0; k < 3; k++) {
      c.strokeStyle = k === 0 ? 'rgba(240,237,229,0.9)' : `rgba(184,164,123,${0.7 - k * 0.2})`
      c.shadowColor = BRASS
      c.shadowBlur = 12
      c.beginPath()
      for (let i = 0; i <= 200; i++) {
        const x = (i / 200) * w
        const u = i / 200
        const env = Math.sin(u * Math.PI)
        const y =
          h / 2 +
          env *
            h *
            0.28 *
            (Math.sin(u * 14 + t * 3 + k) * 0.6 + Math.sin(u * 37 - t * 5 + k * 2) * 0.25 + Math.sin(u * 5 + t) * 0.3)
        if (i) c.lineTo(x, y)
        else c.moveTo(x, y)
      }
      c.stroke()
    }
    c.shadowBlur = 0
    c.globalCompositeOperation = 'source-over'
  },
}

/** A live, looping preview drawn in the browser. Runs only while on screen. */
export function LoopPreview({ p }: { p: Loop }) {
  const box = useRef<HTMLDivElement>(null)
  const canvas = useRef<HTMLCanvasElement>(null)
  const inView = useInView(box, '100px')
  const still = useMediaQuery('(prefers-reduced-motion: reduce)')
  const { visual, preview } = p

  useEffect(() => {
    const el = canvas.current
    if (!el || preview) return
    const c = el.getContext('2d')
    if (!c) return
    let raf = 0
    let last = 0
    const start = performance.now()
    const frame = (now: number) => {
      raf = requestAnimationFrame(frame)
      if (now - last < 33) return // 30 fps is plenty for a preview
      last = now
      const dpr = Math.min(window.devicePixelRatio, 1.5)
      const w = Math.round(el.clientWidth * dpr)
      const h = Math.round(el.clientHeight * dpr)
      if (el.width !== w || el.height !== h) Object.assign(el, { width: w, height: h })
      c.fillStyle = '#0a0a0a'
      c.fillRect(0, 0, w, h)
      DRAW[visual](c, w, h, still ? 1.4 : Math.max(0, now - start) / 1000)
      if (still) cancelAnimationFrame(raf)
    }
    if (inView) raf = requestAnimationFrame(frame)
    return () => cancelAnimationFrame(raf)
  }, [inView, still, visual, preview])

  return (
    <div ref={box} className="cover cover--loop">
      {p.preview ? (
        <video src={`${import.meta.env.BASE_URL}${p.preview}`} autoPlay={!still} muted loop playsInline aria-hidden />
      ) : (
        <canvas ref={canvas} aria-hidden />
      )}
      <span className="cover__badge">
        <i aria-hidden /> Live preview
      </span>
    </div>
  )
}

/* ─────────────── Merch mock-ups ─────────────── */

const SHAPES: Record<Merch['garment'], string> = {
  // oversized: dropped shoulders, wide body, long sleeves
  tee: 'M148 66 L96 80 L24 160 L64 222 L102 200 L98 414 L302 414 L298 200 L336 222 L376 160 L304 80 L252 66 C242 90 224 100 200 100 C176 100 158 90 148 66 Z',
  hoodie:
    'M146 76 L114 88 L56 140 L60 330 L96 334 L104 200 L108 404 L292 404 L296 200 L304 334 L340 330 L344 140 L286 88 L254 76 C262 50 240 34 200 34 C160 34 138 50 146 76 Z',
  // three-quarter view: the crown; the peak is drawn separately so it can sit in front
  cap: 'M70 300 C66 196 130 136 206 134 C276 132 330 180 334 300 C260 312 140 312 70 300 Z',
}

/** Where the print goes on each garment: [x, y, width] in the 400 × 440 drawing. */
const PRINT_AT: Record<Merch['garment'], Record<Merch['print'], [number, number, number]>> = {
  tee: {
    mark: [218, 140, 46],
    wordmark: [140, 150, 120],
    rings: [150, 140, 100],
  },
  hoodie: {
    mark: [220, 150, 46],
    wordmark: [138, 160, 124],
    rings: [150, 150, 100],
  },
  cap: {
    mark: [116, 206, 76],
    wordmark: [130, 220, 140],
    rings: [160, 190, 80],
  },
}

export function GarmentMock({ p, colour = p.colours[0] }: { p: Merch; colour?: Merch['colours'][number] }) {
  const [x, y, w] = PRINT_AT[p.garment][p.print]
  return (
    <div className="cover cover--merch">
      <div className="cover__garment">
        <svg viewBox="0 0 400 440" aria-hidden>
          <defs>
            <linearGradient id={`shade-${p.id}`} x1="0" x2="1">
              <stop offset="0" stopColor="#000" stopOpacity="0.28" />
              <stop offset="0.3" stopColor="#000" stopOpacity="0" />
              <stop offset="0.7" stopColor="#000" stopOpacity="0" />
              <stop offset="1" stopColor="#000" stopOpacity="0.3" />
            </linearGradient>
          </defs>
          <path d={SHAPES[p.garment]} fill={colour.hex} stroke="rgba(0,0,0,0.25)" strokeWidth="1" />
          <path d={SHAPES[p.garment]} fill={`url(#shade-${p.id})`} />
          {p.garment === 'cap' && (
            <>
              <path
                d="M206 136 C190 190 186 250 190 306 M206 136 C246 180 270 240 276 304 M206 136 C150 170 112 230 104 302"
                fill="none"
                stroke="rgba(0,0,0,0.28)"
                strokeWidth="1.6"
              />
              <path d="M70 300 C140 312 260 312 334 300" fill="none" stroke="rgba(0,0,0,0.45)" strokeWidth="3" />
              <path
                d="M208 298 C270 288 342 290 386 310 C396 318 390 330 372 334 C322 342 262 334 204 322 Z"
                fill={colour.hex}
                stroke="rgba(0,0,0,0.35)"
                strokeWidth="1"
              />
              <path
                d="M208 298 C270 288 342 290 386 310 C396 318 390 330 372 334 C322 342 262 334 204 322 Z"
                fill="rgba(0,0,0,0.18)"
              />
              <circle cx="206" cy="134" r="6" fill={colour.hex} stroke="rgba(0,0,0,0.3)" />
            </>
          )}
          {p.garment === 'hoodie' && (
            <>
              <path d="M160 82 C170 112 230 112 240 82" fill="none" stroke="rgba(0,0,0,0.3)" strokeWidth="2" />
              <path d="M138 300 L262 300 L270 360 L130 360 Z" fill="none" stroke="rgba(0,0,0,0.22)" strokeWidth="2" />
            </>
          )}
          {p.print === 'mark' && (
            <svg x={x} y={y} width={w} height={w * (806 / 1485)} viewBox="0 0 1485 806">
              <path d={VA_MARK_PATH} fill={colour.ink} fillRule="evenodd" />
            </svg>
          )}
          {p.print === 'rings' &&
            Array.from({ length: 7 }, (_, i) => (
              <circle
                key={i}
                cx={x + w / 2}
                cy={y + w / 2}
                r={6 + i * 7}
                fill="none"
                stroke={colour.ink}
                strokeWidth={i % 3 === 0 ? 2 : 1}
                opacity={1 - i * 0.1}
              />
            ))}
        </svg>
        {p.print === 'wordmark' && (
          <span
            className="cover__print"
            style={
              {
                left: `${(x / 400) * 100}%`,
                top: `${(y / 440) * 100}%`,
                width: `${(w / 400) * 100}%`,
                background: colour.ink,
                WebkitMaskImage: `url(${lockup})`,
                maskImage: `url(${lockup})`,
              } as CSSProperties
            }
          />
        )}
      </div>
    </div>
  )
}
