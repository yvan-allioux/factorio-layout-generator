import { Rational, ZERO } from '../data/rational.ts'
import type { Block, BlockSpec, ItemRate, LineSpec } from './block.ts'
import type { Settings } from './settings.ts'
import type { Solution, SolveNode } from './solve.ts'

export interface PlanOptions {
    /** consumers that must not get a direct-insertion line */
    noDI: Set<string>
    /** give a recipe several blocks when one belt cannot carry what a single block moves */
    split?: {
        /** items/s of a full belt, and of the one lane a machine row or a producer's belt fills */
        belt: number
        lane: number
        /** recipes whose raw belts must share lanes, so each raw input must fit one lane */
        tight: Set<string>
    }
}

interface DIChoice {
    item: string
    producer: string
    /** producer crafts per second dedicated to this consumer */
    crafts: Rational
}

/** An input of a planned block, waiting for the producer block that will feed it. */
interface Demand {
    ref: ItemRate
    rate: Rational
}

/**
 * Turns the solved step list into blocks. A consumer may absorb part of one producer as a
 * direct-insertion line; the producer's remaining output still gets its own block.
 * Consumers are visited before their producers so a producer's leftover is known when it
 * is planned in turn. A product that is also an ingredient gets separate blocks for what
 * leaves the blueprint and for what stays inside: the two leave on opposite sides.
 */
export function planBlocks(sol: Solution, s: Settings, opts: PlanOptions): BlockSpec[] {
    const ids = [...sol.nodes.keys()]
    const shared = new Map<string, Rational>(ids.map((id) => [id, sol.nodes.get(id)!.crafts]))
    const di = new Map<string, DIChoice>()
    const producer = new Map<string, string>()
    for (const f of sol.flows) if (f.from) producer.set(f.item, f.from)

    for (const id of [...ids].reverse()) {
        const node = sol.nodes.get(id)!
        const crafts = shared.get(id)!
        if (crafts.isZero() || !s.directInsertion || opts.noDI.has(id)) continue
        if (node.recipe.out.some((o) => o.fluid)) continue
        // A second machine line leaves no side for beacons.
        if (node.stats.beaconRows > 0) continue
        let best: DIChoice | undefined
        for (const input of node.recipe.in) {
            if (input.fluid) continue
            const p = producer.get(input.id)
            if (!p) continue
            const pn = sol.nodes.get(p)!
            if (pn.stats.beaconRows > 0) continue
            if (pn.recipe.in.some((i) => i.fluid) || pn.recipe.out.some((o) => o.fluid)) continue
            const pCrafts = crafts.mul(input.amount).div(pn.outPer)
            if (!best || pCrafts.gt(best.crafts)) best = { item: input.id, producer: p, crafts: pCrafts }
        }
        if (!best) continue
        di.set(id, best)
        shared.set(best.producer, shared.get(best.producer)!.sub(best.crafts))
    }

    const maxCrafts = opts.split ? craftLimits(sol, producer, di, opts.split) : undefined
    const demands = new Map<string, Demand[]>()
    const specs: BlockSpec[] = []
    for (const id of [...ids].reverse()) {
        const node = sol.nodes.get(id)!
        const crafts = shared.get(id)!
        if (!crafts.gt(ZERO)) continue
        const out = node.recipe.out[0]
        // Direct insertion only takes from what is used inside, so the exported part is whole.
        const product = sol.products.find((p) => p.item === out.id)
        const exported = product ? product.rate.div(node.outPer) : ZERO
        const inside = crafts.sub(exported)
        const uses = [
            { crafts: exported, final: true, waiting: [] as Demand[], name: inside.gt(ZERO) ? `${id}/out` : id },
            { crafts: inside, final: false, waiting: demands.get(out.id) ?? [], name: id },
        ]
        for (const use of uses) {
            if (!use.crafts.gt(ZERO)) continue
            const parts = maxCrafts ? splitRecipe(node, use.crafts, use.waiting, maxCrafts.get(id)!) : [{ crafts: use.crafts, feeds: use.waiting }]
            parts.forEach((part, k) => {
                const spec = makeSpec(parts.length > 1 ? `${use.name}#${k + 1}` : use.name, node, part.crafts, use.final)
                for (const d of part.feeds) d.ref.src = spec.id
                specs.push(spec)
            })
        }
    }
    return specs.reverse()

    function makeSpec(blockId: string, node: SolveNode, crafts: Rational, final: boolean): BlockSpec {
        const choice = di.get(node.recipe.id)
        const flow = (io: { id: string; amount: number }, c: Rational): ItemRate => {
            const rate = c.mul(io.amount)
            const ref: ItemRate = { id: io.id, rate: rate.toNumber() }
            if (producer.has(io.id)) demands.set(io.id, [...(demands.get(io.id) ?? []), { ref, rate }])
            return ref
        }
        const outFlow = (io: { id: string; amount: number }): ItemRate => ({
            id: io.id,
            rate: crafts.mul(io.amount).mul(node.stats.yield).toNumber(),
        })
        const r = node.recipe
        const spec: BlockSpec = {
            id: blockId,
            main: line(node, crafts),
            mainIn: r.in.filter((i) => !i.fluid && i.id !== choice?.item).map((i) => flow(i, crafts)),
            mainFluidIn: r.in.filter((i) => i.fluid).map((i) => flow(i, crafts)),
            mainOut: r.out.filter((o) => !o.fluid).map(outFlow),
            mainFluidOut: r.out.filter((o) => o.fluid).map(outFlow),
            diIn: [],
            final,
        }
        if (choice) {
            const pn = sol.nodes.get(choice.producer)!
            const pCrafts = choice.crafts.mul(crafts).div(shared.get(r.id)!)
            spec.di = { ...line(pn, pCrafts), item: choice.item }
            spec.diRate = pCrafts.mul(pn.outPer).toNumber()
            spec.diIn = pn.recipe.in.map((i) => flow(i, pCrafts))
        }
        return spec
    }
}

function line(node: SolveNode, crafts: Rational): LineSpec {
    const perMachine = Rational.from(node.stats.speedWith(0)).div(Rational.from(node.recipe.time))
    return {
        recipe: node.recipe,
        machine: node.machine,
        stats: node.stats,
        crafts: crafts.toNumber(),
        count: crafts.div(perMachine).ceil(),
        outPer: node.outPer.toNumber(),
    }
}

/**
 * Most crafts/s one block of each recipe may do before one of its belts overflows. Every
 * input made inside comes on a single producer's belt, so a consumer is also held to what
 * one block of its producer can deliver.
 */
function craftLimits(sol: Solution, producer: Map<string, string>, di: Map<string, DIChoice>, split: NonNullable<PlanOptions['split']>) {
    const limit = new Map<string, number>()
    for (const [id, node] of sol.nodes) {
        const cap = (item: string) => {
            const p = producer.get(item)
            if (!p) return split.tight.has(id) ? split.lane : split.belt
            return Math.min(split.lane, limit.get(p)! * sol.nodes.get(p)!.outPer.toNumber())
        }
        let max = node.recipe.out[0].fluid ? Infinity : split.lane / node.outPer.toNumber()
        const choice = di.get(id)
        for (const i of node.recipe.in) {
            if (i.fluid) continue
            if (i.id !== choice?.item) max = Math.min(max, cap(i.id) / i.amount)
            else {
                const pn = sol.nodes.get(choice.producer)!
                const perCraft = i.amount / pn.outPer.toNumber()
                for (const j of pn.recipe.in) max = Math.min(max, cap(j.id) / (j.amount * perCraft))
            }
        }
        limit.set(id, max)
    }
    return limit
}

/**
 * Shares a recipe out over as few blocks as its limit allows. Each consumer is fed by one
 * block, so the blocks are sized by the consumers packed onto them, largest first.
 */
function splitRecipe(node: SolveNode, crafts: Rational, waiting: Demand[], maxCrafts: number): { crafts: Rational; feeds: Demand[] }[] {
    const fits = (c: Rational) => c.toNumber() <= maxCrafts * (1 + 1e-9)
    if (fits(crafts)) return [{ crafts, feeds: waiting }]
    if (node.recipe.out[0].fluid || waiting.length === 0) {
        // One pipe network joins every block; the product simply leaves on several belts.
        const k = Math.ceil(crafts.toNumber() / maxCrafts - 1e-9)
        return Array.from({ length: k }, (_, i) => ({ crafts: crafts.div(k), feeds: i === 0 ? waiting : [] }))
    }
    const bins: { crafts: Rational; feeds: Demand[] }[] = []
    for (const d of [...waiting].sort((a, b) => b.rate.toNumber() - a.rate.toNumber())) {
        const need = d.rate.div(node.outPer)
        const bin = bins.find((b) => fits(b.crafts.add(need)))
        if (bin) {
            bin.crafts = bin.crafts.add(need)
            bin.feeds.push(d)
        } else bins.push({ crafts: need, feeds: [d] })
    }
    return bins
}

/** Exact machine requirements, for the summary table; blocks tell how fast beacons made them. */
export function machineSummary(sol: Solution, blocks: Block[] = []) {
    return [...sol.nodes.values()].map((n) => {
        const mine = blocks.filter((b) => b.spec.main.recipe.id === n.recipe.id && b.meanSpeed > 0)
        const count = mine.reduce((a, b) => a + b.mainCount, 0)
        const speed = count > 0 ? mine.reduce((a, b) => a + b.meanSpeed * b.mainCount, 0) / count : n.stats.speedWith(0)
        const exact = n.stats.beaconRows > 0 ? (n.crafts.toNumber() * n.recipe.time) / speed : n.machines.toNumber()
        return { recipe: n.recipe.id, machine: n.machine.id, exact, count: Math.ceil(exact - 1e-9) }
    })
}
