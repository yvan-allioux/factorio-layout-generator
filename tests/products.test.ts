import { describe, expect, it } from 'vitest'
import { GAME } from '../src/data/game.ts'
import type { GenerateResult } from '../src/engine/generate.ts'
import { type Product, type Settings, defaultSettings } from '../src/engine/settings.ts'
import { solve } from '../src/engine/solve.ts'
import { builtOf, lostProducts, make } from './util.ts'

const SCIENCE: Product[] = [{ item: 'logistic-science-pack', rate: 1 }]

const check = (r: GenerateResult, items: string[]) => {
    expect(r.ok, r.error).toBe(true)
    expect(r.validation).toEqual([])
    expect([...new Set(r.outputs!.map((o) => o.item))].sort()).toEqual([...items].sort())
    expect(lostProducts(r)).toEqual([])
}

describe('several products', () => {
    it('shares the intermediates of both chains', () => {
        const sol = solve({ ...defaultSettings('automation-science-pack', 1), extras: SCIENCE }, GAME)
        // 1 for the red pack, 1 for the inserter and 0.5 for the belt of the green one.
        const gears = sol.flows.filter((f) => f.item === 'iron-gear-wheel')
        expect(gears.reduce((a, f) => a + f.rate.toNumber(), 0)).toBeCloseTo(2.5)
        expect(sol.nodes.get('iron-gear-wheel')!.crafts.toNumber()).toBeCloseTo(2.5)
        expect(sol.flows.filter((f) => f.to === null).map((f) => f.item)).toEqual(['automation-science-pack', 'logistic-science-pack'])
    })

    it('adds up an item given twice and ignores an empty rate', () => {
        const extras = [{ item: 'iron-gear-wheel', rate: 2 }, { item: 'pipe', rate: 0 }]
        const sol = solve({ ...defaultSettings('iron-gear-wheel', 1), extras }, GAME)
        expect(sol.products.map((p) => [p.item, p.rate.toNumber()])).toEqual([['iron-gear-wheel', 3]])
    })

    it.each<[string, Partial<Settings>]>([
        ['column', { arrangement: 'column' }],
        ['row', { arrangement: 'row' }],
        ['2D', { arrangement: 'grid' }],
        ['custom width', { arrangement: 'custom', custom: { axis: 'width', size: 40 } }],
        ['inputs from the south', { inputSide: 'S' }],
        ['another variant', { variant: 3 }],
    ])('makes red and green science: %s', (_, extra) => {
        const r = make('automation-science-pack', 1, { extras: SCIENCE, ...extra })
        check(r, ['automation-science-pack', 'logistic-science-pack'])
        expect(r.outputs).toHaveLength(2)
        expect(r.output!.item).toBe('automation-science-pack')
        if (r.columns !== undefined && extra.custom) expect(r.stats!.width).toBeLessThanOrEqual(40)
        expect(r.blueprint!.blueprint.label).toBe('Automation science pack 1/s + Logistic science pack 1/s')
        expect(r.blueprint!.blueprint.icons.map((i) => i.signal.name)).toEqual(['automation-science-pack', 'logistic-science-pack'])
    })

    it('delivers a product that is also an ingredient of another one', () => {
        const r = make('electronic-circuit', 2, { extras: [{ item: 'advanced-circuit', rate: 1 }, { item: 'processing-unit', rate: 0.3 }] })
        check(r, ['electronic-circuit', 'advanced-circuit', 'processing-unit'])
        const out = r.blocks.filter((b) => b.finalRow !== undefined && b.spec.main.recipe.id === 'electronic-circuit')
        expect(out.reduce((a, b) => a + b.spec.mainOut[0].rate, 0)).toBeCloseTo(2)
        expect(builtOf(r, 'electronic-circuit')).toBeGreaterThanOrEqual(r.machines.find((m) => m.recipe === 'electronic-circuit')!.count)
    })

    it('mixes fluid and solid products', () => {
        check(make('sulfuric-acid', 20, { extras: [{ item: 'sulfur', rate: 1 }, { item: 'processing-unit', rate: 0.2 }] }), ['sulfuric-acid', 'sulfur', 'processing-unit'])
    })

    it.each(['copies', 'split'] as const)('joins the belts of each product on its own: %s', (saturated) => {
        const r = make('electronic-circuit', 40, { extras: [{ item: 'iron-gear-wheel', rate: 40 }], saturated })
        check(r, ['electronic-circuit', 'iron-gear-wheel'])
        expect(r.outputs).toHaveLength(2)
        // Both leave on the very edge of the blueprint.
        for (const o of r.outputs!) expect(o.x).toBe(r.stats!.width - 1)
    })

    it('passes the pipes of one product under the column of another', () => {
        const r = make('lubricant', 80, { extras: [{ item: 'sulfuric-acid', rate: 80 }, { item: 'electronic-circuit', rate: 40 }], saturated: 'copies' })
        check(r, ['lubricant', 'sulfuric-acid', 'electronic-circuit'])
        expect(r.copies).toBeGreaterThan(1)
        expect(r.outputs).toHaveLength(3)
    })

    it('says which product cannot be made', () => {
        expect(make('pipe', 1, { extras: [{ item: 'wood', rate: 1 }] }).error).toBe('no recipe makes wood')
    })
})
