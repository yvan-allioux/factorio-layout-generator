import { describe, expect, it } from 'vitest'
import { GAME } from '../src/data/game.ts'
import { decode, encode } from '../src/engine/blueprint.ts'
import { generate } from '../src/engine/generate.ts'
import { defaultSettings } from '../src/engine/settings.ts'

const CASES: [string, number][] = [
    ['electronic-circuit', 1],
    ['electronic-circuit', 5],
    ['advanced-circuit', 1],
    ['processing-unit', 0.5],
    ['engine-unit', 0.5],
    ['chemical-science-pack', 0.5],
    ['battery', 1],
    ['sulfur', 2],
    ['plastic-bar', 4],
    ['lubricant', 20],
    ['electric-engine-unit', 0.5],
    ['low-density-structure', 0.5],
    ['steel-plate', 2],
    ['flying-robot-frame', 0.5],
    ['utility-science-pack', 0.5],
    ['assembling-machine-2', 1],
    // Electromagnetic plant: electrolyte outputs on a short side, the science pack takes
    // inputs on both long sides, superconductor leaves unused boxes on the short sides.
    ['supercapacitor', 0.5],
    ['electromagnetic-science-pack', 0.5],
]

const ARRANGED = (['grid', 'column', 'row'] as const).flatMap((a) => CASES.map(([t, r]) => [t, r, a] as const))

describe('generate', () => {
    it.each(ARRANGED)('%s at %s/s (%s) routes, validates and powers everything', { timeout: 30000 }, (target, rate, arrangement) => {
        const s = defaultSettings(target, rate)
        s.arrangement = arrangement
        s.raw = s.raw.filter((r) => r !== target)
        const r = generate(s, GAME)
        expect(r.error).toBeUndefined()
        expect(r.ok).toBe(true)
        expect(r.validation).toEqual([])
        expect(r.warnings.filter((w) => /power|electric network/.test(w))).toEqual([])
    })

    it('builds at least the solved machine count for every recipe', () => {
        const r = generate(defaultSettings('advanced-circuit', 1), GAME)
        for (const m of r.machines) {
            const built = r.built.filter((b) => b.recipe === m.recipe).reduce((a, b) => a + b.count, 0)
            expect(built, m.recipe).toBeGreaterThanOrEqual(Math.ceil(m.exact - 1e-9))
        }
    })

    it('uses direct insertion for copper cable into green circuits', () => {
        const r = generate(defaultSettings('electronic-circuit', 5), GAME)
        const block = r.blocks.find((b) => b.id === 'electronic-circuit')!
        expect(block.spec.di?.recipe.id).toBe('copper-cable')
        // No shared cable block is needed when every cable goes straight into circuits.
        expect(r.blocks.find((b) => b.id === 'copper-cable')).toBeUndefined()
    })

    it('falls back to belts only when direct insertion is disabled', () => {
        const s = defaultSettings('electronic-circuit', 5)
        s.directInsertion = false
        const r = generate(s, GAME)
        expect(r.ok).toBe(true)
        expect(r.validation).toEqual([])
        expect(r.blocks.every((b) => !b.spec.di)).toBe(true)
    })

    it('picks a faster belt when the slow one cannot carry the flow', () => {
        const r = generate(defaultSettings('electronic-circuit', 20), GAME)
        expect(r.ok).toBe(true)
        expect(r.belt?.belt).not.toBe('transport-belt')
    })

    it('reports an error rather than a broken layout when the belt is forced too slow', () => {
        const s = defaultSettings('electronic-circuit', 20)
        s.belt = 0
        s.parallel = false
        const r = generate(s, GAME)
        expect(r.ok).toBe(false)
        expect(r.error).toMatch(/belt too slow/)
    })
})

describe('input side', () => {
    it.each(['N', 'E', 'S', 'W'] as const)('puts raw inputs on the %s edge and the product opposite', (side) => {
        const s = defaultSettings('advanced-circuit', 1)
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

    // Tightening stops at the time limit, so a busy machine could stop at another step;
    // a generous limit lets both runs finish it and compare like with like.
    it('keeps the same entities when rotated', { timeout: 120000 }, () => {
        const settings = (side: 'W' | 'N') => ({ ...defaultSettings('processing-unit', 0.5), inputSide: side, timeLimit: 60 })
        const w = generate(settings('W'), GAME)
        const n = generate(settings('N'), GAME)
        expect(n.stats!.counts).toEqual(w.stats!.counts)
        expect([n.stats!.width, n.stats!.height]).toEqual([w.stats!.height, w.stats!.width])
    })
})

describe('arrangement', () => {
    const both = (target: string, rate: number) => {
        const col = defaultSettings(target, rate)
        col.arrangement = 'column'
        return { grid: generate(defaultSettings(target, rate), GAME), column: generate(col, GAME) }
    }

    it('spreads a long chain over several columns, closer to a square', { timeout: 30000 }, () => {
        const { grid, column } = both('processing-unit', 0.5)
        expect(grid.ok && column.ok).toBe(true)
        const side = (r: typeof grid) => Math.max(r.stats!.width, r.stats!.height)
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

    it('puts every block side by side in row mode', { timeout: 30000 }, () => {
        const s = defaultSettings('processing-unit', 0.5)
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

    it('keeps one column when the blocks are already wider than tall', () => {
        const { grid, column } = both('rocket-fuel', 2)
        expect([grid.stats!.width, grid.stats!.height]).toEqual([column.stats!.width, column.stats!.height])
    })
})

describe('custom size', () => {
    const custom = (target: string, rate: number, axis: 'width' | 'height', size: number, side: 'W' | 'N' = 'W') => {
        const s = defaultSettings(target, rate)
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
    it.each([15, 30, 45])('fits processing-unit in a height of %i', { timeout: 30000 }, (h) => {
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
    it('fits utility-science-pack in a width of 37 with inputs from the south', { timeout: 30000 }, () => {
        const s = defaultSettings('utility-science-pack', 0.5)
        s.arrangement = 'custom'
        s.custom = { axis: 'width', size: 37 }
        s.inputSide = 'S'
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

describe('time limit', () => {
    const timed = (target: string, rate: number, timeLimit: number) => {
        const s = defaultSettings(target, rate)
        s.timeLimit = timeLimit
        const t0 = performance.now()
        const r = generate(s, GAME)
        return { r, seconds: (performance.now() - t0) / 1000 }
    }
    const square = (r: ReturnType<typeof generate>) => Math.max(r.stats!.width, r.stats!.height)

    it('stops tightening the layout once the limit is reached', { timeout: 30000 }, () => {
        const { r, seconds } = timed('supercapacitor', 0.5, 1)
        expect(r.ok).toBe(true)
        expect(r.validation).toEqual([])
        // The first 2D layouts always run; tightening must not add much past the limit.
        expect(seconds).toBeLessThan(5)
    })

    it('never returns a looser 2D layout with more time', { timeout: 60000 }, () => {
        const quick = timed('supercapacitor', 0.5, 1).r
        const long = timed('supercapacitor', 0.5, 8).r
        expect(long.validation).toEqual([])
        expect(square(long)).toBeLessThanOrEqual(square(quick))
    })
})

describe('default assembler', () => {
    it('uses the chosen tier for assembler recipes only', () => {
        const s = defaultSettings('advanced-circuit', 1)
        s.assembler = 'assembling-machine-2'
        const r = generate(s, GAME)
        const by = Object.fromEntries(r.machines.map((m) => [m.recipe, m.machine]))
        expect(by['advanced-circuit']).toBe('assembling-machine-2')
        expect(by['copper-cable']).toBe('assembling-machine-2')
        expect(by['plastic-bar']).toBe('chemical-plant')
    })

    it('still lets a per-recipe choice win', () => {
        const s = defaultSettings('advanced-circuit', 1)
        s.assembler = 'assembling-machine-2'
        s.machineFor = { 'advanced-circuit': 'assembling-machine-3' }
        const r = generate(s, GAME)
        expect(r.machines.find((m) => m.recipe === 'advanced-circuit')!.machine).toBe('assembling-machine-3')
    })
})

describe('lane merge', () => {
    it('feeds a four-ingredient recipe with two items per belt, side-loaded from both sides', () => {
        const r = generate(defaultSettings('flying-robot-frame', 0.5), GAME)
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
        const r = generate(defaultSettings('advanced-circuit', 1), GAME)
        const str = await encode(r.blueprint)
        expect(str[0]).toBe('0')
        expect(await decode(str)).toEqual(r.blueprint)
    })

    it('writes 2.0 entity fields', () => {
        const r = generate(defaultSettings('processing-unit', 0.5), GAME)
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
    const pinned = (side: 'N' | 'E' | 'S' | 'W', extra: Partial<ReturnType<typeof defaultSettings>> = {}) => {
        const s = defaultSettings('electronic-circuit', 2)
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
        const s = defaultSettings('advanced-circuit', 1)
        Object.assign(s, { inputSide: 'S', arrangement: 'custom', custom: { axis: 'width', size: 40 }, pinsOn: true })
        s.pins = { 'iron-plate': [2], 'copper-plate': [3], 'petroleum-gas': [7] }
        const r = generate(s, GAME)
        expect(r.ok, r.error).toBe(true)
        expect(r.validation).toEqual([])
        expect(r.blueprint!.blueprint['snap-to-grid']!.x).toBe(40)
        for (const [item, tile] of Object.entries(s.pins)) expect(r.inputs.filter((i) => i.item === item).map((i) => i.tile)).toEqual(tile)
    }, 30000)

    it('rejects a tile outside the custom width and a tile given twice', () => {
        const s = defaultSettings('electronic-circuit', 1)
        Object.assign(s, { inputSide: 'S', arrangement: 'custom', custom: { axis: 'width', size: 20 }, pinsOn: true })
        s.pins = { 'iron-plate': [25] }
        expect(generate(s, GAME).error).toMatch(/outside the max width/)
        s.pins = { 'iron-plate': [3], 'copper-plate': [3] }
        expect(generate(s, GAME).error).toMatch(/given to both/)
    })

    it('asks for more tiles when an input needs several belts', () => {
        const s = defaultSettings('electronic-circuit', 10)
        Object.assign(s, { belt: 0, parallel: false, pinsOn: true, pins: { 'iron-plate': [2] } })
        const r = generate(s, GAME)
        expect(r.error ?? '').toMatch(/input belts|belt too slow/)
    })
})

describe('parallel copies', () => {
    it('builds the chain twice when one belt cannot carry processing units at 2/s', { timeout: 60000 }, () => {
        const r = generate(defaultSettings('processing-unit', 2), GAME)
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

    it('copies on a forced slow belt and joins the products on one belt', { timeout: 60000 }, () => {
        const s = defaultSettings('electronic-circuit', 20)
        s.belt = 0
        const r = generate(s, GAME)
        expect(r.ok, r.error).toBe(true)
        expect(r.copies).toBeGreaterThan(1)
        expect(r.validation).toEqual([])
    })

    it('reports the slow belt when switched off', () => {
        const s = defaultSettings('processing-unit', 2)
        s.parallel = false
        expect(generate(s, GAME).error).toMatch(/belt too slow/)
    })

    it('keeps the copies within a custom width along the input edge', { timeout: 60000 }, () => {
        const s = defaultSettings('processing-unit', 2)
        Object.assign(s, { inputSide: 'S', arrangement: 'custom', custom: { axis: 'width', size: 90 } })
        const r = generate(s, GAME)
        expect(r.ok, r.error).toBe(true)
        expect(r.copies).toBe(2)
        expect(r.validation).toEqual([])
        expect(r.stats!.width).toBeLessThanOrEqual(90)
    })
})

describe('block rearrangement', () => {
    it('never makes the 2D layout larger, and shrinks processing units', { timeout: 60000 }, () => {
        const area = (reorder: boolean) => {
            const s = defaultSettings('processing-unit', 0.5)
            s.reorder = reorder
            const r = generate(s, GAME)
            expect(r.ok, r.error).toBe(true)
            expect(r.validation).toEqual([])
            return r.stats!.width * r.stats!.height
        }
        const off = area(false)
        const on = area(true)
        expect(on).toBeLessThan(off)
    })
})
