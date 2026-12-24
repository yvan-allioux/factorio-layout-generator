import { type Seed, resultScore } from '../engine/generate.ts'
import type { Settings } from '../engine/settings.ts'
import type { WorkerRequest, WorkerResponse } from './worker.ts'

/** Most searches run at once; more of them mostly find the same layouts. */
const MAX_THREADS = 8

export const defaultThreads = () => Math.max(1, Math.min(MAX_THREADS, (navigator.hardwareConcurrency || 2) - 1))

const clampThreads = (n: number) => Math.max(1, Math.min(MAX_THREADS, n))

interface Slot {
    worker: Worker
    busy: boolean
}

export interface PoolUpdate {
    /** best result so far; unset while nothing has succeeded and searches are still running */
    best?: WorkerResponse
    /** whether `best` is new since the last update */
    changed: boolean
    /** of `best`, lower is better; infinite when it has errors */
    score: number
    finished: number
    total: number
    /** ended by stop() rather than by the searches themselves */
    stopped: boolean
}

/**
 * Runs several searches of the same blueprint side by side, each from a different starting
 * arrangement, and reports the best one as results come in, those of unfinished searches
 * included. That is what lets stop() keep the best so far, and resume() go on from there.
 */
export class SearchPool {
    private slots: Slot[] = []
    private request = 0
    private best?: WorkerResponse
    /** best result of each search: they go on from their own, which keeps them apart */
    private own: (WorkerResponse | undefined)[] = []
    private finished = 0
    private total = 0
    private settings?: Settings
    /** times the search was taken up again, so that each time tries something new */
    private round = 0
    private started = 0
    /** compute time of the earlier rounds, in ms */
    private spent = 0
    private onUpdate: (u: PoolUpdate) => void

    constructor(onUpdate: (u: PoolUpdate) => void) {
        this.onUpdate = onUpdate
    }

    run(settings: Settings, threads: number) {
        this.cancel()
        // The form goes on changing its settings; the results belong to these.
        this.settings = structuredClone(settings)
        this.round = 0
        this.spent = 0
        // Nothing to rearrange in a single column.
        this.start(settings.timeLimit, settings.reorder && settings.arrangement !== 'column' ? clampThreads(threads) : 1)
    }

    /** Whether there is a layout to go on from. */
    get resumable() {
        return !this.running && !!this.best?.seed
    }

    get running() {
        return this.finished < this.total
    }

    /** Compute time so far in ms, earlier rounds included. */
    get elapsed() {
        return this.spent + (this.running ? performance.now() - this.started : 0)
    }

    private get bestScore() {
        return this.best ? this.score(this.best) : Infinity
    }

    /** Goes on from the results so far for some more seconds, with the same settings. */
    resume(seconds: number, threads: number) {
        if (!this.resumable) return
        this.round++
        this.own = Array.from({ length: clampThreads(threads) }, (_, i) => this.own[i] ?? this.best)
        this.start(
            seconds,
            this.own.length,
            this.own.map((r) => r?.seed),
        )
    }

    /** Ends the search now and reports the best result so far, if there is one. */
    stop() {
        if (!this.running) return
        this.halt()
        this.onUpdate({ best: this.best, changed: false, score: this.bestScore, finished: this.finished, total: this.total, stopped: true })
    }

    /** Drops the search and its results without a word. */
    cancel() {
        this.halt()
        this.best = undefined
        this.own = []
    }

    private start(seconds: number, total: number, seeds: (Seed | undefined)[] = []) {
        this.request++
        this.finished = 0
        this.total = total
        this.started = performance.now()
        for (let i = 0; i < total; i++) {
            const slot = (this.slots[i] ??= this.spawn(i))
            slot.busy = true
            const settings = { ...this.settings!, timeLimit: seconds, variant: this.round * MAX_THREADS + i }
            slot.worker.postMessage({ id: this.request, settings, seed: seeds[i] } satisfies WorkerRequest)
        }
    }

    /** A search can run for minutes, and a worker cannot be interrupted: busy ones are replaced. */
    private halt() {
        // Messages already on their way are not wanted either.
        this.request++
        if (this.running) this.end()
        this.finished = this.total
        this.slots.forEach((s, i) => {
            if (!s.busy) return
            s.worker.terminate()
            delete this.slots[i]
        })
    }

    private end() {
        this.spent += performance.now() - this.started
    }

    private spawn(i: number): Slot {
        const slot: Slot = { worker: new Worker(new URL('./worker.ts', import.meta.url), { type: 'module' }), busy: false }
        slot.worker.onmessage = (ev: MessageEvent<WorkerResponse>) => {
            if (ev.data.id !== this.request) return
            slot.busy = !!ev.data.partial
            this.receive(ev.data, i)
        }
        return slot
    }

    private receive(r: WorkerResponse, i: number) {
        r.ms = this.spent + performance.now() - this.started
        const improves = (x?: WorkerResponse) => !x || (r.ok && !x.ok) || this.score(r) < this.score(x)
        const changed = improves(this.best)
        if (changed) this.best = r
        if (r.ok && improves(this.own[i])) this.own[i] = r
        if (!r.partial && ++this.finished >= this.total) this.end()
        // One or two blocks leave nothing to explore: the other searches would find the same.
        else if (!r.partial && r.ok && r.blockCount <= 2) this.halt()
        this.onUpdate({ best: this.best?.ok || !this.running ? this.best : undefined, changed, score: this.bestScore, finished: this.finished, total: this.total, stopped: false })
    }

    private score(r: WorkerResponse) {
        return resultScore(this.settings!, r)
    }
}
