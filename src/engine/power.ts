import type { PoleData } from '../data/types.ts'
import { key } from './geom.ts'
import type { Ent, Layout } from './grid.ts'

export interface Area {
    x0: number
    y0: number
    x1: number
    y1: number
}

export interface PowerResult {
    poles: Ent[]
    /** pairs of pole entity ids joined by copper wire */
    wires: [number, number][]
    unpowered: Ent[]
    disconnected: boolean
}

export const needsPower = (e: Ent) => e.kind === 'machine' || e.kind === 'inserter' || e.kind === 'beacon'

/** Reservation that keeps routing off a tile a pole is meant to use. */
export const POLE_SPOT = '__pole__'

/** Whether a pole whose top-left tile is (px,py) powers an entity. */
export function poleCovers(pole: PoleData, px: number, py: number, e: { x: number; y: number; w: number; h: number }) {
    const cx = px + pole.size / 2
    const cy = py + pole.size / 2
    const r = pole.supply
    return e.x < cx + r && e.x + e.w > cx - r && e.y < cy + r && e.y + e.h > cy - r
}

export const poleDistance = (a: Ent, b: Ent) => Math.hypot(a.x + a.w / 2 - b.x - b.w / 2, a.y + a.h / 2 - b.y - b.h / 2)

function poleFits(layout: Layout, pole: PoleData, x: number, y: number) {
    for (let dx = 0; dx < pole.size; dx++)
        for (let dy = 0; dy < pole.size; dy++) {
            if (!layout.isFree(x + dx, y + dy)) return false
            const res = layout.reserved.get(key(x + dx, y + dy))
            if (res !== undefined && res !== POLE_SPOT) return false
        }
    return true
}

const addPole = (layout: Layout, pole: PoleData, x: number, y: number) =>
    layout.add({ name: pole.id, kind: 'pole', x, y, w: pole.size, h: pole.size, dir: 0 })

/** Greedy set cover of powered entities with poles on free tiles of `area`. */
export function coverPoles(layout: Layout, pole: PoleData, area: Area): { poles: Ent[]; unpowered: Ent[] } {
    const size = pole.size
    const consumers = [...layout.ents.values()].filter(needsPower)
    // Which consumers each free tile would power, both ways round, so that placing a pole
    // only touches the candidates around it.
    interface Cand {
        x: number
        y: number
        covers: number[]
        left: number
        near: boolean
    }
    const cands: Cand[] = []
    const byConsumer: Cand[][] = consumers.map(() => [])
    const reach = Math.ceil(pole.supply + size / 2) + 1
    const byTile = new Map<number, number>()
    consumers.forEach((e, i) => {
        for (let dx = 0; dx < e.w; dx++) for (let dy = 0; dy < e.h; dy++) byTile.set(key(e.x + dx, e.y + dy), i)
    })
    for (let y = area.y0; y <= area.y1 - size + 1; y++)
        for (let x = area.x0; x <= area.x1 - size + 1; x++) {
            if (!poleFits(layout, pole, x, y)) continue
            const seen = new Set<number>()
            for (let ty = y - reach; ty <= y + reach + size; ty++)
                for (let tx = x - reach; tx <= x + reach + size; tx++) {
                    const i = byTile.get(key(tx, ty))
                    if (i !== undefined && !seen.has(i) && poleCovers(pole, x, y, consumers[i])) seen.add(i)
                }
            if (!seen.size) continue
            const c: Cand = { x, y, covers: [...seen], left: seen.size, near: false }
            cands.push(c)
            for (const i of seen) byConsumer[i].push(c)
        }

    const poles: Ent[] = []
    const powered = new Array<boolean>(consumers.length).fill(false)
    for (;;) {
        let best: Cand | undefined
        let bestScore = 0
        for (const c of cands) {
            if (c.left === 0) continue
            // Prefer spots wireable to an existing pole so fewer bridge poles are needed later.
            const score = c.left + (c.near ? 0.5 : 0)
            if (score > bestScore && (size === 1 || poleFits(layout, pole, c.x, c.y))) {
                bestScore = score
                best = c
            }
        }
        if (!best) break
        poles.push(addPole(layout, pole, best.x, best.y))
        for (const i of best.covers) {
            if (powered[i]) continue
            powered[i] = true
            for (const c of byConsumer[i]) c.left--
        }
        for (const c of cands) if (!c.near && Math.hypot(c.x - best.x, c.y - best.y) <= pole.wire) c.near = true
    }
    return { poles, unpowered: consumers.filter((_, i) => !powered[i]) }
}

/**
 * Joins poles into one network: groups out of reach of each other are bridged with the
 * fewest extra poles on free tiles of `area`, then a minimum spanning tree wires them all.
 */
export function connectPoles(layout: Layout, pole: PoleData, existing: Ent[], area: Area): Omit<PowerResult, 'unpowered'> {
    const poles = [...existing]
    let disconnected = false
    for (;;) {
        const groups = components(poles, pole.wire)
        if (groups.length <= 1) break
        // From the smallest group outwards: some route must reach another group, if any does.
        const from = groups.reduce((a, b) => (b.length < a.length ? b : a))
        const inFrom = new Set(from.map((p) => p.id))
        const chain = bridge(layout, pole, from, poles.filter((p) => !inFrom.has(p.id)), area)
        if (!chain) {
            disconnected = true
            break
        }
        for (const t of chain) poles.push(addPole(layout, pole, t.x, t.y))
    }

    const edges: [number, Ent, Ent][] = []
    for (let i = 0; i < poles.length; i++)
        for (let j = i + 1; j < poles.length; j++) {
            const d = poleDistance(poles[i], poles[j])
            if (d <= pole.wire) edges.push([d, poles[i], poles[j]])
        }
    edges.sort((a, b) => a[0] - b[0])
    const parent = new Map<number, number>(poles.map((p) => [p.id, p.id]))
    const find = (x: number): number => {
        while (parent.get(x) !== x) x = parent.get(x)!
        return x
    }
    const wires: [number, number][] = []
    for (const [, a, b] of edges) {
        const ra = find(a.id)
        const rb = find(b.id)
        if (ra === rb) continue
        parent.set(ra, rb)
        wires.push([a.id, b.id])
    }
    return { poles, wires, disconnected }
}

export function placePoles(layout: Layout, pole: PoleData, area: Area): PowerResult {
    const { poles, unpowered } = coverPoles(layout, pole, area)
    return { ...connectPoles(layout, pole, poles, area), unpowered }
}

/**
 * Fewest free tiles that carry a wire from one group of poles to another: breadth-first over
 * free tiles, one hop being a wire's length.
 */
function bridge(layout: Layout, pole: PoleData, from: Ent[], to: Ent[], area: Area): { x: number; y: number }[] | undefined {
    interface Hop {
        x: number
        y: number
        prev?: Hop
    }
    const free = new Map<number, { x: number; y: number }>()
    for (let y = area.y0; y <= area.y1 - pole.size + 1; y++)
        for (let x = area.x0; x <= area.x1 - pole.size + 1; x++) if (poleFits(layout, pole, x, y)) free.set(key(x, y), { x, y })
    const reach = Math.floor(pole.wire)
    const gapTo = (x: number, y: number) => Math.min(...to.map((p) => Math.hypot(p.x - x, p.y - y)))
    let level: Hop[] = from.map((p) => ({ x: p.x, y: p.y }))
    while (level.length) {
        const next: Hop[] = []
        for (const h of level)
            for (let dy = -reach; dy <= reach; dy++)
                for (let dx = -reach; dx <= reach; dx++) {
                    if (Math.hypot(dx, dy) > pole.wire) continue
                    const k = key(h.x + dx, h.y + dy)
                    const t = free.get(k)
                    if (!t) continue
                    free.delete(k)
                    next.push({ ...t, prev: h })
                }
        const done = next.map((h) => ({ h, d: gapTo(h.x, h.y) })).filter((o) => o.d <= pole.wire)
        if (done.length) {
            const chain: { x: number; y: number }[] = []
            // The last hop has no predecessor: it is an existing pole.
            for (let h: Hop | undefined = done.reduce((a, b) => (b.d < a.d ? b : a)).h; h?.prev; h = h.prev) chain.push({ x: h.x, y: h.y })
            return chain
        }
        level = next
    }
    return undefined
}

function components(poles: Ent[], wire: number): Ent[][] {
    const left = new Set(poles)
    const out: Ent[][] = []
    for (const p of poles) {
        if (!left.delete(p)) continue
        const group = [p]
        for (let i = 0; i < group.length; i++)
            for (const b of left)
                if (poleDistance(group[i], b) <= wire) {
                    left.delete(b)
                    group.push(b)
                }
        out.push(group)
    }
    return out
}
