import { describe, expect, it } from 'vitest'
import { GAME } from '../src/data/game.ts'
import { type GenerateResult, generate } from '../src/engine/generate.ts'
import type { Settings } from '../src/engine/settings.ts'
import { lostProducts, settings } from './util.ts'

const fixed = (target: string, rate: number, outs: Settings['outs'], extra: Partial<Settings> = {}) =>
    generate(settings(target, rate, { workLimit: 200_000, outsOn: true, outs, ...extra }), GAME)

const tiles = (r: GenerateResult) => r.outputs!.map((o) => [o.item, o.tile]).sort()

const sound = (r: GenerateResult) => {
    expect(r.ok, r.error).toBe(true)
    expect(r.validation).toEqual([])
    expect(lostProducts(r)).toEqual([])
}

const PACKS: Partial<Settings> = { extras: [{ item: 'logistic-science-pack', rate: 1 }] }

describe('fixed output tiles', () => {
    it.each(['N', 'E', 'S', 'W'] as const)('brings each product to its tile on the far edge, inputs %s', (side) => {
        const r = fixed('automation-science-pack', 1, { 'automation-science-pack': [4], 'logistic-science-pack': [12] }, { ...PACKS, inputSide: side })
        sound(r)
        expect(tiles(r)).toEqual([
            ['automation-science-pack', 4],
            ['logistic-science-pack', 12],
        ])
        const { w, h } = r.frame!
        const out = r.outputs!.find((o) => o.item === 'logistic-science-pack')!
        const bounds = r.layout!.bounds()
        const at = { x: out.x + r.frame!.x, y: out.y + r.frame!.y }
        if (side === 'W') expect([at.x, out.y]).toEqual([bounds.x1, 11])
        if (side === 'E') expect([at.x, out.y]).toEqual([bounds.x0, 11])
        if (side === 'N') expect([at.y, out.x]).toEqual([bounds.y1, 11])
        if (side === 'S') expect([at.y, out.x]).toEqual([bounds.y0, 11])
        expect(r.blueprint!.blueprint['snap-to-grid']).toEqual({ x: w, y: h })
    })

    it('takes them in any order, whatever the arrangement', () => {
        for (const arrangement of ['column', 'row', 'grid'] as const) {
            const r = fixed('automation-science-pack', 1, { 'automation-science-pack': [14], 'logistic-science-pack': [3] }, { ...PACKS, arrangement })
            sound(r)
            expect(tiles(r)).toEqual([
                ['automation-science-pack', 14],
                ['logistic-science-pack', 3],
            ])
        }
    })

    it('counts in the same frame as the fixed inputs and keeps to a custom size', () => {
        const r = fixed(
            'advanced-circuit',
            1,
            { 'advanced-circuit': [30] },
            { inputSide: 'S', arrangement: 'custom', custom: { axis: 'width', size: 40 }, pinsOn: true, pins: { 'iron-plate': [2], 'copper-plate': [3] } },
        )
        sound(r)
        expect(r.frame!.w).toBe(40)
        expect(tiles(r)).toEqual([['advanced-circuit', 30]])
        expect(r.inputs.filter((i) => i.item === 'iron-plate').map((i) => i.tile)).toEqual([2])
    })

    it('moves a product without a tile out of the way', () => {
        const free = generate(settings('automation-science-pack', 1, { ...PACKS, arrangement: 'column', workLimit: 200_000 }), GAME)
        // Whichever row the other product would leave on, one of these tiles is it.
        const row = free.outputs!.find((o) => o.item === 'logistic-science-pack')!.tile
        for (const tile of [row, row + 1, row + 2]) {
            const r = fixed('automation-science-pack', 1, { 'automation-science-pack': [tile] }, { ...PACKS, arrangement: 'column' })
            sound(r)
            expect(r.outputs!.find((o) => o.item === 'automation-science-pack')!.tile).toBe(tile)
        }
    })

    it('brings fluids to their tile too', () => {
        const r = fixed('sulfuric-acid', 20, { 'sulfuric-acid': [9] })
        sound(r)
        expect(tiles(r)).toEqual([['sulfuric-acid', 9]])
    })

    it('joins several belts onto one tile, or gives each its own', () => {
        const split: Partial<Settings> = { belt: 0, saturated: 'split' }
        const one = fixed('iron-gear-wheel', 14, { 'iron-gear-wheel': [16] }, split)
        sound(one)
        expect(one.blocks.length).toBeGreaterThan(1)
        expect(tiles(one)).toEqual([['iron-gear-wheel', 16]])
        const two = fixed('iron-gear-wheel', 14, { 'iron-gear-wheel': [16, 3] }, split)
        sound(two)
        expect(tiles(two)).toEqual([
            ['iron-gear-wheel', 16],
            ['iron-gear-wheel', 3],
        ])
    })

    it('counts along the whole blueprint when the chain is copied', () => {
        const r = fixed('iron-gear-wheel', 14, { 'iron-gear-wheel': [20] }, { belt: 0, saturated: 'copies' })
        sound(r)
        expect(r.copies).toBeGreaterThan(1)
        expect(tiles(r)).toEqual([['iron-gear-wheel', 20]])
    })

    it('says what is wrong with the tiles', () => {
        const error = (...a: Parameters<typeof fixed>) => fixed(...a).error
        expect(error('automation-science-pack', 1, { 'automation-science-pack': [3], 'logistic-science-pack': [3] }, PACKS)).toMatch(/output tile 3 is given to both/)
        expect(error('electronic-circuit', 1, { 'electronic-circuit': [25] }, { inputSide: 'S', arrangement: 'custom', custom: { axis: 'width', size: 20 } })).toMatch(/output tile 25 is outside the max width of 20/)
        expect(error('iron-gear-wheel', 70, { 'iron-gear-wheel': [2] })).toMatch(/leaves on 2 belts at this rate: give 2 output tiles/)
        const far = fixed('electronic-circuit', 1, { 'electronic-circuit': [50] })
        sound(far)
        expect(tiles(far)).toEqual([['electronic-circuit', 50]])
        expect(far.warnings.join()).toMatch(/output tile 50 is past the rest of the blueprint/)
        const spare = fixed('electronic-circuit', 1, { 'electronic-circuit': [2, 5] })
        expect(spare.warnings.join()).toMatch(/no belt leaves at tile 5/)
    })

    it('changes nothing when switched off or meant for something else', () => {
        const plain = fixed('electronic-circuit', 1, {}, { outsOn: false })
        for (const r of [fixed('electronic-circuit', 1, { 'electronic-circuit': [9] }, { outsOn: false }), fixed('electronic-circuit', 1, { 'iron-gear-wheel': [9] })])
            expect(r.blueprint).toEqual(plain.blueprint)
    })

    it('goes on from an earlier result', () => {
        const s = settings('automation-science-pack', 1, { ...PACKS, outsOn: true, outs: { 'automation-science-pack': [4], 'logistic-science-pack': [12] }, workLimit: 100_000 })
        const first = generate(s, GAME)
        const next = generate({ ...s, variant: 1 }, GAME, { seed: structuredClone(first.seed) })
        sound(next)
        expect(tiles(next)).toEqual(tiles(first))
    })
})
