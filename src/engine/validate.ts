import type { PoleData, RecipeData } from '../data/types.ts'
import { type Dir, DIRS, DX, DY, isHorizontal, key, opposite } from './geom.ts'
import type { Ent, Layout } from './grid.ts'
import { needsPower, poleCovers, poleDistance } from './power.ts'

export interface ValidationReport {
    errors: string[]
}

export interface ValidateOptions {
    ugMax: number
    ptgMax: number
    /** column where raw inputs enter */
    x0: number
    /** checks that every machine gets its ingredients and has its products taken away */
    recipes?: Record<string, RecipeData>
    /** checks that poles reach everything and that wires join them all */
    power?: { pole: PoleData; wires: [number, number][] }
}

const isBeltLike = (e: Ent) => e.kind === 'belt' || e.kind === 'ug' || e.kind === 'splitter'

/**
 * Independent re-check of the finished layout, reading only entities (not the planner's
 * intent): which items can reach each belt tile, which fluids share a pipe network, and, when
 * the finished layout is checked, whether every machine is supplied, emptied and powered.
 */
export function validate(layout: Layout, opts: ValidateOptions): ValidationReport {
    const errors: string[] = []
    const ents = [...layout.ents.values()]
    const tileEnt = (x: number, y: number) => layout.at(x, y)

    // ---- belts: propagate item sets ----
    const items = new Map<number, Set<string>>()
    const queue: number[] = []
    const seed = (e: Ent, item: string) => {
        const s = items.get(e.id) ?? new Set<string>()
        if (!s.has(item)) {
            s.add(item)
            items.set(e.id, s)
            queue.push(e.id)
        }
    }
    const pairOf = (e: Ent): Ent | undefined => {
        for (let k = 1; k <= opts.ugMax; k++) {
            const o = tileEnt(e.x + DX[e.dir] * k, e.y + DY[e.dir] * k)
            if (o && o.kind === 'ug' && isHorizontal(o.dir) === isHorizontal(e.dir)) {
                if (o.ugType === 'output' && o.dir === e.dir && o.name === e.name) return o
                return undefined
            }
        }
        return undefined
    }

    for (const e of ents) {
        if (!isBeltLike(e) || !e.item) continue
        // Raw belts start at the west edge of the channel; output tracks are seeded by inserters below.
        if (e.owner?.startsWith('net:raw') && e.x === opts.x0 && layout.feeders(e.x, e.y).length === 0) seed(e, e.item)
    }
    /** Entities an inserter takes from and drops onto; its direction points at the pickup. */
    const ends = (e: Ent) => {
        const n = e.name === 'long-handed-inserter' ? 2 : 1
        return { from: tileEnt(e.x + DX[e.dir] * n, e.y + DY[e.dir] * n), to: tileEnt(e.x - DX[e.dir] * n, e.y - DY[e.dir] * n) }
    }
    const products = (m: Ent) => opts.recipes?.[m.item ?? '']?.out.filter((o) => !o.fluid).map((o) => o.id)
    // Output tracks: every tile of the track receives the item from inserters.
    for (const e of ents)
        if (e.kind === 'inserter') {
            const { from, to } = ends(e)
            if (!to || !isBeltLike(to) || !to.item) continue
            const made = from?.kind === 'machine' ? products(from) : undefined
            for (const item of made ?? [to.item]) seed(to, item)
        }

    while (queue.length) {
        const id = queue.shift()!
        const e = layout.ents.get(id)!
        const set = items.get(id)!
        const targets: Ent[] = []
        if (e.kind === 'ug' && e.ugType === 'input') {
            const p = pairOf(e)
            if (p) targets.push(p)
        } else {
            const outs: { x: number; y: number }[] = []
            if (e.kind === 'splitter') {
                for (let dx = 0; dx < e.w; dx++)
                    for (let dy = 0; dy < e.h; dy++) outs.push({ x: e.x + dx + DX[e.dir], y: e.y + dy + DY[e.dir] })
            } else outs.push({ x: e.x + DX[e.dir], y: e.y + DY[e.dir] })
            for (const o of outs) {
                const t = tileEnt(o.x, o.y)
                if (!t || !isBeltLike(t)) continue
                if (!accepts(t, opposite(e.dir))) continue
                targets.push(t)
            }
        }
        for (const t of targets) for (const it of set) seed(t, it)
    }

    for (const e of ents) {
        if (!isBeltLike(e) || !e.item) continue
        const want = new Set(e.item.split('+'))
        const got = items.get(e.id) ?? new Set<string>()
        for (const it of got)
            if (!want.has(it)) errors.push(`belt contamination: ${it} reaches ${e.name} for ${e.item} at ${e.x},${e.y}`)
        if (e.kind === 'ug' && e.ugType === 'input' && !pairOf(e)) errors.push(`unpaired underground at ${e.x},${e.y}`)
        for (const it of want)
            if (!got.has(it) && e.track !== 'out') errors.push(`belt starved: no ${it} reaches ${e.x},${e.y}`)
    }

    // ---- pipes: connected components must carry one fluid ----
    const fluidEnts = ents.filter((e) => e.kind === 'pipe' || e.kind === 'ptg')
    const parent = new Map<number, number>(fluidEnts.map((e) => [e.id, e.id]))
    const find = (x: number): number => {
        while (parent.get(x) !== x) x = parent.get(x)!
        return x
    }
    const union = (a: number, b: number) => parent.set(find(a), find(b))
    const connectsToward = (e: Ent, side: Dir) => e.kind === 'pipe' || (e.kind === 'ptg' && e.dir === side)
    for (const e of fluidEnts) {
        for (const d of DIRS) {
            if (!connectsToward(e, d)) continue
            const n = tileEnt(e.x + DX[d], e.y + DY[d])
            if (n && (n.kind === 'pipe' || n.kind === 'ptg') && connectsToward(n, opposite(d))) union(e.id, n.id)
        }
        if (e.kind === 'ptg') {
            const u = opposite(e.dir)
            for (let k = 1; k <= opts.ptgMax; k++) {
                const o = tileEnt(e.x + DX[u] * k, e.y + DY[u] * k)
                if (o && o.kind === 'ptg' && isHorizontal(o.dir) === isHorizontal(u)) {
                    if (o.dir === u) union(e.id, o.id)
                    break
                }
            }
        }
    }
    const fluidsOf = new Map<number, Set<string>>()
    for (const e of fluidEnts) {
        const r = find(e.id)
        const s = fluidsOf.get(r) ?? new Set<string>()
        s.add(e.item ?? '?')
        fluidsOf.set(r, s)
    }
    for (const [, s] of fluidsOf) if (s.size > 1) errors.push(`fluid mixing: ${[...s].join(' + ')}`)
    // Every network feeding a machine needs a source: a producing machine or a raw entry
    // on the west edge.
    const sourced = new Set<number>()
    for (const e of fluidEnts) if (e.x === opts.x0) sourced.add(find(e.id))
    for (const m of ents)
        for (const c of m.fluidConns ?? []) {
            const p = tileEnt(c.x, c.y)
            if (c.role === 'out' && p && (p.kind === 'pipe' || p.kind === 'ptg') && connectsToward(p, c.side)) sourced.add(find(p.id))
        }
    for (const m of ents)
        for (const c of m.fluidConns ?? []) {
            const p = tileEnt(c.x, c.y)
            if (c.role === 'in' && c.fluid && p && (p.kind === 'pipe' || p.kind === 'ptg') && connectsToward(p, c.side) && !sourced.has(find(p.id)))
                errors.push(`${m.recipe ?? m.name} at ${m.x},${m.y}: no ${c.fluid} source reaches it`)
        }
    for (const m of ents) {
        if (m.kind !== 'machine') continue
        for (const c of m.fluidConns ?? []) {
            const p = tileEnt(c.x, c.y)
            if (!p || !(p.kind === 'pipe' || p.kind === 'ptg')) {
                if (c.fluid) {
                    const usedElsewhere = (m.fluidConns ?? []).some((o) => o !== c && o.fluid === c.fluid && tileEnt(o.x, o.y)?.kind?.startsWith('p'))
                    if (!usedElsewhere) errors.push(`${m.recipe ?? m.name} at ${m.x},${m.y}: ${c.fluid} not connected`)
                }
                continue
            }
            if (!connectsToward(p, c.side)) continue
            if (c.fluid === '') errors.push(`pipe touches unused fluid box of ${m.name} at ${c.x},${c.y}`)
            else if (p.item !== c.fluid) errors.push(`${m.name} at ${m.x},${m.y} expects ${c.fluid}, pipe carries ${p.item}`)
        }
    }

    if (opts.recipes) checkMachines(opts.recipes)
    if (opts.power) checkPower(opts.power)

    // ---- overlap sanity (Layout already refuses collisions; this guards hand-built input) ----
    const seen = new Set<number>()
    for (const e of ents)
        for (let dx = 0; dx < e.w; dx++)
            for (let dy = 0; dy < e.h; dy++) {
                const k = key(e.x + dx, e.y + dy)
                if (seen.has(k)) errors.push(`overlap at ${e.x + dx},${e.y + dy}`)
                seen.add(k)
            }

    return { errors }

    /** Every solid ingredient is brought in by an inserter, every solid product taken out. */
    function checkMachines(recipes: Record<string, RecipeData>) {
        const gets = new Map<number, Set<string>>()
        const gives = new Map<number, Set<string>>()
        const note = (m: Map<number, Set<string>>, id: number, list: Iterable<string>) => m.set(id, new Set([...(m.get(id) ?? []), ...list]))
        for (const e of ents) {
            if (e.kind !== 'inserter') continue
            const { from, to } = ends(e)
            if (!from || !to) {
                errors.push(`${e.name} at ${e.x},${e.y} has nothing to ${from ? 'drop onto' : 'take from'}`)
                continue
            }
            const carries = from.kind === 'machine' ? (products(from) ?? []) : [...(items.get(from.id) ?? [])]
            if (to.kind === 'machine') {
                const wants = recipes[to.item ?? '']?.in.map((i) => i.id) ?? []
                const useful = carries.filter((c) => wants.includes(c))
                note(gets, to.id, useful)
                // An inserter between two machines only moves what the second one takes.
                if (from.kind === 'machine') note(gives, from.id, useful)
            } else if (from.kind === 'machine') note(gives, from.id, carries)
        }
        for (const m of ents) {
            const recipe = m.kind === 'machine' ? recipes[m.item ?? ''] : undefined
            if (!recipe) continue
            for (const i of recipe.in) if (!i.fluid && !gets.get(m.id)?.has(i.id)) errors.push(`${recipe.id} at ${m.x},${m.y}: no ${i.id} is delivered`)
            for (const o of recipe.out) if (!o.fluid && !gives.get(m.id)?.has(o.id)) errors.push(`${recipe.id} at ${m.x},${m.y}: ${o.id} is never taken out`)
        }
    }

    function checkPower({ pole, wires }: { pole: PoleData; wires: [number, number][] }) {
        const poles = ents.filter((e) => e.kind === 'pole')
        const dark = ents.filter((e) => needsPower(e) && !poles.some((p) => poleCovers(pole, p.x, p.y, e)))
        if (dark.length) errors.push(`${dark.length} entities without power, e.g. ${dark[0].name} at ${dark[0].x},${dark[0].y}`)
        const links = new Map<number, number[]>()
        for (const [a, b] of wires) {
            const pa = layout.ents.get(a)
            const pb = layout.ents.get(b)
            if (pa?.kind !== 'pole' || pb?.kind !== 'pole') {
                errors.push('a wire ends on something that is not a pole')
                continue
            }
            if (poleDistance(pa, pb) > pole.wire + 1e-9) errors.push(`wire too long between poles at ${pa.x},${pa.y} and ${pb.x},${pb.y}`)
            links.set(a, [...(links.get(a) ?? []), b])
            links.set(b, [...(links.get(b) ?? []), a])
        }
        if (!poles.length) return
        const joined = new Set([poles[0].id])
        for (const id of joined) for (const n of links.get(id) ?? []) joined.add(n)
        if (joined.size < poles.length) errors.push(`electric network split: ${poles.length - joined.size} of ${poles.length} poles are not joined to the rest`)
    }
}

/** A belt-like entity takes items from a neighbour on `fromSide` (direction from it to the neighbour). */
function accepts(t: Ent, fromSide: Dir): boolean {
    if (t.kind === 'splitter') return fromSide === opposite(t.dir)
    if (t.kind === 'ug') return t.ugType === 'input' ? fromSide !== t.dir : false
    return fromSide !== t.dir
}
