import { describe, expect, it } from 'vitest'
import { GAME } from '../src/data/game.ts'
import { generate } from '../src/engine/generate.ts'
import { defaultSettings } from '../src/engine/settings.ts'
import { area, make, settings, side } from './util.ts'

describe('arrangement', () => {
    const both = (target: string, rate: number) => {
        const col = settings(target, rate)
        col.arrangement = 'column'
        return { grid: make(target, rate), column: generate(col, GAME) }
    }

    it('spreads a long chain over several columns, closer to a square', () => {
        const { grid, column } = both('processing-unit', 0.5)
        expect(grid.ok && column.ok).toBe(true)
        expect(side(grid)).toBeLessThan(side(column))
        expect(grid.stats!.width).toBeGreaterThan(column.stats!.width)
        expect(grid.built).toEqual(column.built)
        expect(grid.warnings.filter((w) => w.startsWith('2D'))).toEqual([])
    })

    it('keeps the product on the east edge', () => {
        const { grid } = both('chemical-science-pack', 0.5)
        expect(grid.output!.x).toBe(grid.stats!.width - 1)
        for (const i of grid.inputs) expect(i.x).toBe(0)
    })

    it('puts every block side by side in row mode', () => {
        const s = settings('processing-unit', 0.5)
        s.arrangement = 'row'
        const row = generate(s, GAME)
        const { column } = both('processing-unit', 0.5)
        expect(row.ok).toBe(true)
        expect(row.validation).toEqual([])
        expect(row.columns).toBe(row.blocks.length)
        expect(row.stats!.height).toBeLessThan(column.stats!.height)
        expect(row.stats!.width).toBeGreaterThan(row.stats!.height)
        expect(row.built).toEqual(column.built)
        expect(row.output!.x).toBe(row.stats!.width - 1)
        expect(row.warnings.filter((w) => w.startsWith('row'))).toEqual([])
    })

    it('stays as square as the single column when the blocks are already wider than tall', () => {
        const { grid, column } = both('rocket-fuel', 2)
        expect(side(grid)).toBeLessThanOrEqual(side(column))
    })
})

describe('time limit', () => {
    const timed = (target: string, rate: number, timeLimit: number) => {
        const s = { ...defaultSettings(target, rate), timeLimit }
        const t0 = performance.now()
        const r = generate(s, GAME)
        return { r, seconds: (performance.now() - t0) / 1000 }
    }

    it('stops tightening the layout once the limit is reached', () => {
        const { r, seconds } = timed('supercapacitor', 0.5, 1)
        expect(r.ok).toBe(true)
        expect(r.validation).toEqual([])
        expect(seconds).toBeLessThan(2.5)
    })

    // Took 42 s with a 1 s limit when every belt tier and every copy count got its own clock.
    it.each(['artillery-wagon', 'electromagnetic-plant', 'speed-module-3'])('gives up on %s soon after the limit when nothing fits', (target) => {
        expect(timed(target, 0.5, 1).seconds).toBeLessThan(8)
    })

    it('never returns a looser 2D layout with more work', () => {
        const quick = make('supercapacitor', 0.5, { workLimit: 200_000 })
        const long = make('supercapacitor', 0.5, { workLimit: 1_500_000 })
        expect(long.validation).toEqual([])
        expect(side(long)).toBeLessThanOrEqual(side(quick))
    })

    it('gives the same blueprint every time under a work limit', () => {
        for (const variant of [0, 3]) {
            const [a, b] = [0, 1].map(() => make('chemical-science-pack', 0.5, { variant }))
            expect(a.blueprint).toEqual(b.blueprint)
        }
    })
})

describe('block rearrangement', () => {
    it('never makes the 2D layout larger, and shrinks processing units', () => {
        const [off, on] = [false, true].map((reorder) => make('processing-unit', 0.5, { reorder }))
        for (const r of [off, on]) expect(r.validation).toEqual([])
        expect(area(on)).toBeLessThan(area(off))
    })

    it('explores other arrangements with other variants, all of them valid', () => {
        const results = [0, 1, 2, 3].map((variant) => make('chemical-science-pack', 0.5, { variant }))
        for (const r of results) expect(r.validation).toEqual([])
        // They may well agree on the size: what they place and route must differ.
        expect(new Set(results.map((r) => JSON.stringify(r.blueprint!.blueprint.entities))).size).toBeGreaterThan(1)
    })
})
