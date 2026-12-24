import { GAME } from '../data/game.ts'
import type { Ent } from '../engine/grid.ts'
import { atlas, onAtlas } from './icons.ts'

const TILE = 32
const ICON = 64

const BELT_COLORS: Record<string, string> = {
    transport: '#c8a23a',
    fast: '#c0392b',
    express: '#2e86c1',
    turbo: '#3fae5a',
}

const beltColor = (name: string) => BELT_COLORS[name.split('-')[0]] ?? BELT_COLORS.transport
const itemColor = (id?: string) => (id && GAME.items[id.split('+')[0]]?.color) || '#888'

/** Canvas view of a layout with pan, zoom, icons and a hover tooltip. */
export class Preview {
    private ctx: CanvasRenderingContext2D
    private ents: Ent[] = []
    private wires: [number, number][] = []
    private origin = { x: 0, y: 0 }
    /** frame of the pinned tiles: drawn in full, `side` being the input edge; numbers go along the edges that have some */
    private frame?: { w: number; h: number; side: 'N' | 'E' | 'S' | 'W'; ins: boolean; outs: boolean }
    private marks: { x: number; y: number; dir: number; label: string; color: string }[] = []
    private scale = 1
    private panX = 20
    private panY = 20
    private hover?: Ent
    /** where the pointer rests over the canvas */
    private mouse?: MouseEvent
    /** panned or zoomed by hand since the last fit */
    private moved = false
    private canvas: HTMLCanvasElement
    private tooltip: HTMLElement

    constructor(canvas: HTMLCanvasElement, tooltip: HTMLElement) {
        this.canvas = canvas
        this.tooltip = tooltip
        this.ctx = canvas.getContext('2d')!
        onAtlas(() => this.draw())
        new ResizeObserver(() => this.resize()).observe(canvas.parentElement!)
        this.bindInput()
    }

    /** `keepView` leaves a view set by hand alone, for a better version of the layout already shown. */
    set(ents: Ent[], wires: [number, number][], origin: { x: number; y: number }, marks: Preview['marks'], frame?: Preview['frame'], keepView = false) {
        this.ents = ents
        this.wires = wires
        this.origin = origin
        this.frame = frame
        this.marks = marks
        this.hover = undefined
        this.tooltip.hidden = true
        if (keepView && this.moved) this.draw()
        else this.fit()
        if (this.mouse) this.onHover(this.mouse)
    }

    /** Far corner of what is drawn: the entities, and the frame of the pinned tiles if any. */
    private extent() {
        let x1 = this.frame ? this.origin.x + this.frame.w : -Infinity
        let y1 = this.frame ? this.origin.y + this.frame.h : -Infinity
        for (const e of this.ents) {
            x1 = Math.max(x1, e.x + e.w)
            y1 = Math.max(y1, e.y + e.h)
        }
        return { x1, y1 }
    }

    fit() {
        this.moved = false
        if (!this.ents.length) return this.draw()
        const { x1, y1 } = this.extent()
        // Room for the tile numbers drawn outside the frame.
        const pad = this.frame ? 6 : 0
        const w = (x1 - this.origin.x + 4 + pad) * TILE
        const h = (y1 - this.origin.y + 2 + pad) * TILE
        const r = this.canvas.getBoundingClientRect()
        this.scale = Math.min(r.width / w, r.height / h, 1.5)
        this.panX = (r.width - (w - (2 + pad) * TILE) * this.scale) / 2
        this.panY = (r.height - (h - (2 + pad) * TILE) * this.scale) / 2
        this.draw()
    }

    private resize() {
        const r = this.canvas.parentElement!.getBoundingClientRect()
        const dpr = window.devicePixelRatio || 1
        this.canvas.width = r.width * dpr
        this.canvas.height = r.height * dpr
        this.canvas.style.width = `${r.width}px`
        this.canvas.style.height = `${r.height}px`
        this.draw()
    }

    private bindInput() {
        let drag: { x: number; y: number; px: number; py: number } | undefined
        this.canvas.addEventListener('mousedown', (e) => {
            drag = { x: e.clientX, y: e.clientY, px: this.panX, py: this.panY }
        })
        window.addEventListener('mouseup', () => (drag = undefined))
        window.addEventListener('mousemove', (e) => {
            if (drag) {
                this.moved = true
                this.panX = drag.px + e.clientX - drag.x
                this.panY = drag.py + e.clientY - drag.y
                this.draw()
            }
        })
        this.canvas.addEventListener('mousemove', (e) => {
            this.mouse = e
            this.onHover(e)
        })
        this.canvas.addEventListener('mouseleave', () => {
            this.mouse = undefined
            this.hover = undefined
            this.tooltip.hidden = true
            this.draw()
        })
        this.canvas.addEventListener(
            'wheel',
            (e) => {
                e.preventDefault()
                this.moved = true
                const r = this.canvas.getBoundingClientRect()
                const mx = e.clientX - r.left
                const my = e.clientY - r.top
                const f = Math.exp(-e.deltaY * 0.0015)
                const ns = Math.max(0.1, Math.min(4, this.scale * f))
                this.panX = mx - ((mx - this.panX) * ns) / this.scale
                this.panY = my - ((my - this.panY) * ns) / this.scale
                this.scale = ns
                this.draw()
            },
            { passive: false },
        )
    }

    private onHover(ev: MouseEvent) {
        const r = this.canvas.getBoundingClientRect()
        const tx = Math.floor((ev.clientX - r.left - this.panX) / (TILE * this.scale)) + this.origin.x
        const ty = Math.floor((ev.clientY - r.top - this.panY) / (TILE * this.scale)) + this.origin.y
        const hit = this.ents.find((e) => tx >= e.x && tx < e.x + e.w && ty >= e.y && ty < e.y + e.h)
        if (hit !== this.hover) {
            this.hover = hit
            this.draw()
        }
        if (!hit) {
            this.tooltip.hidden = true
            return
        }
        const name = (id?: string) => (id ? id.split('+').map((i) => GAME.items[i]?.name ?? GAME.recipes[i]?.name ?? i).join(' + ') : '')
        const what = GAME.items[hit.name]?.name ?? hit.name
        const carried = hit.kind === 'machine' ? GAME.recipes[hit.item ?? '']?.name : name(hit.item)
        const m = hit.modules
        const quality = hit.quality ? ` (${hit.quality})` : ''
        const modules = m ? ` · ${m.count} × ${GAME.modules[m.name].name}${m.quality ? ` (${m.quality})` : ''}` : ''
        this.tooltip.textContent = `${what}${quality}${carried && hit.kind !== 'beacon' ? ` — ${carried}` : ''}${modules}`
        this.tooltip.hidden = false
        this.tooltip.style.left = `${ev.clientX - r.left + 14}px`
        this.tooltip.style.top = `${ev.clientY - r.top + 14}px`
    }

    private icon(id: string | undefined, cx: number, cy: number, size: number) {
        const item = id ? GAME.items[id] : undefined
        const sheet = atlas()
        if (!item?.icon || !sheet) return false
        this.ctx.drawImage(sheet, item.icon[0], item.icon[1], ICON, ICON, cx - size / 2, cy - size / 2, size, size)
        return true
    }

    draw() {
        const ctx = this.ctx
        const dpr = window.devicePixelRatio || 1
        ctx.setTransform(1, 0, 0, 1, 0, 0)
        ctx.fillStyle = '#1b1c1e'
        ctx.fillRect(0, 0, this.canvas.width, this.canvas.height)
        if (!this.ents.length) return
        ctx.setTransform(dpr * this.scale, 0, 0, dpr * this.scale, dpr * this.panX, dpr * this.panY)
        const T = TILE
        const px = (x: number) => (x - this.origin.x) * T
        const py = (y: number) => (y - this.origin.y) * T

        // Grid.
        const { x1, y1 } = this.extent()
        ctx.fillStyle = '#232427'
        ctx.fillRect(0, 0, px(x1), py(y1))
        ctx.strokeStyle = '#2c2d31'
        ctx.lineWidth = 1
        ctx.beginPath()
        for (let x = this.origin.x; x <= x1; x++) {
            ctx.moveTo(px(x), 0)
            ctx.lineTo(px(x), py(y1))
        }
        for (let y = this.origin.y; y <= y1; y++) {
            ctx.moveTo(0, py(y))
            ctx.lineTo(px(x1), py(y))
        }
        ctx.stroke()

        const order: Record<string, number> = { belt: 0, ug: 1, splitter: 2, pipe: 0, ptg: 1, machine: 3, inserter: 4, pole: 5 }
        for (const e of [...this.ents].sort((a, b) => order[a.kind] - order[b.kind])) {
            const x = px(e.x)
            const y = py(e.y)
            const w = e.w * T
            const h = e.h * T
            const cx = x + w / 2
            const cy = y + h / 2
            switch (e.kind) {
                case 'machine': {
                    ctx.fillStyle = '#4a4d52'
                    ctx.fillRect(x + 2, y + 2, w - 4, h - 4)
                    ctx.strokeStyle = '#8a8f96'
                    ctx.lineWidth = 2
                    ctx.strokeRect(x + 2, y + 2, w - 4, h - 4)
                    const out = GAME.recipes[e.item ?? '']?.out[0]?.id
                    if (!this.icon(out, cx, cy, Math.min(w, h) * 0.6)) {
                        ctx.fillStyle = '#ddd'
                        ctx.font = '10px sans-serif'
                        ctx.fillText(e.item ?? e.name, x + 4, cy)
                    }
                    break
                }
                case 'beacon':
                    ctx.fillStyle = '#33414f'
                    ctx.fillRect(x + 2, y + 2, w - 4, h - 4)
                    ctx.strokeStyle = '#6b8bab'
                    ctx.lineWidth = 2
                    ctx.strokeRect(x + 2, y + 2, w - 4, h - 4)
                    this.icon(e.modules?.name ?? e.name, x + w / 2, y + h / 2, 48)
                    break
                case 'belt':
                case 'ug': {
                    ctx.fillStyle = beltColor(e.name)
                    ctx.globalAlpha = 0.55
                    ctx.fillRect(x + 3, y + 3, w - 6, h - 6)
                    ctx.globalAlpha = 1
                    ctx.fillStyle = itemColor(e.item)
                    ctx.fillRect(x + 11, y + 11, w - 22, h - 22)
                    arrow(ctx, cx, cy, e.dir, 10, '#111')
                    if (e.kind === 'ug') {
                        ctx.strokeStyle = '#111'
                        ctx.lineWidth = 3
                        ctx.strokeRect(x + 4, y + 4, w - 8, h - 8)
                    }
                    break
                }
                case 'splitter':
                    ctx.fillStyle = beltColor(e.name)
                    ctx.fillRect(x + 2, y + 2, w - 4, h - 4)
                    arrow(ctx, cx, cy, e.dir, 10, '#111')
                    break
                case 'pipe':
                case 'ptg':
                    ctx.fillStyle = itemColor(e.item)
                    ctx.fillRect(x + 7, y + 7, w - 14, h - 14)
                    if (e.kind === 'ptg') {
                        ctx.strokeStyle = '#ddd'
                        ctx.lineWidth = 2
                        ctx.strokeRect(x + 5, y + 5, w - 10, h - 10)
                        arrow(ctx, cx, cy, e.dir, 8, '#ddd')
                    }
                    break
                case 'inserter': {
                    const c = e.name.startsWith('long') ? '#c0392b' : e.name.startsWith('bulk') ? '#3fae5a' : '#2e86c1'
                    ctx.fillStyle = c
                    ctx.fillRect(x + 8, y + 8, w - 16, h - 16)
                    // Direction points at the pickup; show the drop direction.
                    arrow(ctx, cx, cy, ((e.dir + 8) % 16) as Ent['dir'], 9, '#fff')
                    break
                }
                case 'pole':
                    ctx.fillStyle = '#8e5b32'
                    ctx.beginPath()
                    ctx.arc(cx, cy, 6, 0, Math.PI * 2)
                    ctx.fill()
                    break
            }
            if (e === this.hover) {
                ctx.strokeStyle = '#ffd34d'
                ctx.lineWidth = 2
                ctx.strokeRect(x + 1, y + 1, w - 2, h - 2)
            }
        }

        // Copper wires.
        const byId = new Map(this.ents.map((e) => [e.id, e]))
        ctx.strokeStyle = 'rgba(214, 140, 60, 0.7)'
        ctx.lineWidth = 1.5
        ctx.beginPath()
        for (const [a, b] of this.wires) {
            const ea = byId.get(a)
            const eb = byId.get(b)
            if (!ea || !eb) continue
            ctx.moveTo(px(ea.x) + (ea.w * T) / 2, py(ea.y) + (ea.h * T) / 2)
            ctx.lineTo(px(eb.x) + (eb.w * T) / 2, py(eb.y) + (eb.h * T) / 2)
        }
        ctx.stroke()

        // Tile numbers along the pinned edges, beyond the markers.
        if (this.frame) {
            const { side, ins, outs } = this.frame
            const first = side === 'N' || side === 'W'
            const [near, far] = first ? [ins, outs] : [outs, ins]
            const along = side === 'N' || side === 'S'
            const n = along ? x1 - this.origin.x : y1 - this.origin.y
            ctx.fillStyle = '#8a8d93'
            ctx.font = `${T * 0.4}px sans-serif`
            ctx.textAlign = 'center'
            ctx.textBaseline = 'middle'
            for (let i = 0; i < n; i++) {
                const c = (i + 0.5) * T
                for (const [on, at] of [
                    [near, -2.2 * T],
                    [far, (along ? py(y1) : px(x1)) + 2.2 * T],
                ] as const)
                    if (on) ctx.fillText(String(i + 1), along ? c : at, along ? at : c)
            }
        }

        // Input / output markers just outside the edge tile, on the side items cross.
        const ox: Record<number, number> = { 0: 0, 4: 1, 8: 0, 12: -1 }
        const oy: Record<number, number> = { 0: -1, 4: 0, 8: 1, 12: 0 }
        for (const m of this.marks) {
            const cx = (m.x + 0.5) * T
            const cy = (m.y + 0.5) * T
            const mx = cx + ox[m.dir] * T * 0.5
            const my = cy + oy[m.dir] * T * 0.5
            ctx.fillStyle = m.color
            ctx.beginPath()
            ctx.arc(mx, my, 7, 0, Math.PI * 2)
            ctx.fill()
            this.icon(m.label, cx + ox[m.dir] * T * 1.2, cy + oy[m.dir] * T * 1.2, 26)
        }
    }
}

function arrow(ctx: CanvasRenderingContext2D, cx: number, cy: number, dir: number, s: number, color: string) {
    ctx.save()
    ctx.translate(cx, cy)
    ctx.rotate((dir / 16) * Math.PI * 2)
    ctx.fillStyle = color
    ctx.beginPath()
    ctx.moveTo(0, -s / 2)
    ctx.lineTo(s / 2, s / 4)
    ctx.lineTo(-s / 2, s / 4)
    ctx.closePath()
    ctx.fill()
    ctx.restore()
}
