import { Component, createRef } from 'react'
import gsap from 'gsap'

/**
 * Gesture Canvas
 * Ported 1:1 from the original design (Gesture Canvas.dc.html + support.js)
 * into a standalone React component. Logic, math, render loop and visual
 * behaviour are unchanged — only the rendering shell (refs/JSX/styles) and
 * the gsap import (npm instead of CDN) were adapted for React + Vite.
 */

type ModeKey = 'cosmic' | 'ink' | 'crystal' | 'liquid'

interface ModeConfig {
  key: ModeKey
  title: string
  glow: boolean
  colorByReveal: boolean
  edges: boolean
  bgBase: number[]
  bgReveal: number[]
  trailColors: number[][]
}

interface Settler {
  x: number; y: number; vx: number; vy: number
  seed: number; size: number; baseA: number; energy: number
  hx: number; hy: number; hCol: number[]; eCol: number[]
}

interface Trail {
  x: number; y: number; vx: number; vy: number
  life: number; max: number; size: number; col: number[]
}

interface Home { x: number; y: number; col: number[]; size: number }
interface Neb { x: number; y: number; r: number; c: number[] }
interface Blob { x: number; y: number; r: number; c: number[] }

interface GestureCanvasProps {
  forceMode?: 'auto' | ModeKey
  pace?: number
  trailPersistence?: number
}

interface GestureCanvasState {
  kicker: string
  title: string
  edition: string
  toast: string
}

const FONT_DISPLAY = "'Cormorant Garamond', serif"
const FONT_UI = "'Jost', system-ui, sans-serif"

export default class GestureCanvas extends Component<GestureCanvasProps, GestureCanvasState> {
  state: GestureCanvasState = { kicker: '', title: '', edition: '', toast: '' }

  rootRef = createRef<HTMLDivElement>()
  canvasRef = createRef<HTMLCanvasElement>()
  introRef = createRef<HTMLDivElement>()
  capRef = createRef<HTMLDivElement>()
  ctrlRef = createRef<HTMLDivElement>()
  toastRef = createRef<HTMLDivElement>()
  flashRef = createRef<HTMLDivElement>()
  saveBtnRef = createRef<HTMLButtonElement>()
  beginRef = createRef<HTMLDivElement>()

  // ---- runtime fields (not React state — mutated every frame) ----
  canvas!: HTMLCanvasElement
  ctx!: CanvasRenderingContext2D
  _tp = 1
  _pace = 1
  fadeAlpha = 0.085
  rate = 0.00052
  spriteCache: Record<number, HTMLCanvasElement> = {}
  trails: Trail[] = []
  pointer = { x: 0, y: 0, t: -9999, init: false }
  progress = 0
  auto = 0
  autoFrom = 0
  autoStarted = false
  autoRunning = false
  autoT0 = 0
  autoDur = 4.8
  glimpse = 0
  reveal = 0
  started = false
  revealedDone = false
  _capDone = false
  _glimpseGap = 2600
  _lastGlimpse = 0
  neb: Neb[] = []
  blobs: Blob[] = []
  edges: number[][] = []
  homes: Home[] = []
  settlers: Settler[] = []
  W = 0; H = 0; cx = 0; cy = 0; R = 0; pdR = 0
  N = 0
  seed = 0
  mode!: ModeConfig
  rng!: () => number
  lastT = 0
  raf = 0
  _tt: ReturnType<typeof setTimeout> | undefined

  _onMove!: (e: PointerEvent) => void
  _onDown!: (e: PointerEvent) => void
  _onResize!: () => void
  _loop!: (now: number) => void

  /* ---------- math helpers ---------- */
  _ss(x: number, a: number, b: number) { const t = Math.max(0, Math.min(1, (x - a) / (b - a))); return t * t * (3 - 2 * t) }
  _lerp(a: number, b: number, t: number) { return a + (b - a) * t }
  _mix(a: number[], b: number[], t: number) { return [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t] }
  _mulberry(a: number) {
    return function () {
      a |= 0; a = (a + 0x6D2B79F5) | 0
      let t = Math.imul(a ^ (a >>> 15), 1 | a)
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296
    }
  }

  componentDidMount() {
    this._tp = Math.max(0.4, Number(this.props.trailPersistence) || 1)
    this._pace = Math.max(0.4, Number(this.props.pace) || 1)
    this.fadeAlpha = 0.085 / this._tp
    this.rate = 0.00052 * this._pace
    this.spriteCache = {}
    this.trails = []
    this.pointer = { x: 0, y: 0, t: -9999, init: false }
    this.progress = 0; this.auto = 0; this.autoFrom = 0; this.autoStarted = false; this.autoRunning = false
    this.glimpse = 0; this.reveal = 0; this.started = false; this.revealedDone = false; this._capDone = false
    this._glimpseGap = 2600; this._lastGlimpse = 0
    this.neb = []; this.blobs = []; this.edges = []; this.homes = []

    this.setupCanvas()
    this.pickMode()
    this.N = Math.round(Math.max(520, Math.min(1000, (this.W * this.H) / 1500)))
    this.initSettlers()
    this.generateComposition()
    this.assignHomes()

    this._onMove = this.onMove.bind(this)
    this._onDown = this.onDown.bind(this)
    this._onResize = this.onResize.bind(this)
    const r = this.rootRef.current!
    r.addEventListener('pointermove', this._onMove, { passive: true })
    r.addEventListener('pointerdown', this._onDown, { passive: true })
    window.addEventListener('resize', this._onResize)

    if (this.capRef.current) this.capRef.current.style.opacity = '0'
    if (this.ctrlRef.current) this.ctrlRef.current.style.opacity = '0'
    if (this.toastRef.current) this.toastRef.current.style.opacity = '0'

    this.lastT = performance.now()
    this._loop = this.loop.bind(this)
    this.raf = requestAnimationFrame(this._loop)
  }

  componentWillUnmount() {
    cancelAnimationFrame(this.raf)
    const r = this.rootRef.current
    if (r) { r.removeEventListener('pointermove', this._onMove); r.removeEventListener('pointerdown', this._onDown) }
    window.removeEventListener('resize', this._onResize)
    gsap.killTweensOf(this)
  }

  /* ---------- canvas setup ---------- */
  setupCanvas() { this.canvas = this.canvasRef.current!; this.ctx = this.canvas.getContext('2d')!; this.measure() }
  measure() {
    const c = this.canvas
    const W = c.clientWidth || window.innerWidth, H = c.clientHeight || window.innerHeight
    const dpr = Math.min(2, window.devicePixelRatio || 1)
    this.W = W; this.H = H; this.cx = W / 2; this.cy = H * 0.47; this.R = Math.min(W, H) * 0.42; this.pdR = Math.min(W, H) * 0.17
    c.width = Math.round(W * dpr); c.height = Math.round(H * dpr)
    this.ctx.setTransform(dpr, 0, 0, dpr, 0, 0)
  }
  onResize() { this.measure(); this.generateComposition(); this.assignHomes(); if (this.started) this.seedBg() }

  /* ---------- modes ---------- */
  pickMode() {
    const force = this.props.forceMode || 'auto'
    const keys: ModeKey[] = ['cosmic', 'ink', 'crystal', 'liquid']
    const key = (force !== 'auto' && (keys as string[]).includes(force)) ? force as ModeKey : keys[Math.floor(Math.random() * keys.length)]
    this.seed = (Math.random() * 1e9) >>> 0
    this.mode = this.modeConfig(key)
  }
  modeConfig(key: ModeKey): ModeConfig {
    const P: Record<ModeKey, Omit<ModeConfig, 'key'>> = {
      cosmic: { title: 'Cosmic Bloom', glow: true, colorByReveal: false, edges: false, bgBase: [7, 5, 14], bgReveal: [7, 5, 14], trailColors: [[80, 215, 255], [235, 240, 255], [150, 90, 235]] },
      ink: { title: 'Ink Garden', glow: false, colorByReveal: true, edges: false, bgBase: [12, 9, 7], bgReveal: [242, 233, 216], trailColors: [[235, 198, 120], [240, 232, 214], [212, 172, 96]] },
      crystal: { title: 'Crystal Geometry', glow: true, colorByReveal: false, edges: true, bgBase: [5, 9, 16], bgReveal: [7, 12, 20], trailColors: [[150, 210, 245], [240, 248, 255], [200, 214, 226]] },
      liquid: { title: 'Liquid Emotion', glow: true, colorByReveal: false, edges: false, bgBase: [9, 7, 14], bgReveal: [11, 8, 18], trailColors: [[255, 108, 96], [60, 130, 255], [150, 80, 235], [255, 160, 60]] }
    }
    return { key, ...P[key] }
  }

  /* ---------- settlers ---------- */
  initSettlers() {
    const arr: Settler[] = []
    for (let i = 0; i < this.N; i++) {
      arr.push({
        x: Math.random() * this.W, y: Math.random() * this.H, vx: 0, vy: 0,
        seed: Math.random() * 6.283, size: 2, baseA: 0.42 + Math.random() * 0.18, energy: 0,
        hx: 0, hy: 0, hCol: [255, 255, 255], eCol: [255, 255, 255]
      })
    }
    this.settlers = arr
  }
  assignHomes() {
    const H = this.homes, L = H.length
    for (let i = 0; i < this.settlers.length; i++) {
      const h = H[i % L], s = this.settlers[i]
      s.hx = h.x; s.hy = h.y; s.hCol = h.col; s.size = h.size; s.eCol = this.exploreFor(h.col)
    }
  }
  exploreFor(col: number[]) {
    if (this.mode.colorByReveal) {
      const isGold = col[0] > 120 && col[1] > 90 && col[2] < 120
      return isGold ? [235, 198, 120] : [240, 232, 214]
    }
    return [Math.min(255, col[0] * 0.55 + 130), Math.min(255, col[1] * 0.55 + 130), Math.min(255, col[2] * 0.55 + 135)]
  }

  /* ---------- compositions ---------- */
  generateComposition() {
    this.rng = this._mulberry(this.seed)
    const k = this.mode.key
    if (k === 'cosmic') this.genCosmic()
    else if (k === 'ink') this.genInk()
    else if (k === 'crystal') this.genCrystal()
    else this.genLiquid()
  }
  genCosmic() {
    const N = this.N, cx = this.cx, cy = this.cy, R = this.R, rnd = () => this.rng()
    const homes: Home[] = []; const spins = 2.2 + rnd() * 0.8; const arms = 3
    for (let i = 0; i < N; i++) {
      let x, y, col, size
      if (i < N * 0.16) {
        const a = rnd() * 6.283, rr = Math.pow(rnd(), 0.5) * R * 0.17
        x = cx + Math.cos(a) * rr; y = cy + Math.sin(a) * rr
        col = this._mix([235, 240, 255], [80, 215, 255], rnd() * 0.7); size = 1.6 + rnd() * 1.8
      } else {
        const arm = i % arms; const tt = (i - N * 0.16) / (N * 0.84)
        const ang = tt * spins * 6.283 + arm * (6.283 / arms) + (rnd() - 0.5) * 0.55
        const rr = Math.pow(tt, 0.85) * R * 0.95 + R * 0.13
        const sp = (rnd() - 0.5) * R * 0.05 * (0.4 + tt)
        x = cx + Math.cos(ang) * rr + Math.cos(ang + 1.57) * sp
        y = cy + Math.sin(ang) * rr + Math.sin(ang + 1.57) * sp
        col = tt < 0.45 ? this._mix([80, 215, 255], [110, 100, 240], tt / 0.45) : this._mix([110, 100, 240], [150, 70, 210], (tt - 0.45) / 0.55)
        if (rnd() < 0.06) col = [235, 240, 255]
        size = 1.2 + (1 - tt) * 1.8
      }
      homes.push({ x, y, col, size })
    }
    this.homes = homes; this.edges = []; this.neb = []
    for (let i = 0; i < 4; i++) {
      const a = rnd() * 6.283, rr = rnd() * R * 0.6
      this.neb.push({ x: cx + Math.cos(a) * rr, y: cy + Math.sin(a) * rr, r: R * (0.4 + rnd() * 0.45), c: rnd() < 0.5 ? [120, 60, 200] : [60, 90, 210] })
    }
  }
  genInk() {
    const N = this.N, cx = this.cx, cy = this.cy, R = this.R, rnd = () => this.rng()
    const homes: Home[] = []; const fold = 6; const rot = rnd() * 6.283; const core = Math.floor(N * 0.12)
    for (let i = 0; i < N; i++) {
      let x, y, col, size
      if (i < core) {
        const a = rnd() * 6.283, rr = Math.pow(rnd(), 0.6) * R * 0.14
        x = cx + Math.cos(a) * rr; y = cy + Math.sin(a) * rr
        col = rnd() < 0.4 ? [190, 150, 66] : [24, 20, 16]; size = 1.4 + rnd() * 1.4
      } else {
        const j = i - core; const kk = j % fold; const s = ((j - kk) / fold) / ((N - core) / fold)
        const sway = Math.sin(s * Math.PI * 3) * (1 - s) * 0.55
        const ang = kk * (6.283 / fold) + rot + sway
        const rr = Math.pow(s, 0.92) * R * 0.92
        const leaf = Math.sin(s * Math.PI * 7); const off = leaf * R * 0.09 * (1 - s)
        x = cx + Math.cos(ang) * rr + Math.cos(ang + 1.57) * off
        y = cy + Math.sin(ang) * rr + Math.sin(ang + 1.57) * off
        const gold = (s > 0.8 && rnd() < 0.5) || rnd() < 0.05
        col = gold ? [190, 150, 66] : [24, 20, 16]; size = 1.4 + (1 - s) * 1.8
      }
      homes.push({ x, y, col, size })
    }
    this.homes = homes; this.edges = []; this.neb = []
  }
  genCrystal() {
    const cx = this.cx, cy = this.cy, R = this.R, rnd = () => this.rng()
    const nodes: Home[] = []; const rings = [0.0, 0.2, 0.38, 0.56, 0.74, 0.92, 1.06]
    for (let ri = 0; ri < rings.length; ri++) {
      const rad = rings[ri] * R
      if (ri === 0) { nodes.push({ x: cx, y: cy, col: [240, 248, 255], size: 2.4 }); continue }
      const cnt = 4 + ri * 3; const off = rnd() * 6.283
      for (let j = 0; j < cnt; j++) {
        const ang = off + j * (6.283 / cnt) + (rnd() - 0.5) * 0.12
        const rr = rad * (1 + (rnd() - 0.5) * 0.06); const t = rings[ri]
        const col = t < 0.45 ? this._mix([240, 248, 255], [150, 210, 245], t / 0.45) : this._mix([150, 210, 245], [120, 160, 205], (t - 0.45) / 0.61)
        nodes.push({ x: cx + Math.cos(ang) * rr, y: cy + Math.sin(ang) * rr, col, size: 1.8 + (1 - t) * 1.4 })
      }
    }
    this.homes = nodes
    const edges: number[][] = []; const th = R * 0.30
    for (let a = 0; a < nodes.length; a++) {
      let cnt = 0
      for (let b = a + 1; b < nodes.length; b++) {
        const dx = nodes[a].x - nodes[b].x, dy = nodes[a].y - nodes[b].y
        if (dx * dx + dy * dy < th * th) { edges.push([a, b]); if (++cnt > 3) break }
      }
    }
    this.edges = edges; this.neb = []
  }
  genLiquid() {
    const N = this.N, cx = this.cx, cy = this.cy, R = this.R, rnd = () => this.rng()
    const blobs: Blob[] = [
      { x: cx - R * 0.5, y: cy - R * 0.55, r: R * 0.9, c: [255, 108, 96] },
      { x: cx - R * 0.4, y: cy + R * 0.6, r: R * 0.95, c: [60, 130, 255] },
      { x: cx + R * 0.6, y: cy - R * 0.2, r: R * 0.95, c: [150, 80, 235] },
      { x: cx + R * 0.5, y: cy + R * 0.55, r: R * 0.9, c: [255, 160, 60] }
    ]
    const homes: Home[] = []
    for (let i = 0; i < N; i++) {
      const gx = rnd(), gy = rnd()
      const x = cx + (gx - 0.5) * 2 * R * 1.15
      const y = cy + (gy - 0.5) * 2 * R * 1.15
      let r = 0, g = 0, b = 0, wsum = 0
      for (const bl of blobs) {
        const dx = x - bl.x, dy = y - bl.y; const d = Math.sqrt(dx * dx + dy * dy)
        const w = 1 / (1 + Math.pow(d / (R * 0.5), 2.2)); r += bl.c[0] * w; g += bl.c[1] * w; b += bl.c[2] * w; wsum += w
      }
      homes.push({ x, y, col: [r / wsum, g / wsum, b / wsum], size: 1.6 + rnd() * 1.8 })
    }
    this.homes = homes; this.blobs = blobs; this.edges = []; this.neb = []
  }

  /* ---------- flow field ---------- */
  flow(x: number, y: number, t: number) {
    const k = this.mode.key, cx = this.cx, cy = this.cy
    if (k === 'cosmic') { const dx = x - cx, dy = y - cy; return { x: -dy * 0.0011 + Math.sin(y * 0.01 + t) * 0.05, y: dx * 0.0011 + Math.cos(x * 0.01 + t) * 0.05 } }
    if (k === 'ink') { return { x: Math.sin(y * 0.012 + t) * 0.14, y: -0.14 - Math.sin(x * 0.01 + t) * 0.05 } }
    if (k === 'crystal') { return { x: Math.sin(y * 0.02 + t) * 0.06, y: Math.cos(x * 0.02 + t) * 0.06 } }
    return { x: Math.sin(y * 0.012 + t) * 0.18, y: Math.cos(x * 0.012 + t * 1.2) * 0.18 }
  }

  /* ---------- sprites ---------- */
  sprite(c: number[]) {
    const key = ((c[0] >> 3) << 10) | ((c[1] >> 3) << 5) | (c[2] >> 3)
    let s = this.spriteCache[key]; if (s) return s
    const sz = 64; s = document.createElement('canvas'); s.width = s.height = sz
    const g = s.getContext('2d')!; const rg = g.createRadialGradient(sz / 2, sz / 2, 0, sz / 2, sz / 2, sz / 2)
    const r = Math.round(c[0]), gg = Math.round(c[1]), b = Math.round(c[2])
    rg.addColorStop(0, `rgba(${r},${gg},${b},1)`)
    rg.addColorStop(0.4, `rgba(${r},${gg},${b},0.45)`)
    rg.addColorStop(1, `rgba(${r},${gg},${b},0)`)
    g.fillStyle = rg; g.fillRect(0, 0, sz, sz)
    this.spriteCache[key] = s; return s
  }
  seedBg() { const ctx = this.ctx, b = this.mode.bgBase; ctx.globalCompositeOperation = 'source-over'; ctx.globalAlpha = 1; ctx.fillStyle = `rgb(${b[0]},${b[1]},${b[2]})`; ctx.fillRect(0, 0, this.W, this.H) }

  /* ---------- pointer ---------- */
  onDown(e: PointerEvent) { if (!this.started) { this.started = true; this.seedBg(); this.fadeEl(this.introRef.current, 0, 1.0) } this.pointer.init = false; this.onMove(e) }
  onMove(e: PointerEvent) {
    if (!this.canvas) return
    const r = this.canvas.getBoundingClientRect()
    const x = e.clientX - r.left, y = e.clientY - r.top
    if (!this.started) { this.started = true; this.seedBg(); this.fadeEl(this.introRef.current, 0, 1.0) }
    const now = performance.now()
    let dx = 0, dy = 0, dist = 0
    if (this.pointer.init) { dx = x - this.pointer.x; dy = y - this.pointer.y; dist = Math.hypot(dx, dy) }
    this.pointer.x = x; this.pointer.y = y; this.pointer.t = now; this.pointer.init = true
    if (!this.revealedDone) { this.progress = Math.min(0.999, this.progress + Math.min(dist, 90) * this.rate) }
    const steps = Math.max(1, Math.min(5, Math.floor(dist / 12)))
    for (let i = 0; i < steps; i++) { const tt = i / steps; this.emitTrail(x - dx * (1 - tt), y - dy * (1 - tt), dx, dy) }
  }
  emitTrail(x: number, y: number, dx: number, dy: number) {
    if (this.trails.length > 720) this.trails.shift()
    const tc = this.mode.trailColors; const col = tc[(Math.random() * tc.length) | 0]; const sp = 0.12
    this.trails.push({
      x, y, vx: dx * sp + (Math.random() - 0.5) * 0.6, vy: dy * sp + (Math.random() - 0.5) * 0.6,
      life: 900 + Math.random() * 700, max: 1600, size: 4 + Math.random() * 6, col
    })
  }

  /* ---------- progress / reveal ---------- */
  startAutoFinish() {
    if (this.autoRunning) return
    this.autoRunning = true; this.autoStarted = true; this.autoFrom = this.progress; this.auto = 0
    this.autoT0 = performance.now(); this.autoDur = 4.8
  }
  animObj(key: 'glimpse', to: number, dur: number, cb?: () => void) {
    gsap.to(this, { [key]: to, duration: dur, ease: 'power2.inOut', onComplete: cb })
  }
  maybeGlimpse(now: number, P: number) {
    if (P > 0.28 && P < 0.6) {
      if (!this._lastGlimpse) this._lastGlimpse = now
      if (now - this._lastGlimpse > this._glimpseGap) { this._lastGlimpse = now; this._glimpseGap = 3000 + Math.random() * 2500; this.doGlimpse() }
    }
  }
  doGlimpse() {
    gsap.timeline().to(this, { glimpse: 0.8, duration: 0.9, ease: 'sine.in' }).to(this, { glimpse: 0, duration: 1.4, ease: 'sine.out' })
  }
  onAutoComplete() {
    this.revealedDone = true
    const num = String(100 + (this.seed % 880)).padStart(3, '0')
    this.setState({ kicker: 'A Gesture Study', title: this.mode.title, edition: 'No. ' + num + ' / One of one' })
    if (this._capDone) return
    this._capDone = true
    setTimeout(() => {
      this.fadeEl(this.capRef.current, 1, 1.4, 0.2)
      const ctrl = this.ctrlRef.current
      if (ctrl) {
        ctrl.style.pointerEvents = 'auto'
        gsap.fromTo(ctrl, { opacity: 0 }, { opacity: 1, duration: 1.2, delay: 0.55 })
        gsap.fromTo(ctrl.querySelectorAll('button,[data-begin]'), { opacity: 0, y: 16 }, { opacity: 1, y: 0, stagger: 0.08, duration: 0.9, delay: 0.65, ease: 'power3.out' })
      }
    }, 60)
  }

  /* ---------- actions ---------- */
  fadeEl(el: HTMLElement | null, to: number, dur: number, delay?: number) {
    if (!el) return
    gsap.to(el, { opacity: to, duration: dur, delay: delay || 0, ease: 'power2.out' })
  }
  flash() {
    const f = this.flashRef.current; if (!f) return
    gsap.fromTo(f, { opacity: 0 }, { opacity: 0.4, duration: 0.15, yoyo: true, repeat: 1, ease: 'power2.out' })
  }
  showToast(msg: string) {
    this.setState({ toast: msg })
    setTimeout(() => {
      const e = this.toastRef.current; if (!e) return
      this.fadeEl(e, 1, 0.5); clearTimeout(this._tt); this._tt = setTimeout(() => this.fadeEl(e, 0, 0.9), 1700)
    }, 30)
  }
  action(t: 'save' | 'wall' | 'print') {
    const map = { save: 'Saved to your collection', wall: 'Set as wallpaper', print: 'Sent to fine-art print' }
    if (t === 'wall') this.flash()
    this.showToast(map[t])
  }
  onVary() {
    this.showToast('A new variation')
    this.seed = (Math.random() * 1e9) >>> 0
    this.generateComposition(); this.assignHomes()
    this.progress = 0.5; this.autoStarted = false; this.autoRunning = false; this.auto = 0
    this.startAutoFinish()
    const num = String(100 + (this.seed % 880)).padStart(3, '0')
    this.setState({ edition: 'No. ' + num + ' / One of one' })
  }
  onRestart = () => {
    gsap.killTweensOf(this)
    this.started = false; this.revealedDone = false; this.autoStarted = false; this.autoRunning = false
    this.auto = 0; this.autoFrom = 0; this.progress = 0; this.glimpse = 0; this._capDone = false; this._lastGlimpse = 0
    this.pickMode(); this.initSettlers(); this.generateComposition(); this.assignHomes(); this.trails = []
    const ctx = this.ctx; ctx.setTransform(1, 0, 0, 1, 0, 0); ctx.clearRect(0, 0, this.canvas.width, this.canvas.height); this.measure()
    this.fadeEl(this.capRef.current, 0, 0.6)
    const ctrl = this.ctrlRef.current; if (ctrl) { ctrl.style.pointerEvents = 'none'; this.fadeEl(ctrl, 0, 0.6) }
    this.fadeEl(this.introRef.current, 1, 1.2, 0.3)
    this.setState({ kicker: '', title: '', edition: '', toast: '' })
  }
  onSave = () => this.action('save')

  /* ---------- render loop ---------- */
  loop(now: number) {
    this.raf = requestAnimationFrame(this._loop)
    const dt = Math.min(50, now - this.lastT); this.lastT = now; const dtf = dt / 16.67
    const ctx = this.ctx; if (!ctx) return
    if (!this.started) return
    const W = this.W, H = this.H

    if (this.autoRunning) {
      const e = Math.min(1, (now - this.autoT0) / (this.autoDur * 1000))
      this.auto = e < 0.5 ? 2 * e * e : 1 - Math.pow(-2 * e + 2, 2) / 2
      if (e >= 1) { this.auto = 1; this.autoRunning = false; this.onAutoComplete() }
    }

    const P = this.autoStarted ? Math.max(this.progress, this._lerp(this.autoFrom, 1, this.auto)) : this.progress
    const reveal = this._ss(P, 0.86, 1); this.reveal = reveal
    const formBase = this._ss(P, 0.48, 1); const form = Math.min(1, formBase + this.glimpse * 0.7)
    const awake = this._ss(P, 0.12, 0.7)

    const bg = this._mix(this.mode.bgBase, this.mode.bgReveal, reveal)
    ctx.globalCompositeOperation = 'source-over'; ctx.globalAlpha = 1
    const fade = Math.min(0.4, this.fadeAlpha * (0.8 + reveal * 1.6))
    ctx.fillStyle = `rgba(${bg[0] | 0},${bg[1] | 0},${bg[2] | 0},${fade})`; ctx.fillRect(0, 0, W, H)

    if (reveal > 0.002) this.drawBackdrop(ctx, reveal)

    const glow = this.mode.glow
    ctx.globalCompositeOperation = glow ? 'lighter' : 'source-over'
    const pd = (now - this.pointer.t) < 150
    const homePull = 0.0006 + form * 0.03; const wander = (1 - form) * 0.6 + 0.05; const damp = 0.9 - form * 0.07
    const cAmt = this.mode.colorByReveal ? reveal : form
    const pr = this.pdR, px = this.pointer.x, py = this.pointer.y

    for (let n = 0; n < this.settlers.length; n++) {
      const s = this.settlers[n]; let ax = 0, ay = 0
      const fl = this.flow(s.x, s.y, now * 0.001); ax += fl.x * wander; ay += fl.y * wander
      ax += Math.cos(s.seed + now * 0.0004) * 0.03 * wander; ay += Math.sin(s.seed * 1.3 + now * 0.0005) * 0.03 * wander
      ax += (s.hx - s.x) * homePull; ay += (s.hy - s.y) * homePull
      if (pd) {
        const dx = s.x - px, dy = s.y - py; const d2 = dx * dx + dy * dy
        if (d2 < pr * pr) {
          const d = Math.sqrt(d2) || 1; const f = (1 - d / pr); const ux = dx / d, uy = dy / d; const g2 = (1 - form)
          ax += (ux * 1.5 - uy * 1.1) * f * g2; ay += (uy * 1.5 + ux * 1.1) * f * g2; s.energy = Math.min(1, s.energy + f * 0.7)
        }
      }
      s.vx = (s.vx + ax) * damp; s.vy = (s.vy + ay) * damp; s.x += s.vx * dtf; s.y += s.vy * dtf; s.energy *= 0.95
      const da = s.baseA * Math.max(awake, s.energy); if (da < 0.012) continue
      const rr = s.size * (1.5 + s.energy * 0.9)
      if (cAmt < 0.985) { ctx.globalAlpha = da * (1 - cAmt); ctx.drawImage(this.sprite(s.eCol), s.x - rr, s.y - rr, rr * 2, rr * 2) }
      if (cAmt > 0.015) { ctx.globalAlpha = da * cAmt; ctx.drawImage(this.sprite(s.hCol), s.x - rr, s.y - rr, rr * 2, rr * 2) }
    }

    if (this.mode.edges && reveal > 0.02) {
      ctx.globalCompositeOperation = 'lighter'; ctx.globalAlpha = 1; ctx.lineWidth = 0.7
      ctx.strokeStyle = `rgba(150,210,245,${0.32 * reveal})`; ctx.beginPath()
      for (let e = 0; e < this.edges.length; e++) { const a = this.homes[this.edges[e][0]], b = this.homes[this.edges[e][1]]; ctx.moveTo(a.x, a.y); ctx.lineTo(b.x, b.y) }
      ctx.stroke()
    }

    ctx.globalCompositeOperation = glow ? 'lighter' : 'source-over'
    for (let i = this.trails.length - 1; i >= 0; i--) {
      const p = this.trails[i]; const fl = this.flow(p.x, p.y, now * 0.001)
      p.vx = (p.vx + fl.x * 0.5) * 0.93; p.vy = (p.vy + fl.y * 0.5) * 0.93; p.x += p.vx * dtf; p.y += p.vy * dtf; p.life -= dt
      if (p.life <= 0) { this.trails.splice(i, 1); continue }
      const a = p.life / p.max; const rr = p.size * (0.5 + a * 0.8); ctx.globalAlpha = a * 0.7
      ctx.drawImage(this.sprite(p.col), p.x - rr, p.y - rr, rr * 2, rr * 2)
    }

    ctx.globalAlpha = 1; ctx.globalCompositeOperation = 'source-over'

    if (this.progress >= 0.82 && !this.autoStarted) this.startAutoFinish()
    this.maybeGlimpse(now, P)
  }

  /* ---------- backdrops ---------- */
  drawBackdrop(ctx: CanvasRenderingContext2D, rev: number) {
    const W = this.W, H = this.H, cx = this.cx, cy = this.cy, R = this.R, k = this.mode.key
    ctx.save(); ctx.globalAlpha = 1
    if (k === 'cosmic') {
      ctx.globalCompositeOperation = 'lighter'
      const g = ctx.createRadialGradient(cx, cy, 0, cx, cy, R * 0.5)
      g.addColorStop(0, `rgba(235,240,255,${0.5 * rev})`); g.addColorStop(0.3, `rgba(70,200,255,${0.26 * rev})`); g.addColorStop(1, 'rgba(70,200,255,0)')
      ctx.fillStyle = g; ctx.beginPath(); ctx.arc(cx, cy, R * 0.5, 0, 6.283); ctx.fill()
      for (const n of this.neb) {
        const g2 = ctx.createRadialGradient(n.x, n.y, 0, n.x, n.y, n.r)
        g2.addColorStop(0, `rgba(${n.c[0]},${n.c[1]},${n.c[2]},${0.16 * rev})`); g2.addColorStop(1, 'rgba(0,0,0,0)')
        ctx.fillStyle = g2; ctx.beginPath(); ctx.arc(n.x, n.y, n.r, 0, 6.283); ctx.fill()
      }
    } else if (k === 'ink') {
      ctx.globalCompositeOperation = 'source-over'
      ctx.fillStyle = `rgba(242,233,216,${rev})`; ctx.fillRect(0, 0, W, H)
      ctx.strokeStyle = `rgba(190,150,66,${0.22 * rev})`; ctx.lineWidth = 1
      for (let i = 1; i <= 3; i++) { ctx.beginPath(); ctx.arc(cx, cy, R * (0.5 + i * 0.16), 0, 6.283); ctx.stroke() }
      const g = ctx.createRadialGradient(cx, cy, R * 0.6, cx, cy, R * 1.35)
      g.addColorStop(0, 'rgba(0,0,0,0)'); g.addColorStop(1, `rgba(40,32,24,${0.12 * rev})`)
      ctx.fillStyle = g; ctx.fillRect(0, 0, W, H)
    } else if (k === 'crystal') {
      ctx.globalCompositeOperation = 'lighter'
      const g = ctx.createRadialGradient(cx, cy, 0, cx, cy, R * 1.1)
      g.addColorStop(0, `rgba(150,210,245,${0.1 * rev})`); g.addColorStop(1, 'rgba(0,0,0,0)')
      ctx.fillStyle = g; ctx.fillRect(0, 0, W, H)
    } else if (k === 'liquid') {
      ctx.globalCompositeOperation = 'lighter'
      for (const b of this.blobs) {
        const g = ctx.createRadialGradient(b.x, b.y, 0, b.x, b.y, b.r)
        g.addColorStop(0, `rgba(${b.c[0]},${b.c[1]},${b.c[2]},${0.34 * rev})`); g.addColorStop(1, 'rgba(0,0,0,0)')
        ctx.fillStyle = g; ctx.beginPath(); ctx.arc(b.x, b.y, b.r, 0, 6.283); ctx.fill()
      }
    }
    ctx.restore()
  }

  /* ---------- hover handlers (replicate style-hover from original) ---------- */
  saveHoverOn = () => { const b = this.saveBtnRef.current; if (b) { b.style.background = 'rgba(255,255,255,0.16)'; b.style.borderColor = 'rgba(255,255,255,0.5)' } }
  saveHoverOff = () => { const b = this.saveBtnRef.current; if (b) { b.style.background = 'rgba(255,255,255,0.06)'; b.style.borderColor = 'rgba(255,255,255,0.28)' } }
  beginHoverOn = () => { const b = this.beginRef.current; if (b) b.style.color = 'rgba(255,255,255,0.8)' }
  beginHoverOff = () => { const b = this.beginRef.current; if (b) b.style.color = 'rgba(255,255,255,0.4)' }

  render() {
    const s = this.state
    return (
      <div
        ref={this.rootRef}
        style={{
          position: 'fixed', inset: 0, background: '#000', overflow: 'hidden',
          touchAction: 'none', userSelect: 'none', WebkitUserSelect: 'none',
          fontFamily: FONT_UI, cursor: 'crosshair'
        }}
      >
        <canvas ref={this.canvasRef} style={{ position: 'absolute', inset: 0, width: '100%', height: '100%', display: 'block' }} />

        <div style={{ position: 'absolute', inset: 0, pointerEvents: 'none', background: 'radial-gradient(125% 125% at 50% 46%, rgba(0,0,0,0) 52%, rgba(0,0,0,0.5) 100%)' }} />

        <div ref={this.introRef} style={{ position: 'absolute', inset: 0, display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center', gap: 20, pointerEvents: 'none' }}>
          <div style={{ fontFamily: FONT_DISPLAY, fontStyle: 'italic', fontWeight: 300, fontSize: 32, lineHeight: 1, letterSpacing: '0.05em', color: 'rgba(255,255,255,0.92)' }}>Touch and explore.</div>
          <div style={{ fontFamily: FONT_UI, fontWeight: 300, fontSize: 10.5, letterSpacing: '0.46em', textTransform: 'uppercase', color: 'rgba(255,255,255,0.34)', animation: 'gcPulse 4.5s ease-in-out infinite' }}>move slowly</div>
        </div>

        <div ref={this.capRef} style={{ position: 'absolute', top: 46, left: 0, right: 0, textAlign: 'center', pointerEvents: 'none' }}>
          <div style={{ fontFamily: FONT_UI, fontWeight: 300, fontSize: 9.5, letterSpacing: '0.52em', textTransform: 'uppercase', color: 'rgba(255,255,255,0.42)' }}>{s.kicker}</div>
          <div style={{ fontFamily: FONT_DISPLAY, fontWeight: 400, fontSize: 31, lineHeight: 1.1, letterSpacing: '0.03em', color: 'rgba(255,255,255,0.94)', marginTop: 7 }}>{s.title}</div>
          <div style={{ fontFamily: FONT_UI, fontWeight: 300, fontSize: 9.5, letterSpacing: '0.32em', textTransform: 'uppercase', color: 'rgba(255,255,255,0.36)', marginTop: 9 }}>{s.edition}</div>
        </div>

        <div ref={this.ctrlRef} style={{ position: 'absolute', left: 0, right: 0, bottom: 40, display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 24, pointerEvents: 'none' }}>
          <div style={{ display: 'flex', gap: 11, flexWrap: 'wrap', justifyContent: 'center', maxWidth: 380, padding: '0 22px' }}>
            <button
              ref={this.saveBtnRef}
              onClick={this.onSave}
              onMouseEnter={this.saveHoverOn}
              onMouseLeave={this.saveHoverOff}
              style={{
                appearance: 'none', border: '1px solid rgba(255,255,255,0.28)', background: 'rgba(255,255,255,0.06)',
                color: '#fff', fontFamily: FONT_UI, fontWeight: 300, fontSize: 10.5, letterSpacing: '0.2em',
                textTransform: 'uppercase', padding: '14px 26px', borderRadius: 100, cursor: 'pointer',
                backdropFilter: 'blur(8px)', WebkitBackdropFilter: 'blur(8px)',
                transition: 'background 0.3s ease, border-color 0.3s ease, color 0.3s ease'
              }}
            >Save artwork</button>
          </div>
          <div
            ref={this.beginRef}
            data-begin="1"
            onClick={this.onRestart}
            onMouseEnter={this.beginHoverOn}
            onMouseLeave={this.beginHoverOff}
            style={{
              fontFamily: FONT_UI, fontWeight: 300, fontSize: 9.5, letterSpacing: '0.4em', textTransform: 'uppercase',
              color: 'rgba(255,255,255,0.4)', cursor: 'pointer', padding: '6px 12px', transition: 'color 0.3s ease'
            }}
          >Begin again</div>
        </div>

        <div ref={this.toastRef} style={{ position: 'absolute', left: 0, right: 0, bottom: 158, textAlign: 'center', pointerEvents: 'none', fontFamily: FONT_UI, fontWeight: 300, fontSize: 11, letterSpacing: '0.26em', textTransform: 'uppercase', color: 'rgba(255,255,255,0.82)' }}>{s.toast}</div>

        <div ref={this.flashRef} style={{ position: 'absolute', inset: 0, background: '#fff', opacity: 0, pointerEvents: 'none' }} />
      </div>
    )
  }
}
