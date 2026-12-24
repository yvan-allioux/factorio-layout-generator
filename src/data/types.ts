export interface ItemData {
    id: string
    name: string
    fluid: boolean
    /** top-left pixel of the 64x64 icon in GameData.atlas */
    icon?: [number, number]
    color?: string
    category: string
    row: number
    order: number
}

export interface RecipeIO {
    id: string
    amount: number
    fluid: boolean
}

export interface RecipeData {
    id: string
    name: string
    time: number
    producers: string[]
    /** ordered as in the game, which decides fluid box assignment */
    in: RecipeIO[]
    out: RecipeIO[]
    /** productivity modules are refused; a machine's built-in productivity still applies */
    noProductivity?: true
}

export interface FluidConn {
    /** connection tile offset from the machine center, for direction north */
    x: number
    y: number
    /** side the connection faces (0 N, 4 E, 8 S, 12 W) */
    dir: number
}

export interface FluidBoxData {
    type: 'input' | 'output' | 'input-output'
    conns: FluidConn[]
}

export interface MachineData {
    id: string
    name: string
    type: string
    size: number
    speed: number
    /** module slots */
    modules: number
    /** built-in productivity bonus, 0.5 for +50 % */
    baseProductivity: number
    fluidBoxes: FluidBoxData[]
}

export interface BeltTier {
    belt: string
    underground: string
    splitter: string
    /** items/s on a full belt, both lanes */
    speed: number
    /** max tile distance between underground entrance and exit */
    ugMax: number
}

export interface InserterData {
    id: string
    /** revolutions per tick */
    rotation: number
    pickup: [number, number]
    drop: [number, number]
    bulk: boolean
}

export interface PoleData {
    id: string
    size: number
    supply: number
    wire: number
}

/** Effect arrays are indexed like GameData.qualities, normal first. */
export interface ModuleData {
    id: string
    name: string
    speed: number[]
    productivity: number[]
}

export interface BeaconData {
    id: string
    size: number
    /** tiles covered beyond each edge */
    range: number
    modules: number
    effectivity: number[]
    /** strength per beacon when n of them reach a machine, profile[n - 1] */
    profile: number[]
}

export interface QualityData {
    id: string
    name: string
    level: number
}

export interface GameData {
    /** game version the recipes come from */
    version: string
    /** icon atlas in public/ that the item icons point into */
    atlas: string
    categories: { id: string; name: string }[]
    items: Record<string, ItemData>
    recipes: Record<string, RecipeData>
    machines: Record<string, MachineData>
    belts: BeltTier[]
    inserters: Record<string, InserterData>
    poles: Record<string, PoleData>
    modules: Record<string, ModuleData>
    beacon: BeaconData
    qualities: QualityData[]
    ptgMax: number
}
