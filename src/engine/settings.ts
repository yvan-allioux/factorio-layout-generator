import type { GameData, RecipeData } from '../data/types.ts'

export interface Settings {
    /** item to produce */
    target: string
    /** items (or fluid units) per second */
    rate: number
    /** items fed into the blueprint from outside; anything without a usable recipe is raw too */
    raw: string[]
    /** item -> recipe override */
    recipeFor: Record<string, string>
    /** recipe -> machine override */
    machineFor: Record<string, string>
    /** belt tier index into GameData.belts, or 'auto' for the slowest that fits */
    belt: number | 'auto'
    /** inserter used for adjacent pickups; long-handed is always used for reach 2 */
    nearInserter: string
    /** upgrade adjacent inserters to bulk inserters where the near one is too slow */
    allowBulk: boolean
    /** "Inserter capacity bonus" research level, 0-7 */
    inserterResearch: number
    pole: string
    directInsertion: boolean
    /** assembling machine used wherever an assembler is the natural choice */
    assembler: string
    /** edge the raw inputs come in from; the product leaves on the opposite edge */
    inputSide: Side
    /** blocks in one tall column, one wide row, several columns to stay close to square, or a size limit */
    arrangement: Arrangement
    /** custom arrangement: the blueprint side that is fixed, in tiles; the other one follows */
    custom: { axis: 'width' | 'height'; size: number }
    /**
     * Seconds the layout search may spend. 2D and Custom try more shapes while time is left;
     * one attempt always runs and the single-column fallback is never cut short.
     */
    timeLimit: number
    /**
     * Raw item -> tiles of the input edge its belts must enter at, 1-based, counted from the
     * left (inputs on N or S) or from the top (inputs on W or E), so the blueprint lines up
     * with a main bus. One tile per belt; a fluid takes the first one.
     */
    pins: Record<string, number[]>
    /** pins are kept while switched off, so they come back with the setting */
    pinsOn: boolean
    /**
     * When even the chosen belt is too slow, build the whole chain several times at a
     * fraction of the rate, side by side along the input edge, and join the products.
     */
    parallel: boolean
    /** spend the time left after tightening on moving blocks between and within columns */
    reorder: boolean
}

export const TIME_LIMIT_MIN = 1
export const TIME_LIMIT_MAX = 120

/** The time limit in seconds, clamped to the supported range. */
export const timeLimitSeconds = (s: Settings) => Math.min(TIME_LIMIT_MAX, Math.max(TIME_LIMIT_MIN, s.timeLimit || 5))

export type Arrangement = 'column' | 'row' | 'grid' | 'custom'

export type Side = 'N' | 'E' | 'S' | 'W'

export const ASSEMBLERS = ['assembling-machine-1', 'assembling-machine-2', 'assembling-machine-3']

export const DEFAULT_RAW = [
    'iron-plate',
    'copper-plate',
    'steel-plate',
    'stone-brick',
    'coal',
    'stone',
    'water',
    'heavy-oil',
    'light-oil',
    'petroleum-gas',
    'tungsten-plate',
    'holmium-plate',
    'lithium-plate',
    'carbon',
    'ice',
    'calcite',
]

// Preferred machine when several can craft a recipe: the fastest common vanilla machine
// first, Space Age specialists after, so a fresh 2.0 save can build the result.
export const MACHINE_RANK = [
    'assembling-machine-3',
    'chemical-plant',
    'electric-furnace',
    'centrifuge',
    'electromagnetic-plant',
    'biochamber',
    'foundry',
    'cryogenic-plant',
    'assembling-machine-2',
    'assembling-machine-1',
]

export function defaultSettings(target = 'electronic-circuit', rate = 1): Settings {
    return {
        target,
        rate,
        raw: [...DEFAULT_RAW],
        recipeFor: {},
        machineFor: {},
        belt: 'auto',
        nearInserter: 'fast-inserter',
        allowBulk: true,
        inserterResearch: 2,
        pole: 'medium-electric-pole',
        directInsertion: true,
        assembler: 'assembling-machine-3',
        inputSide: 'W',
        arrangement: 'grid',
        custom: { axis: 'width', size: 60 },
        timeLimit: 5,
        pins: {},
        pinsOn: false,
        parallel: true,
        reorder: true,
    }
}

/** Single-product recipes that make `item`, best candidate first. */
export function recipesFor(item: string, data: GameData): RecipeData[] {
    const all = Object.values(data.recipes).filter(
        (r) => r.out.length === 1 && r.out[0].id === item && !r.in.some((i) => i.id === item),
    )
    return all.sort((a, b) => score(a) - score(b))

    function score(r: RecipeData): number {
        // Same-named recipe is the canonical one; casting/recycling variants come later.
        if (r.id === item) return 0
        const best = Math.min(...r.producers.map((p) => rank(p)))
        return 10 + best
    }
}

// Hand sizes per "Inserter capacity bonus" level in 2.0: non-bulk inserters gain +1 at
// levels 2 and 7, bulk inserters grow from 2 to 12.
const BULK_STACK = [2, 3, 4, 5, 6, 8, 10, 12]
export function handSize(bulk: boolean, research: number): number {
    const r = Math.max(0, Math.min(7, Math.round(research)))
    if (bulk) return BULK_STACK[r]
    return 1 + (r >= 2 ? 1 : 0) + (r >= 7 ? 1 : 0)
}

// Order tried when a machine cannot fit its inserters: slower machines of the same
// family first, so a recipe stays on vanilla machines when possible.
export const FALLBACK_RANK = [
    'assembling-machine-3',
    'assembling-machine-2',
    'assembling-machine-1',
    'chemical-plant',
    'electric-furnace',
    'centrifuge',
    'electromagnetic-plant',
    'biochamber',
    'foundry',
    'cryogenic-plant',
]

export function rank(machine: string): number {
    const i = MACHINE_RANK.indexOf(machine)
    return i < 0 ? 99 : i
}

export function recipeOf(item: string, s: Settings, data: GameData): RecipeData | undefined {
    if (s.raw.includes(item) && item !== s.target) return undefined
    const forced = s.recipeFor[item]
    if (forced && data.recipes[forced]) return data.recipes[forced]
    return recipesFor(item, data)[0]
}

export function machineOf(recipe: RecipeData, s: Settings): string {
    const forced = s.machineFor[recipe.id]
    if (forced && recipe.producers.includes(forced)) return forced
    const best = [...recipe.producers].sort((a, b) => rank(a) - rank(b))[0]
    // The default assembler replaces whichever assembler tier would have been picked; a
    // recipe it cannot craft (fluids on tier 1) keeps the ranked choice.
    if (ASSEMBLERS.includes(best) && s.assembler && recipe.producers.includes(s.assembler)) return s.assembler
    return best
}
