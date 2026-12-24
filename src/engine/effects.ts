import type { GameData, MachineData, RecipeData } from '../data/types.ts'
import { Rational } from '../data/rational.ts'
import type { ModuleSetup, Settings } from './settings.ts'

/** What modules, beacons and quality make of one machine on one recipe. */
export interface CraftStats {
    /** crafting speed with n beacons in reach */
    speedWith(n: number): number
    /** output multiplier, 1.5 for +50 % productivity */
    yield: Rational
    module?: { name: string; count: number; quality?: string }
    /** beacon rows asked for */
    beaconRows: 0 | 1 | 2
    beaconModule: { name: string; count: number; quality?: string }
    /** building quality for the blueprint, unset when normal */
    quality?: string
}

/** Effects are whole percents in game. */
const percent = (x: number) => Math.round(x * 100) / 100
const MIN_FACTOR = 0.2
const MAX_PRODUCTIVITY = 3

export const setupOf = (recipe: string, s: Settings): ModuleSetup => s.moduleFor[recipe] ?? s.moduleDefault

/** Whether every slot of `machine` may hold `module` while it crafts `recipe`. */
export function moduleAllowed(module: string, recipe: RecipeData, machine: MachineData, data: GameData): boolean {
    const m = data.modules[module]
    return !!m && machine.modules > 0 && !(recipe.noProductivity && m.productivity[0] > 0)
}

/** Beacons take no productivity modules, and efficiency would not change the layout. */
export const beaconModules = (data: GameData) => Object.values(data.modules).filter((m) => m.speed[0] > 0)

export function craftStats(recipe: RecipeData, machine: MachineData, s: Settings, data: GameData): CraftStats {
    const setup = setupOf(recipe.id, s)
    // Without the expansion there is only normal quality, whatever was chosen with it.
    const best = data.qualities.length - 1
    const mine = Math.min(s.machineQuality, best)
    const ofModules = Math.min(s.moduleQuality, best)
    const { level } = data.qualities[mine]
    const quality = mine > 0 ? data.qualities[mine].id : undefined
    const moduleQuality = ofModules > 0 ? data.qualities[ofModules].id : undefined
    const base = machine.speed * (1 + 0.3 * level)
    const mod = moduleAllowed(setup.module, recipe, machine, data) ? data.modules[setup.module] : undefined
    const own = mod ? mod.speed[ofModules] * machine.modules : 0
    const productivity = machine.baseProductivity + (mod ? mod.productivity[ofModules] * machine.modules : 0)
    const b = data.beacon
    // A machine without module slots (assembling machine 1) ignores beacons too.
    const beaconMod = machine.modules > 0 ? beaconModules(data).find((m) => m.id === setup.beaconModule) : undefined
    const perBeacon = beaconMod ? percent(beaconMod.speed[ofModules] * b.modules * b.effectivity[mine]) : 0
    return {
        speedWith: (n) => {
            const strength = n > 0 ? (b.profile[n - 1] ?? 1 / Math.sqrt(n)) : 0
            return round6(base * Math.max(MIN_FACTOR, 1 + percent(own + n * strength * perBeacon)))
        },
        yield: Rational.from(1 + percent(Math.min(MAX_PRODUCTIVITY, productivity))),
        module: mod && { name: mod.id, count: machine.modules, ...(moduleQuality ? { quality: moduleQuality } : {}) },
        beaconRows: beaconMod ? setup.beacons : 0,
        beaconModule: { name: setup.beaconModule, count: b.modules, ...(moduleQuality ? { quality: moduleQuality } : {}) },
        quality,
    }
}

/** Drops binary noise, so the speed converts to a short exact fraction. */
const round6 = (x: number) => Math.round(x * 1e6) / 1e6
