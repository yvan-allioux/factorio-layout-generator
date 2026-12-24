import base from './game-base.json' with { type: 'json' }
import spaceAge from './game.json' with { type: 'json' }
import type { GameData } from './types.ts'

const SPACE_AGE = spaceAge as unknown as GameData
const BASE = base as unknown as GameData

/** Recipes, items and machines with the Space Age expansion or without it: some recipes differ. */
export const gameFor = (dlc: boolean) => (dlc ? SPACE_AGE : BASE)

/** The game the page is set to; the engine takes its data as an argument instead. */
export let GAME = SPACE_AGE
export const useGame = (dlc: boolean) => void (GAME = gameFor(dlc))
