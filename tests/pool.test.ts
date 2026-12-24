import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { defaultSettings } from '../src/engine/settings.ts'
import { type PoolUpdate, SearchPool } from '../src/ui/pool.ts'
import type { WorkerRequest, WorkerResponse } from '../src/ui/worker.ts'

/** Stands in for the browser's workers: the tests answer in their place. */
class FakeWorker {
    static all: FakeWorker[] = []
    static get alive() {
        return FakeWorker.all.filter((w) => !w.dead)
    }
    onmessage?: (ev: { data: WorkerResponse }) => void
    got: WorkerRequest[] = []
    dead = false
    constructor() {
        FakeWorker.all.push(this)
    }
    postMessage(m: WorkerRequest) {
        this.got.push(m)
    }
    terminate() {
        this.dead = true
    }
    get last() {
        return this.got.at(-1)!
    }
    /** A result `size` tiles wide and high, told apart by its seed. */
    answer(size: number, partial: boolean, extra: Partial<WorkerResponse> = {}, id = this.last.id) {
        const stats = { width: size, height: size, entities: 1, wiring: 0, counts: {} }
        const data = { id, partial, ok: true, validation: [], blockCount: 9, ms: 0, stats, seed: { size }, ...extra }
        this.onmessage!({ data: data as unknown as WorkerResponse })
    }
}

let updates: PoolUpdate[]
let pool: SearchPool
const settings = () => ({ ...defaultSettings('processing-unit', 1), timeLimit: 20 })
const width = () => updates.at(-1)!.best?.stats?.width
const seedOf = (w: FakeWorker) => (w.last.seed as unknown as { size: number } | undefined)?.size

beforeEach(() => {
    vi.stubGlobal('Worker', FakeWorker)
    FakeWorker.all = []
    updates = []
    pool = new SearchPool((u) => updates.push(u))
})
afterEach(() => void vi.unstubAllGlobals())

describe('search pool', () => {
    it('shows better results as they come, before any search ends', () => {
        pool.run(settings(), 3)
        const [a, b] = FakeWorker.all
        expect(FakeWorker.all.map((w) => w.last.settings.variant)).toEqual([0, 1, 2])
        a.answer(50, true)
        expect([width(), updates.at(-1)!.finished]).toEqual([50, 0])
        b.answer(60, true)
        expect([width(), updates.at(-1)!.changed]).toEqual([50, false])
        b.answer(40, false)
        expect([width(), updates.at(-1)!.finished, pool.running]).toEqual([40, 1, true])
        expect(updates.map((u) => u.score)).toEqual([...updates.map((u) => u.score)].sort((x, y) => y - x))
        expect(pool.elapsed).toBeGreaterThan(0)
    })

    it('stops with the best so far and takes nothing more in', () => {
        pool.run(settings(), 2)
        const [a, b] = FakeWorker.all
        a.answer(50, true)
        b.answer(45, true)
        pool.stop()
        expect(updates.at(-1)).toMatchObject({ stopped: true, finished: 2, total: 2 })
        expect(width()).toBe(45)
        expect(FakeWorker.alive).toEqual([])
        const n = updates.length
        a.answer(10, false)
        expect(updates.length).toBe(n)
        pool.stop()
        expect(updates.length).toBe(n)
    })

    it('has nothing to go on from when it is stopped before a first result', () => {
        pool.run(settings(), 2)
        pool.stop()
        expect(updates.at(-1)).toMatchObject({ stopped: true, best: undefined })
        expect(pool.resumable).toBe(false)
    })

    it('goes on from the result of each search, or from the best where there is none', () => {
        pool.run(settings(), 3)
        const [a, b] = FakeWorker.all
        a.answer(50, true)
        b.answer(45, true)
        b.answer(47, true)
        expect(pool.resumable).toBe(false)
        pool.stop()
        expect(pool.resumable).toBe(true)
        pool.resume(60, 3)
        const again = FakeWorker.alive
        expect(again.map(seedOf)).toEqual([50, 45, 45])
        expect(again.map((w) => w.last.settings.timeLimit)).toEqual([60, 60, 60])
        // Other variants than the first time, or they would try the same things again.
        expect(again.map((w) => w.last.settings.variant)).toEqual([8, 9, 10])
        again[0].answer(48, false)
        expect(width()).toBe(45)
        again[1].answer(44, false)
        again[2].answer(46, false)
        expect([width(), pool.running, updates.at(-1)!.stopped]).toEqual([44, false, false])
        pool.resume(60, 3)
        expect(FakeWorker.alive.map(seedOf)).toEqual([48, 44, 45])
        expect(FakeWorker.alive[0].last.settings.variant).toBe(16)
    })

    it('keeps idle workers and their settings, whatever the form does meanwhile', () => {
        const s = settings()
        pool.run(s, 2)
        const [a, b] = FakeWorker.all
        a.answer(50, false)
        s.rate = 99
        pool.stop()
        expect([a.dead, b.dead]).toEqual([false, true])
        pool.resume(30, 2)
        expect(FakeWorker.alive.map((w) => w.last.settings.rate)).toEqual([1, 1])
    })

    it('forgets the earlier results when the settings change', () => {
        pool.run(settings(), 2)
        const old = FakeWorker.all[0].last.id
        FakeWorker.all[0].answer(20, true)
        pool.run({ ...settings(), rate: 2 }, 2)
        const n = updates.length
        FakeWorker.alive[0].answer(10, false, {}, old)
        expect(updates.length).toBe(n)
        FakeWorker.alive[0].answer(70, true)
        expect(width()).toBe(70)
    })

    it('ends early on tiny chains, and reports a failure once every search has failed', () => {
        pool.run(settings(), 3)
        FakeWorker.all[1].answer(9, false, { blockCount: 2 })
        expect([pool.running, FakeWorker.alive.length]).toEqual([false, 1])
        pool.run(settings(), 2)
        const fail = { ok: false, error: 'time limit reached', stats: undefined, seed: undefined }
        FakeWorker.alive[0].answer(0, false, fail)
        expect(updates.at(-1)!.best).toBeUndefined()
        FakeWorker.alive[1].answer(0, false, fail)
        expect(updates.at(-1)!.best?.error).toBe('time limit reached')
        expect(pool.resumable).toBe(false)
    })
})
