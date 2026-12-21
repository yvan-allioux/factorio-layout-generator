import type { BeltTier } from '../data/types.ts'
import type { Budget, Stage } from './budget.ts'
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
    /** net that could not be routed */
    net?: string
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
            // The splitter a branch starts from takes the tile beside the trunk.
            if (p.branch && p.branch.nx === x && p.branch.ny === y) return true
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

/** Reservation of a tile nothing may use. */
export const BLOCKED = '__blocked__'

const TURN = 0.4
const UG_PENALTY = 3
const PTG_PENALTY = 2
const BOUNDARY_BRANCH_PENALTY = 25
/** Cost of a tile taken from another net, and what each time that net was moved adds to it. */
const RIP_COST = 6
/** Search steps between two looks at the budget. */
const CHECK_EVERY = 512

export class Router {
    layout: Layout
    region: Region
    tier: BeltTier
    ptgMax: number
    private budget?: Budget
    private stage: Stage
    /** while looking for what blocks a net: the nets that may be moved, with their tile cost */
    private movable?: Map<string, number>
    private bestG: Float64Array
    private bestRun: Int32Array
    private run = 0
    private steps = 0

    constructor(layout: Layout, region: Region, tier: BeltTier, ptgMax: number, budget?: Budget, stage: Stage = 'last') {
        this.layout = layout
        this.region = region
        this.tier = tier
        this.ptgMax = ptgMax
        this.budget = budget
        this.stage = stage
        const states = (region.x1 - region.x0 + 1) * (region.y1 - region.y0 + 1) * 4
        this.bestG = new Float64Array(states)
        this.bestRun = new Int32Array(states)
    }

    private inRegion(x: number, y: number) {
        const r = this.region
        return x >= r.x0 && x <= r.x1 && y >= r.y0 && y <= r.y1
    }

    private canMove(owner: string | undefined) {
        return owner !== undefined && this.movable !== undefined && this.movable.has(owner)
    }

    private usable(x: number, y: number, net: string) {
        if (!this.inRegion(x, y)) return false
        if (!this.layout.isFree(x, y) && !this.canMove(this.layout.at(x, y)!.owner)) return false
        const res = this.layout.reserved.get(key(x, y))
        return res === undefined || res === net
    }

    /** A surface belt or underground end here would not receive items from anything else. */
    private beltOk(x: number, y: number, net: string) {
        if (!this.usable(x, y, net)) return false
        return !this.layout.hasFeeder(x, y) || (this.movable !== undefined && this.layout.feeders(x, y).every((e) => this.canMove(e.owner)))
    }

    private clash(x: number, y: number, fluid: string, sides: Dir[]) {
        if (!this.layout.fluidClash(x, y, fluid, sides)) return false
        return !this.movable || this.clashing(x, y, fluid, sides).some((o) => !this.canMove(o))
    }

    private clashing(x: number, y: number, fluid: string, sides: Dir[]) {
        return this.layout
            .facing(x, y)
            .filter((f) => f.fluid !== fluid && sides.includes(f.side))
            .map((f) => this.layout.ents.get(f.ent)?.owner)
    }

    private ugClear(x: number, y: number, d: Dir, k: number, kind: 'belt' | 'pipe') {
        const ugKind = kind === 'belt' ? 'ug' : 'ptg'
        for (let i = 0; i <= k; i++) {
            const tx = x + DX[d] * i
            const ty = y + DY[d] * i
            const span = this.layout.spanOwner(kind, d, tx, ty)
            if (span !== undefined && !this.canMove(span)) return false
            if (i > 0 && i < k) {
                const e = this.layout.at(tx, ty)
                if (e && e.kind === ugKind && isHorizontal(e.dir) === isHorizontal(d) && !this.canMove(e.owner)) return false
            }
        }
        return true
    }

    /**
     * Routes every net in order. A net with no way left looks for the cheapest path through
     * the belts and pipes of others; only those are taken out and queued again, and each
     * time a net is moved its tiles cost more, so two nets do not evict each other forever.
     */
    routeAll(nets: Net[]): RouteResult {
        const byId = new Map(nets.map((n) => [n.id, n]))
        const moved = new Map<string, number>()
        let movesLeft = nets.length * 2 + 4
        const queue = [...nets]
        while (queue.length) {
            const net = queue.shift()!
            for (let i = 0; i < net.sinks.length; ) {
                if (this.routeSink(net, i)) {
                    i++
                    continue
                }
                const failed = `${net.id} -> (${net.sinks[i].x},${net.sinks[i].y})`
                const blockers = this.stopped() ? [] : this.blockers(net, i, byId, moved)
                movesLeft -= blockers.length
                if (!blockers.length || movesLeft < 0) return { ok: false, failed, net: net.id }
                for (const id of blockers) {
                    moved.set(id, (moved.get(id) ?? 0) + 1)
                    this.layout.removeOwner(id)
                    // A net waiting its turn is routed whole then; it has nothing to queue twice.
                    if (!queue.some((n) => n.id === id)) queue.push(byId.get(id)!)
                }
            }
        }
        return { ok: true }
    }

    private stopped() {
        return this.budget !== undefined && this.budget.past(this.stage)
    }

    private routeSink(net: Net, i: number): boolean {
        const starts = net.fluid ? this.pipeStarts(net, net.sinks[i], i === 0) : this.beltStarts(net, net.sinks[i], i === 0)
        const end = this.search(starts, net.sinks[i], net, net.fluid ? 'pipe' : 'belt')
        if (!end) return false
        if (net.fluid) this.commitPipe(end, net)
        else this.commitBelt(end, net)
        return true
    }

    /** Nets in the way of the cheapest path to a sink; none when no path exists even without them. */
    private blockers(net: Net, i: number, byId: Map<string, Net>, moved: Map<string, number>): string[] {
        this.movable = new Map([...byId.keys()].filter((id) => id !== net.id).map((id) => [id, RIP_COST * (1 + (moved.get(id) ?? 0))]))
        const found = new Set<string>()
        const starts = net.fluid ? this.pipeStarts(net, net.sinks[i], i === 0) : this.beltStarts(net, net.sinks[i], i === 0)
        const end = this.search(starts, net.sinks[i], net, net.fluid ? 'pipe' : 'belt')
        if (end) {
            const { steps, origin } = this.chain(end)
            const L = this.layout
            const note = (owner: string | undefined) => {
                if (this.canMove(owner)) found.add(owner!)
            }
            const tile = (x: number, y: number, sides: Dir[]) => {
                note(L.at(x, y)?.owner)
                if (net.fluid) for (const o of this.clashing(x, y, net.item, sides)) note(o)
                else for (const e of L.feeders(x, y)) note(e.owner)
            }
            if (origin.branch) tile(origin.branch.nx, origin.branch.ny, DIRS)
            for (const s of steps) {
                const under = s.kind === 'ug' || s.kind === 'ptg'
                tile(s.x, s.y, under ? [opposite(s.dir)] : DIRS)
                if (!under) continue
                tile(s.ex!, s.ey!, [s.dir])
                const kind = s.kind === 'ug' ? 'belt' : 'pipe'
                const k = Math.abs(s.ex! - s.x) + Math.abs(s.ey! - s.y)
                for (let t = 0; t <= k; t++) {
                    const tx = s.x + DX[s.dir] * t
                    const ty = s.y + DY[s.dir] * t
                    note(L.spanOwner(kind, s.dir, tx, ty))
                    const e = L.at(tx, ty)
                    if (e && e.kind === s.kind && isHorizontal(e.dir) === isHorizontal(s.dir)) note(e.owner)
                }
            }
        }
        this.movable = undefined
        return [...found]
    }

    /** Extra cost of a tile that some other net would have to leave. */
    private moveCost(x: number, y: number) {
        if (!this.movable) return 0
        const e = this.layout.at(x, y)
        let cost = (e?.owner !== undefined && this.movable.get(e.owner)) || 0
        for (const f of this.layout.feeders(x, y)) cost += (f.owner !== undefined && f.owner !== e?.owner && this.movable.get(f.owner)) || 0
        return cost
    }

    /**
     * Routes the belt that carries two items, one per lane, into a block. It starts at a
     * merge tile with nothing behind it and a free tile on each side: two belts pointing in
     * from those sides side-load one item onto each lane.
     */
    routeMerge(job: MergeJob): MergePoint | undefined {
        // The merge nearly always ends up beside the block; the whole region is the last resort.
        for (const reach of [12, 40, Infinity]) {
            if (this.stopped()) return undefined
            const pt = this.mergeWithin(job, reach)
            if (pt) return pt
        }
        return undefined
    }

    private mergeWithin(job: MergeJob, reach: number): MergePoint | undefined {
        const starts: NodeRec[] = []
        const sink = job.sink
        const h = (x: number, y: number) => Math.abs(x - sink.x) + Math.abs(y - sink.y)
        const free = (x: number, y: number) => this.usable(x, y, job.id) && !this.layout.hasFeeder(x, y) && !this.layout.reserved.has(key(x, y))
        const { x0, x1, y0, y1 } = this.region
        for (let y = Math.max(y0, sink.y - reach); y <= Math.min(y1, sink.y + reach); y++)
            for (let x = Math.max(x0, sink.x - reach); x <= Math.min(x1, sink.x + reach); x++) {
                if (!(this.beltOk(x, y, job.id) && (!this.layout.reserved.has(key(x, y)) || (x === sink.x && y === sink.y)))) continue
                for (const d of DIRS) {
                    const sides = [cw(d), ccw(d)].map((sd) => ({ x: x + DX[sd], y: y + DY[sd] }))
                    if (!sides.every((t) => free(t.x, t.y))) continue
                    const bx = x - DX[d]
                    const by = y - DY[d]
                    const backRes = this.layout.reserved.get(key(bx, by))
                    if (backRes !== undefined && backRes !== BLOCKED) continue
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

    private beltStarts(net: Net, sink: Sink, first: boolean): NodeRec[] {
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
        return starts
    }

    private pipeStarts(net: Net, sink: Sink, first: boolean): NodeRec[] {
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
        return starts
    }

    private search(starts: NodeRec[], sink: Sink, net: Net, mode: 'belt' | 'pipe'): NodeRec | undefined {
        this.steps = 0
        const end = this.astar(starts, sink, net, mode)
        this.budget?.spend(this.steps % CHECK_EVERY)
        return end
    }

    /** A* over (tile, heading). Returns the terminal node, whose step reaches the sink. */
    private astar(starts: NodeRec[], sink: Sink, net: Net, mode: 'belt' | 'pipe'): NodeRec | undefined {
        const open = new Heap()
        const run = ++this.run
        const { bestG, bestRun } = this
        const { x0, y0, y1 } = this.region
        const rows = y1 - y0 + 1
        for (const s of starts) open.push(s)
        const hfun = (x: number, y: number) => Math.abs(x - sink.x) + Math.abs(y - sink.y)
        const fluid = net.item
        while (open.size > 0 && this.steps++ < 400000) {
            if (this.steps % CHECK_EVERY === 0) {
                this.budget?.spend(CHECK_EVERY)
                if (this.stopped()) return undefined
            }
            const n = open.pop()
            if (n.done) return n
            const sk = ((n.x - x0) * rows + n.y - y0) * 4 + n.h / 4
            if (bestRun[sk] === run && bestG[sk] <= n.g) continue
            bestRun[sk] = run
            bestG[sk] = n.g
            const here = this.moveCost(n.x, n.y)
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
                    const g = n.g + 1 + here + (d === n.h ? 0 : TURN)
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
                    const g = n.g + k + UG_PENALTY + here + this.moveCost(ex, ey)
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
                const plainOk = !this.clash(n.x, n.y, fluid, DIRS)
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
                        const g = n.g + 1 + here
                        open.push({ x: nx, y: ny, h: d, g, f: g + hfun(nx, ny), parent: n, step: { kind: 'pipe', x: n.x, y: n.y, dir: d } })
                    }
                }
                // Pipe-to-ground pair: normal side faces where we came from (the map edge,
                // for a raw input, where the player connects their own pipe).
                const d = n.h
                if (this.clash(n.x, n.y, fluid, [opposite(d)])) continue
                for (let k = 2; k <= this.ptgMax; k++) {
                    const ex = n.x + DX[d] * k
                    const ey = n.y + DY[d] * k
                    if (!this.inRegion(ex, ey)) break
                    if (!this.ugClear(n.x, n.y, d, k, 'pipe') || pathSpanClash(n.parent, n.x, n.y, d, k, 'ptg')) break
                    if (!this.usable(ex, ey, net.id) || onPath(n, ex, ey)) continue
                    if (this.clash(ex, ey, fluid, [d])) continue
                    const step: Step = { kind: 'ptg', x: n.x, y: n.y, dir: d, ex, ey }
                    const g = n.g + k + PTG_PENALTY + here + this.moveCost(ex, ey)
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
                L.addSpan('belt', s.dir, s.x, s.y, k, net.id)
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
                L.addSpan('pipe', s.dir, s.x, s.y, k, net.id)
            }
        }
    }
}
