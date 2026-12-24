import { describe, expect, it } from 'vitest'
import { GAME } from '../src/data/game.ts'
import { Budget } from '../src/engine/budget.ts'
import { type Dir, E, N, S } from '../src/engine/geom.ts'
import { generate, resultScore } from '../src/engine/generate.ts'
import { Layout } from '../src/engine/grid.ts'
import { Progress } from '../src/engine/progress.ts'
import { polish, rewire, wiring } from '../src/engine/refine.ts'
import type { Net } from '../src/engine/route.ts'
import type { Settings } from '../src/engine/settings.ts'
import { area, make, settings } from './util.ts'

const belt = GAME.belts[0]
const env = () => ({ belt, data: GAME, budget: new Budget(5, 200_000), progress: new Progress() })
const region = { x0: 0, x1: 8, y0: 0, y1: 8 }

/** A raw belt that climbs over an obstacle that is no longer there, and another item beside it. */
function detour() {
    const layout = new Layout()
    const put = (x: number, y: number, dir: Dir, item: string) =>
        layout.add({ name: belt.belt, kind: 'belt', x, y, w: 1, h: 1, dir, item, owner: `net:raw:${item}:0` })
    put(0, 6, E, 'iron-plate')
    put(1, 6, N, 'iron-plate')
    for (let y = 5; y > 0; y--) put(1, y, N, 'iron-plate')
    for (let x = 1; x < 7; x++) put(x, 0, E, 'iron-plate')
    for (let y = 0; y < 6; y++) put(7, y, S, 'iron-plate')
    put(7, 6, E, 'iron-plate')
    for (let x = 0; x < 8; x++) put(x, 8, E, 'coal')
    const net = (item: string, y: number): Net => ({ id: `net:raw:${item}:0`, item, fluid: false, rate: 1, source: { kind: 'boundary' }, sinks: [{ x: 7, y, dir: E }] })
    return { layout, region, nets: [net('iron-plate', 6), net('coal', 8)] }
}

describe('shortening belts and pipes', () => {
    it('straightens a belt that went round something since moved', () => {
        const r = detour()
        expect(wiring(r.layout)).toBe(28)
        const out = polish(r, env())
        // Eight tiles straight on for each of the two.
        expect(wiring(out)).toBe(16)
        for (let x = 0; x < 8; x++) expect(out.at(x, 6)?.item).toBe('iron-plate')
        // The layout given is left alone.
        expect(wiring(r.layout)).toBe(28)
    })

    it('puts a net back exactly when it cannot do better', () => {
        const r = detour()
        const before = JSON.stringify([...r.layout.ents.values()])
        const piece = r.layout.take('net:raw:iron-plate:0')
        expect(r.layout.at(1, 3)).toBeUndefined()
        r.layout.restore(piece)
        const sorted = (l: Layout) => JSON.stringify([...l.ents.values()].sort((a, b) => a.id - b.id))
        expect(sorted(r.layout)).toBe(before)
    })

    it('never returns something it likes less', () => {
        const r = detour()
        let seed = 1
        const rng = () => (seed = (seed * 48271) % 2147483647) / 2147483647
        const out = rewire(r, env(), wiring, () => 1, rng, 1)
        expect(wiring(out)).toBe(16)
        expect(wiring(rewire(r, env(), wiring, (l) => (l === r.layout ? 1 : 100), rng, 1))).toBe(28)
    })
})

describe('search on belts and size together', () => {
    // From a blueprint whose petroleum pipe ran 116 tiles where 66 were enough.
    const user: Partial<Settings> = { assembler: 'assembling-machine-2', nearInserter: 'inserter', pole: 'substation', inputSide: 'S', belt: 1 }

    it.each([0, 1, 2])('leaves room for substations, variant %s', (variant) => {
        const r = make('bulk-inserter', 1 / 3, { ...user, variant })
        expect(r.ok, r.error).toBe(true)
        expect(r.validation).toEqual([])
    })

    it('uses more work to get a better value', () => {
        const s = settings('chemical-science-pack', 0.5)
        const [quick, long] = [100_000, 1_500_000].map((workLimit) => make('chemical-science-pack', 0.5, { workLimit, variant: 1 }))
        expect(long.validation).toEqual([])
        expect(resultScore(s, long)).toBeLessThan(resultScore(s, quick))
    })
})

describe('smallest size at any cost', () => {
    const result = (width: number, height: number, wiring: number) => ({ ok: true, validation: [], stats: { width, height, wiring, entities: 1, counts: {} } })

    it('gives up any length of belts for one tile, and compares belts at equal size', () => {
        for (const arrangement of ['grid', 'row', 'column'] as const) {
            const s = settings('processing-unit', 1, { sizeOnly: true, arrangement })
            expect(resultScore(s, result(30, 40, 5000)), arrangement).toBeLessThan(resultScore(s, result(1201, 1, 0)))
            expect(resultScore(s, result(30, 40, 200))).toBeLessThan(resultScore(s, result(40, 30, 201)))
        }
        const off = settings('processing-unit', 1)
        expect(resultScore(off, result(30, 40, 5000))).toBeGreaterThan(resultScore(off, result(31, 40, 200)))
    })

    it('finds a smaller blueprint than the usual search', () => {
        const smallest = (sizeOnly: boolean) =>
            Math.min(
                ...[0, 1].map((variant) => {
                    const r = make('processing-unit', 0.5, { variant, sizeOnly, workLimit: 1_500_000 })
                    expect(r.validation).toEqual([])
                    return area(r)
                }),
            )
        expect(smallest(true)).toBeLessThan(smallest(false))
    })

    it('goes on from a result without ever making it larger', () => {
        const x = { sizeOnly: true, workLimit: 200_000 }
        const first = make('processing-unit', 0.5, x)
        for (const variant of [0, 1]) {
            const more = generate({ ...settings('processing-unit', 0.5, x), variant }, GAME, { seed: first.seed })
            expect(more.validation).toEqual([])
            expect(area(more)).toBeLessThanOrEqual(area(first))
        }
    })
})
