import raw from './game.json' with { type: 'json' }
import type { GameData } from './types.ts'

export const GAME = raw as unknown as GameData
