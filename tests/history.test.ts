import { describe, expect, it } from 'vitest'
import { change, clock, stairs, stepAt, ticks, timeTicks } from '../src/ui/history.ts'

describe('improvement charts', () => {
    it('labels a range with two or three round values that take it in', () => {
        expect(ticks(1216, 1584)).toEqual([1200, 1400, 1600])
        for (const [lo, hi] of [[578, 650], [596, 601], [82.4, 100], [100, 100], [35, 35], [12, 13], [990, 1010], [1, 9999], [0.4, 0.5]]) {
            const t = ticks(lo, hi)
            expect(t.length, `${lo}-${hi}`).toBeGreaterThanOrEqual(2)
            expect(t.length, `${lo}-${hi}`).toBeLessThanOrEqual(3)
            expect(t[0]).toBeLessThanOrEqual(lo)
            expect(t.at(-1)).toBeGreaterThanOrEqual(hi)
            expect(t.at(-1)! - t[0], `${lo}-${hi}`).toBeGreaterThan(0)
        }
    })

    it('keeps the time axis readable from one second to an hour', () => {
        expect(timeTicks(5)).toEqual([0, 2, 4])
        for (const end of [0.2, 1, 3, 7.5, 20, 60, 125, 600, 3500]) {
            const t = timeTicks(end)
            expect(t[0]).toBe(0)
            expect(t.length, `${end}`).toBeLessThanOrEqual(4)
            expect(t.at(-1)).toBeLessThanOrEqual(end)
        }
        expect([0, 0.5, 60, 120, 150].map(clock)).toEqual(['0 s', '0.5 s', '60 s', '2 min', '2 min 30 s'])
    })

    it('holds each value until the next one, up to now', () => {
        expect(stairs([{ x: 0, y: 1 }, { x: 5, y: 4 }], 9)).toBe('M0.0 1.0H5.0V4.0H9.0')
        const steps = [10, 20, 30].map((t) => ({ t, width: 1, height: 1, entities: 1, score: 1 }))
        expect([0, 10, 19, 20, 99].map((t) => stepAt(steps, t))).toEqual([0, 0, 0, 1, 2])
    })

    it('writes changes with their sign', () => {
        expect([change(200, 150), change(100, 112.5), change(100, 100.01)]).toEqual(['−25 %', '+12.5 %', '±0 %'])
    })
})
