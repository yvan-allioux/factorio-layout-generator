import { GAME } from '../src/data/game.ts'
import { type GenerateResult, generate } from '../src/engine/generate.ts'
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
