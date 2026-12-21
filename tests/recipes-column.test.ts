import { describe, expect, it } from 'vitest'
import { CASES, make } from './util.ts'

// One file per arrangement: vitest runs files side by side.
describe('column arrangement', () => {
    it.each(CASES)('%s at %s/s routes, validates and powers everything', (target, rate) => {
        const r = make(target, rate, { arrangement: 'column' })
        expect(r.error).toBeUndefined()
        expect(r.ok).toBe(true)
        expect(r.validation).toEqual([])
        expect(r.warnings.filter((w) => /power|electric network/.test(w))).toEqual([])
    })
})
