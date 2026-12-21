import { resultScore } from '../engine/generate.ts'
import type { Settings } from '../engine/settings.ts'
import type { WorkerRequest, WorkerResponse } from './worker.ts'

/** Most searches run at once; more of them mostly find the same layouts. */
const MAX_THREADS = 8

export const defaultThreads = () => Math.max(1, Math.min(MAX_THREADS, (navigator.hardwareConcurrency || 2) - 1))

interface Slot {
    worker: Worker
    busy: boolean
}

export interface PoolUpdate {
    /** best result so far; unset while nothing has succeeded and searches are still running */
    best?: WorkerResponse
    /** whether `best` is new since the last update */
    changed: boolean
    finished: number
    total: number
}

/**
 * Runs several searches of the same blueprint side by side, each from a different starting
 * arrangement, and reports the best one as results come in. The first is the plain search,
 * which stops as soon as it cannot improve; the others go on until the time limit.
 */
export class SearchPool {
    private slots: Slot[] = []
    private request = 0
    private best?: WorkerResponse
    private finished = 0
    private total = 0
    private settings?: Settings
    private onUpdate: (u: PoolUpdate) => void

    constructor(onUpdate: (u: PoolUpdate) => void) {
        this.onUpdate = onUpdate
    }

    run(settings: Settings, threads: number) {
        this.stop()
        this.request++
        this.best = undefined
        this.finished = 0
        this.settings = settings
        // Nothing to rearrange in a single column.
        this.total = settings.reorder && settings.arrangement !== 'column' ? Math.max(1, Math.min(MAX_THREADS, threads)) : 1
        for (let variant = 0; variant < this.total; variant++) {
            const slot = (this.slots[variant] ??= this.spawn())
            slot.busy = true
            const msg: WorkerRequest = { id: this.request, settings: { ...settings, variant } }
            slot.worker.postMessage(msg)
        }
    }

    /** A search can run for a minute, and a worker cannot be interrupted: busy ones are replaced. */
    stop() {
        this.slots = this.slots.filter((s) => {
            if (s.busy) s.worker.terminate()
            return !s.busy
        })
    }

    private spawn(): Slot {
        const slot: Slot = { worker: new Worker(new URL('./worker.ts', import.meta.url), { type: 'module' }), busy: false }
        slot.worker.onmessage = (ev: MessageEvent<WorkerResponse>) => {
            slot.busy = false
            if (ev.data.id === this.request) this.receive(ev.data)
        }
        return slot
    }

    private receive(r: WorkerResponse) {
        this.finished++
        const score = (x: WorkerResponse) => resultScore(this.settings!, x)
        const better = !this.best || (r.ok && !this.best.ok) || score(r) < score(this.best)
        if (better) this.best = r
        // One or two blocks leave nothing to explore: the other searches would find the same.
        if (r.ok && r.blockCount <= 2 && this.finished < this.total) {
            this.stop()
            this.finished = this.total
        }
        const done = this.finished >= this.total
        this.onUpdate({ best: this.best?.ok || done ? this.best : undefined, changed: better, finished: this.finished, total: this.total })
    }
}
