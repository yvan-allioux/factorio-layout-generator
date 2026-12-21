import { describe, expect, it } from 'vitest'
import { GAME } from '../src/data/game.ts'
import { generate } from '../src/engine/generate.ts'
import { settings } from './util.ts'

describe('custom size', () => {
    const custom = (target: string, rate: number, axis: 'width' | 'height', size: number, side: 'W' | 'N' = 'W') => {
        const s = settings(target, rate)
        s.arrangement = 'custom'
        s.custom = { axis, size }
        s.inputSide = side
        return generate(s, GAME)
    }

    it.each([30, 45, 60])('fits processing-unit in a width of %i', (w) => {
        const r = custom('processing-unit', 0.5, 'width', w)
        expect(r.error).toBeUndefined()
        expect(r.validation).toEqual([])
        expect(r.stats!.width).toBeLessThanOrEqual(w)
    })

    // A 15-tile height leaves little room, so the slower belt tiers use their routing budget.
    it.each([15, 30, 45])('fits processing-unit in a height of %i', (h) => {
        const r = custom('processing-unit', 0.5, 'height', h)
        expect(r.error).toBeUndefined()
        expect(r.validation).toEqual([])
        expect(r.stats!.height).toBeLessThanOrEqual(h)
    })

    it('trades height for width', () => {
        const narrow = custom('processing-unit', 0.5, 'width', 30)
        const wide = custom('processing-unit', 0.5, 'width', 60)
        expect(wide.stats!.height).toBeLessThan(narrow.stats!.height)
        expect(wide.built).toEqual(narrow.built)
    })

    it('applies the limit to the rotated blueprint', () => {
        const r = custom('processing-unit', 0.5, 'width', 40, 'N')
        expect(r.ok).toBe(true)
        expect(r.stats!.width).toBeLessThanOrEqual(40)
    })

    // A height limit with several columns has to close the gaps between blocks; that used
    // to stack blocks on top of each other.
    it('fits utility-science-pack in a width of 37 with inputs from the south', () => {
        const s = settings('utility-science-pack', 0.5)
        s.arrangement = 'custom'
        s.custom = { axis: 'width', size: 37 }
        s.inputSide = 'S'
        // The tightest splits are tried last and use up most of this.
        s.workLimit = 2_500_000
        const r = generate(s, GAME)
        expect(r.error).toBeUndefined()
        expect(r.validation).toEqual([])
        expect(r.stats!.width).toBeLessThanOrEqual(37)
    })

    it('says how much room is needed when the limit is too small', () => {
        const r = custom('processing-unit', 0.5, 'width', 10)
        expect(r.ok).toBe(false)
        expect(r.error).toMatch(/width of 10 tiles is too small: at least \d+ needed/)
    })
})
