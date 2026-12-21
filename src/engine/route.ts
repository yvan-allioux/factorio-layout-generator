import type { BeltTier } from '../data/types.ts'
import { type Dir, DIRS, DX, DY, E, cw, ccw, isHorizontal, key, opposite } from './geom.ts'
import type { Ent, Layout } from './grid.ts'

export interface Region {
    x0: number
    x1: number
    y0: number
    y1: number
}

export type Source =
    | { kind: 'port'; x: number; y: number; heading: Dir }
    /** `tile` is the user's pinned edge tile; `y` is that tile once the region is known */
    | { kind: 'boundary'; tile?: number; y?: number }

export interface Sink {
    x: number
    y: number
    /** belt: direction the last tile points; pipe: side the port lies on */
    dir: Dir
    /** feeder of a lane merge; its tile is only known once the merge belt is routed */
    merge?: { job: number; part: number }
}

export interface MergeJob {
    id: string
    item: string
    sink: Sink
    parts: { item: string; rate: number }[]
}

export interface MergePoint {
    x: number
    y: number
    dir: Dir
    /** feeder tiles on either side, and the tile behind that must stay belt-free */
    feeders: { x: number; y: number; dir: Dir }[]
    back: { x: number; y: number }
}

export interface Net {
    id: string
    item: string
    fluid: boolean
    rate: number
    source: Source
    sinks: Sink[]
}

export interface RouteResult {
    ok: boolean
    failed?: string
}

interface Step {
    kind: 'belt' | 'ug' | 'pipe' | 'ptg'
    x: number
    y: number
    dir: Dir
    /** underground exit tile */
    ex?: number
    ey?: number
}

interface NodeRec {
    x: number
    y: number
    h: Dir
    g: number
    f: number
    parent?: NodeRec
    step?: Step
    /** splitter branch origin (belt entity replaced) */
    branch?: { ent: Ent; nx: number; ny: number; d: Dir }
    /** start tile fed by its own block port */
    portStart?: boolean
    /** complete path; returned when popped so the cheapest one wins */
    done?: boolean
    /** first belt must point this way (lane-merge tile) */
    force?: Dir
}

/** Binary heap on f. */
class Heap {
    private a: NodeRec[] = []
    get size() {
        return this.a.length
    }
    push(n: NodeRec) {
        const a = this.a
        a.push(n)
        let i = a.length - 1
        while (i > 0) {
            const p = (i - 1) >> 1
            if (a[p].f <= a[i].f) break
            ;[a[p], a[i]] = [a[i], a[p]]
            i = p
        }
    }
    pop(): NodeRec {
        const a = this.a
        const top = a[0]
        const last = a.pop()!
        if (a.length) {
            a[0] = last
            let i = 0
            for (;;) {
                const l = i * 2 + 1
                const r = l + 1
                let m = i
                if (l < a.length && a[l].f < a[m].f) m = l
                if (r < a.length && a[r].f < a[m].f) m = r
                if (m === i) break
                ;[a[m], a[i]] = [a[i], a[m]]
                i = m
            }
        }
        return top
    }
}

/** Whether a tile is already used by the partial path ending at `n`, including underground exits. */
function onPath(n: NodeRec | undefined, x: number, y: number): boolean {
    for (let p = n; p; p = p.parent) {
        const s = p.step
        if (!s) {
            if (p.x === x && p.y === y && p.portStart) return true
            continue
        }
        if (s.x === x && s.y === y) return true
        if (s.ex === x && s.ey === y) return true
    }
    return false
}

/**
 * Whether an underground from (x,y) over k tiles along d would overlap one of the partial
 * path's own undergrounds on the same line; the layout only knows committed spans, and two
 * overlapping spans on one axis pair up wrongly in game.
 */
function pathSpanClash(n: NodeRec | undefined, x: number, y: number, d: Dir, k: number, kind: 'ug' | 'ptg'): boolean {
    const horiz = isHorizontal(d)
    const a0 = horiz ? x : y
    const a1 = a0 + (horiz ? DX[d] : DY[d]) * k
    const lo = Math.min(a0, a1)
    const hi = Math.max(a0, a1)
    for (let p = n; p; p = p.parent) {
        const s = p.step
        if (!s || s.kind !== kind || isHorizontal(s.dir) !== horiz) continue
        if (horiz ? s.y !== y : s.x !== x) continue
        const b0 = horiz ? s.x : s.y
        const b1 = horiz ? s.ex! : s.ey!
        if (Math.max(lo, Math.min(b0, b1)) <= Math.min(hi, Math.max(b0, b1))) return true
    }
    return false
}

const TURN = 0.4
const UG_PENALTY = 3
const PTG_PENALTY = 2
const BOUNDARY_BRANCH_PENALTY = 25

export class Router {
    layout: Layout
    region: Region
    tier: BeltTier
    ptgMax: number

    constructor(layout: Layout, region: Region, tier: BeltTier, ptgMax: number) {
        this.layout = layout
        this.region = region
        this.tier = tier
        this.ptgMax = ptgMax
    }

    private inRegion(x: number, y: number) {
        const r = this.region
        return x >= r.x0 && x <= r.x1 && y >= r.y0 && y <= r.y1
    }

    private usable(x: number, y: number, net: string) {
        if (!this.inRegion(x, y) || !this.layout.isFree(x, y)) return false
        const res = this.layout.reserved.get(key(x, y))
        return res === undefined || res === net
    }

    /** A surface belt or underground end here would not receive items from anything else. */
    private beltOk(x: number, y: number, net: string) {
        return this.usable(x, y, net) && this.layout.feeders(x, y).length === 0
    }

    private ugClear(x: number, y: number, d: Dir, k: number, kind: 'belt' | 'pipe') {
        for (let i = 0; i <= k; i++) {
            const tx = x + DX[d] * i
            const ty = y + DY[d] * i
            if (this.layout.inSpan(kind, d, tx, ty)) return false
            if (i > 0 && i < k) {
                const e = this.layout.at(tx, ty)
                const ugKind = kind === 'belt' ? 'ug' : 'ptg'
                if (e && e.kind === ugKind && isHorizontal(e.dir) === isHorizontal(d)) return false
            }
        }
        return true
    }

    routeNet(net: Net): RouteResult {
        for (let i = 0; i < net.sinks.length; i++) {
            const ok = net.fluid ? this.routePipe(net, net.sinks[i], i === 0) : this.routeBelt(net, net.sinks[i], i === 0)
            if (!ok) return { ok: false, failed: `${net.id} -> (${net.sinks[i].x},${net.sinks[i].y})` }
        }
        return { ok: true }
    }

    /**
     * Routes the belt that carries two items, one per lane, into a block. It starts at a
     * merge tile with nothing behind it and a free tile on each side: two belts pointing in
     * from those sides side-load one item onto each lane.
     */
    routeMerge(job: MergeJob): MergePoint | undefined {
        const starts: NodeRec[] = []
        const sink = job.sink
        const h = (x: number, y: number) => Math.abs(x - sink.x) + Math.abs(y - sink.y)
        const free = (x: number, y: number) => this.usable(x, y, job.id) && this.layout.feeders(x, y).length === 0 && !this.layout.reserved.has(key(x, y))
        for (let y = this.region.y0; y <= this.region.y1; y++)
            for (let x = this.region.x0; x <= this.region.x1; x++) {
                if (!(this.beltOk(x, y, job.id) && (!this.layout.reserved.has(key(x, y)) || (x === sink.x && y === sink.y)))) continue
                for (const d of DIRS) {
                    const sides = [cw(d), ccw(d)].map((sd) => ({ x: x + DX[sd], y: y + DY[sd] }))
                    if (!sides.every((t) => free(t.x, t.y))) continue
                    const bx = x - DX[d]
                    const by = y - DY[d]
                    const backRes = this.layout.reserved.get(key(bx, by))
                    if (backRes !== undefined && backRes !== '__blocked__') continue
                    // A little cost per start keeps merges off the region edge, where a feeder
                    // would have no room to arrive.
                    const edge = x === this.region.x0 ? 2 : 0
                    starts.push({ x, y, h: d, g: edge, f: edge + h(x, y), force: d })
                }
            }
        const net: Net = { id: job.id, item: job.item, fluid: false, rate: 0, source: { kind: 'boundary' }, sinks: [sink] }
        const end = this.search(starts, sink, net, 'belt')
        if (!end) return undefined
        const { origin } = this.chain(end)
        const d = origin.force!
        this.commitBelt(end, net)
        return {
            x: origin.x,
            y: origin.y,
            dir: d,
            feeders: [cw(d), ccw(d)].map((sd) => ({ x: origin.x + DX[sd], y: origin.y + DY[sd], dir: opposite(sd) })),
            back: { x: origin.x - DX[d], y: origin.y - DY[d] },
        }
    }

    private routeBelt(net: Net, sink: Sink, first: boolean): boolean {
        const starts: NodeRec[] = []
        const h = (x: number, y: number) => Math.abs(x - sink.x) + Math.abs(y - sink.y)
        const pin = net.source.kind === 'boundary' ? net.source.y : undefined
        const boundaryStarts = (penalty: number) => {
            for (let y = this.region.y0; y <= this.region.y1; y++)
                if ((pin === undefined || y === pin) && this.beltOk(this.region.x0, y, net.id))
                    starts.push({ x: this.region.x0, y, h: E, g: penalty, f: penalty + h(this.region.x0, y) })
        }
        if (first) {
            if (net.source.kind === 'port') {
                const s = net.source
                starts.push({ x: s.x, y: s.y, h: s.heading, g: 0, f: h(s.x, s.y), portStart: true })
            } else boundaryStarts(0)
        } else {
            for (const ent of this.layout.ents.values()) {
                if (ent.owner !== net.id || ent.kind !== 'belt') continue
                const d = ent.dir
                const fed = this.layout.feeders(ent.x, ent.y)
                // Straight segment only: fed from directly behind by one entity.
                if (fed.length !== 1) continue
                const f = fed[0]
                const behindX = ent.x - DX[d]
                const behindY = ent.y - DY[d]
                const fromBehind =
                    f.dir === d &&
                    behindX >= f.x &&
                    behindX < f.x + f.w &&
                    behindY >= f.y &&
                    behindY < f.y + f.h
                if (!fromBehind) continue
                for (const sd of [cw(d), ccw(d)]) {
                    const nx = ent.x + DX[sd]
                    const ny = ent.y + DY[sd]
                    if (!this.beltOk(nx, ny, net.id)) continue
                    const bx = nx + DX[d]
                    const by = ny + DY[d]
                    if (!this.inRegion(bx, by)) continue
                    starts.push({ x: bx, y: by, h: d, g: 2, f: 2 + h(bx, by), branch: { ent, nx, ny, d } })
                }
            }
            // A pinned input has exactly one entry: later sinks branch off its trunk.
            if (net.source.kind === 'boundary' && pin === undefined) boundaryStarts(BOUNDARY_BRANCH_PENALTY)
        }
        const end = this.search(starts, sink, net, 'belt')
        if (!end) return false
        this.commitBelt(end, net)
        return true
    }

    private routePipe(net: Net, sink: Sink, first: boolean): boolean {
        const starts: NodeRec[] = []
        const h = (x: number, y: number) => Math.abs(x - sink.x) + Math.abs(y - sink.y)
        const anchors: { x: number; y: number }[] = []
        if (first && net.source.kind === 'port') {
            const s = net.source
            starts.push({ x: s.x, y: s.y, h: s.heading, g: 0, f: h(s.x, s.y) })
        }
        if (!first) {
            for (const ent of this.layout.ents.values())
                if (ent.owner === net.id && ent.kind === 'pipe') anchors.push({ x: ent.x, y: ent.y })
        }
        for (const a of anchors)
            for (const d of DIRS) {
                const x = a.x + DX[d]
                const y = a.y + DY[d]
                if (this.usable(x, y, net.id)) starts.push({ x, y, h: d, g: 1, f: 1 + h(x, y) })
            }
        if (net.source.kind === 'boundary' && (first || anchors.length === 0)) {
            const pin = net.source.y
            for (let y = this.region.y0; y <= this.region.y1; y++)
                if ((pin === undefined || y === pin) && this.usable(this.region.x0, y, net.id))
                    starts.push({ x: this.region.x0, y, h: E, g: 0, f: h(this.region.x0, y) })
        }
        const end = this.search(starts, sink, net, 'pipe')
        if (!end) return false
        this.commitPipe(end, net)
        return true
    }

    /** A* over (tile, heading). Returns the terminal node, whose step reaches the sink. */
    private search(starts: NodeRec[], sink: Sink, net: Net, mode: 'belt' | 'pipe'): NodeRec | undefined {
        const open = new Heap()
        const best = new Map<string, number>()
        for (const s of starts) open.push(s)
        const hfun = (x: number, y: number) => Math.abs(x - sink.x) + Math.abs(y - sink.y)
        const fluid = net.item
        let guard = 0
        while (open.size > 0 && guard++ < 400000) {
            const n = open.pop()
            if (n.done) return n
            const sk = `${n.x},${n.y},${n.h}`
            const seen = best.get(sk)
            if (seen !== undefined && seen <= n.g) continue
            best.set(sk, n.g)
            const atSink = n.x === sink.x && n.y === sink.y

            if (mode === 'belt') {
                if (!(n.portStart ? this.usable(n.x, n.y, net.id) : this.beltOk(n.x, n.y, net.id))) continue
                if (onPath(n.parent, n.x, n.y)) continue
                if (atSink) {
                    if (n.h === opposite(sink.dir)) continue
                    if (n.force !== undefined && n.force !== sink.dir) continue
                    open.push({ ...n, step: { kind: 'belt', x: n.x, y: n.y, dir: sink.dir }, parent: n, done: true })
                    continue
                }
                for (const d of DIRS) {
                    if (d === opposite(n.h)) continue
                    if (n.force !== undefined && d !== n.force) continue
                    const nx = n.x + DX[d]
                    const ny = n.y + DY[d]
                    if (!this.inRegion(nx, ny)) continue
                    const g = n.g + 1 + (d === n.h ? 0 : TURN)
                    open.push({ x: nx, y: ny, h: d, g, f: g + hfun(nx, ny), parent: n, step: { kind: 'belt', x: n.x, y: n.y, dir: d } })
                }
                // Side-loading into an underground entrance fills one lane only; keep the
                // merge tile a plain belt.
                if (n.force !== undefined) continue
                // Underground: entrance here, along the current heading.
                const d = n.h
                for (let k = 2; k <= this.tier.ugMax; k++) {
                    const ex = n.x + DX[d] * k
                    const ey = n.y + DY[d] * k
                    if (!this.inRegion(ex, ey)) break
                    if (!this.beltOk(ex, ey, net.id) || onPath(n, ex, ey)) continue
                    if (!this.ugClear(n.x, n.y, d, k, 'belt') || pathSpanClash(n.parent, n.x, n.y, d, k, 'ug')) break
                    const step: Step = { kind: 'ug', x: n.x, y: n.y, dir: d, ex, ey }
                    const g = n.g + k + UG_PENALTY
                    if (ex === sink.x && ey === sink.y) {
                        if (d === sink.dir) open.push({ x: ex, y: ey, h: d, g, f: g, parent: n, step, done: true })
                        continue
                    }
                    const nx = ex + DX[d]
                    const ny = ey + DY[d]
                    if (!this.inRegion(nx, ny)) continue
                    open.push({ x: nx, y: ny, h: d, g, f: g + hfun(nx, ny), parent: n, step })
                }
            } else {
                if (!this.usable(n.x, n.y, net.id)) continue
                if (onPath(n.parent, n.x, n.y)) continue
                const plainOk = !this.layout.fluidClash(n.x, n.y, fluid, DIRS)
                if (atSink && plainOk) {
                    open.push({ ...n, step: { kind: 'pipe', x: n.x, y: n.y, dir: n.h }, parent: n, done: true })
                    continue
                }
                if (plainOk) {
                    for (const d of DIRS) {
                        if (d === opposite(n.h)) continue
                        const nx = n.x + DX[d]
                        const ny = n.y + DY[d]
                        if (!this.inRegion(nx, ny)) continue
                        const g = n.g + 1
                        open.push({ x: nx, y: ny, h: d, g, f: g + hfun(nx, ny), parent: n, step: { kind: 'pipe', x: n.x, y: n.y, dir: d } })
                    }
                }
                // Pipe-to-ground pair: normal side faces where we came from (the map edge,
                // for a raw input, where the player connects their own pipe).
                const d = n.h
                if (this.layout.fluidClash(n.x, n.y, fluid, [opposite(d)])) continue
                for (let k = 2; k <= this.ptgMax; k++) {
                    const ex = n.x + DX[d] * k
                    const ey = n.y + DY[d] * k
                    if (!this.inRegion(ex, ey)) break
                    if (!this.ugClear(n.x, n.y, d, k, 'pipe') || pathSpanClash(n.parent, n.x, n.y, d, k, 'ptg')) break
                    if (!this.usable(ex, ey, net.id) || onPath(n, ex, ey)) continue
                    if (this.layout.fluidClash(ex, ey, fluid, [d])) continue
                    const step: Step = { kind: 'ptg', x: n.x, y: n.y, dir: d, ex, ey }
                    const g = n.g + k + PTG_PENALTY
                    if (ex === sink.x && ey === sink.y) {
                        if (d === sink.dir) open.push({ x: ex, y: ey, h: d, g, f: g, parent: n, step, done: true })
                        continue
                    }
                    const nx = ex + DX[d]
                    const ny = ey + DY[d]
                    if (!this.inRegion(nx, ny)) continue
                    open.push({ x: nx, y: ny, h: d, g, f: g + hfun(nx, ny), parent: n, step })
                }
            }
        }
        return undefined
    }

    private chain(end: NodeRec): { steps: Step[]; origin: NodeRec } {
        const steps: Step[] = []
        let n: NodeRec | undefined = end
        let origin = end
        while (n) {
            if (n.step) steps.push(n.step)
            origin = n
            n = n.parent
        }
        steps.reverse()
        return { steps, origin }
    }

    private commitBelt(end: NodeRec, net: Net) {
        const { steps, origin } = this.chain(end)
        const L = this.layout
        if (origin.branch) {
            const { ent, nx, ny, d } = origin.branch
            L.remove(ent.id)
            const horiz = isHorizontal(d)
            L.add({
                name: this.tier.splitter,
                kind: 'splitter',
                x: Math.min(ent.x, nx),
                y: Math.min(ent.y, ny),
                w: horiz ? 1 : 2,
                h: horiz ? 2 : 1,
                dir: d,
                owner: net.id,
                item: net.item,
            })
        }
        for (const s of steps) {
            if (s.kind === 'belt') {
                L.add({ name: this.tier.belt, kind: 'belt', x: s.x, y: s.y, w: 1, h: 1, dir: s.dir, owner: net.id, item: net.item })
            } else {
                const k = Math.abs(s.ex! - s.x) + Math.abs(s.ey! - s.y)
                L.add({ name: this.tier.underground, kind: 'ug', ugType: 'input', x: s.x, y: s.y, w: 1, h: 1, dir: s.dir, owner: net.id, item: net.item })
                L.add({ name: this.tier.underground, kind: 'ug', ugType: 'output', x: s.ex!, y: s.ey!, w: 1, h: 1, dir: s.dir, owner: net.id, item: net.item })
                L.addSpan('belt', s.dir, s.x, s.y, k)
            }
        }
    }

    private commitPipe(end: NodeRec, net: Net) {
        const { steps } = this.chain(end)
        const L = this.layout
        for (const s of steps) {
            if (s.kind === 'pipe') {
                L.add({ name: 'pipe', kind: 'pipe', x: s.x, y: s.y, w: 1, h: 1, dir: 0, owner: net.id, item: net.item })
            } else {
                const k = Math.abs(s.ex! - s.x) + Math.abs(s.ey! - s.y)
                L.add({ name: 'pipe-to-ground', kind: 'ptg', x: s.x, y: s.y, w: 1, h: 1, dir: opposite(s.dir), owner: net.id, item: net.item })
                L.add({ name: 'pipe-to-ground', kind: 'ptg', x: s.ex!, y: s.ey!, w: 1, h: 1, dir: s.dir, owner: net.id, item: net.item })
                L.addSpan('pipe', s.dir, s.x, s.y, k)
            }
        }
    }
}
