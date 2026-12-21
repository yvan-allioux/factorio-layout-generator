import type { PoleData } from '../data/types.ts'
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

const needsPower = (e: Ent) => e.kind === 'machine' || e.kind === 'inserter'

/** Reservation that keeps routing off a tile a pole is meant to use. */
export const POLE_SPOT = '__pole__'

/**
 * Greedy set cover of powered entities with poles on free tiles, then joins the pole
 * graph into one component and wires it with a minimum spanning tree.
 */
export function placePoles(layout: Layout, pole: PoleData, area: Area): PowerResult {
    const r = pole.supply
    const size = pole.size
    const consumers = [...layout.ents.values()].filter(needsPower)
    const unpowered = new Set(consumers.map((e) => e.id))

    const covers = (px: number, py: number, e: Ent) => {
        const cx = px + size / 2
        const cy = py + size / 2
        return e.x < cx + r && e.x + e.w > cx - r && e.y < cy + r && e.y + e.h > cy - r
    }
    const fits = (x: number, y: number) => {
        for (let dx = 0; dx < size; dx++)
            for (let dy = 0; dy < size; dy++) {
                if (!layout.isFree(x + dx, y + dy)) return false
                const res = layout.reserved.get(`${x + dx},${y + dy}`)
                if (res !== undefined && res !== POLE_SPOT) return false
            }
        return true
    }
    const center = (e: Ent) => ({ x: e.x + e.w / 2, y: e.y + e.h / 2 })
    const dist = (a: { x: number; y: number }, b: { x: number; y: number }) => Math.hypot(a.x - b.x, a.y - b.y)

    const poles: Ent[] = []
    const add = (x: number, y: number) => {
        const p = layout.add({ name: pole.id, kind: 'pole', x, y, w: size, h: size, dir: 0 })
        poles.push(p)
        for (const e of consumers) if (unpowered.has(e.id) && covers(x, y, e)) unpowered.delete(e.id)
        return p
    }

    const candidates: { x: number; y: number }[] = []
    for (let y = area.y0; y <= area.y1 - size + 1; y++)
        for (let x = area.x0; x <= area.x1 - size + 1; x++) if (fits(x, y)) candidates.push({ x, y })

    while (unpowered.size > 0) {
        let best: { x: number; y: number } | undefined
        let bestScore = 0
        for (const c of candidates) {
            if (!fits(c.x, c.y)) continue
            let n = 0
            for (const e of consumers) if (unpowered.has(e.id) && covers(c.x, c.y, e)) n++
            if (n === 0) continue
            // Prefer spots wireable to an existing pole so fewer bridge poles are needed later.
            const near = poles.some((p) => dist(center(p), { x: c.x + size / 2, y: c.y + size / 2 }) <= pole.wire)
            const score = n + (near ? 0.5 : 0)
            if (score > bestScore) {
                bestScore = score
                best = c
            }
        }
        if (!best) break
        add(best.x, best.y)
    }

    // Join components: repeatedly bridge the closest pair of components.
    let disconnected = false
    for (let guard = 0; guard < 200; guard++) {
        const comp = components(poles, pole.wire)
        if (comp.count <= 1) break
        let pair: [Ent, Ent] | undefined
        let pd = Infinity
        for (const a of poles)
            for (const b of poles) {
                if (comp.of.get(a.id) === comp.of.get(b.id)) continue
                const d = dist(center(a), center(b))
                if (d < pd) {
                    pd = d
                    pair = [a, b]
                }
            }
        if (!pair) break
        const [a, b] = pair
        let best: { x: number; y: number } | undefined
        let bd = pd
        const ca = center(a)
        for (let y = Math.floor(ca.y - pole.wire); y <= ca.y + pole.wire; y++)
            for (let x = Math.floor(ca.x - pole.wire); x <= ca.x + pole.wire; x++) {
                const c = { x: x + size / 2, y: y + size / 2 }
                if (dist(c, ca) > pole.wire) continue
                const d = dist(c, center(b))
                if (d < bd - 0.01 && fits(x, y)) {
                    bd = d
                    best = { x, y }
                }
            }
        if (!best) {
            disconnected = true
            break
        }
        add(best.x, best.y)
    }

    // Minimum spanning tree over wireable pairs.
    const edges: [number, Ent, Ent][] = []
    for (let i = 0; i < poles.length; i++)
        for (let j = i + 1; j < poles.length; j++) {
            const d = dist(center(poles[i]), center(poles[j]))
            if (d <= pole.wire) edges.push([d, poles[i], poles[j]])
        }
    edges.sort((a, b) => a[0] - b[0])
    const parent = new Map<number, number>(poles.map((p) => [p.id, p.id]))
    const find = (x: number): number => (parent.get(x) === x ? x : find(parent.get(x)!))
    const wires: [number, number][] = []
    for (const [, a, b] of edges) {
        const ra = find(a.id)
        const rb = find(b.id)
        if (ra === rb) continue
        parent.set(ra, rb)
        wires.push([a.id, b.id])
    }
    if (components(poles, pole.wire).count > 1) disconnected = true

    return {
        poles,
        wires,
        unpowered: consumers.filter((e) => unpowered.has(e.id)),
        disconnected,
    }
}

function components(poles: Ent[], wire: number) {
    const of = new Map<number, number>()
    let count = 0
    for (const p of poles) {
        if (of.has(p.id)) continue
        count++
        const stack = [p]
        of.set(p.id, count)
        while (stack.length) {
            const a = stack.pop()!
            for (const b of poles) {
                if (of.has(b.id)) continue
                const d = Math.hypot(a.x + a.w / 2 - b.x - b.w / 2, a.y + a.h / 2 - b.y - b.h / 2)
                if (d <= wire) {
                    of.set(b.id, count)
                    stack.push(b)
                }
            }
        }
    }
    return { of, count }
}
