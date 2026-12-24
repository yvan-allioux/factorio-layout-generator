import type { GameData, MachineData, RecipeData } from '../data/types.ts'
import { Rational, ZERO } from '../data/rational.ts'
import { type CraftStats, craftStats } from './effects.ts'
import { type Settings, machineOf, productsOf, recipeOf } from './settings.ts'

export interface SolveNode {
    recipe: RecipeData
    machine: MachineData
    stats: CraftStats
    /** items per craft, productivity included */
    outPer: Rational
    /** crafts per second for the whole step */
    crafts: Rational
    /** fractional machine count, before beacons */
    machines: Rational
}

export interface Flow {
    item: string
    fluid: boolean
    /** producing recipe id, or null for a raw input */
    from: string | null
    /** consuming recipe id, or null for what leaves the blueprint */
    to: string | null
    rate: Rational
}

export interface Solution {
    /** what leaves the blueprint, the main product first */
    products: { item: string; rate: Rational }[]
    /** recipe id -> step, producers before consumers */
    nodes: Map<string, SolveNode>
    raw: Map<string, Rational>
    flows: Flow[]
    warnings: string[]
}

/**
 * Expands the products down to raw inputs. Without byproducts every item has one producing
 * recipe, so the graph is a DAG and one pass in reverse topological order is exact.
 */
export function solve(s: Settings, data: GameData): Solution {
    const warnings: string[] = []
    const products = productsOf(s).map((p) => ({ item: p.item, rate: Rational.from(p.rate) }))
    const roots = products.map(({ item }) => {
        const r = recipeOf(item, s, data)
        if (!r) throw new Error(`no recipe makes ${item}`)
        return r
    })

    // Recipe DAG by DFS; post-order puts every recipe after the ones it consumes from.
    const post: string[] = []
    const state = new Map<string, 'visiting' | 'done'>()
    const visit = (r: RecipeData) => {
        const st = state.get(r.id)
        if (st === 'done') return
        if (st === 'visiting') throw new Error(`recipe cycle through ${r.id}`)
        state.set(r.id, 'visiting')
        for (const i of r.in) {
            const sub = recipeOf(i.id, s, data)
            if (sub) visit(sub)
        }
        state.set(r.id, 'done')
        post.push(r.id)
    }
    roots.forEach(visit)

    const demand = new Map<string, Rational>(products.map((p) => [p.item, p.rate]))
    const consumers = new Map<string, { to: string | null; rate: Rational }[]>(
        products.map((p) => [p.item, [{ to: null, rate: p.rate }]]),
    )
    const nodes = new Map<string, SolveNode>()

    for (const id of [...post].reverse()) {
        const recipe = data.recipes[id]
        const out = recipe.out[0]
        const need = demand.get(out.id) ?? ZERO
        const machine = data.machines[machineOf(recipe, s)]
        const stats = craftStats(recipe, machine, s, data)
        const outPer = stats.yield.mul(out.amount)
        const crafts = need.div(outPer)
        const perMachine = Rational.from(stats.speedWith(0)).div(Rational.from(recipe.time))
        nodes.set(id, { recipe, machine, stats, outPer, crafts, machines: crafts.div(perMachine) })
        for (const i of recipe.in) {
            const r = crafts.mul(i.amount)
            demand.set(i.id, (demand.get(i.id) ?? ZERO).add(r))
            const list = consumers.get(i.id) ?? []
            list.push({ to: id, rate: r })
            consumers.set(i.id, list)
        }
    }

    // Re-key in producer-first order for downstream stages.
    const ordered = new Map<string, SolveNode>()
    for (const id of post) ordered.set(id, nodes.get(id)!)

    const raw = new Map<string, Rational>()
    const flows: Flow[] = []
    for (const [item, list] of consumers) {
        const producer = recipeOf(item, s, data)
        const from = producer && ordered.has(producer.id) ? producer.id : null
        if (!from) {
            raw.set(item, list.reduce((a, c) => a.add(c.rate), ZERO))
            if (!s.raw.includes(item))
                warnings.push(`${data.items[item]?.name ?? item}: no usable recipe, treated as raw input`)
        }
        const fluid = data.items[item]?.fluid ?? false
        for (const c of list) flows.push({ item, fluid, from, to: c.to, rate: c.rate })
    }

    return { products, nodes: ordered, raw, flows, warnings }
}
