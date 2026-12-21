import { describe, expect, it } from 'vitest'
import { GAME } from '../src/data/game.ts'
import { decode, encode } from '../src/engine/blueprint.ts'
import { generate } from '../src/engine/generate.ts'
import { make, settings } from './util.ts'

describe('generate', () => {
    it('builds at least the solved machine count for every recipe', () => {
        const r = make('advanced-circuit', 1)
        for (const m of r.machines) {
            const built = r.built.filter((b) => b.recipe === m.recipe).reduce((a, b) => a + b.count, 0)
            expect(built, m.recipe).toBeGreaterThanOrEqual(Math.ceil(m.exact - 1e-9))
        }
    })

    it('uses direct insertion for copper cable into green circuits', () => {
        const r = make('electronic-circuit', 5)
        const block = r.blocks.find((b) => b.id === 'electronic-circuit')!
        expect(block.spec.di?.recipe.id).toBe('copper-cable')
        // No shared cable block is needed when every cable goes straight into circuits.
        expect(r.blocks.find((b) => b.id === 'copper-cable')).toBeUndefined()
    })

    it('falls back to belts only when direct insertion is disabled', () => {
        const s = settings('electronic-circuit', 5)
        s.directInsertion = false
        const r = generate(s, GAME)
        expect(r.ok).toBe(true)
        expect(r.validation).toEqual([])
        expect(r.blocks.every((b) => !b.spec.di)).toBe(true)
    })

    it('picks a faster belt when the slow one cannot carry the flow', () => {
        const r = make('electronic-circuit', 20)
        expect(r.ok).toBe(true)
        expect(r.belt?.belt).not.toBe('transport-belt')
    })

    it('reports an error rather than a broken layout when the belt is forced too slow', () => {
        const s = settings('electronic-circuit', 20)
        s.belt = 0
        s.saturated = 'off'
        const r = generate(s, GAME)
        expect(r.ok).toBe(false)
        expect(r.error).toMatch(/belt too slow/)
    })
})

describe('input side', () => {
    it.each(['N', 'E', 'S', 'W'] as const)('puts raw inputs on the %s edge and the product opposite', (side) => {
        const s = settings('advanced-circuit', 1)
        s.inputSide = side
        const r = generate(s, GAME)
        expect(r.ok).toBe(true)
        const { width, height } = r.stats!
        const dir = { N: 0, E: 4, S: 8, W: 12 }[side]
        const onEdge = (p: { x: number; y: number }, d: number) =>
            ({ 0: p.y === 0, 4: p.x === width - 1, 8: p.y === height - 1, 12: p.x === 0 })[d]
        expect(r.inputs.length).toBeGreaterThan(0)
        for (const i of r.inputs) {
            expect(i.dir).toBe(dir)
            expect(onEdge(i, dir), `${i.item} at ${i.x},${i.y}`).toBe(true)
        }
        expect(r.output!.dir).toBe((dir + 8) % 16)
    })

    it('keeps the same entities when rotated', () => {
        const [w, n] = (['W', 'N'] as const).map((inputSide) => make('processing-unit', 0.5, { inputSide }))
        expect(n.stats!.counts).toEqual(w.stats!.counts)
        expect([n.stats!.width, n.stats!.height]).toEqual([w.stats!.height, w.stats!.width])
    })
})

describe('default assembler', () => {
    it('uses the chosen tier for assembler recipes only', () => {
        const s = settings('advanced-circuit', 1)
        s.assembler = 'assembling-machine-2'
        const r = generate(s, GAME)
        const by = Object.fromEntries(r.machines.map((m) => [m.recipe, m.machine]))
        expect(by['advanced-circuit']).toBe('assembling-machine-2')
        expect(by['copper-cable']).toBe('assembling-machine-2')
        expect(by['plastic-bar']).toBe('chemical-plant')
    })

    it('still lets a per-recipe choice win', () => {
        const s = settings('advanced-circuit', 1)
        s.assembler = 'assembling-machine-2'
        s.machineFor = { 'advanced-circuit': 'assembling-machine-3' }
        const r = generate(s, GAME)
        expect(r.machines.find((m) => m.recipe === 'advanced-circuit')!.machine).toBe('assembling-machine-3')
    })
})

describe('lane merge', () => {
    it('feeds a four-ingredient recipe with two items per belt, side-loaded from both sides', () => {
        const r = make('flying-robot-frame', 0.5)
        expect(r.ok).toBe(true)
        const L = r.layout!
        const merges = [...L.ents.values()].filter((e) => e.owner?.startsWith('net:merge') && L.feeders(e.x, e.y).length === 2)
        expect(merges.length).toBeGreaterThan(0)
        for (const m of merges) {
            const [a, b] = L.feeders(m.x, m.y)
            // Both feeders come in from the sides, nothing from behind, so each fills one lane.
            expect(a.dir).not.toBe(m.dir)
            expect(b.dir).not.toBe(m.dir)
            expect(a.dir).toBe(((b.dir + 8) % 16) as typeof a.dir)
            expect(new Set([a.item, b.item])).toEqual(new Set(m.item!.split('+')))
        }
    })
})

describe('blueprint string', () => {
    it('round-trips through encode/decode', async () => {
        const r = make('advanced-circuit', 1)
        const str = await encode(r.blueprint)
        expect(str[0]).toBe('0')
        expect(await decode(str)).toEqual(r.blueprint)
    })

    it('writes 2.0 entity fields', () => {
        const r = make('processing-unit', 0.5)
        const ents = r.blueprint!.blueprint.entities as Record<string, any>[]
        const ug = ents.find((e) => e.name.endsWith('underground-belt'))
        if (ug) expect(['input', 'output']).toContain(ug.type)
        for (const e of ents) {
            expect(e.entity_number).toBeGreaterThan(0)
            if (e.direction !== undefined) expect([4, 8, 12]).toContain(e.direction)
        }
        const am = ents.find((e) => e.name === 'assembling-machine-3')
        expect(am?.recipe).toBeTruthy()
        expect(r.blueprint!.blueprint.wires?.length).toBeGreaterThan(0)
        // Positions are tile centres: odd sizes land on .5, splitters on a tile edge.
        const pole = ents.find((e) => e.name === 'medium-electric-pole')
        expect(pole?.position.x % 1).toBe(0.5)
    })
})

describe('fixed input tiles', () => {
    const pinned = (side: 'N' | 'E' | 'S' | 'W', extra: Partial<ReturnType<typeof settings>> = {}) => {
        const s = settings('electronic-circuit', 2)
        s.inputSide = side
        s.pinsOn = true
        s.pins = { 'iron-plate': [2], 'copper-plate': [4], 'steel-plate': [9] }
        return generate({ ...s, ...extra }, GAME)
    }

    it.each(['N', 'E', 'S', 'W'] as const)('puts each input on its tile, inputs %s', (side) => {
        const r = pinned(side)
        expect(r.ok, r.error).toBe(true)
        expect(r.validation).toEqual([])
        expect(r.inputs.map((i) => [i.item, i.tile]).sort()).toEqual([
            ['copper-plate', 4],
            ['iron-plate', 2],
        ])
        // The tile is counted in the blueprint's snapping grid.
        const bp = r.blueprint!.blueprint
        expect(bp['snap-to-grid']).toBeDefined()
        const along = side === 'N' || side === 'S' ? 'x' : 'y'
        const pos = (n: number) => (bp.entities[n] as { position: Record<string, number> }).position
        const edge = bp.entities.map((_, n) => Math.floor(pos(n)[along]) + 1)
        expect(edge).toContain(2)
        expect(edge).toContain(4)
    })

    it('is ignored when switched off', () => {
        const r = pinned('S', { pinsOn: false })
        expect(r.ok, r.error).toBe(true)
        expect(r.blueprint!.blueprint['snap-to-grid']).toBeUndefined()
    })

    it('counts the tiles in the custom width', () => {
        const s = settings('advanced-circuit', 1)
        Object.assign(s, { inputSide: 'S', arrangement: 'custom', custom: { axis: 'width', size: 40 }, pinsOn: true })
        s.pins = { 'iron-plate': [2], 'copper-plate': [3], 'petroleum-gas': [7] }
        const r = generate(s, GAME)
        expect(r.ok, r.error).toBe(true)
        expect(r.validation).toEqual([])
        expect(r.blueprint!.blueprint['snap-to-grid']!.x).toBe(40)
        for (const [item, tile] of Object.entries(s.pins)) expect(r.inputs.filter((i) => i.item === item).map((i) => i.tile)).toEqual(tile)
    })

    it('rejects a tile outside the custom width and a tile given twice', () => {
        const s = settings('electronic-circuit', 1)
        Object.assign(s, { inputSide: 'S', arrangement: 'custom', custom: { axis: 'width', size: 20 }, pinsOn: true })
        s.pins = { 'iron-plate': [25] }
        expect(generate(s, GAME).error).toMatch(/outside the max width/)
        s.pins = { 'iron-plate': [3], 'copper-plate': [3] }
        expect(generate(s, GAME).error).toMatch(/given to both/)
    })

    it('asks for more tiles when an input needs several belts', () => {
        const s = settings('electronic-circuit', 10)
        Object.assign(s, { belt: 0, saturated: 'off', pinsOn: true, pins: { 'iron-plate': [2] } })
        const r = generate(s, GAME)
        expect(r.error ?? '').toMatch(/input belts|belt too slow/)
    })
})

