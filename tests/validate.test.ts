import { describe, expect, it } from 'vitest'
import { E, N, S } from '../src/engine/geom.ts'
import { Layout } from '../src/engine/grid.ts'
import { validate } from '../src/engine/validate.ts'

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
