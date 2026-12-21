import type { GameData, MachineData, RecipeData } from '../data/types.ts'
import { Rational, ZERO } from '../data/rational.ts'
import type { BlockSpec, ItemRate } from './block.ts'
import type { Settings } from './settings.ts'
import type { Solution } from './solve.ts'

export interface PlanOptions {
    /** consumers that must not get a direct-insertion line */
    noDI: Set<string>
}

interface DIChoice {
    item: string
    producer: string
    /** producer crafts per second dedicated to this consumer */
    crafts: Rational
}

/**
 * Turns the solved step list into blocks. A consumer may absorb part of one producer as a
 * direct-insertion line; the producer's remaining output still gets its own block.
 * Consumers are visited before their producers so a producer's leftover is known when it
 * is planned in turn.
 */
export function planBlocks(sol: Solution, s: Settings, _data: GameData, opts: PlanOptions): BlockSpec[] {
    const ids = [...sol.nodes.keys()]
    const shared = new Map<string, Rational>(ids.map((id) => [id, sol.nodes.get(id)!.crafts]))
    const di = new Map<string, DIChoice>()
    const perMachine = (r: RecipeData, m: MachineData) => Rational.from(m.speed).div(Rational.from(r.time))
    const producerOf = (item: string) => sol.flows.find((f) => f.item === item && f.from)?.from ?? null

    for (const id of [...ids].reverse()) {
        const node = sol.nodes.get(id)!
        const crafts = shared.get(id)!
        if (crafts.isZero() || !s.directInsertion || opts.noDI.has(id)) continue
        if (node.recipe.out.some((o) => o.fluid)) continue
        let best: DIChoice | undefined
        for (const input of node.recipe.in) {
            if (input.fluid) continue
            const p = producerOf(input.id)
            if (!p) continue
            const pn = sol.nodes.get(p)!
            if (pn.recipe.in.some((i) => i.fluid) || pn.recipe.out.some((o) => o.fluid)) continue
            const need = crafts.mul(input.amount)
            const pCrafts = need.div(pn.recipe.out[0].amount)
            if (!best || pCrafts.gt(best.crafts)) best = { item: input.id, producer: p, crafts: pCrafts }
        }
        if (!best) continue
        di.set(id, best)
        shared.set(best.producer, shared.get(best.producer)!.sub(best.crafts))
    }

    const specs: BlockSpec[] = []
    for (const id of ids) {
        const node = sol.nodes.get(id)!
        const crafts = shared.get(id)!
        if (!crafts.gt(ZERO)) continue
        const r = node.recipe
        const m = node.machine
        const rate = (amount: number, c: Rational = crafts) => c.mul(amount).toNumber()
        const per = (amount: number, rr: RecipeData = r, mm: MachineData = m) =>
            perMachine(rr, mm).mul(amount).toNumber()
        const choice = di.get(id)
        // Per-machine rates are what each machine actually moves once the step is spread over
        // a whole number of machines, never more than its full-speed rate.
        const count = crafts.div(perMachine(r, m)).ceil()
        const ir = (io: { id: string; amount: number }, c?: Rational, rr?: RecipeData, mm?: MachineData, n = count): ItemRate => ({
            id: io.id,
            rate: rate(io.amount, c),
            perMachine: Math.min(per(io.amount, rr, mm), rate(io.amount, c) / n),
        })
        const spec: BlockSpec = {
            id,
            main: { recipe: r, machine: m, count },
            mainIn: r.in.filter((i) => !i.fluid && i.id !== choice?.item).map((i) => ir(i)),
            mainFluidIn: r.in.filter((i) => i.fluid).map((i) => ir(i)),
            mainOut: r.out.filter((o) => !o.fluid).map((o) => ir(o)),
            mainFluidOut: r.out.filter((o) => o.fluid).map((o) => ir(o)),
            diIn: [],
            final: id === ids.at(-1),
        }
        if (choice) {
            const pn = sol.nodes.get(choice.producer)!
            const diCount = choice.crafts.div(perMachine(pn.recipe, pn.machine)).ceil()
            spec.di = { recipe: pn.recipe, machine: pn.machine, count: diCount, item: choice.item }
            spec.diRate = choice.crafts.mul(pn.recipe.out[0].amount).toNumber()
            spec.diIn = pn.recipe.in.map((i) => ir(i, choice.crafts, pn.recipe, pn.machine, diCount))
        }
        specs.push(spec)
    }
    return specs
}

/** Exact machine requirements, for the summary table. */
export function machineSummary(sol: Solution) {
    return [...sol.nodes.values()].map((n) => ({
        recipe: n.recipe.id,
        machine: n.machine.id,
        exact: n.machines.toNumber(),
        count: n.machines.ceil(),
    }))
}
