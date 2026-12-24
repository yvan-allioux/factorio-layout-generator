import { describe, expect, it, vi } from 'vitest'
import { GAME } from '../src/data/game.ts'
import { decode, encode } from '../src/engine/blueprint.ts'
import { type GenerateResult, generate, resultScore } from '../src/engine/generate.ts'
import { Layout } from '../src/engine/grid.ts'
import { Progress } from '../src/engine/progress.ts'
import type { Settings } from '../src/engine/settings.ts'
import { lostProducts, settings } from './util.ts'

/** Entities and wires, whatever the ids. */
const drawing = (r: GenerateResult) => JSON.stringify(r.blueprint)

describe('going on from a result', () => {
    const cases: [string, string, number, Partial<Settings>][] = [
        ['2D', 'processing-unit', 0.5, {}],
        ['row', 'processing-unit', 0.5, { arrangement: 'row' }],
        ['column', 'advanced-circuit', 1, { arrangement: 'column' }],
        ['a fixed width', 'advanced-circuit', 1, { arrangement: 'custom', custom: { axis: 'width', size: 40 }, inputSide: 'S' }],
        ['pinned inputs', 'advanced-circuit', 1, { inputSide: 'S', arrangement: 'custom', custom: { axis: 'width', size: 40 }, pinsOn: true, pins: { 'iron-plate': [2], 'copper-plate': [3] } }],
        ['several products', 'automation-science-pack', 1, { extras: [{ item: 'logistic-science-pack', rate: 1 }] }],
        ['copies of the chain', 'processing-unit', 2, { saturated: 'copies' }],
        ['split recipes', 'processing-unit', 2, { saturated: 'split' }],
    ]
    it.each(cases)('keeps or improves it: %s', (_, target, rate, extra) => {
        const s = settings(target, rate, { workLimit: 150_000, ...extra })
        const first = generate(s, GAME)
        expect(first.ok, first.error).toBe(true)
        // What a worker gets is a copy.
        const seed = structuredClone(first.seed!)
        const next = generate({ ...s, variant: 8 }, GAME, { seed })
        expect(next.ok, next.error).toBe(true)
        expect(next.validation).toEqual([])
        expect(lostProducts(next)).toEqual([])
        expect(next.copies).toBe(first.copies)
        expect(next.seed!.split).toBe(first.seed!.split)
        expect(next.belt).toBe(first.belt)
        expect(next.solution!.products.map((p) => p.rate.toNumber())).toEqual(first.solution!.products.map((p) => p.rate.toNumber()))
        expect(resultScore(s, next)).toBeLessThanOrEqual(resultScore(s, first) * 1.0001)
    })

    it('gives the same blueprint back when there is no work left to spend', () => {
        const s = settings('processing-unit', 0.5, { workLimit: 300_000, variant: 2 })
        const first = generate(s, GAME)
        const same = generate({ ...s, workLimit: 1 }, GAME, { seed: first.seed })
        expect(drawing(same)).toBe(drawing(first))
        expect(same.inputs).toEqual(first.inputs)
        expect(same.outputs).toEqual(first.outputs)
    })

    it('has nothing left to find on a single block', () => {
        const s = settings('iron-gear-wheel', 1)
        const first = generate(s, GAME)
        expect([first.stats!.width, first.stats!.height]).toEqual([5, 7])
        expect(first.validation).toEqual([])
        expect(lostProducts(first)).toEqual([])
        const next = generate({ ...s, variant: 8 }, GAME, { seed: first.seed })
        expect(resultScore(s, next)).toBe(resultScore(s, first))
    })

    it('finds better layouts than a short search did', () => {
        const s = settings('chemical-science-pack', 0.5, { workLimit: 60_000, variant: 1 })
        const first = generate(s, GAME)
        const next = generate({ ...s, workLimit: 1_000_000 }, GAME, { seed: first.seed })
        expect(resultScore(s, next)).toBeLessThan(resultScore(s, first))
    })

    it('starts over when the seed was made from other blocks', () => {
        const other = generate(settings('electronic-circuit', 1), GAME)
        const s = settings('processing-unit', 0.5, { workLimit: 60_000 })
        const r = generate(s, GAME, { seed: other.seed })
        expect(r.ok, r.error).toBe(true)
        expect(r.validation).toEqual([])
    })
})

describe('results while the search goes on', () => {
    it('are complete, better each time, and change nothing to the search', async () => {
        const s = settings('chemical-science-pack', 0.5, { variant: 1 })
        const seen: GenerateResult[] = []
        // The clock jumps, so that no improvement waits for the next one.
        let now = 0
        const clock = vi.spyOn(performance, 'now').mockImplementation(() => (now += 1000))
        const r = generate(s, GAME, { onResult: (x) => seen.push(x) })
        clock.mockRestore()
        expect(seen.length).toBeGreaterThan(2)
        const scores = seen.map((x) => resultScore(s, x))
        for (const x of seen) {
            expect(x.validation).toEqual([])
            expect(lostProducts(x)).toEqual([])
        }
        for (let i = 1; i < scores.length; i++) expect(scores[i]).toBeLessThan(scores[i - 1])
        expect(resultScore(s, r)).toBeLessThanOrEqual(scores.at(-1)!)
        expect(drawing(generate(s, GAME))).toBe(drawing(r))
        // One of them can be used as it is, or gone on from.
        expect(await decode(await encode(seen[0].blueprint))).toEqual(JSON.parse(drawing(seen[0])))
        const next = generate({ ...s, workLimit: 100_000 }, GAME, { seed: structuredClone(seen[0].seed) })
        expect(next.validation).toEqual([])
        expect(resultScore(s, next)).toBeLessThanOrEqual(scores[0])
    })

    it('come one by one, the best of those that had to wait', () => {
        const clock = vi.spyOn(performance, 'now').mockReturnValue(5000)
        const seen: string[] = []
        const p = new Progress<string>((x) => seen.push(x))
        p.startFrom(10)
        p.offer('worse', 11)
        p.offer('a', 9)
        p.offer('b', 8)
        p.offer('c', 7)
        p.offer('d', 7.5)
        p.tick()
        expect(seen).toEqual(['a'])
        clock.mockReturnValue(6001)
        p.tick()
        p.tick()
        expect(seen).toEqual(['a', 'c'])
        clock.mockRestore()
    })
})

describe('layout as plain data', () => {
    it('is rebuilt with everything the router looks at', () => {
        const { seed } = generate(settings('processing-unit', 0.5, { workLimit: 60_000 }), GAME)
        const l = Layout.from(structuredClone(seed!.layout))
        expect(l.toData()).toEqual(seed!.layout)
        expect(l.buried()).toBeGreaterThan(0)
        const added = l.add({ name: 'pipe', kind: 'pipe', x: 500, y: 500, w: 1, h: 1, dir: 0 })
        expect(seed!.layout.ents.some((e) => e.id === added.id)).toBe(false)
    })
})
