import { describe, expect, it } from 'vitest'
import { GAME } from '../src/data/game.ts'
import { E, N, S } from '../src/engine/geom.ts'
import { Layout } from '../src/engine/grid.ts'
import { connectPoles, coverPoles } from '../src/engine/power.ts'
import { validate } from '../src/engine/validate.ts'
import { make } from './util.ts'

const opts = { ugMax: 5, ptgMax: 10, x0: 0 }

describe('validate', () => {
    it('flags two fluids meeting in one pipe network', () => {
        const l = new Layout()
        l.add({ name: 'pipe', kind: 'pipe', x: 0, y: 0, w: 1, h: 1, dir: N, item: 'water' })
        l.add({ name: 'pipe', kind: 'pipe', x: 1, y: 0, w: 1, h: 1, dir: N, item: 'petroleum-gas' })
        expect(validate(l, opts).errors.join()).toMatch(/fluid mixing/)
    })

    it('does not join pipes across a pipe-to-ground side', () => {
        const l = new Layout()
        l.add({ name: 'pipe', kind: 'pipe', x: 0, y: 0, w: 1, h: 1, dir: N, item: 'water' })
        // Normal connection faces south, so its west side touches nothing.
        l.add({ name: 'pipe-to-ground', kind: 'ptg', x: 1, y: 0, w: 1, h: 1, dir: S, item: 'petroleum-gas' })
        expect(validate(l, opts).errors.filter((e) => e.includes('mixing'))).toEqual([])
    })

    it('flags a belt side-loading a foreign item', () => {
        const l = new Layout()
        l.add({ name: 'transport-belt', kind: 'belt', x: 0, y: 1, w: 1, h: 1, dir: E, item: 'iron-plate', owner: 'net:raw:iron-plate:0' })
        l.add({ name: 'transport-belt', kind: 'belt', x: 1, y: 1, w: 1, h: 1, dir: E, item: 'iron-plate', owner: 'net:raw:iron-plate:0' })
        l.add({ name: 'transport-belt', kind: 'belt', x: 0, y: 0, w: 1, h: 1, dir: E, item: 'copper-plate', owner: 'net:raw:copper-plate:0' })
        l.add({ name: 'transport-belt', kind: 'belt', x: 1, y: 0, w: 1, h: 1, dir: S, item: 'copper-plate', owner: 'net:raw:copper-plate:0' })
        expect(validate(l, opts).errors.join()).toMatch(/contamination: copper-plate/)
    })

    it('follows underground belts to their exit', () => {
        const l = new Layout()
        l.add({ name: 'underground-belt', kind: 'ug', ugType: 'input', x: 0, y: 0, w: 1, h: 1, dir: E, item: 'coal', owner: 'net:raw:coal:0' })
        l.add({ name: 'underground-belt', kind: 'ug', ugType: 'output', x: 4, y: 0, w: 1, h: 1, dir: E, item: 'coal', owner: 'net:raw:coal:0' })
        l.add({ name: 'transport-belt', kind: 'belt', x: 5, y: 0, w: 1, h: 1, dir: E, item: 'coal', owner: 'net:raw:coal:0' })
        expect(validate(l, opts).errors).toEqual([])
    })
})

describe('validate a finished layout', () => {
    const r = make('advanced-circuit', 1)
    const L = r.layout!
    const pole = GAME.poles['medium-electric-pole']
    const full = { ugMax: r.belt!.ugMax, ptgMax: GAME.ptgMax, x0: L.bounds().x0, recipes: GAME.recipes, power: { pole, wires: r.wires } }
    const without = (drop: (e: { id: number; kind: string }) => boolean) => {
        const c = L.clone()
        for (const e of L.ents.values()) if (drop(e)) c.remove(e.id)
        return validate(c, full).errors.join('; ')
    }

    it('accepts the generated one', () => expect(without(() => false)).toBe(''))

    it('notices missing poles and missing wires', () => {
        expect(without((e) => e.kind === 'pole')).toMatch(/entities without power/)
        expect(validate(L, { ...full, power: { pole, wires: r.wires.slice(1) } }).errors.join()).toMatch(/network split/)
    })

    it('notices any single missing inserter that is the only one for its item', () => {
        expect(without((e) => e.kind === 'inserter')).toMatch(/is delivered/)
        const alone = [...L.ents.values()].filter((e) => e.kind === 'inserter' && /delivered|taken out/.test(without((x) => x.id === e.id)))
        expect(alone.length).toBeGreaterThan(5)
    })
})

describe('poles', () => {
    it('bridges a gap wider than one wire with the fewest poles', () => {
        const l = new Layout()
        const pole = GAME.poles['medium-electric-pole']
        for (const x of [0, 40]) l.add({ name: 'assembling-machine-3', kind: 'machine', x, y: 0, w: 3, h: 3, dir: N })
        const area = { x0: 0, y0: 0, x1: 42, y1: 3 }
        const { poles, unpowered } = coverPoles(l, pole, area)
        expect(unpowered).toEqual([])
        const res = connectPoles(l, pole, poles, area)
        expect(res.disconnected).toBe(false)
        expect(res.wires).toHaveLength(res.poles.length - 1)
        const gap = Math.abs(poles[0].x - poles[1].x)
        expect(res.poles.length - 2).toBeLessThanOrEqual(Math.ceil(gap / Math.floor(pole.wire)))
    })
})
