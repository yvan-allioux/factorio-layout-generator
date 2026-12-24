/// <reference lib="webworker" />
import { gameFor } from '../data/game.ts'
import type { BlueprintJson } from '../engine/blueprint.ts'
import { type GenerateResult, type Seed, failure, generate } from '../engine/generate.ts'
import type { Ent } from '../engine/grid.ts'
import type { Settings } from '../engine/settings.ts'

export interface WorkerRequest {
    id: number
    settings: Settings
    /** result to go on from, found with the same settings */
    seed?: Seed
}

export interface WorkerResponse {
    id: number
    /** found on the way: the search goes on and more will follow */
    partial: boolean
    ok: boolean
    error?: string
    warnings: string[]
    validation: string[]
    /** compute time when it came in, set by the pool */
    ms: number
    belt?: string
    stats?: { width: number; height: number; entities: number; wiring: number; counts: Record<string, number> }
    columns?: number
    blockCount: number
    /** recipes given several blocks because one belt could not serve them */
    split: { recipe: string; blocks: number }[]
    copies: number
    copyStep?: number
    machines: { recipe: string; machine: string; exact: number; count: number }[]
    built: { recipe: string; machine: string; count: number }[]
    raw: { item: string; rate: number }[]
    inputs: { item: string; x: number; y: number; rate: number; dir: number; tile: number }[]
    outputs: { x: number; y: number; item: string; dir: number; tile: number }[]
    ents: Ent[]
    wires: [number, number][]
    origin: { x: number; y: number }
    /** size of the frame of the pinned tiles, drawn with its tile numbers */
    frame?: { w: number; h: number }
    /** not encoded yet: that is asynchronous, which a running search leaves no room for */
    blueprint?: BlueprintJson
    seed?: Seed
}

const splitRecipes = (ids: string[]) =>
    [...new Set(ids)].map((recipe) => ({ recipe, blocks: ids.filter((i) => i === recipe).length })).filter((s) => s.blocks > 1)

const post = (r: WorkerResponse) => (self as unknown as Worker).postMessage(r)

function response(id: number, r: GenerateResult, partial: boolean): WorkerResponse {
    const b = r.layout?.bounds()
    return {
        id,
        partial,
        ok: r.ok,
        error: r.error,
        warnings: r.warnings,
        validation: r.validation,
        ms: 0,
        belt: r.belt?.belt,
        stats: r.stats,
        columns: r.columns,
        blockCount: r.blocks.length,
        split: splitRecipes(r.blocks.map((b) => b.spec.main.recipe.id)),
        copies: r.copies,
        copyStep: r.copyStep,
        machines: r.machines,
        built: r.built,
        raw: r.solution ? [...r.solution.raw].map(([item, rate]) => ({ item, rate: rate.toNumber() })) : [],
        inputs: r.inputs,
        outputs: r.outputs ?? [],
        ents: r.layout ? [...r.layout.ents.values()] : [],
        wires: r.wires,
        origin: r.frame ? { x: r.frame.x, y: r.frame.y } : b ? { x: b.x0, y: b.y0 } : { x: 0, y: 0 },
        frame: r.frame ? { w: r.frame.w, h: r.frame.h } : undefined,
        blueprint: r.blueprint,
        seed: r.seed,
    }
}

self.onmessage = (ev: MessageEvent<WorkerRequest>) => {
    const { id, settings, seed } = ev.data
    try {
        // Messages leave right away, even though the search never gives control back.
        post(response(id, generate(settings, gameFor(settings.spaceAge), { seed, onResult: (r) => post(response(id, r, true)) }), false))
    } catch (e) {
        post(response(id, failure((e as Error).message), false))
    }
}
