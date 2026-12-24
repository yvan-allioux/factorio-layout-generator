import type { BeltTier, GameData, MachineData, RecipeData } from '../data/types.ts'
import type { CraftStats } from './effects.ts'
import { type Dir, E, N, S, W, rotate, rotateDir } from './geom.ts'
import { type FluidConn, Layout, type NewEnt } from './grid.ts'
import { coverPoles } from './power.ts'
import { type Settings, handSize } from './settings.ts'

/*
 * A block is one or two horizontal lines of machines with belt and pipe "tracks" running
 * along their long sides. Tracks run the full block width and all start at the west edge,
 * where column -1 holds their port tiles; the router connects to column -2.
 *
 *   [beacons]                    a row of beacons, over at most one track
 *   top stack (far .. near)      belts / pipes / via rows
 *   top interface row            inserters, drop pipes, pipe-to-ground
 *   main machine line
 *   [DI interface row]           inserters from the DI line into the main line
 *   [DI machine line]
 *   bottom interface row
 *   bottom stack (near .. far)
 *   [beacons]
 */

export interface ItemRate {
    id: string
    /** block total, items/s */
    rate: number
    /** block that makes it, when it is made inside; several blocks may share a recipe */
    src?: string
}

/** Block inputs and outputs with what one machine of the line has to move, items/s. */
interface RatedItem extends ItemRate {
    perMachine: number
}

export interface LineSpec {
    recipe: RecipeData
    machine: MachineData
    stats: CraftStats
    /** crafts per second of the whole line */
    crafts: number
    /** fewest machines that reach it, without beacons */
    count: number
    /** items per craft, productivity included */
    outPer: number
}

export interface BlockSpec {
    id: string
    main: LineSpec
    di?: LineSpec & { item: string }
    mainIn: ItemRate[]
    mainFluidIn: ItemRate[]
    mainOut: ItemRate[]
    mainFluidOut: ItemRate[]
    diIn: ItemRate[]
    /** items/s of the DI item the main line consumes */
    diRate?: number
    /** its product leaves the blueprint */
    final: boolean
}

export interface Port {
    item: string
    fluid: boolean
    role: 'in' | 'out'
    rate: number
    /** channel tile the router ends at (in) or starts from (out) */
    x: number
    y: number
    /** belt: direction the last tile must point (in) or heading entering x,y (out) */
    dir: Dir
    /** producing block, for an input made inside (see ItemRate.src) */
    src?: string
    /** lane-shared input: the items, one per lane, that the router merges onto this belt */
    parts?: { item: string; rate: number; src?: string }[]
}

export interface TrackLoad {
    label: string
    item: string
    rate: number
    cap: number
}

export interface Block {
    id: string
    spec: BlockSpec
    w: number
    h: number
    ents: NewEnt[]
    ports: Port[]
    /** tiles of the poles that power the block on its own; routing keeps them free */
    poleSpots: { x: number; y: number }[]
    loads: TrackLoad[]
    /** row of the final output track, when this block makes a product that leaves */
    finalRow?: number
    topIsPipe: boolean
    bottomIsPipe: boolean
    diCount: number
    mainCount: number
    /** average crafting speed of the main line, beacons included */
    meanSpeed: number
    warnings: string[]
}

export interface BlockContext {
    data: GameData
    settings: Settings
    belt: BeltTier
}

type Side = 'top' | 'bottom'

interface ConnInfo {
    /** column within the machine (top/bottom) or row within it (left/right) */
    col: number
    side: Side | 'left' | 'right'
    fluid: string
    used: boolean
    role: 'in' | 'out'
    /** short-side connection in use: the long side its pipe stub climbs to, along the gap column */
    via?: Side
}

interface Orientation {
    dir: Dir
    conns: ConnInfo[]
}

interface TrackReq {
    items: RatedItem[]
    role: 'in' | 'out'
    final?: boolean
}

interface PipeReq {
    fluid: string
    role: 'in' | 'out'
    /** connection columns within a machine */
    cols: number[]
    final?: boolean
}

type Row = { kind: 'B'; track: TrackReq } | { kind: 'P'; pipe: PipeReq } | { kind: 'V' }

interface SidePlan {
    rows: Row[]
    /** per machine: inserter counts per belt row index */
    inserters: number[]
    /** inserter prototype per belt row index */
    names: string[]
    cost: number
}

// Belt pickup is a little slower than chest-to-chest; the derate keeps inserter counts honest.
export function inserterCap(id: string, ctx: BlockContext): number {
    const ins = ctx.data.inserters[id]
    const stack = handSize(ins.bulk, ctx.settings.inserterResearch)
    return 60 * ins.rotation * 0.96 * stack * (ins.bulk ? 0.8 : 1)
}

const LONG = 'long-handed-inserter'
const BULK = 'bulk-inserter'

/** Adjacent inserter options, cheapest first. */
const nearOptions = (ctx: BlockContext) =>
    ctx.settings.allowBulk && ctx.settings.nearInserter !== BULK ? [ctx.settings.nearInserter, BULK] : [ctx.settings.nearInserter]

/**
 * Picks the machine rotation so that every fluid the recipe uses connects on a long side,
 * where the pipe tracks run. The preferred split is inputs on `inputsSide` and outputs on
 * the other; when no rotation allows it (the electromagnetic plant has its two inputs on
 * opposite sides), any long side will do unless `inputsSide` is strict.
 *
 * Boxes the recipe leaves unused may sit on the short sides: they face the neighbouring
 * machine's body or an empty tile, and the router keeps pipes off the tiles they face.
 */
export function orient(machine: MachineData, recipe: RecipeData, inputsSide: Side = 'top', strict = false): Orientation | undefined {
    const fin = recipe.in.filter((i) => i.fluid).map((i) => i.id)
    const fout = recipe.out.filter((o) => o.fluid).map((o) => o.id)
    if (fin.length === 0 && fout.length === 0) return { dir: N, conns: [] }
    const inBoxes = machine.fluidBoxes.filter((b) => b.type !== 'output')
    const outBoxes = machine.fluidBoxes.filter((b) => b.type === 'output')
    if (fin.length > inBoxes.length || fout.length > outBoxes.length) return undefined

    const S2 = machine.size / 2
    const outSide: Side = inputsSide === 'top' ? 'bottom' : 'top'
    // Pass 0: inputs on `inputsSide`, outputs opposite. Pass 1: any long side. Pass 2: a box
    // with no long-side connection uses a short one, piped through a gap left beside the machine.
    const tryDir = (dir: Dir, pass: number): Orientation | undefined => {
        const conns: ConnInfo[] = []
        let ok = true
        const place = (box: (typeof machine.fluidBoxes)[number], fluid: string, used: boolean, want: Side, role: 'in' | 'out') => {
            let hit = !used
            for (const c of box.conns) {
                const [rx, ry] = rotate(c.x, c.y, dir)
                const facing = rotateDir(c.dir as Dir, dir)
                const horizontal = facing === E || facing === W
                // A connection must sit on the machine edge it faces.
                if (Math.abs(horizontal ? rx : ry) < S2 - 1) {
                    ok = false
                    return
                }
                const side = facing === N ? 'top' : facing === S ? 'bottom' : facing === W ? 'left' : 'right'
                const col = S2 + (horizontal ? ry : rx) - 0.5
                const take = used && !hit && !horizontal && (pass > 0 || side === want)
                if (take) hit = true
                conns.push({ col, side, fluid, used: take, role })
            }
            if (!hit && pass === 2) {
                const c = conns.slice(-box.conns.length).find((k) => k.side === 'left' || k.side === 'right')
                if (c) {
                    c.used = true
                    c.via = c.col < S2 ? 'top' : 'bottom'
                    hit = true
                }
            }
            if (!hit) ok = false
        }
        inBoxes.forEach((b, i) => place(b, fin[i] ?? '', i < fin.length, inputsSide, 'in'))
        outBoxes.forEach((b, i) => place(b, fout[i] ?? '', i < fout.length, outSide, 'out'))
        if (!ok) return undefined
        if (pass === 2 && !sidewaysFits(conns, machine.size)) return undefined
        return { dir, conns }
    }
    const dirs = [N, S, E, W] as Dir[]
    for (const pass of strict ? [0] : [0, 1, 2])
        for (const dir of dirs) {
            const o = tryDir(dir, pass)
            if (o) return o
        }
    return undefined
}

/**
 * A short-side stub runs along the gap column between two machines, from its connection row
 * to the long side. It must not cross a tile that a connection of the neighbouring machine
 * faces, and the gap can hold only one stub, so a single short side may be used.
 */
function sidewaysFits(conns: ConnInfo[], size: number): boolean {
    const stubs = conns.filter((c) => c.via)
    if (stubs.length === 0) return true
    const side = stubs[0].side
    if (stubs.some((c) => c.side !== side)) return false
    const facingGap = conns.filter((c) => c.side === (side === 'left' ? 'right' : 'left')).map((c) => c.col)
    const rows = new Set<number>()
    for (const c of stubs) for (const r of stubRows(c, size)) rows.add(r)
    // Two stubs in one gap would share tiles; allow only fluids whose stubs keep apart.
    if (stubs.length > 1 && rows.size < stubs.reduce((a, c) => a + stubRows(c, size).length, 0)) return false
    return facingGap.every((r) => !rows.has(r))
}

/** Machine rows a short-side stub covers. */
const stubRows = (c: ConnInfo, size: number): number[] =>
    c.via === 'top' ? Array.from({ length: c.col + 1 }, (_, i) => i) : Array.from({ length: size - c.col }, (_, i) => c.col + i)

/** Enumerates row stacks for one side and returns the cheapest feasible one. */
function planSide(
    pipes: PipeReq[],
    belts: TrackReq[],
    machineSize: number,
    usedCols: number,
    ctx: BlockContext,
    maxRows = Infinity,
): SidePlan | undefined {
    const nears = nearOptions(ctx).map((id) => ({ id, cap: inserterCap(id, ctx) }))
    const far = inserterCap(LONG, ctx)
    const free = machineSize - usedCols
    let best: SidePlan | undefined
    const need = (per: number, cap: number) => Math.max(1, Math.ceil(per / cap - 1e-9))

    const evaluate = (rows: Row[]) => {
        const counts: number[] = []
        const names: string[] = []
        let longs = 0
        let bulks = 0
        for (let i = 0; i < rows.length; i++) {
            const r = rows[i]
            names.push('')
            if (r.kind !== 'B') {
                counts.push(0)
                continue
            }
            const d = i + 1
            if (d > 2) return
            const per = r.track.items.reduce((a, it) => a + it.perMachine, 0)
            if (d === 2) {
                counts.push(need(per, far))
                names[i] = LONG
                longs += counts[i]
            } else {
                counts.push(need(per, nears[0].cap))
                names[i] = nears[0].id
            }
        }
        // Upgrade adjacent rows to bulk inserters, biggest saving first, until they fit.
        const total = () => counts.reduce((a, b) => a + b, 0)
        if (total() > free && nears.length > 1) {
            const order = rows
                .map((r, i) => ({ r, i }))
                .filter((x) => x.r.kind === 'B' && x.i === 0)
            for (const { r, i } of order) {
                if (total() <= free) break
                if (r.kind !== 'B') continue
                const per = r.track.items.reduce((a, it) => a + it.perMachine, 0)
                const n = need(per, nears[1].cap)
                if (n < counts[i]) {
                    counts[i] = n
                    names[i] = nears[1].id
                    bulks += n
                }
            }
        }
        if (total() > free) return
        const cost = rows.length * 100 + longs * 3 + bulks * 2 + total()
        if (!best || cost < best.cost) best = { rows: [...rows], inserters: counts, names, cost }
    }

    const maxLen = Math.min(maxRows, 2 + pipes.length * 2 + 1)
    const rec = (rows: Row[], bLeft: TrackReq[], pLeft: PipeReq[]) => {
        if (bLeft.length === 0 && pLeft.length === 0) {
            evaluate(rows)
            return
        }
        if (rows.length >= maxLen) return
        const d = rows.length + 1
        const prev = rows.at(-1)
        for (let i = 0; i < bLeft.length; i++) {
            if (d > 2) break
            rec([...rows, { kind: 'B', track: bLeft[i] }], bLeft.filter((_, j) => j !== i), pLeft)
        }
        for (let i = 0; i < pLeft.length; i++) {
            if (d >= 2 && prev?.kind !== 'V') continue
            rec([...rows, { kind: 'P', pipe: pLeft[i] }], bLeft, pLeft.filter((_, j) => j !== i))
        }
        if (prev?.kind !== 'V' && (pLeft.length > 0 || bLeft.length > 0)) rec([...rows, { kind: 'V' }], bLeft, pLeft)
    }
    rec([], belts, pipes)
    return best
}

/**
 * Ways to put solid inputs on belts: one item per belt, then with more and more pairs of
 * items sharing one, a lane each.
 */
function trackSets(items: RatedItem[], laneCap: number): TrackReq[][] {
    const sets: { pairs: number; tracks: TrackReq[] }[] = []
    const rec = (left: RatedItem[], tracks: TrackReq[], pairs: number) => {
        if (!left.length) {
            sets.push({ pairs, tracks })
            return
        }
        const [first, ...rest] = left
        rec(rest, [...tracks, { items: [first], role: 'in' }], pairs)
        if (first.rate > laneCap + 1e-9) return
        rest.forEach((other, i) => {
            if (other.rate <= laneCap + 1e-9)
                rec(
                    rest.filter((_, j) => j !== i),
                    [...tracks, { items: [first, other], role: 'in' }],
                    pairs + 1,
                )
        })
    }
    rec(items, [], 0)
    return sets.sort((x, y) => x.pairs - y.pairs).map((x) => x.tracks)
}

interface LinePlan {
    top: SidePlan
    bottom: SidePlan
}

function planLine(
    trackOptions: TrackReq[][],
    outputs: TrackReq[],
    pipesTop: PipeReq[],
    pipesBottom: PipeReq[],
    size: number,
    usedTop: number,
    usedBottom: number,
    ctx: BlockContext,
    bottomForbidden: boolean,
    beacons: Side[],
): LinePlan | undefined {
    let best: LinePlan | undefined
    // A beacon reaches 3 tiles: the interface row, one track, and the machines' edge.
    const rows = (side: Side) => (beacons.includes(side) ? 1 : Infinity)
    for (const inputs of trackOptions) {
        const tracks = [...outputs, ...inputs]
        const n = tracks.length
        for (let mask = 0; mask < 1 << n; mask++) {
            const top = tracks.filter((_, i) => !(mask & (1 << i)))
            const bottom = tracks.filter((_, i) => mask & (1 << i))
            if (bottomForbidden && (bottom.length > 0 || pipesBottom.length > 0)) continue
            const t = planSide(pipesTop, top, size, usedTop, ctx, rows('top'))
            if (!t) continue
            const b = bottomForbidden ? emptySide() : planSide(pipesBottom, bottom, size, usedBottom, ctx, rows('bottom'))
            if (!b) continue
            if (!best || t.cost + b.cost < best.top.cost + best.bottom.cost) best = { top: t, bottom: b }
        }
        // One item per belt is simpler to feed; only look at lane sharing when that fails.
        if (best) break
    }
    return best
}

const emptySide = (): SidePlan => ({ rows: [], inserters: [], names: [], cost: 0 })

interface Cell {
    width: number
    consumers: number[]
    producers: number[]
    /** DI inserter columns, relative to the cell */
    inserters: number[]
}

/**
 * Lays out p producers under c consumers so every consumer gets enough of the DI item
 * through inserters on columns where a producer and a consumer overlap. Checked with a
 * small max-flow, then pruned to the fewest inserters that still carry the full demand.
 */
function diCell(p: number, c: number, sa: number, sb: number, demand: number, supply: number, cap: number): Cell | undefined {
    if (p * supply < c * demand - 1e-9) return undefined
    const width = Math.max(p * sb, c * sa)
    const producers = Array.from({ length: p }, (_, j) => Math.floor(j * (width / p) + (width / p - sb) / 2))
    type Col = { col: number; i: number; j: number }
    const overlap = (consumers: number[]): Col[] => {
        const cols: Col[] = []
        for (let col = 0; col < width; col++) {
            const i = consumers.findIndex((x) => col >= x && col < x + sa)
            const j = producers.findIndex((x) => col >= x && col < x + sb)
            if (i >= 0 && j >= 0) cols.push({ col, i, j })
        }
        return cols
    }
    const feasible = (set: Col[]) => maxFlow(p, c, set, supply, demand, cap) >= c * demand - 1e-6
    // Try every non-overlapping consumer placement, evenly spread ones first.
    const even = Array.from({ length: c }, (_, i) => Math.floor(i * (width / c) + (width / c - sa) / 2))
    const placements: number[][] = [even]
    const recur = (acc: number[], from: number) => {
        if (acc.length === c) {
            placements.push([...acc])
            return
        }
        for (let x = from; x + sa * (c - acc.length) <= width; x++) recur([...acc, x], x + sa)
    }
    recur([], 0)
    let consumers: number[] | undefined
    let cols: Col[] = []
    for (const pl of placements) {
        const oc = overlap(pl)
        if (feasible(oc)) {
            consumers = pl
            cols = oc
            break
        }
    }
    if (!consumers) return undefined
    let chosen = [...cols]
    // Drop inserters one at a time, keeping the middle of each overlap, to free pole spots.
    for (const cand of [...cols].sort((a, b) => edgeScore(b, consumers, sa) - edgeScore(a, consumers, sa))) {
        const next = chosen.filter((x) => x !== cand)
        if (feasible(next)) chosen = next
    }
    return { width, consumers, producers, inserters: chosen.map((x) => x.col) }
}

const edgeScore = (x: { col: number; i: number }, consumers: number[], sa: number) =>
    Math.abs(x.col - (consumers[x.i] + (sa - 1) / 2))

function maxFlow(
    p: number,
    c: number,
    edges: { i: number; j: number }[],
    supply: number,
    demand: number,
    cap: number,
): number {
    // Nodes: 0 source, 1..p producers, p+1..p+c consumers, p+c+1 sink.
    const n = p + c + 2
    const capm = Array.from({ length: n }, () => new Array(n).fill(0))
    for (let j = 0; j < p; j++) capm[0][1 + j] = supply
    for (let i = 0; i < c; i++) capm[1 + p + i][n - 1] = demand
    for (const e of edges) capm[1 + e.j][1 + p + e.i] += cap
    let flow = 0
    for (;;) {
        const prev = new Array(n).fill(-1)
        prev[0] = 0
        const q = [0]
        while (q.length && prev[n - 1] < 0) {
            const u = q.shift()!
            for (let v = 0; v < n; v++)
                if (prev[v] < 0 && capm[u][v] > 1e-12) {
                    prev[v] = u
                    q.push(v)
                }
        }
        if (prev[n - 1] < 0) return flow
        let f = Infinity
        for (let v = n - 1; v !== 0; v = prev[v]) f = Math.min(f, capm[prev[v]][v])
        for (let v = n - 1; v !== 0; v = prev[v]) {
            capm[prev[v]][v] -= f
            capm[v][prev[v]] += f
        }
        flow += f
    }
}

/** Error of a machine side that cannot hold its inserters; more machines may cure it. */
const NO_ROOM = 'not enough room for inserters'

interface Variant {
    /** main line machines, never fewer than the rate needs */
    count: number
    beacons: Side[]
    /** leave a tile for poles after every so many machines; 0 for none */
    gaps: 0 | 1 | 2
}

export function buildBlock(spec: BlockSpec, ctx: BlockContext): Block | { error: string } {
    const wanted = spec.di ? 0 : spec.main.stats.beaconRows
    const beaconSets: Side[][] = [[]]
    if (wanted >= 1) beaconSets.unshift(['bottom'], ['top'])
    if (wanted >= 2) beaconSets.unshift(['top', 'bottom'])
    let error = ''
    for (const beacons of beaconSets) {
        const built = buildWide(spec, ctx, beacons)
        if ('error' in built) {
            error = built.error
            continue
        }
        const { block, variant } = built
        if (beacons.length < wanted)
            block.warnings.push(`${spec.main.recipe.name}: ${beacons.length ? 'only one beacon row fits' : 'no room for beacons'} next to its belts`)
        // An overloaded block is rebuilt or refused by the caller; poles would be wasted work.
        if (block.loads.some((l) => l.rate > l.cap + 1e-9)) return block
        if (powerable(block, ctx)) return block
        for (const gaps of [2, 1] as const) {
            const gapped = buildBlockWith(spec, ctx, { ...variant, gaps })
            if (!('error' in gapped) && powerable(gapped, ctx)) {
                gapped.warnings.push(...block.warnings)
                return gapped
            }
        }
        block.warnings.push(`${spec.id}: some inserters may lack pole spots`)
        return block
    }
    return { error }
}

/**
 * Builds the block, with more machines than the rate needs when their sides cannot hold the
 * inserters: each machine then moves less. Stops once one inserter per item would do.
 */
function buildWide(spec: BlockSpec, ctx: BlockContext, beacons: Side[]): { block: Block; variant: Variant } | { error: string } {
    let count = beacons.length ? 1 : spec.main.count
    const slowest = Math.min(inserterCap(LONG, ctx), ...nearOptions(ctx).map((id) => inserterCap(id, ctx)))
    const biggest = Math.max(0, ...[...spec.mainIn, ...spec.mainOut].map((i) => i.rate))
    for (;;) {
        const variant: Variant = { count, beacons, gaps: 0 }
        const block = buildBlockWith(spec, ctx, variant)
        if (!('error' in block)) return { block, variant }
        // Two items may share an inserter, hence half its capacity.
        if (spec.di || !block.error.includes(NO_ROOM) || biggest / count < slowest / 2) return block
        count = Math.max(count + 1, Math.ceil(count * 1.1))
    }
}

/** Checks the block can be powered from its own free tiles and records where the poles go. */
function powerable(b: Block, ctx: BlockContext): boolean {
    const l = new Layout()
    for (const e of b.ents) l.add(e)
    const res = coverPoles(l, ctx.data.poles[ctx.settings.pole], { x0: -1, y0: 0, x1: b.w - 1, y1: b.h - 1 })
    b.poleSpots = res.poles.flatMap((p) =>
        Array.from({ length: p.w * p.h }, (_, i) => ({ x: p.x + (i % p.w), y: p.y + Math.floor(i / p.w) })),
    )
    return res.unpowered.length === 0
}

function buildBlockWith(spec: BlockSpec, ctx: BlockContext, variant: Variant): Block | { error: string } {
    const { main, di } = spec
    const { gaps, beacons } = variant
    const laneCap = ctx.belt.speed / 2
    const warnings: string[] = []

    // Belt capacity: a single-item input belt can use both lanes; outputs are dropped by
    // inserters from one side, which fills only the far lane.
    const loads: TrackLoad[] = []
    for (const o of [...spec.mainOut]) loads.push({ label: `${spec.id} output`, item: o.id, rate: o.rate, cap: laneCap })

    // The DI line takes the bottom side, so every pipe must then connect on top.
    const orientation = orient(main.machine, main.recipe, 'top', !!di)
    if (!orientation)
        return {
            error: `${main.recipe.id}: ${main.machine.id} cannot connect all its fluids on its long sides${di ? ' with direct insertion' : ''}`,
        }

    const pipeReqs = (side: Side): PipeReq[] => {
        const byFluid = new Map<string, number[]>()
        for (const c of orientation!.conns)
            if (c.used && c.side === side) byFluid.set(c.fluid, [...(byFluid.get(c.fluid) ?? []), c.col])
        // A stub reaches the interface row in the gap column, just outside the machine.
        for (const c of orientation!.conns)
            if (c.used && c.via === side) byFluid.set(c.fluid, [...(byFluid.get(c.fluid) ?? []), c.side === 'left' ? -1 : main.machine.size])
        return [...byFluid].map(([fluid, cols]) => {
            const isOut = main.recipe.out.some((o) => o.id === fluid)
            return { fluid, role: isOut ? 'out' : 'in', cols: [cols[0]], final: isOut && spec.final }
        })
    }
    const stubSide = orientation.conns.find((c) => c.via)?.side

    // Machine columns and speeds. Beacons reach a different number of machines along the
    // row, so with beacons the count is found by adding up what the machines really do.
    const sa = main.machine.size
    const columns = (count: number) => {
        const cols: number[] = []
        let x = stubSide === 'left' ? 1 : 0
        for (let i = 0; i < count; i++) {
            if (stubSide) {
                if (i > 0) x += 1
            } else if (gaps && i % gaps === gaps - 1) x += 1
            cols.push(x)
            x += sa
        }
        return cols
    }
    const bn = ctx.data.beacon
    const beaconCols = (cols: number[]) => {
        const end = cols[cols.length - 1] + sa + (stubSide === 'right' ? 1 : 0)
        return Array.from({ length: Math.ceil(end / bn.size) }, (_, i) => i * bn.size)
    }
    const speedsOf = (cols: number[]) => {
        const last = beacons.length ? beaconCols(cols).length - 1 : -1
        // Beacon i stands at i * size: first and last ones whose area touches the machine.
        const reach = (c: number) => Math.min(last, Math.ceil((c + sa + bn.range) / bn.size) - 1) - Math.max(0, Math.floor((c - bn.range) / bn.size)) + 1
        return cols.map((c) => main.stats.speedWith(beacons.length ? beacons.length * reach(c) : 0))
    }
    let mainCount = variant.count
    let speeds = speedsOf(columns(mainCount))
    const sum = (l: number[]) => l.reduce((a, b) => a + b, 0)
    for (;;) {
        const missing = main.crafts * (1 - 1e-9) * main.recipe.time - sum(speeds)
        if (missing <= 0) break
        // An extra machine adds its own speed and, with its beacon, may speed up its neighbours:
        // half the straight estimate cannot overshoot.
        mainCount += Math.max(1, Math.floor(missing / Math.max(...speeds) / 2))
        speeds = speedsOf(columns(mainCount))
    }
    // The busiest machine's share of the block's rates, which its inserters must move.
    const rated = (items: ItemRate[], share: number): RatedItem[] => items.map((i) => ({ ...i, perMachine: i.rate * share }))
    const mainShare = Math.max(...speeds) / sum(speeds)

    const pipesTop = pipeReqs('top')
    const pipesBottom = pipeReqs('bottom')
    const usedCols = (ps: PipeReq[]) => new Set(ps.flatMap((p) => p.cols).filter((c) => c >= 0 && c < main.machine.size)).size

    const outputs: TrackReq[] = rated(spec.mainOut, mainShare).map((o) => ({ items: [o], role: 'out', final: spec.final }))
    const mainPlan = planLine(
        trackSets(rated(spec.mainIn, mainShare), laneCap),
        outputs,
        pipesTop,
        pipesBottom,
        main.machine.size,
        usedCols(pipesTop),
        usedCols(pipesBottom),
        ctx,
        !!di,
        beacons,
    )
    if (!mainPlan) return { error: `${main.recipe.id}: ${NO_ROOM} around ${main.machine.id}` }

    let diPlan: SidePlan | undefined
    if (di) {
        for (const set of trackSets(rated(spec.diIn, 1 / di.count), laneCap)) {
            diPlan = planSide([], set, di.machine.size, 0, ctx)
            if (diPlan) break
        }
        if (!diPlan) return { error: `${di.recipe.id}: DI line inputs do not fit` }
    }

    for (const plan of [mainPlan.top, mainPlan.bottom, diPlan].filter(Boolean) as SidePlan[])
        for (const r of plan.rows)
            if (r.kind === 'B' && r.track.role === 'in')
                for (const it of r.track.items)
                    loads.push({
                        label: `${spec.id} ${it.id}`,
                        item: it.id,
                        rate: it.rate,
                        cap: r.track.items.length > 1 ? laneCap : ctx.belt.speed,
                    })

    let mainCols: number[] = []
    let diCols: number[] = []
    let diInserterCols: number[] = []
    let diCount = 0
    let diInserterName = ctx.settings.nearInserter
    if (di) {
        const sb = di.machine.size
        // Consumers run at the block's real rate; producers are sized at full speed.
        const fullDemand = (main.recipe.in.find((i) => i.id === di.item)!.amount * main.stats.speedWith(0)) / main.recipe.time
        const demand = Math.min(fullDemand, (spec.diRate ?? fullDemand * main.count) / main.count)
        const supply = (di.outPer * di.stats.speedWith(0)) / di.recipe.time
        let best: Cell | undefined
        let bestScore = Infinity
        let bestC = 1
        let cap = 0
        for (const opt of nearOptions(ctx)) {
            cap = inserterCap(opt, ctx)
            diInserterName = opt
            for (let c = 1; c <= 3; c++)
                for (let p = 1; p <= 4; p++) {
                    const cell = diCell(p, c, sa, sb, demand, supply, cap)
                    if (!cell) continue
                    const score = cell.width / c + p / c
                    if (score < bestScore) {
                        bestScore = score
                        best = cell
                        bestC = c
                    }
                }
            if (best) break
        }
        if (!best) return { error: `${main.recipe.id}: no direct-insertion cell fits` }
        let x = 0
        let left = main.count
        while (left > 0) {
            let cell = best
            if (left < bestC) {
                // Smaller last cell: fewest producers that still feed the remaining consumers.
                for (let p = 1; p <= 4; p++) {
                    const c2 = diCell(p, left, sa, sb, demand, supply, cap)
                    if (c2) {
                        cell = c2
                        break
                    }
                }
            }
            mainCols.push(...cell.consumers.map((c) => c + x))
            diCols.push(...cell.producers.map((c) => c + x))
            diInserterCols.push(...cell.inserters.map((c) => c + x))
            x += cell.width + (gaps ? 1 : 0)
            left -= cell.consumers.length
        }
        diCount = diCols.length
    } else mainCols = columns(mainCount)
    const beaconXs = beacons.length ? beaconCols(mainCols) : []
    const width = Math.max(
        ...mainCols.map((c) => c + sa + (stubSide === 'right' ? 1 : 0)),
        ...(di ? diCols.map((c) => c + di.machine.size) : [0]),
        ...beaconXs.map((x) => x + bn.size),
    )

    // Rows.
    const ents: NewEnt[] = []
    const ports: Port[] = []
    let finalRow: number | undefined
    const top = mainPlan.top
    const bottomPlan = di ? diPlan! : mainPlan.bottom
    const above = beacons.includes('top') ? bn.size : 0
    let y = above + top.rows.length
    const topRowY = (d: number) => above + top.rows.length - d // row of distance d on top
    const topIface = y
    y += 1
    const mainY = y
    y += sa
    let diIface = -1
    let diY = -1
    if (di) {
        diIface = y
        y += 1
        diY = y
        y += di.machine.size
    }
    const botIface = y
    y += 1
    const botRowY = (d: number) => botIface + d
    const below = botIface + 1 + bottomPlan.rows.length
    const height = below + (beacons.includes('bottom') ? bn.size : 0)

    // Machines.
    const machineEnt = ({ machine: m, recipe, stats }: LineSpec, x: number, yy: number, dir: Dir, conns: ConnInfo[]): NewEnt => {
        const fluidConns: FluidConn[] = conns.map((c) => {
            const at =
                c.side === 'top'
                    ? { x: x + c.col, y: yy - 1, side: S }
                    : c.side === 'bottom'
                      ? { x: x + c.col, y: yy + m.size, side: N }
                      : c.side === 'left'
                        ? { x: x - 1, y: yy + c.col, side: E }
                        : { x: x + m.size, y: yy + c.col, side: W }
            return { ...at, fluid: c.fluid, role: c.role }
        })
        return {
            name: m.id,
            kind: 'machine',
            x,
            y: yy,
            w: m.size,
            h: m.size,
            dir,
            recipe: m.type === 'furnace' ? undefined : recipe.id,
            item: recipe.id,
            modules: stats.module,
            quality: stats.quality,
            fluidConns,
        }
    }
    for (const c of mainCols) ents.push(machineEnt(main, c, mainY, orientation.dir, orientation.conns))
    for (const c of orientation.conns.filter((k) => k.via))
        for (const mc of mainCols) {
            const gx = c.side === 'left' ? mc - 1 : mc + sa
            for (const r of stubRows(c, sa))
                ents.push({ name: 'pipe', kind: 'pipe', x: gx, y: mainY + r, w: 1, h: 1, dir: N, item: c.fluid, owner: spec.id })
        }
    if (di) for (const c of diCols) ents.push(machineEnt(di, c, diY, N, []))

    for (const side of beacons)
        for (const x of beaconXs)
            ents.push({
                name: bn.id,
                kind: 'beacon',
                x,
                y: side === 'top' ? 0 : below,
                w: bn.size,
                h: bn.size,
                dir: N,
                modules: main.stats.beaconModule,
                quality: main.stats.quality,
                owner: spec.id,
            })

    const nearName = ctx.settings.nearInserter
    const beltName = ctx.belt.belt

    // Tracks and their ports.
    const placeStack = (plan: SidePlan, side: Side, rowOf: (d: number) => number, iface: number, lineCols: number[], size: number, conns: ConnInfo[]) => {
        const towardMachine: Dir = side === 'top' ? S : N
        const away: Dir = side === 'top' ? N : S
        plan.rows.forEach((r, i) => {
            const d = i + 1
            const ry = rowOf(d)
            if (r.kind === 'B') {
                const t = r.track
                const flowDir: Dir = t.role === 'out' && !t.final ? W : E
                const item = t.items.length === 1 ? t.items[0].id : t.items.map((i) => i.id).join('+')
                for (let x = 0; x < width; x++)
                    ents.push({ name: beltName, kind: 'belt', x, y: ry, w: 1, h: 1, dir: flowDir, item, owner: spec.id, track: t.role })
                if (t.final) finalRow = ry
                else if (t.role === 'out') {
                    ents.push({ name: beltName, kind: 'belt', x: -1, y: ry, w: 1, h: 1, dir: W, item, owner: spec.id, track: 'out' })
                    ports.push({ item: t.items[0].id, fluid: false, role: 'out', rate: t.items[0].rate, x: -2, y: ry, dir: W, src: spec.id })
                } else if (t.items.length === 1) {
                    ents.push({ name: beltName, kind: 'belt', x: -1, y: ry, w: 1, h: 1, dir: E, item, owner: spec.id })
                    ports.push({ item: t.items[0].id, fluid: false, role: 'in', rate: t.items[0].rate, x: -2, y: ry, dir: E, src: t.items[0].src })
                } else {
                    // Two items, one per lane. The router builds the lane merge in the channel,
                    // where there is room for both side-loading feeders.
                    ents.push({ name: beltName, kind: 'belt', x: -1, y: ry, w: 1, h: 1, dir: E, item, owner: spec.id })
                    ports.push({
                        item,
                        fluid: false,
                        role: 'in',
                        rate: t.items.reduce((a, it) => a + it.rate, 0),
                        x: -2,
                        y: ry,
                        dir: E,
                        parts: t.items.map((it) => ({ item: it.id, rate: it.rate, src: it.src })),
                    })
                }
            } else if (r.kind === 'P') {
                const p = r.pipe
                const x0 = p.final ? 0 : -1
                for (let x = x0; x < width; x++)
                    ents.push({ name: 'pipe', kind: 'pipe', x, y: ry, w: 1, h: 1, dir: N, item: p.fluid, owner: spec.id })
                if (p.final) finalRow = ry
                else ports.push({ item: p.fluid, fluid: true, role: p.role, rate: 0, x: -2, y: ry, dir: E })
                for (const mc of lineCols)
                    for (const col of p.cols) {
                        const x = mc + col
                        if (d === 1) {
                            ents.push({ name: 'pipe', kind: 'pipe', x, y: iface, w: 1, h: 1, dir: N, item: p.fluid, owner: spec.id })
                        } else {
                            ents.push({ name: 'pipe-to-ground', kind: 'ptg', x, y: iface, w: 1, h: 1, dir: towardMachine, item: p.fluid, owner: spec.id })
                            ents.push({ name: 'pipe-to-ground', kind: 'ptg', x, y: rowOf(d - 1), w: 1, h: 1, dir: away, item: p.fluid, owner: spec.id })
                        }
                    }
            }
        })

        // Inserters on the interface row.
        const pipeCols = new Set(
            conns.filter((c) => c.used && c.side === side).map((c) => c.col),
        )
        for (const mc of lineCols) {
            const freeCols: number[] = []
            for (let c = 0; c < size; c++) if (!pipeCols.has(c)) freeCols.push(c)
            // Spread inserters: centre columns first keeps edge columns free for poles.
            freeCols.sort((a, b) => Math.abs(a - (size - 1) / 2) - Math.abs(b - (size - 1) / 2))
            let k = 0
            plan.rows.forEach((r, i) => {
                if (r.kind !== 'B') return
                const n = plan.inserters[i]
                const d = i + 1
                for (let m = 0; m < n; m++) {
                    const col = freeCols[k++]
                    const pickFromTrack = r.track.role === 'in'
                    const dir: Dir = pickFromTrack ? away : towardMachine
                    ents.push({
                        name: plan.names[i] || (d === 1 ? nearName : LONG),
                        kind: 'inserter',
                        x: mc + col,
                        y: iface,
                        w: 1,
                        h: 1,
                        dir,
                        item: r.track.items.map((t) => t.id).join('+'),
                        owner: spec.id,
                    })
                }
            })
        }
    }

    placeStack(top, 'top', topRowY, topIface, mainCols, sa, orientation.conns)
    if (di) {
        placeStack(bottomPlan, 'bottom', botRowY, botIface, diCols, di.machine.size, [])
        for (const x of diInserterCols)
            ents.push({ name: diInserterName, kind: 'inserter', x, y: diIface, w: 1, h: 1, dir: S, item: di.item, owner: spec.id })
    } else {
        placeStack(bottomPlan, 'bottom', botRowY, botIface, mainCols, sa, orientation.conns)
    }

    const isPipe = (r: Row | undefined) => r?.kind === 'P'
    return {
        id: spec.id,
        spec,
        w: width,
        h: height,
        ents,
        ports,
        poleSpots: [],
        loads,
        finalRow,
        topIsPipe: !beacons.includes('top') && isPipe(top.rows.at(-1)),
        bottomIsPipe: !beacons.includes('bottom') && isPipe(bottomPlan.rows.at(-1)),
        diCount,
        mainCount: mainCols.length,
        meanSpeed: di ? main.stats.speedWith(0) : sum(speeds) / speeds.length,
        warnings,
    }
}
