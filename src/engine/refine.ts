import type { BeltTier, GameData } from '../data/types.ts'
import type { Block } from './block.ts'
import type { Budget } from './budget.ts'
import type { Layout, Piece } from './grid.ts'
import { type Net, type Region, Router } from './route.ts'
import { validate } from './validate.ts'

/** Belts and pipes of the routed nets, in tiles, undergrounds and splitters costing a little more. */
export const wiring = (layout: Layout) => {
    let n = layout.buried()
    for (const e of layout.ents.values()) if (e.owner?.startsWith('net:')) n += COST[e.kind] ?? 0
    return n
}

/** What one entity adds on top of the underground tiles, whose two ends are already counted there. */
const COST: Partial<Record<string, number>> = { belt: 1, pipe: 1, splitter: 3, ug: 1, ptg: 0.5 }

const pieceLength = (p: Piece) => p.ents.reduce((a, e) => a + (COST[e.kind] ?? 0), p.spans.length)

/** Block ports that must be joined, whatever the blocks' positions. */
export interface Link {
    ends: { block: number; x: number; y: number }[]
    /** raw input: comes from the west edge, at these tiles when it is pinned */
    raw: boolean
    /** product: goes to these tiles on the east edge */
    exit?: boolean
    item: string
}

export function linksOf(blocks: Block[], data: GameData, exits: Record<string, unknown>): Link[] {
    const outs = new Map<string, { block: number; x: number; y: number; src?: string }[]>()
    const ins = new Map<string, { block: number; x: number; y: number; src?: string }[]>()
    const put = <T>(m: Map<string, T[]>, k: string, v: T) => m.set(k, [...(m.get(k) ?? []), v])
    blocks.forEach((b, block) => {
        for (const p of b.ports)
            if (p.parts) for (const part of p.parts) put(ins, part.item, { block, x: p.x, y: p.y, src: part.src })
            else put(p.role === 'out' ? outs : ins, p.item, { block, x: p.x, y: p.y, src: p.src })
    })
    const links: Link[] = []
    for (const [item, sinks] of ins) {
        const from = outs.get(item) ?? []
        if (!from.length) links.push({ item, raw: true, ends: sinks })
        else if (data.items[item]?.fluid || from.length === 1) links.push({ item, raw: false, ends: [...from, ...sinks] })
        else for (const o of from) links.push({ item, raw: false, ends: [o, ...sinks.filter((k) => k.src === o.src)] })
    }
    for (const item of Object.keys(exits)) {
        const ends = blocks.flatMap((b, block) =>
            b.finalRow !== undefined && [...b.spec.mainOut, ...b.spec.mainFluidOut][0].id === item ? [{ block, x: b.w, y: b.finalRow }] : [],
        )
        links.push({ item, raw: false, exit: true, ends })
    }
    return links
}

/** Length the nets need at least for these block positions: half the outline of each one's ends. */
export function estimate(
    links: Link[],
    pos: { dx: number; dy: number }[],
    { x0, x1 }: Region,
    entry: (item: string) => number | undefined,
    exits: (item: string) => number[],
) {
    let total = 0
    for (const l of links) {
        let [ax, bx, ay, by] = [Infinity, -Infinity, Infinity, -Infinity]
        const add = (x: number, y: number) => {
            ax = Math.min(ax, x)
            bx = Math.max(bx, x)
            ay = Math.min(ay, y)
            by = Math.max(by, y)
        }
        for (const e of l.ends) add(pos[e.block].dx + e.x, pos[e.block].dy + e.y)
        if (l.raw) add(x0, entry(l.item) ?? ay)
        if (l.exit) for (const y of exits(l.item)) add(x1, y)
        total += bx - ax + (by - ay)
    }
    return total
}

export interface Routing {
    layout: Layout
    nets: Net[]
    region: Region
}

export interface RefineEnv {
    belt: BeltTier
    data: GameData
    budget: Budget
    /** told of better layouts while the search goes on */
    progress: { tick(): void }
}

/** Router confined to what the layout already covers, so refining never makes it larger. */
function within({ layout, region }: Routing, env: RefineEnv) {
    const b = layout.bounds()
    const r = { x0: region.x0, x1: Math.min(region.x1, b.x1), y0: Math.max(region.y0, b.y0), y1: Math.min(region.y1, b.y1) }
    return new Router(layout, r, env.belt, env.data.ptgMax, env.budget, 'improve')
}

/** Belts can side-load each other in ways only the validator sees. */
const sound = (layout: Layout, region: Region, env: RefineEnv) =>
    validate(layout, { ugMax: env.belt.ugMax, ptgMax: env.data.ptgMax, x0: region.x0 }).errors.length === 0

function putBack(layout: Layout, pieces: Piece[]) {
    for (const p of pieces) layout.removeOwner(p.owner)
    for (const p of pieces) layout.restore(p)
}

/**
 * Routes each net again now that all the others are in place, and keeps the shorter path: a net
 * routed early went round belts that have been moved since. Returns a new layout.
 */
export function polish(r: Routing, env: RefineEnv): Layout {
    const layout = r.layout.clone()
    const router = within({ ...r, layout }, env)
    for (let pass = 0, improved = true; improved && pass < 6 && !env.budget.over; pass++) {
        improved = false
        for (const net of r.nets) {
            const old = layout.take(net.id)
            let best = old
            const orders = net.sinks.length > 1 ? [net.sinks, [...net.sinks].reverse()] : [net.sinks]
            for (const sinks of orders) {
                const routed = router.routeNet({ ...net, sinks })
                const now = layout.take(net.id)
                if (routed && pieceLength(now) < pieceLength(best)) best = now
            }
            layout.restore(best)
            if (best !== old) improved = true
        }
    }
    return sound(layout, r.region, env) ? layout : r.layout
}

/** Tries in a row that change nothing before giving up, per net. */
const REWIRE_PATIENCE = 12

/**
 * Takes a few nets that run close to each other out at once and routes them again in another
 * order, keeping what `value` likes no less: gets nets out of each other's way where moving one
 * alone changes nothing. `handicap` multiplies the value and is only asked of layouts that would
 * be the best so far; `onBest` hears of each of those. Goes on while time is left, or until it
 * stops paying.
 */
export function rewire(
    r: Routing,
    env: RefineEnv,
    value: (l: Layout) => number,
    handicap: (l: Layout) => number,
    rng: () => number,
    patience: number,
    onBest?: (l: Layout, value: number) => void,
): Layout {
    const { nets } = r
    if (!nets.length) return r.layout
    const layout = r.layout.clone()
    let router = within({ ...r, layout }, env)
    let current = value(layout)
    let best = r.layout
    let bestValue = current * handicap(r.layout)
    const boxes = nets.map((n) => {
        const xs = n.sinks.map((k) => k.x)
        const ys = n.sinks.map((k) => k.y)
        xs.push(n.source.kind === 'port' ? n.source.x : r.region.x0)
        if (n.source.y !== undefined) ys.push(n.source.y)
        return { x0: Math.min(...xs) - 1, x1: Math.max(...xs) + 1, y0: Math.min(...ys) - 1, y1: Math.max(...ys) + 1 }
    })
    const near = boxes.map((a) => nets.filter((_, j) => a.x0 <= boxes[j].x1 && boxes[j].x0 <= a.x1 && a.y0 <= boxes[j].y1 && boxes[j].y0 <= a.y1))
    const limit = REWIRE_PATIENCE * nets.length * patience
    for (let idle = 0; idle < limit && !env.budget.over; idle++) {
        env.budget.spend(50)
        env.progress.tick()
        const first = Math.floor(rng() * nets.length)
        const group = new Set([nets[first]])
        for (let n = 1 + Math.floor(rng() * 4); n > 0; n--) group.add(near[first][Math.floor(rng() * near[first].length)])
        const old = [...group].map((n) => layout.take(n.id))
        const order = shuffle([...group], rng)
        if (!order.every((n) => router.routeNet({ ...n, sinks: shuffle([...n.sinks], rng) }))) {
            putBack(layout, old)
            continue
        }
        const v = value(layout)
        if (v > current || !sound(layout, r.region, env)) {
            putBack(layout, old)
            continue
        }
        if (v < current) {
            current = v
            idle = -1
            // The outline may have shrunk: nothing may use what was freed.
            router = within({ ...r, layout }, env)
            if (v >= bestValue) continue
            const copy = layout.clone()
            const full = v * handicap(copy)
            if (full < bestValue) {
                best = copy
                bestValue = full
                onBest?.(best, full)
            }
        }
    }
    return best
}

function shuffle<T>(a: T[], rng: () => number): T[] {
    for (let i = a.length - 1; i > 0; i--) {
        const j = Math.floor(rng() * (i + 1))
        ;[a[i], a[j]] = [a[j], a[i]]
    }
    return a
}
