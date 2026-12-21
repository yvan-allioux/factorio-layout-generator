import { GAME } from '../data/game.ts'

export const ATLAS_URL = `${import.meta.env.BASE_URL}icons.webp`
let atlas = { w: 0, h: 0 }
const waiting: (() => void)[] = []
const img = new Image()
img.src = ATLAS_URL
img.onload = () => {
    atlas = { w: img.naturalWidth, h: img.naturalHeight }
    for (const f of waiting.splice(0)) f()
}

/** Runs `f` once the atlas size is known (immediately if it already is). */
export function onAtlas(f: () => void) {
    if (atlas.w) f()
    else waiting.push(f)
}

/** Inline style that crops one 64px icon out of the atlas at `size` px. */
export function iconStyle(id: string, size: number): string {
    const it = GAME.items[GAME.recipes[id]?.out[0]?.id ?? id] ?? GAME.items[id]
    if (!it?.icon || !atlas.w) return ''
    const k = size / 64
    return `background-image:url(${ATLAS_URL});background-size:${atlas.w * k}px ${atlas.h * k}px;background-position:-${it.icon[0] * k}px -${it.icon[1] * k}px`
}

export const iconHtml = (id: string, size = 20, cls = 'icon') =>
    `<span class="${cls}" style="width:${size}px;height:${size}px;${iconStyle(id, size)}"></span>`
