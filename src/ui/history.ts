/** A layout that became the best one, `t` ms of compute time after the search began. */
export interface Step {
    t: number
    width: number
    height: number
    entities: number
    /** what the search makes small, see resultScore */
    score: number
}

/** The step in force at time `t`, or the first one before that. */
export const stepAt = (steps: Step[], t: number) => Math.max(0, steps.filter((s) => s.t <= t).length - 1)

/** Two or three round values that take in `lo` to `hi`. */
export function ticks(lo: number, hi: number): number[] {
    const span = Math.max(hi - lo, Math.abs(hi) * 0.02, 1e-9)
    const power = 10 ** Math.floor(Math.log10(span))
    for (const step of [0.5, 1, 2, 2.5, 5, 10, 20].map((k) => k * power)) {
        const from = Math.floor(lo / step + 1e-9)
        const n = Math.max(1, Math.ceil(hi / step - 1e-9) - from)
        if (n <= 2) return Array.from({ length: n + 1 }, (_, i) => +((from + i) * step).toPrecision(12))
    }
    return [lo, hi]
}

const TIME_STEPS = [0.5, 1, 2, 5, 10, 15, 30, 60, 120, 300, 600, 1200, 3600]

/** Round times in seconds from 0 up to `end`, four at most. */
export function timeTicks(end: number): number[] {
    const step = TIME_STEPS.find((k) => end / k < 4) ?? end
    return Array.from({ length: Math.floor(end / step) + 1 }, (_, i) => i * step)
}

export const clock = (s: number) => (s < 120 ? `${+s.toFixed(1)} s` : `${Math.floor(s / 60)} min${Math.round(s % 60) ? ` ${Math.round(s % 60)} s` : ''}`)

/** Stairs: each value holds until a better layout replaces it. */
export const stairs = (points: { x: number; y: number }[], end: number) =>
    points.map((p, i) => (i ? `H${p.x.toFixed(1)}V${p.y.toFixed(1)}` : `M${p.x.toFixed(1)} ${p.y.toFixed(1)}`)).join('') + `H${end.toFixed(1)}`

/** Change from `a` to `b`, with a real minus sign. */
export function change(a: number, b: number) {
    const p = Math.round((b / a - 1) * 1000) / 10
    return p === 0 ? '±0 %' : `${p < 0 ? '−' : '+'}${Math.abs(p)} %`
}

const num = (v: number) => v.toLocaleString('en-US', { maximumFractionDigits: 1 })

const METRICS: { label: string; help: string; of: (s: Step, first: Step) => number }[] = [
    { label: 'Size (tiles)', help: 'Width times height of the blueprint', of: (s) => s.width * s.height },
    { label: 'Entities', help: 'Everything placed: machines, belts, pipes, inserters and poles. Can go up for a moment when a smaller layout needs more belts.', of: (s) => s.entities },
    { label: 'Score (first = 100)', help: 'What the search makes small: the size and shape first, then the length of the belts and pipes, or the size alone with “Smallest size at any cost”. The only one that never goes up.', of: (s, first) => (s.score / first.score) * 100 },
]

const W = 268
const PLOT = { x0: 38, x1: W - 8, y0: 7, h: 40 }
const AXIS = 16

const STORE = 'flg-history'

/**
 * Small charts of how the best layout improves while a search runs, over the drawing, shown and
 * hidden with a button. One chart per measure, on the same time axis.
 */
export class History {
    private steps: Step[] = []
    private end = 0
    private table = false
    private rows = ''
    /** step under the pointer or picked with the arrow keys */
    private picked?: number
    private timer?: number
    private button: HTMLButtonElement
    private panel: HTMLElement
    private elapsed: () => number

    /** `elapsed` tells the compute time so far, in ms. */
    constructor(button: HTMLButtonElement, panel: HTMLElement, elapsed: () => number) {
        this.button = button
        this.panel = panel
        this.elapsed = elapsed
        button.addEventListener('click', () => this.show(!!panel.hidden))
        panel.innerHTML =
            '<div class="history-head"><span>Improvement over time</span><button type="button" class="link"></button></div>' +
            '<p class="history-empty">Waiting for a first layout…</p>' +
            `<div class="history-charts" tabindex="0" role="img">${METRICS.map((m) => `<div class="history-metric" title="${m.help}"><span>${m.label}</span><span class="now"></span></div><div class="plot"></div>`).join('')}</div>` +
            '<table class="history-table"></table><div class="history-tip"></div>'
        const charts = this.part('.history-charts')
        this.toggle.addEventListener('click', () => {
            this.table = !this.table
            this.picked = undefined
            this.draw()
        })
        charts.addEventListener('pointermove', (e) => {
            const plot = charts.querySelector('svg')?.getBoundingClientRect()
            if (!plot || !this.steps.length) return
            const share = (e.clientX - plot.left - PLOT.x0) / (PLOT.x1 - PLOT.x0)
            this.pick(stepAt(this.steps, share * this.end))
        })
        charts.addEventListener('pointerleave', () => this.pick(undefined))
        charts.addEventListener('blur', () => this.pick(undefined))
        charts.addEventListener('keydown', (e) => {
            const d = e.key === 'ArrowLeft' ? -1 : e.key === 'ArrowRight' ? 1 : 0
            if (!d || !this.steps.length) return
            e.preventDefault()
            const last = this.steps.length - 1
            this.pick(Math.max(0, Math.min(last, (this.picked ?? last + (d < 0 ? 1 : 0)) + d)))
        })
        this.show(localStorage.getItem(STORE) === '1')
    }

    private part(selector: string) {
        return this.panel.querySelector<HTMLElement>(selector)!
    }

    private get toggle() {
        return this.part('.history-head button')
    }

    private show(on: boolean) {
        this.panel.hidden = !on
        this.button.setAttribute('aria-pressed', String(on))
        localStorage.setItem(STORE, on ? '1' : '0')
        this.draw()
    }

    /** Forgets the search before. */
    clear() {
        this.steps = []
        this.picked = undefined
        this.end = 0
        this.draw()
    }

    add(step: Step) {
        // A layout with errors has no score to compare.
        if (!Number.isFinite(step.score)) return
        this.steps.push(step)
        this.draw()
    }

    /** While a search runs the lines go on to the right even when nothing better turns up. */
    set running(on: boolean) {
        if (on === (this.timer !== undefined)) return
        clearInterval(this.timer)
        this.timer = on ? window.setInterval(() => this.draw(), 250) : undefined
        this.draw()
    }

    private pick(i?: number) {
        if (i === this.picked) return
        this.picked = i
        this.draw()
    }

    private draw() {
        if (this.panel.hidden) return
        const { steps } = this
        const charts = this.part('.history-charts')
        this.end = Math.max(this.elapsed(), steps.at(-1)?.t ?? 0, 1)
        this.toggle.textContent = this.table ? 'Charts' : 'Table'
        this.toggle.hidden = !steps.length
        this.part('.history-empty').hidden = !!steps.length
        charts.hidden = !steps.length || this.table
        this.part('.history-table').hidden = !steps.length || !this.table
        if (steps.length && this.table) this.drawTable()
        else if (steps.length) {
            // Only the parts that change are replaced, or the help on the names would never show.
            METRICS.forEach((m, i) => {
                const values = steps.map((s) => m.of(s, steps[0]))
                const now = values[values.length - 1]
                charts.querySelectorAll('.now')[i].innerHTML = `<strong>${num(now)}</strong> ${steps.length > 1 ? change(values[0], now) : ''}`
                charts.querySelectorAll('.plot')[i].innerHTML = this.plot(values, i === METRICS.length - 1)
            })
            const [first, last] = [steps[0], steps[steps.length - 1]]
            charts.setAttribute('aria-label', `${METRICS.map((m) => `${m.label}: ${num(m.of(last, first))}, ${change(m.of(first, first), m.of(last, first))}`).join('; ')}. Arrow keys go through the ${steps.length} improvements.`)
        }
        this.drawTip()
    }

    private plot(values: number[], withAxis: boolean) {
        const { steps } = this
        const now = values[values.length - 1]
        const ys = ticks(Math.min(...values), Math.max(...values))
        const [lo, hi] = [ys[0], ys[ys.length - 1]]
        const x = (t: number) => PLOT.x0 + (t / this.end) * (PLOT.x1 - PLOT.x0)
        const y = (v: number) => PLOT.y0 + ((hi - v) / (hi - lo)) * PLOT.h
        const bottom = PLOT.y0 + PLOT.h
        const grid = ys.map((v) => `<line class="grid" x1="${PLOT.x0}" x2="${PLOT.x1}" y1="${y(v)}" y2="${y(v)}"/><text x="${PLOT.x0 - 6}" y="${y(v) + 3.5}" text-anchor="end">${num(v)}</text>`).join('')
        const times = withAxis
            ? timeTicks(this.end / 1000)
                  .map((s) => ({ s, at: x(s * 1000) }))
                  .map(({ s, at }) => `<text x="${at}" y="${bottom + AXIS - 2}" text-anchor="${at > W - 24 ? 'end' : 'middle'}">${clock(s)}</text>`)
                  .join('')
            : ''
        const i = this.picked
        const at = i === undefined ? { x: x(this.end), y: y(now) } : { x: x(steps[i].t), y: y(values[i]) }
        const cross = i === undefined ? '' : `<line class="cross" x1="${at.x}" x2="${at.x}" y1="${PLOT.y0 - 4}" y2="${bottom}"/>`
        const path = stairs(steps.map((s, k) => ({ x: x(s.t), y: y(values[k]) })), x(this.end))
        return (
            `<svg aria-hidden="true" width="${W}" height="${bottom + (withAxis ? AXIS : 6)}">${grid}${times}${cross}<path class="line" d="${path}"/><circle class="dot" cx="${at.x}" cy="${at.y}" r="4"/></svg>`
        )
    }

    private drawTable() {
        const [first] = this.steps
        const rows = this.steps.map((s) => `<tr><td>${clock(s.t / 1000)}</td><td class="num">${s.width} × ${s.height}</td>${METRICS.map((m) => `<td class="num">${num(m.of(s, first))}</td>`).join('')}</tr>`)
        const html = `<tr><th>Time</th><th>Tiles</th><th>Size</th><th>Entities</th><th>Score</th></tr>${rows.reverse().join('')}`
        // Redrawn on a timer: left alone when nothing is new, so it can be scrolled and copied.
        if (this.rows !== html) this.part('.history-table').innerHTML = this.rows = html
    }

    private drawTip() {
        const tip = this.part('.history-tip')
        // Always there, so that the panel does not change height under the pointer.
        const s = this.steps[this.picked ?? this.steps.length - 1]
        tip.hidden = !s || this.table
        if (!s) return
        const [first] = this.steps
        tip.innerHTML = `<span>${clock(s.t / 1000)}</span><strong>${s.width} × ${s.height}</strong><strong>${num(s.entities)}</strong><span>entities</span><strong>${num(METRICS[2].of(s, first))}</strong><span>score</span>`
    }
}
