import type { BeltTier, GameData, PoleData } from '../data/types.ts'
import { type Block, buildBlock } from './block.ts'
import { toBlueprint, type BlueprintJson } from './blueprint.ts'
import { Budget, type Stage } from './budget.ts'
import { type Dir, E, N, S, W, key } from './geom.ts'
import { QUARTERS, rotateD, rotateLayout, rotateRect } from './rotate.ts'
import { type Ent, Layout, type LayoutData } from './grid.ts'
import { Progress } from './progress.ts'
import { planBlocks, machineSummary } from './plan.ts'
import { POLE_SPOT, connectPoles, coverPoles } from './power.ts'
import { BLOCKED, type MergeJob, type Net, type Region, Router, type Sink } from './route.ts'
import { type Link, estimate, linksOf, polish, rewire, wiring } from './refine.ts'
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
    /** `wiring` is the length of the belts and pipes between blocks, see refine.ts */
    stats?: { width: number; height: number; entities: number; wiring: number; counts: Record<string, number> }
    /** block columns actually used; 1 when stacked */
    columns?: number
    validation: string[]
    /** output tile of the main product in blueprint coordinates, and the direction it leaves in */
    output?: Output
    /** every tile a product leaves from: more than one per product when its belts could not be joined */
    outputs?: Output[]
    /**
     * raw entry tiles on the input edge, blueprint coordinates; dir points outwards. `tile`
     * counts along the edge from 1, the way Settings.pins does.
     */
    inputs: { item: string; x: number; y: number; rate: number; dir: Dir; tile: number }[]
    /**
     * Set when inputs or outputs are pinned: the frame the tiles count in, layout coordinates. It is
     * the blueprint's snapping grid, and output/inputs are relative to its corner.
     */
    frame?: { x: number; y: number; w: number; h: number }
    /** copies of the chain built side by side because one belt was too slow; 1 normally */
    copies: number
    /** tiles between a copy's inputs and the next copy's along the input edge */
    copyStep?: number
    /** what a later search needs to go on from this result */
    seed?: Seed
}

/** `tile` counts along the output edge from 1, the way Settings.outs does. */
export interface Output {
    x: number
    y: number
    item: string
    dir: Dir
    tile: number
}

/**
 * A routed layout before its poles and exits, as plain data: a search given one goes on from it
 * instead of starting over. Only fits the settings it was made with, time limit and variant aside.
 */
export interface Seed {
    /** belt tier, whether overloaded recipes were split, and the copies of the chain */
    belt: string
    split: boolean
    copies: number
    layout: LayoutData
    nets: Net[]
    region: Region
    pos: Placement['pos']
    shape?: GridShape
    /** warnings of the arrangement search */
    notes: string[]
}

export interface GenerateOptions {
    /** result to go on from */
    seed?: Seed
    /**
     * Called with better and better results while the search goes on, about once a second at
     * most. The last ones may be missing: they are in what generate() returns.
     */
    onResult?: (r: GenerateResult) => void
}

const MAX_CHANNEL = 48

/** What every stage of the layout search needs. */
interface Env {
    belt: BeltTier
    data: GameData
    pins: Pins
    budget: Budget
    links: Link[]
    pole: PoleData
    progress: Progress<Found>
    /** hears of each layout that may be the best one yet, with its value */
    offer: (res: RoutedOk, value: number) => void
    /** how much belts and pipes weigh against size in this search, see withWiring */
    wiringWeight: number
    /** warnings of the arrangement search, filled in as it goes */
    notes: string[]
}

interface Planned {
    /** whether overloaded recipes were given several blocks */
    split: boolean
    blocks: Block[]
    sol: Solution
    settings: Settings
    warnings: string[]
}

/** `inner` is internal: the parallel fallback calls itself with the rate shared out. */
export function generate(settings: Settings, data: GameData, opts: GenerateOptions = {}, inner?: { copies: number; budget: Budget }): GenerateResult {
    const { seed, onResult } = opts
    const copies = inner?.copies ?? 1
    const budget = inner?.budget ?? new Budget(timeLimitSeconds(settings), settings.workLimit)
    let sol: Solution
    try {
        sol = solve(settings, data)
    } catch (e) {
        return failure((e as Error).message)
    }

    const tiers = settings.belt === 'auto' ? data.belts : [data.belts[Math.min(settings.belt, data.belts.length - 1)]]
    let lastError = 'no belt tier fits'
    let layoutError: string | undefined
    // Worst load over its belt's capacity at the fastest tier tried, for the fallbacks.
    let overload = 0
    const layout = (p: Planned, belt: BeltTier, stage: Stage, own = budget, from?: Seed) => {
        const complete = (res: GenerateResult) => ({ ...res, warnings: [...p.warnings, ...p.sol.warnings, ...p.blocks.flatMap((b) => b.warnings), ...res.warnings] })
        return complete(layoutBlocks(p, belt, data, own, copies, stage, from, onResult && ((r) => onResult(complete(r)))))
    }
    /** The whole chain `k` times over, each copy at its share of the rate. */
    const inCopies = (k: number, own: Budget) => {
        const extras = settings.extras.map((p) => ({ ...p, rate: p.rate / k }))
        const each: Settings = { ...settings, rate: settings.rate / k, extras, custom: { ...settings.custom } }
        if (settings.arrangement === 'custom' && settings.custom.axis === edgeAxis(settings)) {
            // The copies share the length of the input edge, some tiles apart.
            const apart = copyGap(data.poles[settings.pole])
            each.custom.size = Math.floor((settings.custom.size + apart) / k) - apart
        }
        const whole = (res: GenerateResult): GenerateResult => {
            if (!res.ok) return res
            const machines = res.machines.map((m) => ({ ...m, exact: m.exact * k, count: Math.ceil(m.exact * k - 1e-9) }))
            return { ...res, solution: sol, machines }
        }
        return whole(generate(each, data, { seed, onResult: onResult && ((r) => onResult(whole(r))) }, { copies: k, budget: own }))
    }
    if (seed) {
        if (seed.copies > copies) return inCopies(seed.copies, budget)
        const belt = data.belts.find((b) => b.belt === seed.belt)!
        const p = planTier(settings, data, belt, seed.split)
        // One made from other blocks is of no use: the search starts over.
        if (!('error' in p) && p.blocks.length === seed.pos.length) return layout(p, belt, 'last', budget, seed)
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
            const res = inCopies(k, own)
            if (!res.ok && res.error?.startsWith('belt too slow')) continue
            return res
        }
        return failure(lastError)
    }
    const tries = settings.saturated === 'split' ? [bySplit(budget)] : settings.saturated === 'copies' ? [byCopies(budget)] : [bySplit(budget.half()), byCopies(budget)]
    const best = tries.reduce((x, y) => (resultScore(settings, y) < resultScore(settings, x) || (y.ok && !x.ok) ? y : x))
    if (best.ok) return best
    const errors = tries.map((t) => t.error!)
    return failure(errors.find((e) => !e.startsWith('belt too slow')) ?? lastError, { solution: sol })
}

export const failure = (error: string, extra: Partial<GenerateResult> = {}): GenerateResult => ({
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
            if (!over.length) return { split, blocks, sol, settings: s, warnings }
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

/** Columns each belt joining several belts of one product adds on the output edge. */
const JOIN_WIDTH = 3

/** Blueprint side that runs along the input edge. */
const edgeAxis = (s: Settings) => (s.inputSide === 'N' || s.inputSide === 'S' ? 'width' : 'height')

interface Placement {
    /** offset of each block's local origin */
    pos: { dx: number; dy: number }[]
    region: Region
    /** rows the blocks take, from 0 */
    rows: number
    /** set for grid placements, which compact() can tighten */
    shape?: GridShape
}

/** A layout the search came up with, and the block columns it uses. */
interface Found {
    res: RoutedOk
    columns: number
}

type RoutedOk = { ok: true; layout: Layout; nets: Net[]; region: Region; pos: Placement['pos']; shape?: GridShape }
type Routed = RoutedOk | { ok: false; error: string }

type Score = (w: number, h: number) => number

/** Blocks whose product leaves the blueprint. */
const finalsOf = (blocks: Block[]) => blocks.flatMap((b, i) => (b.finalRow !== undefined ? [i] : []))

const productOf = (b: Block) => [...b.spec.mainOut, ...b.spec.mainFluidOut][0]

/** Most belts that will be needed to join those a product leaves the blocks on, over all products. */
function joinsOf(blocks: Block[], copies: number, pins: Pins) {
    const items = finalsOf(blocks).map((i) => productOf(blocks[i]).id)
    return [...new Set(items)].reduce((a, item) => {
        const belts = pins.outs[item] ? 0 : items.filter((i) => i === item).length * copies
        const lines = pins.late[item]?.length ?? 1
        return a + (belts > lines ? Math.min(lines, Math.floor(belts / 2)) : 0)
    }, 0)
}

/** Columns kept for bringing joined belts to their tiles where the width is limited. */
const steerWidth = (pins: Pins) => {
    const n = Object.values(pins.late).flat().length
    return n && n + 1
}

const found = (res: RoutedOk): Found => ({ res, columns: res.shape?.cols.length ?? 1 })

/** Side the custom arrangement limits, in the unrotated frame, and what is left of it for the blocks. */
function customLimit(blocks: Block[], s: Settings, copies: number, pins: Pins) {
    // The limit is given for the finished blueprint; a quarter turn swaps the sides.
    const swap = QUARTERS[s.inputSide ?? 'W'] % 2 === 1
    const axis: 'width' | 'height' = (s.custom.axis === 'width') !== swap ? 'width' : 'height'
    return { axis, size: s.custom.size - (axis === 'width' ? JOIN_WIDTH * joinsOf(blocks, copies, pins) + steerWidth(pins) : 0) }
}

/** The size to make small in each arrangement, and the limits it sets on moving blocks. */
function goalOf(blocks: Block[], s: Settings, copies: number, pins: Pins, areaOnly: boolean): { score: Score; opts: GridOpts } {
    // Copies are stacked along the input edge, so 2D judges the shape of the whole stack.
    if (s.arrangement === 'grid') return { score: (w, h) => gridScore(areaOnly, w, h * copies + copies - 1), opts: {} }
    if (s.arrangement === 'custom') {
        const { axis, size } = customLimit(blocks, s, copies, pins)
        // Only the free side matters once the fixed one is within the limit.
        return axis === 'width' ? { score: (w, h) => h * 1000 + w, opts: { maxW: size } } : { score: (w, h) => w * 1000 + h, opts: { maxH: size } }
    }
    return { score: (w, h) => w * h, opts: s.arrangement === 'row' ? { snake: false } : {} }
}

/** Finds, tightens and rearranges a layout in the arrangement the settings ask for, or goes on from `seed`. */
function arrange(blocks: Block[], s: Settings, shared: Env, copies: number, stage: Stage, seed?: Seed): Found | { error: string } {
    const { budget, notes, pins, progress } = shared
    // Not quite what guides the search, see guideOf: the smallest layout met on the way is kept apart.
    let smallest: { res: RoutedOk; value: number } | undefined
    const goal = goalOf(blocks, s, copies, pins, s.sizeOnly).score
    const env: Env = !s.sizeOnly
        ? shared
        : {
              ...shared,
              offer: (res) => {
                  const value = valueOf(res, goal, { ...shared, wiringWeight: TIE_WEIGHT })
                  if (!smallest || value < smallest.value) smallest = { res, value }
                  progress.offer(found(res), value)
              },
          }
    const result = (res: RoutedOk): Found => {
        if (s.sizeOnly) env.offer(res, 0)
        return found(smallest?.res ?? res)
    }
    const rng = random(s.variant ?? 0)
    // With a long limit, a search goes on longer before it takes a layout for the best there is.
    const patience = Math.max(1, timeLimitSeconds(s) / 5)
    budget.share = ARRANGE_SHARE
    // The time left at the end goes to the belts alone, the blocks staying where they are. What
    // that brings differs a lot from one arrangement to the next, so the best few each get a
    // turn before the winner has the rest.
    const finish = (list: RoutedOk[], score: Score): RoutedOk => {
        const value = (l: Layout) => (s.sizeOnly ? edgeValue(l, goal) : layoutValue(l, score, env))
        const shorten = (res: RoutedOk): RoutedOk => {
            const dark = (l: Layout) => 1 + DARK_PENALTY * unpowered(l, env.pole)
            const tell = (layout: Layout, v: number) => env.offer({ ...res, layout }, v)
            return { ...res, layout: rewire(res, env, value, dark, rng, patience, tell) }
        }
        budget.share = 1
        if (budget.over) return refined(list[0], { ...env, budget: budget.extra() })
        const from = budget.used
        const turn = ((1 - from) * TRIALS_SHARE) / list.length
        const tried = list.map((res, i) => {
            budget.share = from + turn * (i + 1)
            return shorten(res)
        })
        budget.share = 1
        return shorten(smallest?.res ?? tried.reduce((a, b) => (valueOf(b, score, env) < valueOf(a, score, env) ? b : a)))
    }
    const order = blockOrder(blocks, s.variant ? rng : undefined)
    const units = unitsOf(blocks, order)
    const improve = (res: RoutedOk, opts: GridOpts, score: Score) => {
        // The first layout is only tightened: exploring moves blocks further than single swaps.
        const best = optimize(blocks, res, opts, score, env, false)
        return result(finish(s.reorder ? explore(blocks, best, opts, score, env, rng, patience) : [best], score))
    }
    const { score, opts } = goalOf(blocks, s, copies, pins, guideOf(s).areaOnly)
    const first = (res: RoutedOk) => {
        env.offer(res, valueOf(res, score, env))
        return res
    }
    if (seed) {
        const { nets, region, pos, shape } = seed
        const res: RoutedOk = { ok: true, layout: Layout.from(seed.layout), nets, region, pos, shape }
        if (s.sizeOnly) env.offer(res, 0)
        else progress.startFrom(valueOf(res, score, env))
        // Without a shape the blocks are stacked in one column. Only 2D may leave it.
        if (!shape && s.arrangement !== 'grid') {
            notes.push(...seed.notes)
            return result(finish([res], score))
        }
        const better = improve(res, opts, score)
        if (better.columns === 1) notes.push(...seed.notes)
        return better
    }
    if (s.arrangement === 'grid' && units.length > 1) {
        // The estimate behind the candidate order ignores routing, so column counts are
        // routed while time is left and the most compact result is kept. One column stays in
        // the running: with very wide blocks it is the squarest shape.
        let best: { res: RoutedOk; score: number } | undefined
        const plain = gridCandidates(blocks, units)
        // Every search starts from other column counts and bets on other channel widths.
        const drafts = (s.reorder ? [0, 1] : []).map((k) => {
            const cols = plain[((s.variant ?? 0) + k) % Math.min(4, plain.length)]
            const spread = s.variant ? 0.8 + 0.8 * rng() : 1
            return draft(blocks, { cols, ch: channelsFor(blocks, cols, spread), gap: GRID_GAP, margin: 1, out: Math.max(1, pins.direct), shift: 0 }, {}, score, env, rng, FIRST_DRAFTS, 0.08)
        })
        for (const cols of [...drafts, ...plain]) {
            if (budget.past(best ? 'improve' : 'first')) break
            const n = cols.length
            const placements = () => (n === 1 ? columnPlacements(blocks, env) : gridPlacements(blocks, cols, env.pins))
            // Routing only adds to the blocks' own extent, so a hopeless candidate is
            // skipped before paying for it.
            if (best && placementBound(blocks, placements().next().value!, score, env) >= best.score) continue
            const raw = routeFirst(blocks, placements(), env, { stage: best ? 'improve' : 'first', attempts: 1 })
            if (!raw.ok) continue
            const r = refined(raw, env)
            const v = valueOf(r, score, env)
            if (!best || v < best.score) best = { res: r, score: v }
            env.offer(r, v)
        }
        if (best) return improve(best.res, opts, score)
        notes.push('2D arrangement failed to route, blocks stacked in one column')
    }
    if (s.arrangement === 'custom') {
        const { axis, size } = customLimit(blocks, s, copies, pins)
        const r = routeCustom(blocks, units, axis, size, env, stage)
        // No fallback: a layout that breaks the limit is not what was asked for.
        return 'error' in r ? r : improve(first(refined(r.res, env)), opts, score)
    }
    if (s.arrangement === 'row' && units.length > 1) {
        // One block per column, all top-aligned: the free band under the shorter blocks and
        // the margins carry the belts that run along the row.
        const r = routeFirst(blocks, gridPlacements(blocks, units, env.pins, opts), env, { stage: 'first' })
        if (r.ok) return improve(first(refined(r, env)), opts, score)
        notes.push(
            budget.over
                ? 'row arrangement not found within the time limit, blocks stacked in one column; allow more compute time'
                : 'row arrangement failed to route, blocks stacked in one column',
        )
    }
    const r = routeFirst(blocks, columnPlacements(blocks, env), env, { stage })
    // A single block has no columns to choose from in 2D, but its channel can still get narrower.
    if (r.ok && s.arrangement === 'grid' && units.length === 1) return improve(first(refined(r, env)), opts, score)
    // A fallback column is all there is to improve on: its area, whatever was asked for.
    return r.ok ? result(finish([first(refined(r, env))], (w, h) => w * h)) : { error: r.error }
}

/** Lays the planned blocks out for one belt tier. */
function layoutBlocks(
    p: Planned,
    belt: BeltTier,
    data: GameData,
    budget: Budget,
    copies: number,
    stage: Stage,
    seed?: Seed,
    onResult?: (r: GenerateResult) => void,
): GenerateResult {
    const { blocks, settings: s } = p
    const empty = (error: string) => failure(error, { blocks, copies })
    const pins = pinsFor(s, blocks, belt, data, copies)
    if ('error' in pins) return empty(pins.error)
    const notes: string[] = []
    const progress = new Progress<Found>(onResult && ((f) => onResult(complete(f, p, env, copies))))
    const env: Env = { belt, data, pins, budget, links: linksOf(blocks, data, pins.outs), pole: data.poles[s.pole], progress, offer: (r, value) => progress.offer(found(r), value), wiringWeight: guideOf(s).wiring, notes }
    const probe = buildNets(blocks, blocks.map(() => ({ dx: 0, dy: 0 })), env)
    if ('error' in probe) return empty(probe.error)
    const res = arrange(blocks, s, env, copies, stage, seed)
    return 'error' in res ? empty(res.error) : complete(res, p, env, copies)
}

/** Makes the blueprint of a routed layout: exits, copies, poles, checks, rotation. */
function complete({ res, columns }: Found, p: Planned, env: Env, copies: number): GenerateResult {
    const { blocks, settings: s, sol } = p
    const { belt, data, pins, notes } = env
    const { nets, region, pos, shape } = res
    const seed: Seed = { belt: belt.belt, split: p.split, copies, layout: res.layout.toData(), nets, region, pos, shape, notes: [...notes] }
    const warnings = [...notes]
    // The search goes on with its own.
    const single = res.layout.clone()

    // Products leave on the east edge even when a wider block sits in the same column.
    const east = single.bounds().x1
    let exits = finalsOf(blocks).map((i): Exit => {
        let x = pos[i].dx + blocks[i].w - 1
        const y = pos[i].dy + blocks[i].finalRow!
        const { id: item, rate } = productOf(blocks[i])
        const routed = nets.find((n) => n.id === exitId(blocks[i]))
        // Already at its tile, which belts of the same product must not be joined away from.
        if (routed) return { x: region.x1, y: routed.sinks[0]?.y ?? y, item, rate, line: routed.id }
        const last = single.at(x, y)!
        while (x < east && single.isFree(x + 1, y)) single.add({ ...last, x: ++x, y })
        return { x, y, item, rate, line: item }
    })

    // Pinned inputs count from the routing region, so a copy repeats them one region further.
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
    // Each tile of a product gets its share of the belts, neighbours together.
    for (const [item, tiles] of Object.entries(pins.late)) {
        const mine = exits.filter((e) => e.item === item).sort((a, b) => a.y - b.y)
        beltGroups(mine.length, tiles.length, joinable(mine[0].rate, belt, !!data.items[item]?.fluid)).forEach((size, k) => {
            for (const e of mine.splice(0, size)) e.line = `${item}#${k}`
        })
    }
    let out = joinExits(routed, exits, belt, warnings)
    const ends = routed.bounds()

    // Rows the tiles count in: the routing region, or just the blueprint when nothing had to know
    // them beforehand. Tiles further on make it longer.
    const rows = { ...region, ...(counted(pins) ? { y1: region.y1 + (copies - 1) * step } : { y0: ends.y0, y1: ends.y1 }) }
    const late = Object.values(pins.late).flat()
    if (late.length) {
        const far = Math.max(...late)
        if (pins.reversed) rows.y0 = Math.min(rows.y0, rows.y1 - far + 1)
        else rows.y1 = Math.max(rows.y1, rows.y0 + far - 1)
        const limited = s.arrangement === 'custom' && customLimit(blocks, s, copies, pins).axis === 'width'
        const steered = steerExits(routed, out, rows, env, limited ? steerWidth(pins) : late.length * 2 + 6)
        if (steered) {
            routed = steered.layout
            out = steered.exits
        } else warnings.push(`${Object.keys(pins.late).join(', ')}: no room to reach the output tiles, leaving straight ahead`)
    }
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
    const framed = counted(pins) || late.length > 0
    // The end the tiles count from stays; the other follows the blueprint unless its length was asked for.
    const whole = framed && edgeLimit(s) !== undefined
    const fx0 = counted(pins) ? Math.min(region.x0, ub.x0) : ub.x0
    const fy0 = whole || (framed && !pins.reversed) ? Math.min(rows.y0, ub.y0) : ub.y0
    const fx1 = ub.x1
    const fy1 = whole || (framed && pins.reversed) ? Math.max(rows.y1, ub.y1) : ub.y1
    const q = QUARTERS[s.inputSide ?? 'W']
    const frame = rotateRect(fx0, fy0, fx1 - fx0 + 1, fy1 - fy0 + 1, q)
    routed = rotateLayout(routed, q)
    const fb = routed.bounds()
    const along = s.inputSide === 'N' || s.inputSide === 'S'
    const ox = framed ? frame.x : fb.x0
    const oy = framed ? frame.y : fb.y0
    const mark = (x: number, y: number, d: Dir) => {
        const t = rotateRect(x, y, 1, 1, q)
        return { x: t.x - ox, y: t.y - oy, dir: rotateD(d, q), tile: (along ? t.x - frame.x : t.y - frame.y) + 1 }
    }
    const outputs = out.map((o): Output => ({ item: o.item, ...mark(o.x, o.y, E) }))
    const inputs: GenerateResult['inputs'] = rawInputs.map((i) => ({ item: i.item, rate: i.rate, ...mark(i.x, i.y, W) }))
    inputs.sort((a, b) => a.y - b.y || a.x - b.x)
    for (const [item, tiles] of Object.entries(pins.tiles)) {
        // Copies repeat the tiles every `step`; any copy entering there counts.
        const missing = tiles.filter((t) => !inputs.some((i) => i.item === item && (((i.tile - t) % step) + step) % step === 0))
        if (missing.length) warnings.push(`${item}: no belt enters at tile ${missing.join(', ')} (not needed at this rate)`)
    }
    warnings.push(...pins.spare)
    // A tile given beyond everything else is worth knowing about: the blueprint grows for it.
    const inner = [...routed.ents.values()].filter((e) => !e.owner?.startsWith(EXIT)).map((e) => (along ? e.x + e.w - frame.x : e.y + e.h - frame.y))
    const end = inner.reduce((a, b) => Math.max(a, b), 0)
    for (const o of outputs)
        if (o.tile > end && (pins.outs[o.item] ?? pins.late[o.item])?.includes(o.tile))
            warnings.push(`${o.item}: output tile ${o.tile} is past the rest of the blueprint, which ends at tile ${end}`)

    const counts: Record<string, number> = {}
    for (const e of routed.ents.values()) counts[e.name] = (counts[e.name] ?? 0) + 1
    const named = sol.products.map((p) => `${data.items[p.item]?.name ?? p.item} ${fmt(p.rate.toNumber() * copies)}/s`)
    const label = named.length > 4 ? `${named.slice(0, 4).join(' + ')} + ${named.length - 4} more` : named.join(' + ')
    const icons = sol.products.map((p) => ({ ...(data.items[p.item]?.fluid ? { type: 'fluid' } : {}), name: p.item }))
    const grid = framed ? frame : undefined
    const blueprint = toBlueprint(routed, wires, label, icons, grid)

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
        stats: { width: fb.w, height: fb.h, entities: routed.ents.size, wiring: wiring(single) * copies, counts },
        columns,
        validation,
        output: outputs.filter((o) => o.item === sol.products[0].item).at(-1),
        outputs,
        inputs,
        frame: grid,
        copies,
        copyStep: copies > 1 ? step : undefined,
        seed,
    }
}

/** Where a product leaves the layout, before rotation. */
interface Exit {
    x: number
    y: number
    item: string
    rate: number
    /** exits of the same line are to be joined into one belt */
    line: string
}

/** Whether belts from one machine row each, `rate` apiece, can be joined into one: see joinExits. */
const joinable = (rate: number, belt: BeltTier, fluid: boolean) => (n: number) => {
    const lane = belt.speed / 2 + 1e-9
    return fluid || n === 1 || Math.ceil(n / 2) * rate <= lane
}

/**
 * Sizes of the groups that belts next to each other are joined in, `count` of them or more if
 * that many cannot do it. No group is left empty.
 */
function beltGroups(belts: number, count: number, fits: (n: number) => boolean): number[] {
    for (let k = Math.min(count, belts); ; k++) {
        const sizes = Array.from({ length: k }, (_, i) => Math.floor(((i + 1) * belts) / k) - Math.floor((i * belts) / k))
        if (k >= belts || sizes.every(fits)) return sizes
    }
}

/**
 * Joins the belts of each product into one, in a column of its own east of everything. Belts
 * side-loading into a column all fill the same lane; when that is not enough, the upper half
 * flows down and the lower half up, and the two meet on one belt, a lane each. Lines of other
 * products pass under the columns in their way. Returns the tiles the products leave from.
 */
function joinExits(layout: Layout, exits: Exit[], belt: BeltTier, warnings: string[]): Exit[] {
    const list = [...exits].sort((a, b) => a.y - b.y)
    const lines = [...new Set(list.map((e) => e.line))]
    const lane = belt.speed / 2 + 1e-9
    const total = (l: Exit[]) => l.reduce((a, e) => a + e.rate, 0)
    const isFluid = (e: Exit) => layout.at(e.x, e.y)!.kind === 'pipe'
    const x1 = layout.bounds().x1
    // Rows a line already runs along: two products may not meet on the same one.
    const taken = new Set(list.map((e) => e.y))

    /** Row where the upper and lower halves meet, each within a lane. */
    const meetingRow = (mine: Exit[]) => {
        for (let k = 1; k < mine.length; k++) {
            if (total(mine.slice(0, k)) > lane || total(mine.slice(k)) > lane) continue
            for (let y = mine[k].y - 1; y > mine[k - 1].y; y--) if (!taken.has(y)) return y
        }
        return undefined
    }

    const columns: { line: string; x: number; mine: Exit[]; meet: number }[] = []
    for (const line of lines) {
        const mine = list.filter((e) => e.line === line)
        const { item } = mine[0]
        if (mine.length < 2) continue
        const meet = isFluid(mine[0]) || total(mine) <= lane ? mine[mine.length - 1].y : meetingRow(mine)
        if (meet === undefined) {
            warnings.push(`${item} leaves on ${mine.length} belts: together they exceed one belt`)
            continue
        }
        taken.add(meet)
        // One empty tile is kept from the layout: belts there end pointing east and would spill
        // into the column. Between columns there is room to come up and go under again.
        columns.push({ line, x: x1 + 2 + JOIN_WIDTH * columns.length, mine, meet })
    }
    if (!columns.length) return exits
    for (const e of list)
        for (let x = e.x + 1; x <= x1; x++)
            if (!layout.isFree(x, e.y)) {
                warnings.push(`products leave on ${list.length} belts: no room to join them`)
                return exits
            }

    // One row more than the column itself, so a pipe never runs right beside its end.
    const inWay = (c: (typeof columns)[number], line: string, y: number) => c.line !== line && y >= c.mine[0].y - 1 && y <= c.mine[c.mine.length - 1].y + 1
    const last = columns[columns.length - 1]
    const joined = (line: string) => columns.find((c) => c.line === line)
    const leaving = [...list.filter((e) => !joined(e.line)), ...columns.map((c) => ({ ...c.mine[0], x: c.x, y: c.meet, rate: total(c.mine) }))]
    const edge = last.x + (leaving.some((e) => inWay(last, e.line, e.y)) ? 1 : 0)

    const tile = (e: Exit, x: number, y: number, dir: Dir) => {
        const { id: _id, track: _track, ...like } = layout.at(e.x, e.y)!
        layout.add(like.kind === 'pipe' ? { ...like, x, y } : { ...like, kind: 'belt', name: belt.belt, x, y, dir })
    }
    /** Eastward line of what comes out at `e`, under the columns of other products. */
    const run = (e: Exit, from: number, to: number) => {
        for (let x = from; x <= to; x++) {
            if (!columns.some((c) => c.x === x + 1 && inWay(c, e.line, e.y))) {
                tile(e, x, e.y, E)
                continue
            }
            const { id: _id, track: _track, ...like } = layout.at(e.x, e.y)!
            const [down, up] = isFluid(e)
                ? ([{ name: 'pipe-to-ground', kind: 'ptg', dir: W }, { name: 'pipe-to-ground', kind: 'ptg', dir: E }] as const)
                : ([{ name: belt.underground, kind: 'ug', ugType: 'input', dir: E }, { name: belt.underground, kind: 'ug', ugType: 'output', dir: E }] as const)
            layout.add({ ...like, ...down, x, y: e.y })
            layout.add({ ...like, ...up, x: x + 2, y: e.y })
            x += 2
        }
    }
    for (const c of columns) {
        for (const e of c.mine) run(e, e.x + 1, c.x - 1)
        const [first, end] = [c.mine[0], c.mine[c.mine.length - 1]]
        for (let y = first.y; y < c.meet; y++) tile(first, c.x, y, S)
        for (let y = c.meet + 1; y <= end.y; y++) tile(first, c.x, y, N)
        tile(first, c.x, c.meet, E)
    }
    for (const e of leaving) run(e, e.x + 1, edge)
    return leaving.map((e) => ({ ...e, x: edge }))
}

/**
 * Brings belts that could only be joined on the finished layout to their tiles, in as few columns
 * east of it as that takes. Whatever leaves straight across one of those tiles moves aside.
 */
function steerExits(layout: Layout, exits: Exit[], rows: Region, { belt, data, pins }: Env, most: number) {
    const x0 = layout.bounds().x1 + 1
    const check = (l: Layout) => validate(l, { ugMax: belt.ugMax, ptgMax: data.ptgMax, x0: rows.x0 }).errors.length
    const errors = check(layout)
    if (exits.some((e) => e.x !== x0 - 1)) return undefined
    const target = new Map<Exit, number>()
    for (const [item, tiles] of Object.entries(pins.late)) {
        const mine = exits.filter((e) => e.item === item).sort((a, b) => a.y - b.y)
        const ys = tiles.map((t) => (pins.reversed ? rows.y1 - t + 1 : rows.y0 + t - 1)).sort((a, b) => a - b)
        if (mine.length !== ys.length) return undefined
        mine.forEach((e, i) => target.set(e, ys[i]))
    }
    const aside = moveAside(
        exits.map((e) => ({ y: e.y, to: target.get(e) })),
        rows,
    )
    if (!aside) return undefined
    if (exits.every((e, i) => e.y === aside[i])) return { layout, exits }
    for (let x1 = x0; x1 < x0 + most; x1++) {
        const trial = layout.clone()
        const nets = exits.map((e, i): Net => {
            const fluid = data.items[e.item]?.fluid ?? false
            trial.reserved.set(key(x0, e.y), `${EXIT}${i}`)
            trial.reserved.set(key(x1, aside[i]), `${EXIT}${i}`)
            return { id: `${EXIT}${i}`, item: e.item, fluid, rate: e.rate, source: { kind: 'port', x: x0, y: e.y, heading: E }, sinks: [{ x: x1, y: aside[i], dir: E }] }
        })
        const router = new Router(trial, { ...rows, x0, x1 }, belt, data.ptgMax)
        if (router.routeAll(nets).ok && check(trial) <= errors)
            return { layout: trial, exits: exits.map((e, i) => ({ ...e, x: x1, y: aside[i] })) }
    }
    return undefined
}

/**
 * Rows the products leave on: those with a row to go to take it, the others stay on their own, or
 * go to the nearest free one when it is wanted. Undefined when none is left.
 */
function moveAside(exits: { y: number; to?: number }[], { y0, y1 }: { y0: number; y1: number }): number[] | undefined {
    const wanted = new Set(exits.flatMap((e) => e.to ?? []))
    const taken = new Set([...wanted, ...exits.flatMap((e) => (e.to === undefined && !wanted.has(e.y) ? e.y : []))])
    const out: number[] = []
    for (const e of exits) {
        let y = e.to ?? e.y
        if (e.to === undefined && wanted.has(e.y)) {
            const free = Array.from({ length: y1 - y0 + 1 }, (_, i) => y0 + i).filter((r) => !taken.has(r))
            if (!free.length) return undefined
            y = free.reduce((a, b) => (Math.abs(b - e.y) < Math.abs(a - e.y) ? b : a))
            taken.add(y)
        }
        out.push(y)
    }
    return out
}

/** Nets that bring products to their output tiles are named after this. */
const EXIT = 'net:exit:'
const exitId = (b: Block) => EXIT + b.id

/**
 * Nets from the blocks to the output tiles, on the last column of the region, for the products
 * that have some and for those in their way. Undefined when this placement leaves no way out.
 */
function exitNets(blocks: Block[], pos: Placement['pos'], region: Region, { pins, data }: Env): Net[] | undefined {
    if (!pins.direct) return []
    const finals = finalsOf(blocks).map((i) => ({ b: blocks[i], x: pos[i].dx + blocks[i].w, y: pos[i].dy + blocks[i].finalRow!, to: undefined as number | undefined }))
    // Belts and tiles are matched in edge order so they do not have to cross.
    for (const [item, tiles] of Object.entries(pins.outs)) {
        const ys = tiles.map((t) => pinY(region, pins, t)).sort((a, b) => a - b)
        finals
            .filter((f) => productOf(f.b).id === item)
            .sort((a, b) => a.y - b.y)
            .forEach((f, i) => (f.to = ys[i]))
    }
    const rows = moveAside(finals, region)
    if (!rows) return undefined
    const nets: Net[] = []
    for (const [i, { b, x, y, to }] of finals.entries()) {
        if (to === undefined && rows[i] === y) continue
        // The block ends on the last column: its own belt must be on the tile already.
        if (x > region.x1 && rows[i] !== y) return undefined
        const { id: item, rate } = productOf(b)
        const sinks: Sink[] = x > region.x1 ? [] : [{ x: region.x1, y: rows[i], dir: E }]
        nets.push({ id: exitId(b), item, fluid: data.items[item]?.fluid ?? false, rate, source: { kind: 'port', x, y, heading: E }, sinks })
    }
    return nets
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
        const region = pinRegion(pl, pins)
        const exits = exitNets(blocks, pl.pos, region, env)
        if (!exits) {
            lastFail = 'a product has no way to its output tile'
            continue
        }
        nets.push(...exits)
        if (!order) order = [...nets].sort((a, b) => span(b) - span(a) || b.sinks.length - a.sinks.length).map((n) => n.id)
        const base = new Layout()
        blocks.forEach((b, i) => {
            const { dx, dy } = pl.pos[i]
            for (const e of b.ents)
                base.add({ ...e, x: e.x + dx, y: e.y + dy, fluidConns: e.fluidConns?.map((c) => ({ ...c, x: c.x + dx, y: c.y + dy })) })
            // Belts may cross a block's interface rows, but not where its poles must stand.
            for (const t of b.poleSpots) base.reserved.set(key(t.x + dx, t.y + dy), POLE_SPOT)
        })
        // Keep the products' ways out to the east edge clear.
        for (const i of finals.filter((f) => !exits.some((n) => n.id === exitId(blocks[f]))))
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
    for (let ch = from; ch <= Math.max(MAX_CHANNEL, from + 8); ch++) {
        // Products brought to a tile of their own go round the blocks on the east.
        const x1 = env.pins.direct ? Math.max(...blocks.map((b) => b.w)) + env.pins.direct + Math.floor((ch - from) / 2) : -2
        yield { pos, rows: y, region: { x0: -1 - ch, x1, y0: -2, y1: y + 1 } }
    }
}

const GRID_GAP = 1

/** The area, and more of it the longer the shape: twice as long as wide counts for 40 % more. */
const squareScore = (w: number, h: number) => w * h * Math.sqrt(Math.max(w, h) / Math.min(w, h))

/** What 2D makes small. When only the size counts, that is the area, whatever its shape. */
const gridScore = (areaOnly: boolean, w: number, h: number) => (areaOnly ? w * h : squareScore(w, h))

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
    return { x1, w: x1 - x0 + 1, h: y1 - y0 + 1 }
}

/**
 * Block indices in production order, the products' blocks moved last: they leave eastwards.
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

/** What a column split may not separate: the products' blocks share the last column. */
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
    /** columns east of the blocks, for products to get to their tiles; narrowed only when there are some */
    out: number
    /** rows less between the first tile and the blocks when tiles are counted, see pinRegion */
    shift: number
}

/**
 * Columns side by side, each with its own west channel. Belts that change column go round
 * the blocks through the gaps between them or the margins above and below, so failures
 * widen channels, gaps and margins together, within the size limits when there are some.
 */
function* gridPlacements(blocks: Block[], cols: number[][], pins: Pins, opts: GridOpts = {}): Generator<Placement> {
    const base = cols.map((g) => channelGuess(blocks, g))
    const room = opts.maxW === undefined ? Infinity : opts.maxW - gridWidth0(blocks, cols)
    if (room < 0) return
    for (let extra = 0; extra <= 10; extra++) {
        const out = pins.direct ? Math.min(pins.direct + Math.floor(extra / 3), 1 + room) : 1
        // Every channel gets the same extra tiles; a width limit caps how many.
        const chCap = Math.floor((room - out + 1) / cols.length)
        let gap = GRID_GAP + (extra >= 3 ? 1 : 0) + (extra >= 7 ? 1 : 0)
        if (opts.maxH !== undefined)
            while (gap > GRID_GAP && gridHeight(blocks, cols, gap) > opts.maxH) gap--
        const pl = gridPlacement(blocks, { cols, ch: base.map((c) => c + Math.min(extra, chCap)), gap, margin: 1 + Math.min(extra, 6), out, shift: 0 }, opts)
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
    const region: Region = { x0, x1: east + shape.out, y0: -2 - margin, y1: H + 1 + margin }
    if (opts.maxH !== undefined) {
        // Whatever the blocks leave of the height budget is split above and below.
        const spare = opts.maxH - H
        region.y0 = -Math.floor(spare / 2)
        region.y1 = H - 1 + spare + region.y0
    }
    if (opts.maxW !== undefined && region.x1 - region.x0 + 1 > opts.maxW) return 'too-wide'
    return { pos, rows: H, region, shape }
}

/** Share of the time limit spent on where the blocks go; the rest is for the belts. */
const ARRANGE_SHARE = 0.7
/** Share of that rest in which the best few arrangements compete. */
const TRIALS_SHARE = 0.6
/** Arrangements that get to compete, and how much worse than the best they may be by then. */
const SHORTLIST = 5
const SHORTLIST_WITHIN = 1.08

/**
 * How much belts and pipes weigh against size: 10 % less of them is worth about 3.5 % of size. Being a power it needs no scale, whatever the size is measured in.
 */
const WIRING_WEIGHT = 0.35
/** Kept in the length so that layouts with next to no belts are not told apart by it. */
const WIRING_BASE = 20

/** Enough to choose between layouts of the same size, and too little to give up a tile for. */
const TIE_WEIGHT = 1e-6

/**
 * What a search goes by. Short belts and a square shape lead to small layouts, so even when only
 * the size counts a search that ignores them loses its way in some chains, though it does best in
 * others: every other search does, and the rest take them as a lighter hint than usual.
 */
const guideOf = (s: Settings) =>
    !s.sizeOnly ? { areaOnly: false, wiring: WIRING_WEIGHT } : (s.variant ?? 0) % 2 ? { areaOnly: true, wiring: TIE_WEIGHT } : { areaOnly: false, wiring: 0.15 }

/**
 * Size alone gives nothing to go by when moving single belts, as it only changes once a whole
 * outer row or column is free: the emptier one is, the better. The input side stays as it is.
 */
function edgeValue(l: Layout, score: Score) {
    const { x1, y0, y1, w, h } = l.bounds()
    let [north, south, east] = [0, 0, 0]
    for (const e of l.ents.values()) {
        if (e.y === y0) north += e.w
        if (e.y + e.h - 1 === y1) south += e.w
        if (e.x + e.w - 1 === x1) east += e.h
    }
    const size = score(w, h)
    const gain = Math.max((size - score(w, h - 1)) * (1 - Math.min(north, south) / w), (size - score(w - 1, h)) * (1 - east / h))
    return withWiring(size - gain / 2, wiring(l), 0.002)
}

const withWiring = (size: number, wires: number, weight: number) => size * (wires + WIRING_BASE) ** weight

const layoutValue = (l: Layout, score: Score, env: Env) => {
    const b = l.bounds()
    return withWiring(score(b.w, b.h), wiring(l), env.wiringWeight)
}

/** Each machine or inserter no pole can reach costs a layout this much of its value. */
const DARK_PENALTY = 0.1

/** What poles would leave without power; layouts are not changed once they are judged. */
const darkness = new WeakMap<Layout, number>()
function unpowered(l: Layout, pole: PoleData) {
    let n = darkness.get(l)
    if (n === undefined) darkness.set(l, (n = coverPoles(l.clone(), pole, l.bounds()).unpowered.length))
    return n
}

/**
 * What a layout is judged by, lower is better: its size, how far its belts and pipes run, and
 * whether it leaves room for the poles.
 */
const valueOf = (r: RoutedOk, score: Score, env: Env) => layoutValue(r.layout, score, env) * (1 + DARK_PENALTY * unpowered(r.layout, env.pole))

/** Nets take some shared stretches the estimate counts twice, so it is not quite a lower bound. */
const SURE = 0.8

/** About the best value a placement can reach: routing only adds to the blocks' own extent. */
function placementBound(blocks: Block[], pl: Placement, score: Score, env: Env, sure = SURE, weight = env.wiringWeight) {
    const e = extent(blocks, pl.pos)
    const region = pinRegion(pl, env.pins)
    // Products brought to a tile get there on the last column of the region.
    if (env.pins.direct) e.w += region.x1 - e.x1
    const at = (tiles: Record<string, number[]>) => (item: string) => (tiles[item] ?? []).map((t) => pinY(region, env.pins, t))
    const entries = at(env.pins.tiles)
    return withWiring(score(e.w, e.h), sure * estimate(env.links, pl.pos, region, (item) => entries(item)[0], at(env.pins.outs)), weight)
}

const refined = (r: RoutedOk, env: Env): RoutedOk => ({ ...r, layout: polish(r, env) })

/** A layout this much worse than the one to beat may still beat it once its belts are shortened. */
const PROMISING = 1.06

/**
 * Routes one exact shape. When it comes close to the value to beat its belts are shortened, and
 * it is checked: tight shapes can side-load a belt into another, which only the validator sees.
 */
function routeShape(blocks: Block[], pl: Placement, env: Env, attempts: number, score: Score, beat: number): RoutedOk | undefined {
    const raw = routeFirst(blocks, [pl], env, { stage: 'improve', attempts })
    if (!raw.ok) return undefined
    if (layoutValue(raw.layout, score, env) >= beat * PROMISING) return raw
    const r = refined(raw, env)
    const { errors } = validate(r.layout, { ugMax: env.belt.ugMax, ptgMax: env.data.ptgMax, x0: r.region.x0 })
    return errors.length ? undefined : r
}

/**
 * Spends the time left on a routed grid layout: narrows one channel, the block gaps or the
 * margins by a tile and reroutes, keeping each change that routes and scores no worse,
 * until nothing improves or time runs out. The first routable shape is usually loose
 * because failures widen every channel at once.
 */
function compact(blocks: Block[], res: RoutedOk, opts: GridOpts, score: Score, env: Env, passes = [1, 3]): RoutedOk {
    let best = res
    let shape = res.shape
    if (!shape) return best
    let bestScore = valueOf(best, score, env)
    // A quick pass with one net order per shape, then, if time is left, a thorough one.
    for (const attempts of passes) {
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
            if (env.pins.direct && s0.out > 0) moves.push(['out', { ...s0, out: s0.out - 1 }])
            if (counted(env.pins)) moves.push(['shift', { ...s0, shift: s0.shift + 1 }])
            for (const [name, next] of moves) {
                if (env.budget.over) break
                env.progress.tick()
                const tag = `${name}:${JSON.stringify(next.ch)}:${next.gap}:${next.margin}:${next.out}:${next.shift}`
                if (dead.has(tag)) continue
                const pl = gridPlacement(blocks, next, opts)
                if (typeof pl === 'string' || next.shift > slide(pl, env.pins)) continue
                const r = routeShape(blocks, pl, env, attempts, score, bestScore)
                if (r && valueOf(r, score, env) <= bestScore) {
                    best = r
                    bestScore = valueOf(r, score, env)
                    shape = next
                    improved = true
                    env.offer(best, bestScore)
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
    // The products' blocks stay last so their belts keep a straight way out; among themselves
    // they may trade places when they make different things.
    const fixed = new Set(finalsOf(blocks))
    const variants: number[][][] = []
    const at: [number, number][] = cols.flatMap((g, c) => g.map((_, k) => [c, k] as [number, number]))
    for (let a = 0; a < at.length; a++)
        for (let z = a + 1; z < at.length; z++) {
            const [ca, ka] = at[a]
            const [cz, kz] = at[z]
            const [ia, iz] = [cols[ca][ka], cols[cz][kz]]
            if (fixed.has(ia) !== fixed.has(iz)) continue
            if (fixed.has(ia) && blocks[ia].spec.main.recipe.id === blocks[iz].spec.main.recipe.id) continue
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
                // Into the neighbour at the end nearest to where the block was, before the products.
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
    const current = valueOf(res, score, env)
    const ranked = neighbours(blocks, shape.cols)
        .map((v) => gridPlacement(blocks, { ...shape, cols: v }, opts))
        .filter((pl) => typeof pl !== 'string')
        .map((pl) => ({ pl, bound: placementBound(blocks, pl, score, env), likely: placementBound(blocks, pl, score, env, 1) }))
        .filter((o) => o.bound < current)
        .sort((a, b) => a.likely - b.likely)
    for (const { pl } of ranked) {
        if (env.budget.over) break
        env.progress.tick()
        const r = routeShape(blocks, pl, env, 1, score, current)
        if (r && valueOf(r, score, env) < current) return r
    }
    return res
}

/** Jumps in a row that lead nowhere before a search gives up. */
const EXPLORE_PATIENCE = 300
/** A new arrangement is routed loosely: this much worse than the best, it is still worth tightening. */
const LOOSE = 1.25
/** Arrangements drawn up per jump, and for the first layout, before one is routed. */
const JUMP_DRAFTS = 500
const FIRST_DRAFTS = 4000

/**
 * One random change to a column split: two blocks trade places, a block goes elsewhere or gets
 * a column of its own, or two columns trade places. The products' blocks stay at the end of the
 * last column. In a row (`swapOnly`) blocks only trade places.
 */
function mutate(cols: number[][], fixed: Set<number>, swapOnly: boolean, rng: () => number): number[][] {
    const pick = (n: number) => Math.floor(rng() * n)
    const v = cols.map((g) => [...g])
    const last = v.length - 1
    const loose = v.flatMap((g, c) => g.flatMap((i, k) => (fixed.has(i) ? [] : [[c, k]])))
    if (!loose.length || (fixed.size > 1 && rng() < 0.1)) {
        const at = v[last].length - fixed.size
        const [a, z] = [at + pick(fixed.size), at + pick(fixed.size)]
        ;[v[last][a], v[last][z]] = [v[last][z], v[last][a]]
        return v
    }
    const [c, k] = loose[pick(loose.length)]
    const kind = swapOnly ? 0 : rng()
    if (kind < 0.4) {
        const [d, m] = loose[pick(loose.length)]
        ;[v[c][k], v[d][m]] = [v[d][m], v[c][k]]
    } else if (kind < 0.85) {
        const [i] = v[c].splice(k, 1)
        const d = pick(v.length)
        v[d].splice(pick(v[d].filter((x) => !fixed.has(x)).length + 1), 0, i)
    } else if (kind < 0.93) {
        const [i] = v[c].splice(k, 1)
        v.splice(pick(last + 1), 0, [i])
    } else if (last > 1) {
        const [d, e] = [pick(last), pick(last)]
        ;[v[d], v[e]] = [v[e], v[d]]
    }
    return v.filter((g) => g.length)
}

/** Channels to expect west of each column, `spread` being how the last ones compared to the guess. */
const channelsFor = (blocks: Block[], cols: number[][], spread: number) => cols.map((g) => Math.max(1, Math.round(channelGuess(blocks, g) * spread)))

/**
 * Simulated annealing on where the blocks go, judged by estimated size and belt length without
 * routing anything: thousands of arrangements in the time it takes to route one.
 */
function draft(blocks: Block[], start: GridShape, opts: GridOpts, score: Score, env: Env, rng: () => number, count: number, heat: number): number[][] {
    const fixed = new Set(finalsOf(blocks))
    const spread = spreadOf(blocks, start)
    const judge = (cols: number[][]) => {
        const pl = gridPlacement(blocks, { ...start, cols, ch: channelsFor(blocks, cols, spread) }, opts)
        return typeof pl === 'string' ? Infinity : placementBound(blocks, pl, score, env, 1, WIRING_WEIGHT)
    }
    let cols = start.cols
    let value = judge(cols)
    let best = cols
    let bestValue = value
    for (let n = 0; n < count && !env.budget.over; n++) {
        const next = mutate(cols, fixed, opts.snake === false, rng)
        const v = judge(next)
        const cooling = heat * (1 - n / count) ** 2
        if (v > value * (1 - cooling * Math.log(1 - rng()))) continue
        cols = next
        value = v
        if (v < bestValue) {
            best = cols
            bestValue = v
        }
    }
    env.budget.spend(count * 8)
    return best
}

/**
 * Leaves the local optimum: drafts another arrangement from the current one, routes and tightens
 * it, and keeps it when it ends up better. Now and then it goes on from a slightly worse layout,
 * to get further away. Stops with the time, or when jumps stop paying. Returns the best few
 * arrangements, best first.
 */
function explore(blocks: Block[], res: RoutedOk, opts: GridOpts, score: Score, env: Env, rng: () => number, patience: number): RoutedOk[] {
    // A stacked layout has no shape of its own: it is one column.
    const stacked: GridShape = { cols: [blockOrder(blocks)], ch: [channelGuess(blocks, [...blocks.keys()])], gap: GRID_GAP, margin: 1, out: Math.max(1, env.pins.direct), shift: 0 }
    let best = res
    let bestScore = valueOf(res, score, env)
    let from = best
    let fromScore = bestScore
    let shortlist = [{ res, value: bestScore }]
    const tried = new Set<string>()
    const fixed = new Set(finalsOf(blocks))
    for (let idle = 0; idle < EXPLORE_PATIENCE * patience && !env.budget.over; idle++) {
        env.progress.tick()
        if (idle % 25 === 24) {
            from = best
            fromScore = bestScore
        }
        const base = from.shape ?? stacked
        // Which row the first tile is at decides how well tiles and blocks line up.
        const shape = counted(env.pins) ? { ...base, shift: Math.floor(rng() * 4) } : base
        // Hotter the longer nothing better turns up: near changes first, then new layouts.
        const heat = 0.01 + 0.09 * rng() * Math.min(1, (idle + 5) / 30)
        const change = (c: number[][]) => mutate(c, fixed, opts.snake === false, rng)
        const wild = change(change(shape.cols))
        // Channels are only known once routed: drafts bet on narrower or wider ones in turn.
        const spread = spreadOf(blocks, shape) * (0.8 + 0.6 * rng())
        let cols = draft(blocks, { ...shape, cols: wild, ch: channelsFor(blocks, wild, spread) }, opts, score, env, rng, Math.floor(JUMP_DRAFTS * (0.2 + rng())), heat)
        // The draft often ends on the same few arrangements: those next to them come after.
        for (let n = 0; n < 8 && tried.has(JSON.stringify(cols)); n++) cols = change(cols)
        const tag = JSON.stringify(cols)
        if (tried.has(tag)) continue
        tried.add(tag)
        // Skipped when even the tightest channels would not beat the best layout.
        const least = gridPlacement(blocks, { cols, ch: cols.map(() => 1), gap: GRID_GAP, margin: 1, out: env.pins.direct ? 0 : 1, shift: shape.shift }, opts)
        if (typeof least === 'string' || placementBound(blocks, least, score, env) >= bestScore) continue
        const ch = channelsFor(blocks, cols, spreadOf(blocks, shape))
        for (const extra of [0, 1, 2]) {
            const pl = gridPlacement(blocks, { cols, ch: ch.map((c) => c + extra), gap: shape.gap, margin: shape.margin + extra, out: env.pins.direct ? Math.max(1, shape.out) + extra : 1, shift: shape.shift }, opts)
            if (typeof pl === 'string') break
            const r = routeShape(blocks, pl, env, 1, score, (bestScore * LOOSE) / PROMISING)
            if (!r) continue
            if (layoutValue(r.layout, score, env) >= bestScore * LOOSE) break
            const tight = compact(blocks, r, opts, score, env, [1])
            const close = valueOf(tight, score, env) < bestScore * 1.03
            const done = close ? optimize(blocks, tight, opts, score, env, true) : tight
            const v = valueOf(done, score, env)
            env.offer(done, v)
            shortlist.push({ res: done, value: v })
            if (v < bestScore) {
                best = done
                bestScore = v
                idle = -1
            }
            if (v < fromScore * (1 + 0.03 * rng())) {
                from = done
                fromScore = v
            }
            shortlist = shortlist
                .sort((a, b) => a.value - b.value)
                .filter((o, i, l) => o.value < bestScore * SHORTLIST_WITHIN && l.findIndex((p) => sameColumns(p.res, o.res)) === i)
                .slice(0, SHORTLIST)
            break
        }
    }
    return shortlist.map((o) => o.res)
}

const sameColumns = (a: RoutedOk, b: RoutedOk) => JSON.stringify(a.shape?.cols) === JSON.stringify(b.shape?.cols)

/** How wide the channels of a layout turned out, compared to the guess. */
const spreadOf = (blocks: Block[], shape: GridShape) => shape.ch.reduce((a, c) => a + c, 0) / shape.cols.reduce((a, g) => a + channelGuess(blocks, g), 0)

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
        const r = routeFirst(blocks, gridPlacements(blocks, cols, env.pins, opts), env, { stage })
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

/** Pinned tiles that apply to this layout. */
interface Pins {
    /** of raw inputs */
    tiles: Record<string, number[]>
    /** of products each of whose belts goes to a tile of its own: routed with everything else */
    outs: Record<string, number[]>
    /** belts of `outs`, 0 when there are none */
    direct: number
    /** of products whose belts have to be joined first, once the layout is finished */
    late: Record<string, number[]>
    /** warnings about output tiles left without a belt */
    spare: string[]
    /** the tile count runs against the unrotated y axis (inputs on N or E) */
    reversed: boolean
}

function pinsFor(s: Settings, blocks: Block[], belt: BeltTier, data: GameData, copies: number): Pins | { error: string } {
    const q = QUARTERS[s.inputSide ?? 'W']
    const pins: Pins = { tiles: {}, outs: {}, direct: 0, late: {}, spare: [], reversed: q === 1 || q === 2 }
    const error = (s.pinsOn && pinInputs(pins, s, blocks, belt, data)) || (s.outsOn && pinOutputs(pins, s, blocks, belt, data, copies))
    return error ? { error } : pins
}

const cleanTiles = (list: number[]) => [...new Set(list.filter((t) => Number.isInteger(t) && t >= 1))]

/** The length of the edges with tiles, when the custom arrangement limits it. */
const edgeLimit = (s: Settings) => (s.arrangement === 'custom' && s.custom.axis === edgeAxis(s) ? s.custom.size : undefined)

function pinInputs(pins: Pins, s: Settings, blocks: Block[], belt: BeltTier, data: GameData): string | undefined {
    const free = buildNets(blocks, blocks.map(() => ({ dx: 0, dy: 0 })), { belt, data, pins })
    if ('error' in free) return free.error
    const raw = new Set(free.nets.filter((n) => n.source.kind === 'boundary').map((n) => n.item))
    const owner = new Map<number, string>()
    for (const [item, list] of Object.entries(s.pins)) {
        // Pins of items this product does not take are kept in the settings but ignored here.
        if (!raw.has(item)) continue
        const tiles = cleanTiles(list)
        if (!tiles.length) continue
        for (const t of tiles) {
            const other = owner.get(t)
            if (other) return `input tile ${t} is given to both ${other} and ${item}`
            owner.set(t, item)
        }
        pins.tiles[item] = tiles
    }
    const [far, limit] = [Math.max(0, ...owner.keys()), edgeLimit(s)]
    return limit !== undefined && far > limit ? `input tile ${far} is outside the max ${s.custom.axis} of ${limit}` : undefined
}

function pinOutputs(pins: Pins, s: Settings, blocks: Block[], belt: BeltTier, data: GameData, copies: number): string | undefined {
    const products = finalsOf(blocks).map((i) => productOf(blocks[i]))
    const owner = new Map<number, string>()
    for (const [item, list] of Object.entries(s.outs)) {
        const rates = products.filter((p) => p.id === item).flatMap((p) => Array<number>(copies).fill(p.rate))
        const tiles = cleanTiles(list)
        if (!rates.length || !tiles.length) continue
        for (const t of tiles) {
            const other = owner.get(t)
            if (other) return `output tile ${t} is given to both ${other} and ${item}`
            owner.set(t, item)
        }
        const need = beltGroups(rates.length, 1, joinable(Math.max(...rates), belt, data.items[item]?.fluid ?? false)).length
        if (tiles.length < need) return `${item} leaves on ${need} belts at this rate: give ${need} output tiles, e.g. ${tiles[0]},${tiles[0] + 1}`
        const used = tiles.slice(0, rates.length)
        if (copies === 1 && used.length === rates.length) {
            pins.outs[item] = used
            pins.direct += used.length
        } else pins.late[item] = used
        if (used.length < tiles.length) pins.spare.push(`${item}: no belt leaves at tile ${tiles.slice(used.length).join(', ')} (not needed at this rate)`)
    }
    // Outputs count along the whole blueprint, all its copies included.
    const each = edgeLimit(s)
    if (each === undefined) return undefined
    const [far, limit] = [Math.max(0, ...owner.keys()), each * copies + copyGap(data.poles[s.pole]) * (copies - 1)]
    return far > limit ? `output tile ${far} is outside the max ${s.custom.axis} of ${limit}` : undefined
}

/** Whether tiles count from the edge of the routing region. */
const counted = (pins: Pins) => pins.direct > 0 || Object.keys(pins.tiles).length > 0

/** How many rows the first tile can come closer to the blocks. */
const slide = (pl: Placement, pins: Pins) => (pins.reversed ? pl.region.y1 - pl.rows + 1 : -pl.region.y0)

/** Region moved along the input edge as the shape asks, then stretched so every pinned tile lies in it. */
function pinRegion(pl: Placement, pins: Pins): Region {
    if (!counted(pins)) return pl.region
    const shift = Math.min(pl.shape?.shift ?? 0, slide(pl, pins)) * (pins.reversed ? -1 : 1)
    const r = { ...pl.region, y0: pl.region.y0 + shift, y1: pl.region.y1 + shift }
    const far = Math.max(...Object.values(pins.tiles).flat(), ...Object.values(pins.outs).flat())
    return pins.reversed ? { ...r, y0: Math.min(r.y0, r.y1 - far + 1) } : { ...r, y1: Math.max(r.y1, r.y0 + far - 1) }
}

/** Unrotated y of a pinned tile: tiles count from the region end that becomes left or top. */
const pinY = (r: Region, pins: Pins, tile: number) => (pins.reversed ? r.y1 - tile + 1 : r.y0 + tile - 1)

const fmt = (x: number) => (Number.isInteger(x) ? `${x}` : x.toFixed(2).replace(/0+$/, ''))

/** How good a finished result is for its arrangement, lower is better: to pick among variants. */
export function resultScore(s: Settings, r: Pick<GenerateResult, 'ok' | 'stats' | 'validation'>): number {
    if (!r.ok || !r.stats || r.validation.length) return Infinity
    const { width: w, height: h, wiring: wires } = r.stats
    const weight = s.sizeOnly ? TIE_WEIGHT : WIRING_WEIGHT
    if (s.arrangement === 'grid') return withWiring(gridScore(s.sizeOnly, w, h), wires, weight)
    if (s.arrangement === 'custom') return withWiring(s.custom.axis === 'width' ? h * 1000 + w : w * 1000 + h, wires, weight)
    return withWiring(w * h, wires, weight)
}
