import type { GameData, RecipeData } from '../data/types.ts'

/** Modules and beacons of one recipe; the same module goes in every slot. */
export interface ModuleSetup {
    /** module id, or '' for empty slots */
    module: string
    /** beacon rows: none, on one long side of the machines, or on both */
    beacons: 0 | 1 | 2
    /** module id in every beacon slot */
    beaconModule: string
}

/** What to do when even the chosen belt cannot carry a flow. */
export type Saturated = 'auto' | 'split' | 'copies' | 'off'

/** Something the blueprint delivers, in items (or fluid units) per second. */
export interface Product {
    item: string
    rate: number
}

export interface Settings {
    /** with the Space Age expansion; the caller picks the game data to match, see gameFor */
    spaceAge: boolean
    /** item to produce */
    target: string
    /** items (or fluid units) per second */
    rate: number
    /** other items made by the same blueprint, sharing the intermediates of the first one */
    extras: Product[]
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
     * Product -> tiles of the output edge its belts must leave at, counted the same way. One tile
     * is enough when its belts fit on one; with copies, tiles count along the whole blueprint.
     */
    outs: Record<string, number[]>
    /** like pinsOn, for outs */
    outsOn: boolean
    /**
     * When even the chosen belt is too slow. `split`: only the overloaded recipes get several
     * blocks, each with its own belts. `copies`: the whole chain is built several times at a
     * fraction of the rate, side by side along the input edge. `auto`: both, half the time
     * each, and the smaller blueprint wins. `off`: report the belt as too slow.
     */
    saturated: Saturated
    /** modules of every recipe without an entry of its own in moduleFor */
    moduleDefault: ModuleSetup
    /** recipe -> its own modules and beacons */
    moduleFor: Record<string, ModuleSetup>
    /** quality of machines and beacons, index into GameData.qualities */
    machineQuality: number
    /** quality of modules, index into GameData.qualities */
    moduleQuality: number
    /** spend the time left after tightening on moving blocks between and within columns */
    reorder: boolean
    /** make the blueprint as small as it gets, whatever belts and entities that takes */
    sizeOnly: boolean
    /**
     * Search effort in router steps. When set it replaces the clock, so the same settings give
     * the same blueprint on any machine; used by the tests and for comparisons.
     */
    workLimit?: number
    /**
     * Which layouts the search explores: 0 is the plain search, others start from a different
     * block order and keep trying random rearrangements. The UI runs several at once.
     */
    variant?: number
}

export const TIME_LIMIT_MIN = 1
export const TIME_LIMIT_MAX = 600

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
        spaceAge: true,
        target,
        rate,
        extras: [],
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
        outs: {},
        outsOn: false,
        saturated: 'auto',
        moduleDefault: { module: '', beacons: 0, beaconModule: 'speed-module' },
        moduleFor: {},
        machineQuality: 0,
        moduleQuality: 0,
        reorder: true,
        sizeOnly: false,
    }
}

const recipeCache = new WeakMap<GameData, Map<string, RecipeData[]>>()

/** Single-product recipes that make `item`, best candidate first. */
export function recipesFor(item: string, data: GameData): readonly RecipeData[] {
    let cache = recipeCache.get(data)
    if (!cache) recipeCache.set(data, (cache = new Map()))
    let list = cache.get(item)
    if (!list) cache.set(item, (list = findRecipes(item, data)))
    return list
}

/** Usual recipe of an item where it does not bear the item's name. */
const MAIN_RECIPE: Record<string, string> = { 'molten-iron': 'iron-ore-melting', 'molten-copper': 'copper-ore-melting' }

function findRecipes(item: string, data: GameData): RecipeData[] {
    const all = Object.values(data.recipes).filter(
        (r) => r.out.length === 1 && r.out[0].id === item && !r.in.some((i) => i.id === item),
    )
    return all.sort((a, b) => score(a) - score(b))

    function score(r: RecipeData): number {
        // Same-named recipe is the canonical one; casting/recycling variants come later.
        if (r.id === (MAIN_RECIPE[item] ?? item)) return 0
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

/** Everything the blueprint delivers, the main product first; an item given twice adds up. */
export function productsOf(s: Settings): Product[] {
    const rates = new Map([[s.target, s.rate]])
    for (const p of s.extras) if (p.rate > 0) rates.set(p.item, (rates.get(p.item) ?? 0) + p.rate)
    return [...rates].map(([item, rate]) => ({ item, rate }))
}

export function recipeOf(item: string, s: Settings, data: GameData): RecipeData | undefined {
    if (s.raw.includes(item) && !productsOf(s).some((p) => p.item === item)) return undefined
    const list = recipesFor(item, data)
    return list.find((r) => r.id === s.recipeFor[item]) ?? list[0]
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
