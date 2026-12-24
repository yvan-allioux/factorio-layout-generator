import { GAME } from '../src/data/game.ts'
import { type GenerateResult, generate } from '../src/engine/generate.ts'
import { DIRS, DX, DY, isHorizontal, opposite } from '../src/engine/geom.ts'
import type { Ent } from '../src/engine/grid.ts'
import { type Settings, defaultSettings } from '../src/engine/settings.ts'

/**
 * Default settings with the search counted in router steps instead of seconds, so results do
 * not depend on the machine or on what else it is doing.
 */
export const settings = (target: string, rate: number, extra: Partial<Settings> = {}): Settings => {
    const s = { ...defaultSettings(target, rate), workLimit: 600_000, ...extra }
    return { ...s, raw: s.raw.filter((r) => r !== target) }
}

export const make = (target: string, rate: number, extra: Partial<Settings> = {}): GenerateResult => generate(settings(target, rate, extra), GAME)

export const area = (r: GenerateResult) => r.stats!.width * r.stats!.height
export const side = (r: GenerateResult) => Math.max(r.stats!.width, r.stats!.height)
export const builtOf = (r: GenerateResult, recipe: string) => r.built.filter((b) => b.recipe === recipe).reduce((a, b) => a + b.count, 0)

/**
 * Belts and pipes on which a block collects a product, but from which none of the marked
 * outputs can be reached: follows belts, undergrounds and pipes back from the outputs.
 * Coordinates are those of the finished layout.
 */
export function lostProducts(r: GenerateResult): string[] {
    const L = r.layout!
    const b = L.bounds()
    const origin = r.frame ?? { x: b.x0, y: b.y0 }
    const seen = new Set<number>()
    for (const o of r.outputs!) {
        const start = L.at(o.x + origin.x, o.y + origin.y)
        if (start?.item !== o.item) return [`${o.item} does not reach its output`]
        const queue = [start]
        for (const e of queue) {
            if (seen.has(e.id) || e.item !== o.item) continue
            seen.add(e.id)
            const back = e.kind === 'ug' && e.ugType === 'output' ? opposite(e.dir) : e.kind === 'ptg' ? opposite(e.dir) : undefined
            if (back !== undefined)
                for (let k = 1; k <= 11; k++) {
                    const p = L.at(e.x + DX[back] * k, e.y + DY[back] * k)
                    // Undergrounds going across are passed over.
                    if (p?.kind !== e.kind || isHorizontal(p.dir) !== isHorizontal(e.dir)) continue
                    queue.push(p)
                    break
                }
            if (e.kind === 'pipe') for (const d of DIRS) queue.push(...[L.at(e.x + DX[d], e.y + DY[d])].filter((p) => p !== undefined && (p.kind === 'pipe' || (p.kind === 'ptg' && p.dir === opposite(d)))) as Ent[])
            else if (e.kind === 'ptg') queue.push(...[L.at(e.x + DX[e.dir], e.y + DY[e.dir])].filter((p) => p !== undefined && (p.kind === 'pipe' || (p.kind === 'ptg' && p.dir === opposite(e.dir)))) as Ent[])
            else queue.push(...L.feeders(e.x, e.y))
        }
    }
    const finals = new Map(r.blocks.filter((x) => x.finalRow !== undefined).map((x) => [x.id, [...x.spec.mainOut, ...x.spec.mainFluidOut][0].id]))
    return [...L.ents.values()]
        .filter((e) => finals.get(e.owner ?? '') === e.item && (e.kind === 'pipe' || e.track === 'out') && !seen.has(e.id))
        .map((e) => `${e.item} at ${e.x},${e.y}`)
}

export const CASES: [string, number][] = [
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
