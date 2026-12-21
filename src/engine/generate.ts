import type { BeltTier, GameData, PoleData } from '../data/types.ts'
import { type Block, buildBlock } from './block.ts'
import { toBlueprint, type BlueprintJson } from './blueprint.ts'
import { Budget, type Stage } from './budget.ts'
import { type Dir, E, N, S, W, key } from './geom.ts'
import { QUARTERS, rotateD, rotateLayout, rotateRect } from './rotate.ts'
import { type Ent, Layout } from './grid.ts'
import { planBlocks, machineSummary } from './plan.ts'
import { POLE_SPOT, connectPoles, coverPoles } from './power.ts'
import { BLOCKED, type MergeJob, type Net, type Region, Router, type Sink } from './route.ts'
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
    /** every tile the product leaves from: more than one when its belts could not be joined */
    outputs?: { x: number; y: number; item: string; dir: Dir }[]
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

/** What every stage of the layout search needs. */
interface Env {
    belt: BeltTier
    data: GameData
    pins: Pins
    budget: Budget
}

interface Planned {
    blocks: Block[]
    sol: Solution
    settings: Settings
    warnings: string[]
}

/** `inner` is internal: the parallel fallback calls itself with the rate shared out. */
export function generate(settings: Settings, data: GameData, inner?: { copies: number; budget: Budget }): GenerateResult {
    const copies = inner?.copies ?? 1
    const budget = inner?.budget ?? new Budget(timeLimitSeconds(settings), settings.workLimit)
    let sol: Solution
    try {
        sol = solve(settings, data)
    } catch (e) {
        return failure((e as Error).message)
    }

    const tiers = settings.belt === 'auto' ? data.belts : [data.belts[settings.belt]]
    let lastError = 'no belt tier fits'
    let layoutError: string | undefined
    // Worst load over its belt's capacity at the fastest tier tried, for the fallbacks.
    let overload = 0
    const layout = (p: Planned, belt: BeltTier, stage: Stage, own = budget) => {
        const res = layoutBlocks(p.blocks, belt, p.settings, data, p.sol, own, copies, stage)
        return { ...res, warnings: [...p.warnings, ...p.sol.warnings, ...p.blocks.flatMap((b) => b.warnings), ...res.warnings] }
    }
    for (const belt of tiers) {
        const p = planTier(settings, data, belt, false)
        if ('error' in p) {
            lastError = p.error
            overload = p.overload ?? overload
            continue
        }
        const res = layout(p, belt, 'last')
        if (res.ok) return res
        // A tier that got as far as placement says more than a later "belt too slow".
        layoutError ??= res.error ?? 'routing failed'
        if (budget.past('last')) break
    }
    if (layoutError || copies > 1 || settings.saturated === 'off') return failure(layoutError ?? lastError, { solution: sol })

    // Splitting is also worth a try when a machine's sides are too short for its belts:
    // smaller blocks can share belts that a single one fills.
    const bySplit = (own: Budget) => {
        const belt = tiers[tiers.length - 1]
        const p = planTier(settings, data, belt, true)
        return 'error' in p ? failure(p.error) : layout(p, belt, 'last', own)
    }
    // Belt loads scale with the rate, so this many copies brings the worst one under its
    // capacity; machine rounding may still need one more.
    const byCopies = (own: Budget) => {
        for (let k = Math.max(2, Math.ceil(overload - 1e-9)); overload > 1 && k <= Math.ceil(overload) + 2 && k <= MAX_COPIES; k++) {
            const each: Settings = { ...settings, rate: settings.rate / k, custom: { ...settings.custom } }
            if (settings.arrangement === 'custom' && settings.custom.axis === edgeAxis(settings)) {
                // The copies share the length of the input edge, some tiles apart.
                const apart = copyGap(data.poles[settings.pole])
                each.custom.size = Math.floor((settings.custom.size + apart) / k) - apart
            }
            const res = generate(each, data, { copies: k, budget: own })
            if (!res.ok && res.error?.startsWith('belt too slow')) continue
            const machines = res.machines.map((m) => ({ ...m, exact: m.exact * k, count: Math.ceil(m.exact * k - 1e-9) }))
            return { ...res, solution: sol, machines }
        }
        return failure(lastError)
    }
    const tries = settings.saturated === 'split' ? [bySplit(budget)] : settings.saturated === 'copies' ? [byCopies(budget)] : [bySplit(budget.half()), byCopies(budget)]
    const best = tries.reduce((x, y) => (resultScore(settings, y) < resultScore(settings, x) || (y.ok && !x.ok) ? y : x))
    if (best.ok) return best
    const errors = tries.map((t) => t.error!)
    return failure(errors.find((e) => !e.startsWith('belt too slow')) ?? lastError, { solution: sol })
}

const failure = (error: string, extra: Partial<GenerateResult> = {}): GenerateResult => ({
    ok: false,
    error,
    warnings: [],
    blocks: [],
    wires: [],
    machines: [],
    built: [],
    validation: [],
    inputs: [],
    copies: 1,
    ...extra,
})

/**
 * Plans the blocks for one belt tier. A block that does not fit gives up direct insertion
 * first, then lets the recipe go to the next machine able to craft it.
 */
function planTier(settings: Settings, data: GameData, belt: BeltTier, split: boolean): Planned | { error: string; overload?: number } {
    let s = settings
    const warnings: string[] = []
    const noDI = new Set<string>()
    const tight = new Set<string>()
    let error = ''
    for (let attempt = 0; attempt < 40; attempt++) {
        const sol = solve(s, data)
        const specs = planBlocks(sol, s, { noDI, ...(split ? { split: { belt: belt.speed, lane: belt.speed / 2, tight } } : {}) })
        const blocks: Block[] = []
        let failed: { recipe: string; error: string; di: boolean } | undefined
        if (specs.length > MAX_BLOCKS) return { error: `the chain needs ${specs.length} blocks at this rate, more than can be laid out: lower the rate` }
        for (const spec of specs) {
            const b = buildBlock(spec, { data, settings: s, belt })
            if ('error' in b) {
                failed = { recipe: spec.main.recipe.id, error: b.error, di: !!spec.di }
                break
            }
            blocks.push(b)
        }
        if (!failed) {
            const over = blocks.flatMap((b) => b.loads).filter((l) => l.rate > l.cap * (1 + 1e-9))
            if (!over.length) return { blocks, sol, settings: s, warnings }
            const names = [...new Set(over.map((o) => `${o.item} ${o.rate.toFixed(2)}/s > ${o.cap}/s`))]
            return { error: `belt too slow: ${names.join(', ')}`, overload: Math.max(...over.map((o) => o.rate / o.cap)) }
        }
        error = failed.error
        const id = failed.recipe
        if (failed.di && !noDI.has(id)) {
            noDI.add(id)
            continue
        }
        // Smaller blocks let two raw inputs share a belt, which frees a track.
        if (split && !tight.has(id)) {
            tight.add(id)
            continue
        }
        const recipe = data.recipes[id]
        const current = sol.nodes.get(id)!.machine.id
        const fr = (m: string) => (FALLBACK_RANK.indexOf(m) + 100) % 100
        const next = [...recipe.producers].sort((a, b) => fr(a) - fr(b)).filter((m) => fr(m) > fr(current))[0]
        if (!next) break
        noDI.delete(id)
        warnings.push(`${recipe.name}: ${data.machines[current].name} does not fit, using ${data.machines[next].name}`)
        s = { ...s, machineFor: { ...s.machineFor, [id]: next } }
    }
    return { error }
}

/** No layout with more blocks than this has a chance to route in the longest time allowed. */
const MAX_BLOCKS = 200

/** Most parallel copies the fallback builds before it reports the belt as too slow. */
const MAX_COPIES = 8

/** Empty rows between copies: pipes of different copies must not touch, and a pole must fit. */
const copyGap = (pole: PoleData) => Math.max(1, pole.size)

/** Columns the belt joining several product belts adds on the output edge. */
const JOIN_WIDTH = 3

/** Blueprint side that runs along the input edge. */
const edgeAxis = (s: Settings) => (s.inputSide === 'N' || s.inputSide === 'S' ? 'width' : 'height')

interface Placement {
    /** offset of each block's local origin */
    pos: { dx: number; dy: number }[]
    region: Region
    /** set for grid placements, which compact() can tighten */
    shape?: GridShape
}

type RoutedOk = { ok: true; layout: Layout; nets: Net[]; region: Region; pos: Placement['pos']; shape?: GridShape }
type Routed = RoutedOk | { ok: false; error: string }

type Score = (w: number, h: number) => number

const finalsOf = (blocks: Block[]) => blocks.flatMap((b, i) => (b.finalRow !== undefined ? [i] : []))

/** Finds, tightens and rearranges a layout in the arrangement the settings ask for. */
function arrange(blocks: Block[], s: Settings, env: Env, copies: number, stage: Stage): { res: RoutedOk; columns: number; warnings: string[] } | { error: string } {
    const { budget } = env
    const warnings: string[] = []
    const rng = random(s.variant ?? 0)
    const order = blockOrder(blocks, s.variant ? rng : undefined)
    const units = unitsOf(blocks, order)
    const improve = (res: RoutedOk, opts: GridOpts, score: Score) => {
        const best = optimize(blocks, res, opts, score, env, s.reorder)
        return s.variant && s.reorder ? explore(blocks, best, opts, score, env, rng) : best
    }
    if (s.arrangement === 'grid' && units.length > 1) {
        // Copies are stacked along the input edge, so 2D judges the shape of the whole stack.
        const score: Score = (w, h) => squareScore(w, h * copies + copies - 1)
        // The estimate behind the candidate order ignores routing, so column counts are
        // routed while time is left and the most compact result is kept. One column stays in
        // the running: with very wide blocks it is the squarest shape.
        let best: { res: RoutedOk; columns: number; score: number } | undefined
        for (const cols of gridCandidates(blocks, units)) {
            if (budget.past(best ? 'improve' : 'first')) break
            const n = cols.length
            const placements = () => (n === 1 ? columnPlacements(blocks, env) : gridPlacements(blocks, cols))
            // Routing only adds to the blocks' own extent, so a hopeless candidate is
            // skipped before paying for it.
            const ext = extent(blocks, placements().next().value!.pos)
            if (best && score(ext.w, ext.h) >= best.score) continue
            const r = routeFirst(blocks, placements(), env, { stage: best ? 'improve' : 'first', attempts: 1 })
            if (!r.ok) continue
            const v = valueOf(r, score)
            if (!best || v < best.score) best = { res: r, columns: n, score: v }
        }
        if (best) return { res: improve(best.res, {}, score), columns: best.columns, warnings }
        warnings.push('2D arrangement failed to route, blocks stacked in one column')
    }
    if (s.arrangement === 'custom') {
        // The limit is given for the finished blueprint; a quarter turn swaps the sides.
        const swap = QUARTERS[s.inputSide ?? 'W'] % 2 === 1
        const axis = (s.custom.axis === 'width') !== swap ? 'width' : 'height'
        const joined = axis === 'width' && finalsOf(blocks).length * copies > 1
        const size = s.custom.size - (joined ? JOIN_WIDTH : 0)
        const r = routeCustom(blocks, units, axis, size, env, stage)
        // No fallback: a layout that breaks the limit is not what was asked for.
        if ('error' in r) return r
        // Only the free side matters once the fixed one is within the limit.
        const free: Score = axis === 'width' ? (w, h) => h * 1000 + w : (w, h) => w * 1000 + h
        return { res: improve(r.res, axis === 'height' ? { maxH: size } : { maxW: size }, free), columns: r.columns, warnings }
    }
    if (s.arrangement === 'row' && units.length > 1) {
        // One block per column, all top-aligned: the free band under the shorter blocks and
        // the margins carry the belts that run along the row.
        const opts: GridOpts = { snake: false }
        const r = routeFirst(blocks, gridPlacements(blocks, units, opts), env, { stage: 'first' })
        if (r.ok) return { res: improve(r, opts, (w, h) => w * h), columns: units.length, warnings }
        warnings.push(
            budget.over
                ? 'row arrangement not found within the time limit, blocks stacked in one column; allow more compute time'
                : 'row arrangement failed to route, blocks stacked in one column',
        )
    }
    const r = routeFirst(blocks, columnPlacements(blocks, env), env, { stage })
    return r.ok ? { res: r, columns: 1, warnings } : { error: r.error }
}

function layoutBlocks(
    blocks: Block[],
    belt: BeltTier,
    s: Settings,
    data: GameData,
    sol: Solution,
    budget: Budget,
    copies: number,
    stage: Stage,
): GenerateResult {
    const empty = (error: string) => failure(error, { blocks, copies })
    const pins = pinsFor(s, blocks, belt, data)
    if ('error' in pins) return empty(pins.error)
    const env: Env = { belt, data, pins, budget }
    const probe = buildNets(blocks, blocks.map(() => ({ dx: 0, dy: 0 })), env)
    if ('error' in probe) return empty(probe.error)
    const found = arrange(blocks, s, env, copies, stage)
    if ('error' in found) return empty(found.error)
    const { columns, warnings } = found
    const { nets, region, pos, layout: single } = found.res

    // The product leaves on the east edge even when a wider block sits in the same column.
    const east = single.bounds().x1
    let exits = finalsOf(blocks).map((i) => {
        let x = pos[i].dx + blocks[i].w - 1
        const y = pos[i].dy + blocks[i].finalRow!
        const last = single.at(x, y)!
        while (x < east && single.isFree(x + 1, y)) single.add({ ...last, x: ++x, y })
        return { x, y, rate: [...blocks[i].spec.mainOut, ...blocks[i].spec.mainFluidOut][0].rate }
    })

    // Pinned tiles count from the routing region, so a copy repeats them one region further.
    const pinned = nets.some((n) => n.source.kind === 'boundary' && n.source.y !== undefined)
    const one = single.bounds()
    const pole = data.poles[s.pole]
    const step = (pinned ? region.y1 - region.y0 + 1 : one.h) + copyGap(pole)

    // Copies are identical, so the poles that power them are placed once and copied with the rest.
    const cover = coverPoles(single, pole, one)
    if (cover.unpowered.length) warnings.push(`${cover.unpowered.length * copies} entities without power`)
    let routed = single
    if (copies > 1) {
        routed = single.clone()
        for (let c = 1; c < copies; c++)
            for (const e of single.ents.values())
                routed.add({ ...e, y: e.y + c * step, fluidConns: e.fluidConns?.map((f) => ({ ...f, y: f.y + c * step })) })
        exits = Array.from({ length: copies }, (_, c) => exits.map((e) => ({ ...e, y: e.y + c * step }))).flat()
    }
    const out = joinExits(routed, exits, belt, warnings)
    const poles = [...routed.ents.values()].filter((e) => e.kind === 'pole')
    const power = connectPoles(routed, pole, poles, routed.bounds())
    if (power.disconnected) warnings.push('electric network split in several parts')
    const wires = power.wires
    if ([...routed.ents.values()].some((e) => e.name === 'biochamber'))
        warnings.push('biochambers burn nutrients: the blueprint does not supply them')

    const validation = validate(routed, {
        ugMax: belt.ugMax,
        ptgMax: data.ptgMax,
        x0: region.x0,
        recipes: data.recipes,
        power: { pole, wires },
    }).errors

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
            if (e.owner === n.id && e.x === region.x0 && !routed.hasFeeder(e.x, e.y) && takesFromWest(e))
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
    const outputs = out.map((o) => {
        const { tile: _t, ...m } = mark(o.x, o.y, E)
        return { item: sol.target, ...m }
    })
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
        machines: machineSummary(sol, blocks),
        built: [...built.values()],
        stats: { width: fb.w, height: fb.h, entities: routed.ents.size, counts },
        columns,
        validation,
        output: outputs[outputs.length - 1],
        outputs,
        inputs,
        frame: grid,
        copies,
        copyStep: copies > 1 ? step : undefined,
    }
}

/**
 * Joins several product belts into one, in a column east of everything. Belts side-loading
 * into it all fill the same lane; when that is not enough, the upper half flows down and the
 * lower half up, and the two meet on one belt, a lane each. Returns the tiles the product
 * leaves from.
 */
function joinExits(layout: Layout, exits: { x: number; y: number; rate: number }[], belt: BeltTier, warnings: string[]): { x: number; y: number }[] {
    if (exits.length < 2) return exits
    const list = [...exits].sort((a, b) => a.y - b.y)
    const { id: _id, track: _track, ...last } = layout.at(list[0].x, list[0].y)!
    const fluid = last.kind === 'pipe'
    // The column keeps one empty tile from the layout: belts there end pointing east and
    // would spill into it.
    const x = layout.bounds().x1 + 2
    for (const e of list)
        for (let tx = e.x + 1; tx < x; tx++)
            if (!layout.isFree(tx, e.y)) {
                warnings.push(`the product leaves on ${list.length} belts: no room to join them`)
                return exits
            }
    const add = (tx: number, ty: number, dir: Dir) =>
        layout.add(fluid ? { ...last, x: tx, y: ty } : { ...last, kind: 'belt', name: belt.belt, x: tx, y: ty, dir })
    const lane = belt.speed / 2 + 1e-9
    const total = (l: typeof list) => l.reduce((a, e) => a + e.rate, 0)
    const yEnd = list[list.length - 1].y
    let meet = yEnd
    if (!fluid && total(list) > lane) {
        const k = list.findIndex((_, i) => i > 0 && total(list.slice(0, i)) <= lane && total(list.slice(i)) <= lane && list[i].y - list[i - 1].y > 1)
        if (k < 0) {
            warnings.push(`the product leaves on ${list.length} belts: together they exceed one belt`)
            return exits
        }
        meet = list[k].y - 1
    }
    for (const e of list) for (let tx = e.x + 1; tx < x; tx++) add(tx, e.y, E)
    for (let y = list[0].y; y < meet; y++) add(x, y, S)
    for (let y = meet + 1; y <= yEnd; y++) add(x, y, N)
    add(x, meet, E)
    return [{ x, y: meet }]
}

/** Tries placements in order and returns the first one every net can be routed in. */
function routeFirst(blocks: Block[], placements: Iterable<Placement>, env: Env, { stage, attempts = 3 }: { stage: Stage; attempts?: number }): Routed {
    const { belt, data, pins, budget } = env
    let lastFail = 'no placement'
    // Net order that worked last, carried across placements so retries start from it.
    let order: string[] | undefined
    let tried = 0
    const finals = finalsOf(blocks)
    for (const pl of placements) {
        const built = buildNets(blocks, pl.pos, env)
        if ('error' in built) return { ok: false, error: built.error }
        const { nets, merges } = built
        if (!order) order = [...nets].sort((a, b) => span(b) - span(a) || b.sinks.length - a.sinks.length).map((n) => n.id)
        const region = pinRegion(pl.region, pins)
        const base = new Layout()
        blocks.forEach((b, i) => {
            const { dx, dy } = pl.pos[i]
            for (const e of b.ents)
                base.add({ ...e, x: e.x + dx, y: e.y + dy, fluidConns: e.fluidConns?.map((c) => ({ ...c, x: c.x + dx, y: c.y + dy })) })
            // Belts may cross a block's interface rows, but not where its poles must stand.
            for (const t of b.poleSpots) base.reserved.set(key(t.x + dx, t.y + dy), POLE_SPOT)
        })
        // Keep the product's ways out to the east edge clear.
        for (const i of finals)
            for (let x = pl.pos[i].dx + blocks[i].w; x <= region.x1; x++) base.reserved.set(key(x, pl.pos[i].dy + blocks[i].finalRow!), BLOCKED)
        for (let attempt = 0; attempt < attempts; attempt++) {
            // One attempt always runs, so a tight limit still yields an answer or a real reason.
            if (tried++ > 0 && budget.past(stage))
                return { ok: false, error: `time limit reached (${lastFail}); allow more compute time or lower the rate` }
            // Setting up counts as work too, or a work limit would not end tiny searches.
            budget.spend(300)
            const layout = base.clone()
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
            const router = new Router(layout, region, belt, data.ptgMax, budget, stage)
            // Merge belts first: their feeder tiles become ordinary sinks of the item nets.
            let mergeFailed = false
            for (let j = 0; j < merges.length && !mergeFailed; j++) {
                const pt = router.routeMerge(merges[j])
                if (!pt) {
                    mergeFailed = true
                    lastFail = `${merges[j].id}: no room for a lane merge`
                    break
                }
                if (layout.isFree(pt.back.x, pt.back.y)) layout.reserved.set(key(pt.back.x, pt.back.y), BLOCKED)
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
            const r = router.routeAll(order.flatMap((id) => nsById.get(id) ?? []))
            if (r.ok) return { ok: true, layout, nets: ns, region, pos: pl.pos, shape: pl.shape }
            lastFail = r.failed!
            order = [r.net!, ...order.filter((n) => n !== r.net)]
        }
    }
    return { ok: false, error: `routing failed (${lastFail})` }
}

function buildNets(
    blocks: Block[],
    pos: Placement['pos'],
    { belt, data, pins }: Pick<Env, 'belt' | 'data' | 'pins'>,
): { nets: Net[]; merges: MergeJob[] } | { error: string } {
    // Lane-shared inputs: one merge belt per port, fed by one sink per item.
    type In = { x: number; y: number; rate: number; src?: string; merge?: Sink['merge'] }
    const merges: MergeJob[] = []
    const mergeIns = new Map<string, In[]>()
    blocks.forEach((b, i) => {
        const { dx, dy } = pos[i]
        for (const p of b.ports) {
            if (!p.parts) continue
            const job = merges.length
            merges.push({ id: `net:merge:${b.id}:${p.y}`, item: p.item, sink: { x: p.x + dx, y: p.y + dy, dir: E }, parts: p.parts })
            p.parts.forEach((part, k) =>
                mergeIns.set(part.item, [...(mergeIns.get(part.item) ?? []), { x: NaN, y: NaN, rate: part.rate, src: part.src, merge: { job, part: k } }]),
            )
        }
    })

    // Nets: one per produced item, raw items split so each entry belt is within capacity.
    const nets: Net[] = []
    const items = new Set([...blocks.flatMap((b) => b.ports.filter((p) => !p.parts).map((p) => p.item)), ...mergeIns.keys()])
    for (const item of items) {
        const outs: { x: number; y: number; dir: number; src?: string }[] = []
        const ins: In[] = [...(mergeIns.get(item) ?? [])]
        blocks.forEach((b, i) => {
            const { dx, dy } = pos[i]
            for (const p of b.ports)
                if (p.item === item && !p.parts) {
                    if (p.role === 'out') outs.push({ x: p.x + dx, y: p.y + dy, dir: p.dir, src: p.src })
                    else ins.push({ x: p.x + dx, y: p.y + dy, rate: p.rate, src: p.src })
                }
        })
        if (ins.length === 0) continue
        const fluid = data.items[item]?.fluid ?? false
        if (outs.length > 0) {
            // Solids: each producing block has its own consumers. Fluids: one pipe network, the
            // other producers are joined to it like consumers.
            const sources = fluid ? [outs[0]] : outs
            for (const o of sources) {
                const mine = fluid ? [...ins, ...outs.slice(1).map((x) => ({ ...x, rate: 0 }))] : ins.filter((i) => outs.length === 1 || i.src === o.src)
                if (!mine.length) continue
                nets.push({
                    id: sources.length > 1 ? `net:${item}:${o.src}` : `net:${item}`,
                    item,
                    fluid,
                    rate: mine.reduce((a, c) => a + c.rate, 0),
                    source: { kind: 'port', x: o.x, y: o.y, heading: fluid ? W : (o.dir as typeof W) },
                    sinks: toSinks(mine),
                })
            }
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
function* columnPlacements(blocks: Block[], env: Env): Generator<Placement> {
    const built = buildNets(blocks, blocks.map(() => ({ dx: 0, dy: 0 })), env)
    const netCount = 'error' in built ? 0 : built.nets.length
    const pos: Placement['pos'] = []
    let y = 0
    for (let i = 0; i < blocks.length; i++) {
        const b = blocks[i]
        if (i > 0 && blocks[i - 1].bottomIsPipe && b.topIsPipe) y += 1
        pos.push({ dx: 0, dy: y })
        y += b.h
    }
    const from = Math.max(2, Math.ceil(netCount / 2))
    for (let ch = from; ch <= Math.max(MAX_CHANNEL, from + 8); ch++) yield { pos, region: { x0: -1 - ch, x1: -2, y0: -2, y1: y + 1 } }
}

const GRID_GAP = 1

/** Prefers a small bounding square, then a small area. */
const squareScore = (w: number, h: number) => Math.max(w, h) ** 2 + w * h * 0.1

/**
 * Splits the producer-first block order into contiguous columns, for every column count,
 * best estimated bounding square first. Columns read top-down then bottom-up (snake), so
 * consecutive blocks across a column break sit next to each other.
 */
export function gridCandidates(blocks: Block[], units: number[][]): number[][][] {
    const out: { cols: number[][]; score: number }[] = []
    for (let c = 1; c <= Math.min(units.length, 8); c++) {
        const cols = splitColumns(blocks, units, c)
        const colH = cols.map((g) => stackHeight(blocks, g, GRID_GAP))
        const colW = cols.map((g) => Math.max(...g.map((i) => blocks[i].w)) + 1 + channelGuess(blocks, g))
        const w = colW.reduce((a, x) => a + x, 0)
        const h = Math.max(...colH) + 4
        out.push({ cols, score: squareScore(w, h) })
    }
    out.sort((a, b) => a.score - b.score)
    return out.map((o) => o.cols)
}

const stackHeight = (blocks: Block[], g: number[], gap: number) => g.reduce((a, i) => a + blocks[i].h, 0) + gap * (g.length - 1)

/** Contiguous split of the units into `c` columns, the tallest as short as possible. */
const splitColumns = (blocks: Block[], units: number[][], c: number) =>
    linearPartition(
        units.map((u) => stackHeight(blocks, u, GRID_GAP)),
        c,
    ).map((g) => g.flatMap((k) => units[k]))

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

/**
 * Block indices in production order, the product's blocks moved last: they leave eastwards.
 * With `rng` some of the others trade places, for a search that starts elsewhere.
 */
function blockOrder(blocks: Block[], rng?: () => number): number[] {
    const finals = finalsOf(blocks)
    const order = [...blocks.keys()].filter((i) => !finals.includes(i))
    if (rng && order.length > 1)
        for (let n = Math.ceil(order.length / 3); n > 0; n--) {
            const a = Math.floor(rng() * order.length)
            const b = Math.floor(rng() * order.length)
            ;[order[a], order[b]] = [order[b], order[a]]
        }
    return [...order, ...finals]
}

/** What a column split may not separate: the product's blocks share the last column. */
function unitsOf(blocks: Block[], order: number[]): number[][] {
    const finals = finalsOf(blocks)
    const units = order.filter((i) => !finals.includes(i)).map((i) => [i])
    return finals.length ? [...units, finals] : units
}

/** Small seeded generator (mulberry32), so a variant always explores the same way. */
function random(seed: number) {
    let a = (seed * 0x9e3779b9) | 0
    return () => {
        a = (a + 0x6d2b79f5) | 0
        let t = Math.imul(a ^ (a >>> 15), 1 | a)
        t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
        return ((t ^ (t >>> 14)) >>> 0) / 4294967296
    }
}

function channelGuess(blocks: Block[], col: number[]) {
    const ports = col.reduce((a, i) => a + blocks[i].ports.length, 0)
    return Math.max(2, Math.ceil(ports / 6))
}

/** Contiguous split of `hs` into `k` groups minimising the tallest group (classic DP). */
function linearPartition(hs: number[], k: number): number[][] {
    const n = hs.length
    if (n > 40) return greedyPartition(hs, k)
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

/** Same tallest group as linearPartition, for block counts where its table would be too slow. */
function greedyPartition(hs: number[], k: number): number[][] {
    const pack = (limit: number) => {
        const groups: number[][] = [[]]
        let h = 0
        hs.forEach((x, i) => {
            const g = groups[groups.length - 1]
            // The groups left to open must each get at least one of the blocks left.
            if (g.length && (h + GRID_GAP + x > limit || k - groups.length >= hs.length - i)) {
                groups.push([i])
                h = x
            } else {
                h += (g.length ? GRID_GAP : 0) + x
                g.push(i)
            }
        })
        return groups
    }
    let lo = Math.max(...hs)
    let hi = hs.reduce((a, x) => a + x + GRID_GAP, 0)
    while (lo < hi) {
        const mid = Math.floor((lo + hi) / 2)
        if (pack(mid).length <= k) hi = mid
        else lo = mid + 1
    }
    return pack(lo)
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
    Math.max(...cols.map((g) => stackHeight(blocks, g, gap)))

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

const valueOf = (r: RoutedOk, score: Score) => {
    const b = r.layout.bounds()
    return score(b.w, b.h)
}

/** Routes one exact shape; tight ones can side-load a belt into another, which only the validator sees. */
function routeShape(blocks: Block[], pl: Placement, env: Env, attempts: number): RoutedOk | undefined {
    const r = routeFirst(blocks, [pl], env, { stage: 'improve', attempts })
    if (!r.ok) return undefined
    const { errors } = validate(r.layout, { ugMax: env.belt.ugMax, ptgMax: env.data.ptgMax, x0: r.region.x0 })
    return errors.length ? undefined : r
}

/**
 * Spends the time left on a routed grid layout: narrows one channel, the block gaps or the
 * margins by a tile and reroutes, keeping each change that routes and scores no worse,
 * until nothing improves or time runs out. The first routable shape is usually loose
 * because failures widen every channel at once.
 */
function compact(blocks: Block[], res: RoutedOk, opts: GridOpts, score: Score, env: Env): RoutedOk {
    let best = res
    let shape = res.shape
    if (!shape) return best
    let bestScore = valueOf(best, score)
    // A quick pass with one net order per shape, then, if time is left, a thorough one.
    for (const attempts of [1, 3]) {
        const dead = new Set<string>()
        for (let improved = true; improved && !env.budget.over; ) {
            improved = false
            const s0: GridShape = shape
            const moves: [string, GridShape][] = []
            // Widest channels first: they are the likeliest to have spare tiles.
            const byWidth = s0.ch.map((c, k) => ({ c, k })).sort((a, b) => b.c - a.c)
            for (const { c, k } of byWidth) if (c > 1) moves.push([`ch${k}`, { ...s0, ch: s0.ch.map((x, j) => (j === k ? x - 1 : x)) }])
            if (s0.gap > GRID_GAP) moves.push(['gap', { ...s0, gap: s0.gap - 1 }])
            if (s0.margin > 1) moves.push(['margin', { ...s0, margin: s0.margin - 1 }])
            for (const [name, next] of moves) {
                if (env.budget.over) break
                const tag = `${name}:${JSON.stringify(next.ch)}:${next.gap}:${next.margin}`
                if (dead.has(tag)) continue
                const pl = gridPlacement(blocks, next, opts)
                if (typeof pl === 'string') continue
                const r = routeShape(blocks, pl, env, attempts)
                if (r && valueOf(r, score) <= bestScore) {
                    best = r
                    bestScore = valueOf(r, score)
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
function optimize(blocks: Block[], res: RoutedOk, opts: GridOpts, score: Score, env: Env, rearrange: boolean): RoutedOk {
    let best = compact(blocks, res, opts, score, env)
    while (rearrange && !env.budget.over) {
        const next = reorder(blocks, best, opts, score, env)
        if (next === best) break
        best = compact(blocks, next, opts, score, env)
    }
    return best
}

/** Every column split one swap of two blocks, or one move to a neighbouring column, away. */
function neighbours(blocks: Block[], cols: number[][]): number[][][] {
    // The product's blocks stay last so their belts keep a straight way out.
    const fixed = new Set(finalsOf(blocks))
    const variants: number[][][] = []
    const at: [number, number][] = cols.flatMap((g, c) => g.map((_, k) => [c, k] as [number, number]))
    for (let a = 0; a < at.length; a++)
        for (let z = a + 1; z < at.length; z++) {
            const [ca, ka] = at[a]
            const [cz, kz] = at[z]
            if (fixed.has(cols[ca][ka]) || fixed.has(cols[cz][kz])) continue
            const v = cols.map((g) => [...g])
            ;[v[ca][ka], v[cz][kz]] = [v[cz][kz], v[ca][ka]]
            variants.push(v)
        }
    for (let c = 0; c < cols.length; c++)
        for (const d of [c - 1, c + 1]) {
            if (d < 0 || d >= cols.length || cols[c].length < 2) continue
            for (let k = 0; k < cols[c].length; k++) {
                const i = cols[c][k]
                if (fixed.has(i)) continue
                const v = cols.map((g) => [...g])
                v[c].splice(k, 1)
                // Into the neighbour at the end nearest to where the block was, before the product.
                const end = v[d].findIndex((x) => fixed.has(x))
                v[d].splice(d < c ? (end < 0 ? v[d].length : end) : 0, 0, i)
                variants.push(v)
            }
        }
    return variants
}

/**
 * One step of local search on which column each block sits in and in what order, keeping the
 * channels, gaps and margins. The most promising arrangements by block extent go first, those
 * that cannot beat the current score even before routing are skipped, and the first one that
 * routes, validates and scores better is returned. Columns take the width of their widest
 * block, so grouping blocks of similar width is where the area comes from.
 */
function reorder(blocks: Block[], res: RoutedOk, opts: GridOpts, score: Score, env: Env): RoutedOk {
    const shape = res.shape
    if (!shape) return res
    const current = valueOf(res, score)
    const ranked = neighbours(blocks, shape.cols)
        .map((v) => gridPlacement(blocks, { ...shape, cols: v }, opts))
        .filter((pl) => typeof pl !== 'string')
        .map((pl) => {
            const e = extent(blocks, pl.pos)
            return { pl, bound: score(e.w, e.h) }
        })
        // Routing only adds to the blocks' own extent.
        .filter((o) => o.bound < current)
        .sort((a, b) => a.bound - b.bound)
    for (const { pl } of ranked) {
        if (env.budget.over) break
        const r = routeShape(blocks, pl, env, 1)
        if (r && valueOf(r, score) < current) return r
    }
    return res
}

/** Random jumps in a row that lead nowhere before a variant search gives up. */
const EXPLORE_PATIENCE = 150

/**
 * Leaves the local optimum: jumps a few random swaps and moves away, tightens what routes and
 * keeps it when it ends up better. Goes on while time is left, or until jumps stop paying.
 */
function explore(blocks: Block[], res: RoutedOk, opts: GridOpts, score: Score, env: Env, rng: () => number): RoutedOk {
    let best = res
    let bestScore = valueOf(res, score)
    for (let idle = 0; idle < EXPLORE_PATIENCE && !env.budget.over; idle++) {
        const shape = best.shape
        if (!shape) return best
        let cols = shape.cols
        for (let n = 1 + Math.floor(rng() * 3); n > 0; n--) {
            const next = neighbours(blocks, cols)
            if (!next.length) return best
            cols = next[Math.floor(rng() * next.length)]
        }
        // Skipped when even the tightest channels would not beat the best layout.
        const least = gridPlacement(blocks, { cols, ch: cols.map(() => 1), gap: GRID_GAP, margin: 1 }, opts)
        if (typeof least === 'string') continue
        const e = extent(blocks, least.pos)
        if (score(e.w, e.h) >= bestScore) continue
        for (const extra of [0, 1]) {
            const pl = gridPlacement(blocks, { ...shape, cols, ch: shape.ch.map((c) => c + extra), margin: shape.margin + extra }, opts)
            if (typeof pl === 'string') break
            const r = routeShape(blocks, pl, env, 1)
            if (!r) continue
            const tight = optimize(blocks, r, opts, score, env, valueOf(r, score) < bestScore * 1.1)
            const v = valueOf(tight, score)
            if (v < bestScore) {
                best = tight
                bestScore = v
                idle = -1
            }
            break
        }
    }
    return best
}

/** Spare channel tiles per column (width) or spare rows (height) a split leaves; <0 does not fit. */
function slack(blocks: Block[], cols: number[][], axis: 'width' | 'height', size: number) {
    if (axis === 'height') return size - gridHeight(blocks, cols, GRID_GAP)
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
    units: number[][],
    axis: 'width' | 'height',
    size: number,
    env: Env,
    stage: Stage,
): { res: RoutedOk; columns: number } | { error: string } {
    const n = units.length
    const { budget } = env
    let tries = 0
    let lastError = ''
    const opts: GridOpts = axis === 'height' ? { maxH: size } : { maxW: size }
    // Fewest rows first for a width, fewest columns first for a height. A split that fills
    // the limit to the last tile leaves the router no room and fails slowly, so splits
    // with some slack go first.
    const fits = [...Array(n).keys()]
        .map((k) => (axis === 'height' ? k + 1 : n - k))
        .map((c) => ({ c, cols: splitColumns(blocks, units, c) }))
        .map((o) => ({ ...o, slack: slack(blocks, o.cols, axis, size) }))
        .filter((o) => o.slack >= 0)
    const ordered = [...fits.filter((o) => o.slack >= 1), ...fits.filter((o) => o.slack < 1)]
    for (const { c, cols } of ordered) {
        const r = routeFirst(blocks, gridPlacements(blocks, cols, opts), env, { stage })
        if (r.ok) return { res: r, columns: c }
        lastError = r.error
        tries++
        if (budget.past(stage)) break
    }
    if (tries === 0) {
        const need =
            axis === 'height'
                ? Math.max(...units.map((u) => stackHeight(blocks, u, GRID_GAP)))
                : Math.max(...blocks.map((b) => b.w + 1)) + channelGuess(blocks, [...blocks.keys()]) + 2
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
    const free = buildNets(blocks, blocks.map(() => ({ dx: 0, dy: 0 })), { belt, data, pins })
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

/** How good a finished result is for its arrangement, lower is better: to pick among variants. */
export function resultScore(s: Settings, r: Pick<GenerateResult, 'ok' | 'stats' | 'validation'>): number {
    if (!r.ok || !r.stats || r.validation.length) return Infinity
    const { width: w, height: h } = r.stats
    if (s.arrangement === 'grid') return squareScore(w, h)
    if (s.arrangement === 'custom') return s.custom.axis === 'width' ? h * 1000 + w : w * 1000 + h
    return w * h
}
