import type { BeltTier, GameData } from '../data/types.ts'
import { type Block, buildBlock } from './block.ts'
import { toBlueprint, type BlueprintJson } from './blueprint.ts'
import { type Dir, E, S, W, key } from './geom.ts'
import { QUARTERS, rotateD, rotateLayout, rotateRect } from './rotate.ts'
import { type Ent, Layout } from './grid.ts'
import { planBlocks, machineSummary } from './plan.ts'
import { POLE_SPOT, placePoles } from './power.ts'
import { type MergeJob, type Net, type Region, Router, type Sink } from './route.ts'
import { FALLBACK_RANK, type Settings, timeLimitSeconds } from './settings.ts'
import { type Solution, solve } from './solve.ts'
import { validate } from './validate.ts'

export interface GenerateResult {
    ok: boolean
    error?: string
    warnings: string[]
    solution?: Solution
    blocks: Block[]
    layout?: Layout
    wires: [number, number][]
    blueprint?: BlueprintJson
    belt?: BeltTier
    machines: ReturnType<typeof machineSummary>
    built: { recipe: string; machine: string; count: number }[]
    stats?: { width: number; height: number; entities: number; counts: Record<string, number> }
    /** block columns actually used; 1 when stacked */
    columns?: number
    validation: string[]
    /** final output tile in blueprint coordinates, and the direction it leaves in */
    output?: { x: number; y: number; item: string; dir: Dir }
    /**
     * raw entry tiles on the input edge, blueprint coordinates; dir points outwards. `tile`
     * counts along the edge from 1, the way Settings.pins does.
     */
    inputs: { item: string; x: number; y: number; rate: number; dir: Dir; tile: number }[]
    /**
     * Set when inputs are pinned: the frame the tiles count in, layout coordinates. It is
     * the blueprint's snapping grid, and output/inputs are relative to its corner.
     */
    frame?: { x: number; y: number; w: number; h: number }
    /** copies of the chain built side by side because one belt was too slow; 1 normally */
    copies: number
    /** tiles between a copy's inputs and the next copy's along the input edge */
    copyStep?: number
}

const MAX_CHANNEL = 48

/** `copies` is internal: the parallel fallback calls itself with the rate shared out. */
export function generate(settings: Settings, data: GameData, copies = 1): GenerateResult {
    const warnings: string[] = []
    const fail = (error: string, extra: Partial<GenerateResult> = {}): GenerateResult => ({
        ok: false,
        error,
        warnings,
        blocks: [],
        wires: [],
        machines: [],
        built: [],
        validation: [],
        inputs: [],
        copies: 1,
        ...extra,
    })

    let s: Settings = { ...settings, machineFor: { ...settings.machineFor } }
    let sol: Solution
    try {
        sol = solve(s, data)
    } catch (e) {
        return fail((e as Error).message)
    }

    const deadline = performance.now() + timeLimitSeconds(settings) * 1000
    const tiers = settings.belt === 'auto' ? data.belts.map((_, i) => i) : [settings.belt]
    let lastError = 'no belt tier fits'
    let layoutError: string | undefined
    // Worst load over its belt's capacity at the fastest tier tried, for the parallel fallback.
    let overload = 0
    for (const ti of tiers) {
        const belt = data.belts[ti]
        const noDI = new Set<string>()
        let blocks: Block[] | undefined
        for (let attempt = 0; attempt < 30 && !blocks; attempt++) {
            sol = solve(s, data)
            const specs = planBlocks(sol, s, data, { noDI })
            const built: Block[] = []
            let failed: { id: string; error: string; di: boolean } | undefined
            for (const spec of specs) {
                const b = buildBlock(spec, { data, settings: s, belt })
                if ('error' in b) {
                    failed = { id: spec.id, error: b.error, di: !!spec.di }
                    break
                }
                built.push(b)
            }
            if (!failed) {
                blocks = built
                break
            }
            lastError = failed.error
            if (failed.di && !noDI.has(failed.id)) {
                noDI.add(failed.id)
                continue
            }
            // Fall back to the next machine able to craft this recipe.
            const recipe = data.recipes[failed.id]
            const current = sol.nodes.get(failed.id)!.machine.id
            const fr = (m: string) => (FALLBACK_RANK.indexOf(m) + 100) % 100
            const next = [...recipe.producers].sort((a, b) => fr(a) - fr(b)).filter((m) => fr(m) > fr(current))[0]
            if (!next) break
            noDI.delete(failed.id)
            warnings.push(`${recipe.name}: ${data.machines[current].name} does not fit, using ${data.machines[next].name}`)
            s = { ...s, machineFor: { ...s.machineFor, [failed.id]: next } }
        }
        if (!blocks) continue
        const over = blocks.flatMap((b) => b.loads).filter((l) => l.rate > l.cap + 1e-9)
        if (over.length) {
            lastError = `belt too slow: ${over.map((o) => `${o.item} ${o.rate.toFixed(2)}/s > ${o.cap}/s`).join(', ')}`
            overload = Math.max(...over.map((o) => o.rate / o.cap))
            continue
        }
        const res = layoutBlocks(blocks, belt, s, data, sol, deadline, copies)
        if (!res.ok) {
            // A tier that got as far as placement says more than a later "belt too slow".
            layoutError ??= res.error ?? 'routing failed'
            continue
        }
        return { ...res, warnings: [...warnings, ...sol.warnings, ...blocks.flatMap((b) => b.warnings), ...res.warnings] }
    }
    if (!layoutError && overload > 1 && settings.parallel && copies === 1) {
        // Belt loads scale with the rate, so this many copies brings the worst one under its
        // capacity; machine rounding may still need one more.
        for (let k = Math.ceil(overload - 1e-9); k <= Math.ceil(overload) + 2 && k <= MAX_COPIES; k++) {
            const each: Settings = { ...settings, rate: settings.rate / k, custom: { ...settings.custom } }
            if (settings.arrangement === 'custom' && settings.custom.axis === edgeAxis(settings)) {
                // The copies share the length of the input edge, one tile apart.
                each.custom.size = Math.floor((settings.custom.size + 1) / k) - 1
            }
            const res = generate(each, data, k)
            if (!res.ok) {
                if (!res.error?.startsWith('belt too slow')) return { ...res, warnings: [...warnings, ...res.warnings] }
                continue
            }
            const full = solve(s, data)
            return { ...res, solution: full, machines: machineSummary(full), warnings: [...warnings, ...res.warnings] }
        }
    }
    return fail(layoutError ?? lastError, { solution: sol })
}

/** Most parallel copies the fallback builds before it reports the belt as too slow. */
const MAX_COPIES = 8

/** Blueprint side that runs along the input edge. */
const edgeAxis = (s: Settings) => (s.inputSide === 'N' || s.inputSide === 'S' ? 'width' : 'height')

interface Placement {
    /** offset of each block's local origin */
    pos: { dx: number; dy: number }[]
    region: Region
    /** set for grid placements, which compact() can tighten */
    shape?: GridShape
}

type Routed =
    | { ok: true; layout: Layout; nets: Net[]; region: Region; pos: Placement['pos']; shape?: GridShape }
    | { ok: false; error: string }

function layoutBlocks(
    blocks: Block[],
    belt: BeltTier,
    s: Settings,
    data: GameData,
    sol: Solution,
    deadline: number,
    copies = 1,
): GenerateResult {
    const warnings: string[] = []
    const empty = (error: string): GenerateResult => ({ ok: false, error, warnings, blocks, wires: [], machines: [], built: [], validation: [], inputs: [], copies })

    const pins = pinsFor(s, blocks, belt, data)
    if ('error' in pins) return empty(pins.error)
    const probe = buildNets(blocks, blocks.map(() => ({ dx: 0, dy: 0 })), belt, data, pins)
    if ('error' in probe) return empty(probe.error)
    const column = () => columnPlacements(blocks, probe.nets.length)

    let res: Extract<Routed, { ok: true }> | undefined
    let columns = 1
    // Finding the layout that was asked for gets the full limit for each belt tier; only
    // tightening it shares the overall deadline.
    const fitBy = () => Math.max(deadline, performance.now() + timeLimitSeconds(s) * 1000)
    // Copies are stacked along the input edge, so 2D judges the shape of the whole stack.
    const stackScore = (w: number, h: number) => squareScore(w, h * copies + copies - 1)
    if (s.arrangement === 'grid' && blocks.length > 1) {
        // The estimate behind the candidate order ignores routing, so column counts are
        // routed while time is left and the most compact result is kept. One column stays in
        // the running: with very wide blocks it is the squarest shape.
        let best = Infinity
        let tried = 0
        for (const cols of gridCandidates(blocks)) {
            if (tried >= GRID_MIN_TRIES && performance.now() > deadline) break
            const n = cols.length
            const placements = () => (n === 1 ? column() : gridPlacements(blocks, cols))
            // Routing only adds to the blocks' own extent, so a hopeless candidate is
            // skipped before paying for it.
            const ext = extent(blocks, placements().next().value!.pos)
            if (stackScore(ext.w, ext.h) >= best) continue
            // The first candidates may run past the deadline so a slow machine still gets a 2D result.
            const r = routeFirst(blocks, placements(), belt, data, pins, tried < GRID_MIN_TRIES ? Infinity : deadline)
            tried++
            if (!r.ok) continue
            const b = r.layout.bounds()
            const score = stackScore(b.w, b.h)
            if (score < best) {
                best = score
                res = r
                columns = n
            }
        }
        if (res) res = optimize(blocks, res, {}, stackScore, belt, data, pins, deadline, s.reorder)
        else warnings.push('2D arrangement failed to route, blocks stacked in one column')
    }
    if (s.arrangement === 'custom') {
        // The limit is given for the finished blueprint; a quarter turn swaps the sides.
        const swap = QUARTERS[s.inputSide ?? 'W'] % 2 === 1
        const axis = (s.custom.axis === 'width') !== swap ? 'width' : 'height'
        const r = routeCustom(blocks, axis, s.custom.size, belt, data, pins, fitBy())
        // No fallback: a layout that breaks the limit is not what was asked for.
        if ('error' in r) return empty(r.error)
        // Only the free side matters once the fixed one is within the limit.
        const free = axis === 'width' ? (w: number, h: number) => h * 1000 + w : (w: number, h: number) => w * 1000 + h
        res = optimize(blocks, r.res, axis === 'height' ? { maxH: s.custom.size } : { maxW: s.custom.size }, free, belt, data, pins, deadline, s.reorder)
        columns = r.columns
    }
    if (s.arrangement === 'row' && blocks.length > 1) {
        // One block per column, all top-aligned: the free band under the shorter blocks and
        // the margins carry the belts that run along the row.
        const r = routeFirst(blocks, gridPlacements(blocks, finalLast(blocks).map((i) => [i]), { snake: false }), belt, data, pins, fitBy())
        if (r.ok) {
            res = optimize(blocks, r, { snake: false }, (w, h) => w * h, belt, data, pins, deadline, s.reorder)
            columns = blocks.length
        } else if (r.error.startsWith('time limit'))
            warnings.push('row arrangement not found within the time limit, blocks stacked in one column; allow more compute time')
        else warnings.push('row arrangement failed to route, blocks stacked in one column')
    }
    if (!res) {
        const r = routeFirst(blocks, column(), belt, data, pins)
        if (!r.ok) return empty(r.error)
        res = r
    }
    let routed = res.layout
    const { nets, region, pos } = res

    // The product leaves on the east edge even when a wider block sits in the same column.
    const finalBlock = blocks.findIndex((bl) => bl.finalRow !== undefined)
    let outX = 0
    let outY = 0
    if (finalBlock >= 0) {
        const fb = blocks[finalBlock]
        outX = pos[finalBlock].dx + fb.w - 1
        outY = pos[finalBlock].dy + fb.finalRow!
        const last = routed.at(outX, outY)
        const east = routed.bounds().x1
        if (last)
            while (outX < east && routed.isFree(outX + 1, outY)) {
                outX++
                const { id: _id, ...rest } = last
                routed.add({ ...rest, x: outX, y: outY })
            }
    }

    // Pinned tiles count from the routing region, so a copy repeats them one region further.
    const pinned = nets.some((n) => n.source.kind === 'boundary' && n.source.y !== undefined)
    const one = routed.bounds()
    // One empty row between copies keeps pipes of different copies from joining.
    const step = (pinned ? region.y1 - region.y0 + 1 : one.h) + 1

    // Copies are identical, so poles are placed once and copied with the rest: the cover
    // search grows much faster than the area.
    const pole = data.poles[s.pole]
    const power = placePoles(routed, pole, { x0: one.x0, y0: one.y0, x1: one.x1, y1: one.y1 })
    if (power.unpowered.length) warnings.push(`${power.unpowered.length * copies} entities without power`)
    let split = power.disconnected
    let wires = power.wires
    if (copies > 1) {
        const single = routed
        routed = single.clone()
        const ids: Map<number, number>[] = [new Map([...single.ents.keys()].map((id) => [id, id]))]
        for (let c = 1; c < copies; c++) {
            const map = new Map<number, number>()
            for (const e of single.ents.values()) {
                const { id: _id, ...rest } = e
                const n = routed.add({ ...rest, y: e.y + c * step, fluidConns: e.fluidConns?.map((f) => ({ ...f, y: f.y + c * step })) })
                map.set(e.id, n.id)
            }
            ids.push(map)
            wires = [...wires, ...power.wires.map(([a, z]) => [map.get(a)!, map.get(z)!] as [number, number])]
        }
        // One wire between neighbouring copies, from the closest pair of poles.
        const centre = (e: Ent) => ({ x: e.x + e.w / 2, y: e.y + e.h / 2 })
        for (let c = 1; c < copies; c++) {
            let best: { d: number; a: number; z: number } | undefined
            for (const p of power.poles)
                for (const q of power.poles) {
                    const a = centre(p)
                    const z = centre(q)
                    const d = Math.hypot(a.x - z.x, a.y + (c - 1) * step - (z.y + c * step))
                    if (!best || d < best.d) best = { d, a: ids[c - 1].get(p.id)!, z: ids[c].get(q.id)! }
                }
            if (best && best.d <= pole.wire) wires.push([best.a, best.z])
            else split = true
        }
        if (finalBlock >= 0) {
            const last = routed.at(outX, outY)!
            const { id: _id, ...belt0 } = last
            // A column east of everything collects the copies' products: each one side-loads
            // into it and the last copy's belt carries the lot out. Every item ends up on one
            // lane, so this only works while the product fits on one lane.
            // The column keeps one empty tile from the layout: belts there end pointing east
            // and would spill into it.
            const x = Math.max(outX, routed.bounds().x1) + 2
            const yEnd = outY + (copies - 1) * step
            const rowsFree = [...Array(copies).keys()].every((c) => {
                for (let tx = outX + 1; tx < x; tx++) if (!routed.isFree(tx, outY + c * step)) return false
                return true
            })
            if (!rowsFree) warnings.push(`the product leaves on ${copies} belts, one per copy: no room to join them`)
            else if (sol.rate.toNumber() * copies <= belt.speed / 2 + 1e-9) {
                const add = (tx: number, ty: number, dir: Dir) => routed.add({ ...belt0, kind: 'belt', name: belt.belt, x: tx, y: ty, dir })
                for (let c = 0; c < copies; c++) for (let tx = outX + 1; tx < x; tx++) add(tx, outY + c * step, E)
                for (let y = outY; y < yEnd; y++) add(x, y, S)
                add(x, yEnd, E)
                outX = x
                outY = yEnd
            } else warnings.push(`the product leaves on ${copies} belts, one per copy: together they exceed one lane`)
        }
    }

    const validation = validate(routed, { ugMax: belt.ugMax, ptgMax: data.ptgMax, x0: region.x0 }).errors
    if (split) warnings.push('electric network split in several parts')

    // Edge markers are computed before rotation (inputs on the west edge, product on the
    // east edge), then turned with the layout.
    const rawInputs: { item: string; x: number; y: number; rate: number }[] = []
    for (const n of nets) {
        if (n.source.kind !== 'boundary') continue
        const pin = n.source.y
        // A pipe running along the edge touches it on every tile; a pinned one enters at its pin.
        if (pin !== undefined && n.fluid) {
            for (let c = 0; c < copies; c++)
                if (routed.at(region.x0, pin + c * step)?.owner === n.id)
                    rawInputs.push({ item: n.item, x: region.x0, y: pin + c * step, rate: sinkRate(n, blocks) })
            continue
        }
        for (const e of routed.ents.values())
            if (e.owner === n.id && e.x === region.x0 && routed.feeders(e.x, e.y).length === 0 && takesFromWest(e))
                rawInputs.push({ item: n.item, x: e.x, y: e.y, rate: n.fluid ? sinkRate(n, blocks) : n.rate })
    }

    // Pinned tiles count from the routing region, not from the first entity: the blueprint
    // keeps that frame as its snapping grid, so empty edge rows do not shift the pins.
    const ub = routed.bounds()
    const fx0 = pinned ? Math.min(region.x0, ub.x0) : ub.x0
    const fy0 = pinned ? Math.min(region.y0, ub.y0) : ub.y0
    const fx1 = pinned ? Math.max(region.x1, ub.x1) : ub.x1
    const fy1 = pinned ? Math.max(region.y1 + (copies - 1) * step, ub.y1) : ub.y1
    const q = QUARTERS[s.inputSide ?? 'W']
    const frame = rotateRect(fx0, fy0, fx1 - fx0 + 1, fy1 - fy0 + 1, q)
    routed = rotateLayout(routed, q)
    const fb = routed.bounds()
    const along = s.inputSide === 'N' || s.inputSide === 'S'
    const ox = pinned ? frame.x : fb.x0
    const oy = pinned ? frame.y : fb.y0
    const mark = (x: number, y: number, d: Dir) => {
        const t = rotateRect(x, y, 1, 1, q)
        return { x: t.x - ox, y: t.y - oy, dir: rotateD(d, q), tile: (along ? t.x - frame.x : t.y - frame.y) + 1 }
    }
    const { tile: _t, ...out } = mark(outX, outY, E)
    const output = finalBlock >= 0 ? { item: sol.target, ...out } : undefined
    const inputs: GenerateResult['inputs'] = rawInputs.map((i) => ({ item: i.item, rate: i.rate, ...mark(i.x, i.y, W) }))
    inputs.sort((a, b) => a.y - b.y || a.x - b.x)
    for (const [item, tiles] of Object.entries(pins.tiles)) {
        // Copies repeat the tiles every `step`; any copy entering there counts.
        const missing = tiles.filter((t) => !inputs.some((i) => i.item === item && (((i.tile - t) % step) + step) % step === 0))
        if (missing.length) warnings.push(`${item}: no belt enters at tile ${missing.join(', ')} (not needed at this rate)`)
    }

    const counts: Record<string, number> = {}
    for (const e of routed.ents.values()) counts[e.name] = (counts[e.name] ?? 0) + 1
    const target = data.items[sol.target]
    const label = `${target?.name ?? sol.target} ${fmt(sol.rate.toNumber() * copies)}/s`
    const grid = pinned ? frame : undefined
    const blueprint = toBlueprint(routed, wires, label, sol.target, target?.fluid ? 'fluid' : undefined, grid)

    const built = new Map<string, { recipe: string; machine: string; count: number }>()
    for (const e of routed.ents.values() as Iterable<Ent>)
        if (e.kind === 'machine') {
            const k = `${e.item}|${e.name}`
            const cur = built.get(k) ?? { recipe: e.item!, machine: e.name, count: 0 }
            cur.count++
            built.set(k, cur)
        }

    return {
        ok: true,
        warnings,
        solution: sol,
        blocks,
        layout: routed,
        wires,
        blueprint,
        belt,
        machines: machineSummary(sol),
        built: [...built.values()],
        stats: { width: fb.w, height: fb.h, entities: routed.ents.size, counts },
        columns,
        validation,
        output,
        inputs,
        frame: grid,
        copies,
        copyStep: copies > 1 ? step : undefined,
    }
}

/** Tries placements in order and returns the first one every net can be routed in. */
function routeFirst(
    blocks: Block[],
    placements: Iterable<Placement>,
    belt: BeltTier,
    data: GameData,
    pins: Pins,
    deadline = Infinity,
    attempts = 6,
): Routed {
    let lastFail = 'no placement'
    // Net order that worked last, carried across placements so retries start from it.
    let order: string[] | undefined
    let tried = 0
    for (const pl of placements) {
        const built = buildNets(blocks, pl.pos, belt, data, pins)
        if ('error' in built) return { ok: false, error: built.error }
        const { nets, merges } = built
        if (!order) order = [...nets].sort((a, b) => span(b) - span(a) || b.sinks.length - a.sinks.length).map((n) => n.id)
        const byId = new Map(nets.map((n) => [n.id, n]))
        const base = new Layout()
        blocks.forEach((b, i) => {
            const { dx, dy } = pl.pos[i]
            for (const e of b.ents)
                base.add({ ...e, x: e.x + dx, y: e.y + dy, fluidConns: e.fluidConns?.map((c) => ({ ...c, x: c.x + dx, y: c.y + dy })) })
        })
        const final = blocks.findIndex((bl) => bl.finalRow !== undefined)
        const region = pinRegion(pl.region, pins)
        for (let attempt = 0; attempt < attempts; attempt++) {
            // One attempt always runs, so a tight limit still yields an answer or a real reason.
            if (tried++ > 0 && performance.now() > deadline)
                return { ok: false, error: `time limit reached (${lastFail}); allow more compute time` }
            const layout = base.clone()
            blocks.forEach((b, i) => {
                for (const t of b.blocked) layout.reserved.set(key(t.x + pl.pos[i].dx, t.y + pl.pos[i].dy), '__blocked__')
                // Belts may cross a block's interface rows, but not where its poles must stand.
                for (const t of b.poleSpots) {
                    const k = key(t.x + pl.pos[i].dx, t.y + pl.pos[i].dy)
                    if (!layout.reserved.has(k)) layout.reserved.set(k, POLE_SPOT)
                }
            })
            // Keep the product's way out to the east edge clear.
            if (final >= 0) {
                const y = pl.pos[final].dy + blocks[final].finalRow!
                for (let x = pl.pos[final].dx + blocks[final].w; x <= region.x1; x++) layout.reserved.set(key(x, y), '__blocked__')
            }
            const ns = nets.map((n) => ({ ...n, source: { ...n.source }, sinks: n.sinks.map((sk) => ({ ...sk })) }))
            for (const n of ns) {
                if (n.source.kind === 'port') layout.reserved.set(key(n.source.x, n.source.y), n.id)
                if (n.source.kind === 'boundary' && n.source.tile !== undefined) {
                    n.source.y = pinY(region, pins, n.source.tile)
                    layout.reserved.set(key(region.x0, n.source.y), n.id)
                }
                for (const sk of n.sinks) if (!sk.merge) layout.reserved.set(key(sk.x, sk.y), n.id)
            }
            for (const m of merges) layout.reserved.set(key(m.sink.x, m.sink.y), m.id)
            const router = new Router(layout, region, belt, data.ptgMax)
            // Merge belts first: their feeder tiles become ordinary sinks of the item nets.
            let mergeFailed = false
            for (let j = 0; j < merges.length && !mergeFailed; j++) {
                const pt = router.routeMerge(merges[j])
                if (!pt) {
                    mergeFailed = true
                    lastFail = `${merges[j].id}: no room for a lane merge`
                    break
                }
                if (layout.isFree(pt.back.x, pt.back.y)) layout.reserved.set(key(pt.back.x, pt.back.y), '__blocked__')
                for (const n of ns)
                    for (const sk of n.sinks)
                        if (sk.merge?.job === j) {
                            const f = pt.feeders[sk.merge.part]
                            sk.x = f.x
                            sk.y = f.y
                            sk.dir = f.dir
                            layout.reserved.set(key(f.x, f.y), n.id)
                        }
            }
            if (mergeFailed) break
            for (const n of ns) n.sinks.sort((a, b) => fromSource(n, a, region) - fromSource(n, b, region))
            const nsById = new Map(ns.map((n) => [n.id, n]))
            let failed: string | undefined
            for (const id of order) {
                const n = nsById.get(id)
                if (!n) continue
                let r
                try {
                    r = router.routeNet(n)
                } catch (e) {
                    r = { ok: false, failed: (e as Error).message }
                }
                if (!r.ok) {
                    failed = id
                    lastFail = r.failed ?? id
                    break
                }
            }
            if (!failed) return { ok: true, layout, nets: ns, region, pos: pl.pos, shape: pl.shape }
            order = [failed, ...order.filter((n) => n !== failed && byId.has(n))]
        }
    }
    return { ok: false, error: `routing failed (${lastFail})` }
}

function buildNets(
    blocks: Block[],
    pos: Placement['pos'],
    belt: BeltTier,
    data: GameData,
    pins: Pins,
): { nets: Net[]; merges: MergeJob[] } | { error: string } {
    // Lane-shared inputs: one merge belt per port, fed by one sink per item.
    type In = { x: number; y: number; rate: number; merge?: Sink['merge'] }
    const merges: MergeJob[] = []
    const mergeIns = new Map<string, In[]>()
    blocks.forEach((b, i) => {
        const { dx, dy } = pos[i]
        for (const p of b.ports) {
            if (!p.parts) continue
            const job = merges.length
            merges.push({ id: `net:merge:${b.id}:${p.y}`, item: p.item, sink: { x: p.x + dx, y: p.y + dy, dir: E }, parts: p.parts })
            p.parts.forEach((part, k) =>
                mergeIns.set(part.item, [...(mergeIns.get(part.item) ?? []), { x: NaN, y: NaN, rate: part.rate, merge: { job, part: k } }]),
            )
        }
    })

    // Nets: one per produced item, raw items split so each entry belt is within capacity.
    const nets: Net[] = []
    const items = new Set([...blocks.flatMap((b) => b.ports.filter((p) => !p.parts).map((p) => p.item)), ...mergeIns.keys()])
    for (const item of items) {
        const outs: { x: number; y: number; dir: number }[] = []
        const ins: In[] = [...(mergeIns.get(item) ?? [])]
        blocks.forEach((b, i) => {
            const { dx, dy } = pos[i]
            for (const p of b.ports)
                if (p.item === item && !p.parts) {
                    if (p.role === 'out') outs.push({ x: p.x + dx, y: p.y + dy, dir: p.dir })
                    else ins.push({ x: p.x + dx, y: p.y + dy, rate: p.rate })
                }
        })
        if (ins.length === 0) continue
        const fluid = data.items[item]?.fluid ?? false
        if (outs.length > 1) return { error: `${item} produced by several blocks` }
        if (outs.length === 1) {
            const o = outs[0]
            nets.push({
                id: `net:${item}`,
                item,
                fluid,
                rate: ins.reduce((a, c) => a + c.rate, 0),
                source: { kind: 'port', x: o.x, y: o.y, heading: fluid ? W : (o.dir as typeof W) },
                sinks: toSinks(ins),
            })
        } else if (fluid) {
            const tile = pins.tiles[item]?.[0]
            nets.push({ id: `net:raw:${item}`, item, fluid, rate: 0, source: { kind: 'boundary', tile }, sinks: toSinks(ins) })
        } else {
            // First-fit decreasing into full-belt bins.
            let bins: { rate: number; sinks: typeof ins }[] = []
            const sorted = [...ins].sort((a, b) => b.rate - a.rate)
            for (const sk of sorted) {
                const bin = bins.find((bn) => bn.rate + sk.rate <= belt.speed + 1e-9)
                if (bin) {
                    bin.rate += sk.rate
                    bin.sinks.push(sk)
                } else bins.push({ rate: sk.rate, sinks: [sk] })
            }
            const tiles = pins.tiles[item]
            if (tiles && tiles.length < bins.length)
                return { error: `${item} needs ${bins.length} input belts at this rate: give ${bins.length} tiles, e.g. ${tiles[0]},${tiles[0] + 1}` }
            if (tiles && tiles.length > bins.length) {
                // More belts were asked for: share the sinks out, least loaded belt first.
                const k = Math.min(tiles.length, sorted.length)
                bins = Array.from({ length: k }, () => ({ rate: 0, sinks: [] as typeof ins }))
                for (const sk of sorted) {
                    const bin = bins.reduce((a, b) => (b.rate < a.rate ? b : a))
                    bin.rate += sk.rate
                    bin.sinks.push(sk)
                }
                if (bins.some((bn) => bn.rate > belt.speed + 1e-9)) return { error: `${item}: cannot split its belts over the given tiles` }
            }
            // Belts and tiles are matched in edge order so they do not have to cross.
            const meanY = (bn: (typeof bins)[number]) => bn.sinks.reduce((a, c) => a + c.y, 0) / bn.sinks.length
            bins.sort((a, b) => meanY(a) - meanY(b))
            const byY = tiles ? [...tiles].sort((a, b) => (pins.reversed ? b - a : a - b)) : []
            bins.forEach((bn, i) =>
                nets.push({
                    id: `net:raw:${item}:${i}`,
                    item,
                    fluid,
                    rate: bn.rate,
                    source: { kind: 'boundary', tile: byY[i] },
                    sinks: toSinks(bn.sinks),
                }),
            )
        }
    }
    return { nets, merges }
}

/** Single column: the historical layout, only the west channel widens on failure. */
function* columnPlacements(blocks: Block[], netCount: number): Generator<Placement> {
    const pos: Placement['pos'] = []
    let y = 0
    for (let i = 0; i < blocks.length; i++) {
        const b = blocks[i]
        if (i > 0 && blocks[i - 1].bottomIsPipe && b.topIsPipe) y += 1
        pos.push({ dx: 0, dy: y })
        y += b.h
    }
    for (let ch = Math.max(2, Math.ceil(netCount / 2)); ch <= MAX_CHANNEL; ch++) yield { pos, region: { x0: -1 - ch, x1: -2, y0: -2, y1: y + 1 } }
}

const GRID_GAP = 1
/** column counts routed whatever the time limit; ones beyond only while time is left */
const GRID_MIN_TRIES = 2

/** Prefers a small bounding square, then a small area. */
const squareScore = (w: number, h: number) => Math.max(w, h) ** 2 + w * h * 0.1

/**
 * Splits the producer-first block order into contiguous columns, for every column count,
 * best estimated bounding square first. Columns read top-down then bottom-up (snake), so
 * consecutive blocks across a column break sit next to each other.
 */
export function gridCandidates(blocks: Block[]): number[][][] {
    const n = blocks.length
    const order = finalLast(blocks)
    const hs = order.map((i) => blocks[i].h)
    const out: { cols: number[][]; score: number }[] = []
    for (let c = 1; c <= Math.min(n, 8); c++) {
        const cols = linearPartition(hs, c).map((g) => g.map((k) => order[k]))
        const colH = cols.map((g) => g.reduce((a, i) => a + blocks[i].h, 0) + GRID_GAP * (g.length - 1))
        const colW = cols.map((g) => Math.max(...g.map((i) => blocks[i].w)) + 1 + channelGuess(blocks, g))
        const w = colW.reduce((a, x) => a + x, 0)
        const h = Math.max(...colH) + 4
        out.push({ cols, score: squareScore(w, h) })
    }
    out.sort((a, b) => a.score - b.score)
    return out.map((o) => o.cols)
}

function extent(blocks: Block[], pos: Placement['pos']) {
    let x0 = Infinity
    let x1 = -Infinity
    let y0 = Infinity
    let y1 = -Infinity
    blocks.forEach((b, i) => {
        x0 = Math.min(x0, pos[i].dx - 1)
        x1 = Math.max(x1, pos[i].dx + b.w - 1)
        y0 = Math.min(y0, pos[i].dy)
        y1 = Math.max(y1, pos[i].dy + b.h - 1)
    })
    return { w: x1 - x0 + 1, h: y1 - y0 + 1 }
}

/** Block indices in production order, the product's block moved last: it leaves eastwards. */
function finalLast(blocks: Block[]): number[] {
    const order = [...blocks.keys()]
    const fi = blocks.findIndex((b) => b.finalRow !== undefined)
    if (fi >= 0) order.push(...order.splice(fi, 1))
    return order
}

function channelGuess(blocks: Block[], col: number[]) {
    const ports = col.reduce((a, i) => a + blocks[i].ports.length, 0)
    return Math.max(2, Math.ceil(ports / 6))
}

/** Contiguous split of `hs` into `k` groups minimising the tallest group (classic DP). */
function linearPartition(hs: number[], k: number): number[][] {
    const n = hs.length
    const pre = [0]
    for (const h of hs) pre.push(pre[pre.length - 1] + h + GRID_GAP)
    const cost = (a: number, b: number) => pre[b] - pre[a] - GRID_GAP
    const dp: number[][] = Array.from({ length: k + 1 }, () => new Array(n + 1).fill(Infinity))
    const cut: number[][] = Array.from({ length: k + 1 }, () => new Array(n + 1).fill(0))
    dp[0][0] = 0
    for (let g = 1; g <= k; g++)
        for (let b = g; b <= n; b++)
            for (let a = g - 1; a < b; a++) {
                const v = Math.max(dp[g - 1][a], cost(a, b))
                if (v < dp[g][b]) {
                    dp[g][b] = v
                    cut[g][b] = a
                }
            }
    const groups: number[][] = []
    let b = n
    for (let g = k; g >= 1; g--) {
        const a = cut[g][b]
        groups.unshift([...Array(b - a).keys()].map((i) => a + i))
        b = a
    }
    return groups
}

interface GridOpts {
    /** alternate column direction (down, up, down...) */
    snake?: boolean
    /** hard limits on the routing region, so on the result */
    maxW?: number
    maxH?: number
}

/** The knobs a grid placement was built from, so a routed result can be tightened later. */
interface GridShape {
    cols: number[][]
    /** channel width west of each column */
    ch: number[]
    /** empty rows between blocks of a column */
    gap: number
    /** routing rows above and below the blocks */
    margin: number
}

/**
 * Columns side by side, each with its own west channel. Belts that change column go round
 * the blocks through the gaps between them or the margins above and below, so failures
 * widen channels, gaps and margins together, within the size limits when there are some.
 */
function* gridPlacements(blocks: Block[], cols: number[][], opts: GridOpts = {}): Generator<Placement> {
    const base = cols.map((g) => channelGuess(blocks, g))
    // Every channel gets the same extra tiles; a width limit caps how many.
    const chCap = opts.maxW === undefined ? Infinity : Math.floor((opts.maxW - gridWidth0(blocks, cols)) / cols.length)
    if (chCap < 0) return
    for (let extra = 0; extra <= 10; extra++) {
        let gap = GRID_GAP + (extra >= 3 ? 1 : 0) + (extra >= 7 ? 1 : 0)
        if (opts.maxH !== undefined)
            while (gap > GRID_GAP && gridHeight(blocks, cols, gap) > opts.maxH) gap--
        const pl = gridPlacement(blocks, { cols, ch: base.map((c) => c + Math.min(extra, chCap)), gap, margin: 1 + Math.min(extra, 6) }, opts)
        if (pl === 'too-tall') return
        if (pl === 'too-wide') return
        yield pl
    }
}

const gridHeight = (blocks: Block[], cols: number[][], gap: number) =>
    Math.max(...cols.map((g) => g.reduce((a, i) => a + blocks[i].h, 0) + gap * (g.length - 1)))

/** One grid placement for an explicit shape, or the limit it breaks. */
function gridPlacement(blocks: Block[], shape: GridShape, opts: GridOpts = {}): Placement | 'too-tall' | 'too-wide' {
    const { cols, ch, gap, margin } = shape
    const snake = opts.snake ?? true
    const H = gridHeight(blocks, cols, gap)
    if (opts.maxH !== undefined && H > opts.maxH) return 'too-tall'
    const pos: Placement['pos'] = new Array(blocks.length)
    let east = -1
    let x0 = 0
    cols.forEach((g, k) => {
        // Block origin: its port column sits at origin-1, the channel just west of that.
        const X = k === 0 ? 0 : east + 2 + ch[k]
        if (k === 0) x0 = -1 - ch[0]
        const down = !snake || k % 2 === 0
        let y = down ? 0 : H
        for (const i of g) {
            if (down) {
                pos[i] = { dx: X, dy: y }
                y += blocks[i].h + gap
            } else {
                y -= blocks[i].h
                pos[i] = { dx: X, dy: y }
                y -= gap
            }
        }
        east = Math.max(east, ...g.map((i) => X + blocks[i].w - 1))
    })
    const region: Region = { x0, x1: east + 1, y0: -2 - margin, y1: H + 1 + margin }
    if (opts.maxH !== undefined) {
        // Whatever the blocks leave of the height budget is split above and below.
        const spare = opts.maxH - H
        region.y0 = -Math.floor(spare / 2)
        region.y1 = H - 1 + spare + region.y0
    }
    if (opts.maxW !== undefined && region.x1 - region.x0 + 1 > opts.maxW) return 'too-wide'
    return { pos, region, shape }
}

/**
 * Spends the time left on a routed grid layout: narrows one channel, the block gaps or the
 * margins by a tile and reroutes, keeping each change that routes and scores no worse,
 * until nothing improves or time runs out. The first routable shape is usually loose
 * because failures widen every channel at once.
 */
function compact(
    blocks: Block[],
    res: Extract<Routed, { ok: true }>,
    opts: GridOpts,
    score: (w: number, h: number) => number,
    belt: BeltTier,
    data: GameData,
    pins: Pins,
    deadline: number,
): Extract<Routed, { ok: true }> {
    let best = res
    let shape = res.shape
    if (!shape) return best
    const value = (r: Extract<Routed, { ok: true }>) => {
        const b = r.layout.bounds()
        return score(b.w, b.h)
    }
    let bestScore = value(best)
    // A quick pass with two net orders per shape, then, if time is left, a thorough one
    // that gives each tighter shape as many retries as the first layout had.
    for (const attempts of [2, 6]) {
        const dead = new Set<string>()
        for (let improved = true; improved && performance.now() < deadline; ) {
            improved = false
            const s0 = shape
            const moves: [string, GridShape][] = []
            // Widest channels first: they are the likeliest to have spare tiles.
            const byWidth = s0.ch.map((c, k) => ({ c, k })).sort((a, b) => b.c - a.c)
            for (const { c, k } of byWidth) if (c > 1) moves.push([`ch${k}`, { ...s0, ch: s0.ch.map((x, j) => (j === k ? x - 1 : x)) }])
            if (s0.gap > GRID_GAP) moves.push(['gap', { ...s0, gap: s0.gap - 1 }])
            if (s0.margin > 1) moves.push(['margin', { ...s0, margin: s0.margin - 1 }])
            for (const [name, next] of moves) {
                if (performance.now() >= deadline) break
                const tag = `${name}:${JSON.stringify(next.ch)}:${next.gap}:${next.margin}`
                if (dead.has(tag)) continue
                const pl = gridPlacement(blocks, next, opts)
                if (typeof pl === 'string') continue
            const r = routeFirst(blocks, [pl], belt, data, pins, deadline, attempts)
                // Tight margins can route a belt that side-loads into another one; the router
                // does not see it, the validator does.
                const valid = r.ok && validate(r.layout, { ugMax: belt.ugMax, ptgMax: data.ptgMax, x0: r.region.x0 }).errors.length === 0
                if (r.ok && valid && value(r) <= bestScore) {
                    best = r
                    bestScore = value(r)
                    shape = next
                    improved = true
                    break
                }
                dead.add(tag)
            }
        }
    }
    return best
}

/**
 * Tightens a routed grid layout, then rearranges its blocks while time is left, and
 * tightens again after each rearrangement that pays off.
 */
function optimize(
    blocks: Block[],
    res: Extract<Routed, { ok: true }>,
    opts: GridOpts,
    score: (w: number, h: number) => number,
    belt: BeltTier,
    data: GameData,
    pins: Pins,
    deadline: number,
    rearrange: boolean,
): Extract<Routed, { ok: true }> {
    let best = compact(blocks, res, opts, score, belt, data, pins, deadline)
    while (rearrange && performance.now() < deadline) {
        const next = reorder(blocks, best, opts, score, belt, data, pins, deadline)
        if (next === best) break
        best = compact(blocks, next, opts, score, belt, data, pins, deadline)
    }
    return best
}

/**
 * One step of local search on which column each block sits in and in what order: swaps of
 * two blocks and moves of a block to a neighbouring column, keeping the channels, gaps and
 * margins. The most promising arrangements by block extent go first, those that cannot
 * beat the current score even before routing are skipped, and the first one that routes,
 * validates and scores better is returned. Columns take the width of their widest block,
 * so grouping blocks of similar width is where the area comes from.
 */
function reorder(
    blocks: Block[],
    res: Extract<Routed, { ok: true }>,
    opts: GridOpts,
    score: (w: number, h: number) => number,
    belt: BeltTier,
    data: GameData,
    pins: Pins,
    deadline: number,
): Extract<Routed, { ok: true }> {
    const shape = res.shape
    if (!shape) return res
    const current = (() => {
        const b = res.layout.bounds()
        return score(b.w, b.h)
    })()
    // The product block stays last so its belt keeps a straight way out.
    const fixed = blocks.findIndex((b) => b.finalRow !== undefined)
    const cols = shape.cols
    const variants: number[][][] = []
    const at: [number, number][] = cols.flatMap((g, c) => g.map((_, k) => [c, k] as [number, number]))
    for (let a = 0; a < at.length; a++)
        for (let z = a + 1; z < at.length; z++) {
            const [ca, ka] = at[a]
            const [cz, kz] = at[z]
            if (cols[ca][ka] === fixed || cols[cz][kz] === fixed) continue
            const v = cols.map((g) => [...g])
            ;[v[ca][ka], v[cz][kz]] = [v[cz][kz], v[ca][ka]]
            variants.push(v)
        }
    for (let c = 0; c < cols.length; c++)
        for (const d of [c - 1, c + 1]) {
            if (d < 0 || d >= cols.length || cols[c].length < 2) continue
            for (let k = 0; k < cols[c].length; k++) {
                const i = cols[c][k]
                if (i === fixed) continue
                const v = cols.map((g) => [...g])
                v[c].splice(k, 1)
                // Into the neighbour at the end nearest to where the block was.
                const into = d < c ? v[d].length : 0
                v[d].splice(fixed >= 0 && v[d].at(-1) === fixed && into === v[d].length ? into - 1 : into, 0, i)
                variants.push(v)
            }
        }
    const ranked = variants
        .map((v) => ({ v, pl: gridPlacement(blocks, { ...shape, cols: v }, opts) }))
        .filter((o): o is { v: number[][]; pl: Placement } => typeof o.pl !== 'string')
        .map((o) => {
            const e = extent(blocks, o.pl.pos)
            return { ...o, bound: score(e.w, e.h) }
        })
        // Routing only adds to the blocks' own extent.
        .filter((o) => o.bound < current)
        .sort((a, b) => a.bound - b.bound)
    for (const { pl } of ranked) {
        if (performance.now() >= deadline) break
        const r = routeFirst(blocks, [pl], belt, data, pins, deadline, 2)
        if (!r.ok) continue
        const b = r.layout.bounds()
        if (score(b.w, b.h) >= current) continue
        if (validate(r.layout, { ugMax: belt.ugMax, ptgMax: data.ptgMax, x0: r.region.x0 }).errors.length) continue
        return r
    }
    return res
}

/** Spare channel tiles per column (width) or spare rows (height) a split leaves; <0 does not fit. */
function slack(blocks: Block[], cols: number[][], axis: 'width' | 'height', size: number) {
    if (axis === 'height') return size - Math.max(...cols.map((g) => g.reduce((a, i) => a + blocks[i].h, 0) + GRID_GAP * (g.length - 1)))
    return Math.floor((size - gridWidth0(blocks, cols)) / cols.length)
}

/** Width of a column split with the guessed channels, before any widening. */
function gridWidth0(blocks: Block[], cols: number[][]) {
    return cols.reduce((a, g, k) => a + Math.max(...g.map((i) => blocks[i].w)) + 1 + channelGuess(blocks, g) + (k > 0 ? 1 : 0), 0) + 1
}

/**
 * Fits the layout in a width or a height, in the unrotated frame (inputs on the west), and
 * lets the other side follow: as many columns as the width allows, or as few as the height
 * allows, since either keeps the free side as short as it can be.
 */
function routeCustom(
    blocks: Block[],
    axis: 'width' | 'height',
    size: number,
    belt: BeltTier,
    data: GameData,
    pins: Pins,
    deadline: number,
): { res: Extract<Routed, { ok: true }>; columns: number } | { error: string } {
    const order = finalLast(blocks)
    const hs = order.map((i) => blocks[i].h)
    const n = blocks.length
    const partition = (c: number) => linearPartition(hs, c).map((g) => g.map((k) => order[k]))
    let tries = 0
    let lastError = ''
    const opts: GridOpts = axis === 'height' ? { maxH: size } : { maxW: size }
    // Fewest rows first for a width, fewest columns first for a height. A split that fills
    // the limit to the last tile leaves the router no room and fails slowly, so splits
    // with some slack go first.
    const fits = [...Array(n).keys()]
        .map((k) => (axis === 'height' ? k + 1 : n - k))
        .map((c) => ({ c, cols: partition(c) }))
        .map((o) => ({ ...o, slack: slack(blocks, o.cols, axis, size) }))
        .filter((o) => o.slack >= 0)
    const ordered = [...fits.filter((o) => o.slack >= 1), ...fits.filter((o) => o.slack < 1)]
    for (const { c, cols } of ordered) {
        const r = routeFirst(blocks, gridPlacements(blocks, cols, opts), belt, data, pins, deadline)
        if (r.ok) return { res: r, columns: c }
        lastError = r.error
        tries++
        if (performance.now() > deadline) break
    }
    if (tries === 0) {
        const need =
            axis === 'height'
                ? Math.max(...hs)
                : Math.max(...blocks.map((b) => b.w + 1)) + channelGuess(blocks, order) + 2
        return { error: `${axis} of ${size} tiles is too small: at least ${need} needed` }
    }
    return { error: `no layout fits a ${axis} of ${size} tiles (${lastError})` }
}

/**
 * Whether an edge entity can take a belt or pipe coming from outside. An underground exit is
 * fed from inside, and a splitter or underground entrance only from behind.
 */
function takesFromWest(e: Ent) {
    if (e.kind === 'belt') return e.dir !== W
    if (e.kind === 'ug' || e.kind === 'splitter') return e.ugType !== 'output' && e.dir === E
    return true
}

function sinkRate(n: Net, blocks: Block[]) {
    let total = 0
    for (const b of blocks)
        for (const io of [...b.spec.mainFluidIn]) if (io.id === n.item) total += io.rate
    return total
}

function toSinks(ins: { x: number; y: number; merge?: Sink['merge'] }[]): Sink[] {
    return ins.map((i) => ({ x: i.x, y: i.y, dir: E, ...(i.merge ? { merge: i.merge } : {}) }))
}

/** Routing order of a net's sinks: nearest to where its items come from first. */
function fromSource(n: Net, sk: Sink, region: Region) {
    if (n.source.kind === 'port') return Math.abs(sk.x - n.source.x) + Math.abs(sk.y - n.source.y)
    if (n.source.y !== undefined) return sk.x - region.x0 + Math.abs(sk.y - n.source.y)
    return sk.x - region.x0 + Math.abs(sk.y)
}

function span(n: Net) {
    const pts = n.sinks.filter((s) => !s.merge).map((s) => ({ x: s.x, y: s.y }))
    if (n.source.kind === 'port') pts.push({ x: n.source.x, y: n.source.y })
    if (!pts.length) return 0
    const xs = pts.map((p) => p.x)
    const ys = pts.map((p) => p.y)
    return Math.max(...xs) - Math.min(...xs) + Math.max(...ys) - Math.min(...ys)
}

/** Pinned raw input tiles that apply to this layout. */
interface Pins {
    tiles: Record<string, number[]>
    /** the tile count runs against the unrotated y axis (inputs on N or E) */
    reversed: boolean
}

function pinsFor(s: Settings, blocks: Block[], belt: BeltTier, data: GameData): Pins | { error: string } {
    const q = QUARTERS[s.inputSide ?? 'W']
    const pins: Pins = { tiles: {}, reversed: q === 1 || q === 2 }
    if (!s.pinsOn || !s.pins) return pins
    const free = buildNets(blocks, blocks.map(() => ({ dx: 0, dy: 0 })), belt, data, pins)
    if ('error' in free) return free
    const raw = new Set(free.nets.filter((n) => n.source.kind === 'boundary').map((n) => n.item))
    const owner = new Map<number, string>()
    for (const [item, list] of Object.entries(s.pins)) {
        // Pins of items this product does not take are kept in the settings but ignored here.
        if (!raw.has(item)) continue
        const tiles = [...new Set(list.filter((t) => Number.isInteger(t) && t >= 1))]
        if (!tiles.length) continue
        for (const t of tiles) {
            const other = owner.get(t)
            if (other) return { error: `input tile ${t} is given to both ${other} and ${item}` }
            owner.set(t, item)
        }
        pins.tiles[item] = tiles
    }
    if (s.arrangement === 'custom') {
        // The limit only bounds the pins when it is the length of the input edge.
        const edge = s.inputSide === 'N' || s.inputSide === 'S' ? 'width' : 'height'
        const far = Math.max(0, ...owner.keys())
        if (s.custom.axis === edge && far > s.custom.size)
            return { error: `input tile ${far} is outside the max ${edge} of ${s.custom.size}` }
    }
    return pins
}

/** Region stretched along the input edge so every pinned tile lies in it. */
function pinRegion(r: Region, pins: Pins): Region {
    const far = Math.max(0, ...Object.values(pins.tiles).flat())
    if (!far) return r
    return pins.reversed ? { ...r, y0: Math.min(r.y0, r.y1 - far + 1) } : { ...r, y1: Math.max(r.y1, r.y0 + far - 1) }
}

/** Unrotated y of a pinned tile: tiles count from the region end that becomes left or top. */
const pinY = (r: Region, pins: Pins, tile: number) => (pins.reversed ? r.y1 - tile + 1 : r.y0 + tile - 1)

const fmt = (x: number) => (Number.isInteger(x) ? `${x}` : x.toFixed(2).replace(/0+$/, ''))
