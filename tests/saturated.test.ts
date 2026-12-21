import { describe, expect, it } from 'vitest'
import { GAME } from '../src/data/game.ts'
import { generate } from '../src/engine/generate.ts'
import { area, builtOf, make, settings } from './util.ts'

describe('parallel copies', () => {
    it('builds the chain twice when one belt cannot carry processing units at 2/s', () => {
        const r = make('processing-unit', 2, { saturated: 'copies' })
        expect(r.ok, r.error).toBe(true)
        expect(r.copies).toBe(2)
        expect(r.validation).toEqual([])
        expect(r.output).toBeDefined()
        // The table shows the whole rate, the blueprint holds at least that many machines.
        const cable = r.machines.find((m) => m.recipe === 'copper-cable')!
        expect(cable.exact).toBeCloseTo(32)
        expect(r.built.filter((b) => b.recipe === 'copper-cable').reduce((a, b) => a + b.count, 0)).toBeGreaterThanOrEqual(32)
        expect(r.blueprint!.blueprint.label).toMatch(/ 2\/s$/)
    })

    it('copies on a forced slow belt and joins the products on one belt', () => {
        const s = settings('electronic-circuit', 20)
        s.belt = 0
        s.saturated = 'copies'
        const r = generate(s, GAME)
        expect(r.ok, r.error).toBe(true)
        expect(r.copies).toBeGreaterThan(1)
        expect(r.validation).toEqual([])
    })

    it('reports the slow belt when switched off', () => {
        const s = settings('processing-unit', 2)
        s.saturated = 'off'
        expect(generate(s, GAME).error).toMatch(/belt too slow/)
    })

    it('keeps the copies within a custom width along the input edge', () => {
        const s = settings('processing-unit', 2)
        Object.assign(s, { saturated: 'copies', inputSide: 'S', arrangement: 'custom', custom: { axis: 'width', size: 90 } })
        const r = generate(s, GAME)
        expect(r.ok, r.error).toBe(true)
        expect(r.copies).toBe(2)
        expect(r.validation).toEqual([])
        expect(r.stats!.width).toBeLessThanOrEqual(90)
    })
})

describe('overloaded recipes', () => {
    it('splits only the recipes a single belt cannot serve', () => {
        const r = make('processing-unit', 2, { saturated: 'split' })
        expect(r.ok, r.error).toBe(true)
        expect(r.validation).toEqual([])
        expect(r.copies).toBe(1)
        const blocks = (recipe: string) => r.blocks.filter((b) => b.spec.main.recipe.id === recipe).length
        expect(blocks('processing-unit')).toBeGreaterThan(1)
        expect(blocks('sulfur')).toBe(1)
        expect(blocks('plastic-bar')).toBe(1)
        // Every belt stays within what it can carry, and the blocks add up to the whole rate.
        for (const l of r.blocks.flatMap((b) => b.loads)) expect(l.rate).toBeLessThanOrEqual(l.cap + 1e-6)
        const made = r.blocks.filter((b) => b.finalRow !== undefined).reduce((a, b) => a + b.spec.mainOut[0].rate, 0)
        expect(made).toBeCloseTo(2)
        expect(r.outputs).toHaveLength(1)
    })

    it('joins two full lanes on one belt, one from each side', () => {
        // 40/s is more than a turbo lane and less than a turbo belt.
        const r = make('electronic-circuit', 40, { saturated: 'split', arrangement: 'column' })
        expect(r.ok, r.error).toBe(true)
        expect(r.validation).toEqual([])
        expect(r.outputs).toHaveLength(1)
        const L = r.layout!
        const b = L.bounds()
        const out = r.outputs![0]
        const feeders = L.feeders(out.x + b.x0, out.y + b.y0)
        expect(feeders.map((f) => f.dir).sort()).toEqual([0, 8])
    })

    it('keeps the smaller of both ways in auto', () => {
        const [auto, split, copies] = (['auto', 'split', 'copies'] as const).map((saturated) => make('processing-unit', 2, { saturated, arrangement: 'column' }))
        for (const r of [auto, split, copies]) expect(r.validation).toEqual([])
        expect(area(auto)).toBe(Math.min(area(split), area(copies)))
    })

    // One wire between the closest poles was all that joined two copies.
    it.each(['express-underground-belt', 'quality-module', 'thruster'])('powers every copy of %s from one network', (target) => {
        const r = make(target, 0.5, { saturated: 'copies' })
        expect(r.ok, r.error).toBe(true)
        expect(r.copies).toBeGreaterThan(1)
        expect(r.validation).toEqual([])
        expect(r.warnings.filter((w) => /electric|power/.test(w))).toEqual([])
    })

    it('refuses a hopeless rate without placing poles first', () => {
        const t0 = performance.now()
        const r = make('speed-module-3', 0.5, { saturated: 'off' })
        expect(r.error).toMatch(/belt too slow/)
        expect(performance.now() - t0).toBeLessThan(3000)
    })
})

describe('machines whose sides are too short', () => {
    it.each(['landfill', 'agricultural-tower'])('adds machines for %s rather than slowing it down', (target) => {
        const r = make(target, 0.5)
        expect(r.ok, r.error).toBe(true)
        expect(r.validation).toEqual([])
        expect(r.built.find((b) => b.recipe === 'landfill')!.machine).toBe('assembling-machine-3')
        expect(builtOf(r, 'landfill')).toBeGreaterThan(r.machines.find((m) => m.recipe === 'landfill')!.count)
    })

    it.each(['oil-refinery', 'rocket-turret'])('delivers all five ingredients of %s', (target) => {
        const r = make(target, 0.2)
        expect(r.ok, r.error).toBe(true)
        expect(r.validation).toEqual([])
        const block = r.blocks.find((b) => b.spec.main.recipe.id === target)!
        const delivered = new Set([...block.ents].filter((e) => e.kind === 'inserter').flatMap((e) => e.item!.split('+')))
        for (const i of GAME.recipes[target].in) expect(delivered, i.id).toContain(i.id)
    })
})
