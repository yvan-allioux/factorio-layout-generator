import { GAME } from '../data/game.ts'

const atlases = new Map<string, HTMLImageElement>()
const listeners: (() => void)[] = []

const atlasUrl = () => `${import.meta.env.BASE_URL}${GAME.atlas}`

/** Icon sheet of the current game, unless it is still loading: listeners hear when it is there. */
export function atlas(): HTMLImageElement | undefined {
    const url = atlasUrl()
    let img = atlases.get(url)
    if (!img) {
        atlases.set(url, (img = new Image()))
        img.onload = () => listeners.forEach((f) => f())
        img.src = url
    }
    return img.naturalWidth ? img : undefined
}

/** Runs `f` each time an icon sheet has loaded. */
export const onAtlas = (f: () => void) => void listeners.push(f)

/** Inline style that crops one 64px icon out of the atlas at `size` px. */
export function iconStyle(id: string, size: number): string {
    const it = GAME.items[GAME.recipes[id]?.out[0]?.id ?? id] ?? GAME.items[id]
    const sheet = atlas()
    if (!it?.icon || !sheet) return ''
    const k = size / 64
    return `background-image:url(${atlasUrl()});background-size:${sheet.naturalWidth * k}px ${sheet.naturalHeight * k}px;background-position:-${it.icon[0] * k}px -${it.icon[1] * k}px`
}

export const iconHtml = (id: string, size = 20, cls = 'icon') =>
    `<span class="${cls}" style="width:${size}px;height:${size}px;${iconStyle(id, size)}"></span>`
