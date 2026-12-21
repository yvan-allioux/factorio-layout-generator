import { describe, expect, it } from 'vitest'
import { GAME } from '../src/data/game.ts'
import { defaultSettings } from '../src/engine/settings.ts'
import { solve } from '../src/engine/solve.ts'

const machines = (target: string, rate: number) => {
    const sol = solve(defaultSettings(target, rate), GAME)
    return Object.fromEntries([...sol.nodes].map(([id, n]) => [id, n.machines.toString()]))
}

describe('solve', () => {
    it('advanced circuit 1/s with assembler 3 and chemical plant', () => {
        expect(machines('advanced-circuit', 1)).toEqual({
            'advanced-circuit': '24/5',
            'electronic-circuit': '4/5',
            'copper-cable': '2',
            'plastic-bar': '1',
        })
        const sol = solve(defaultSettings('advanced-circuit', 1), GAME)
        expect(sol.raw.get('copper-plate')?.toString()).toBe('5')
        expect(sol.raw.get('iron-plate')?.toString()).toBe('2')
        expect(sol.raw.get('petroleum-gas')?.toString()).toBe('20')
        expect(sol.raw.get('coal')?.toString()).toBe('1')
    })

    it('orders producers before consumers', () => {
        const ids = [...solve(defaultSettings('processing-unit', 1), GAME).nodes.keys()]
        expect(ids.indexOf('copper-cable')).toBeLessThan(ids.indexOf('electronic-circuit'))
        expect(ids.indexOf('sulfuric-acid')).toBeLessThan(ids.indexOf('processing-unit'))
        expect(ids.at(-1)).toBe('processing-unit')
    })

    it('records one flow per producer/consumer edge', () => {
        const sol = solve(defaultSettings('advanced-circuit', 1), GAME)
        const cable = sol.flows.filter((f) => f.item === 'copper-cable')
        expect(cable.map((f) => [f.to, f.rate.toString()]).sort()).toEqual([
            ['advanced-circuit', '4'],
            ['electronic-circuit', '6'],
        ])
        expect(sol.flows.find((f) => f.to === null)?.item).toBe('advanced-circuit')
    })

    it('sulfur needs water and petroleum gas, both raw', () => {
        const sol = solve(defaultSettings('sulfur', 2), GAME)
        expect(sol.nodes.get('sulfur')?.machines.toString()).toBe('1')
        expect(sol.raw.get('water')?.toString()).toBe('30')
        expect(sol.raw.get('petroleum-gas')?.toString()).toBe('30')
    })
})
