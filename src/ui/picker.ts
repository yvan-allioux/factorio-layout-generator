import { GAME } from '../data/game.ts'
import type { ItemData } from '../data/types.ts'
import { iconStyle } from './icons.ts'

export interface PickerOptions {
    title: string
    items: ItemData[]
    selected?: string
    onPick: (id: string) => void
}

const esc = (s: string) => s.replace(/[&<>"]/g, (c) => `&#${c.charCodeAt(0)};`)

/**
 * Inventory-style item picker: category tabs, one row per item subgroup, and a search box
 * that searches every tab at once. Enter picks the first match, Escape closes.
 */
export function openPicker(opts: PickerOptions) {
    const cats = GAME.categories.filter((c) => opts.items.some((i) => i.category === c.id))
    let tab = GAME.items[opts.selected ?? '']?.category ?? cats[0]?.id
    if (!cats.some((c) => c.id === tab)) tab = cats[0]?.id

    const back = document.createElement('div')
    back.className = 'picker-back'
    back.innerHTML = `
        <div class="picker" role="dialog" aria-label="${esc(opts.title)}">
            <header>
                <strong>${esc(opts.title)}</strong>
                <input class="picker-search" type="search" placeholder="Search…" />
                <button class="picker-close" type="button" title="Close">×</button>
            </header>
            <nav class="picker-tabs"></nav>
            <div class="picker-grid"></div>
            <footer class="picker-name">&nbsp;</footer>
        </div>`
    document.body.appendChild(back)
    const search = back.querySelector<HTMLInputElement>('.picker-search')!
    const tabs = back.querySelector<HTMLElement>('.picker-tabs')!
    const grid = back.querySelector<HTMLElement>('.picker-grid')!
    const footer = back.querySelector<HTMLElement>('.picker-name')!

    const sorted = [...opts.items].sort((a, b) => a.order - b.order)
    let shown: ItemData[] = []

    const cell = (i: ItemData) =>
        `<button type="button" class="slot${i.id === opts.selected ? ' selected' : ''}" data-pick="${i.id}" title="${esc(i.name)}"><span style="${iconStyle(i.id, 32)}"></span></button>`

    const render = () => {
        const q = search.value.trim().toLowerCase()
        tabs.innerHTML = cats
            .map((c) => {
                const first = sorted.find((i) => i.category === c.id)!
                return `<button type="button" class="tab${!q && c.id === tab ? ' active' : ''}" data-tab="${c.id}" title="${esc(c.name)}"><span style="${iconStyle(first.id, 40)}"></span></button>`
            })
            .join('')
        if (q) {
            shown = sorted.filter((i) => i.name.toLowerCase().includes(q) || i.id.includes(q))
            grid.innerHTML = shown.length
                ? `<div class="slot-row">${shown.map(cell).join('')}</div>`
                : '<p class="picker-empty">No results</p>'
        } else {
            shown = sorted.filter((i) => i.category === tab)
            const rows = new Map<number, ItemData[]>()
            for (const i of shown) rows.set(i.row, [...(rows.get(i.row) ?? []), i])
            grid.innerHTML = [...rows.keys()]
                .sort((a, b) => a - b)
                .map((r) => `<div class="slot-row">${rows.get(r)!.map(cell).join('')}</div>`)
                .join('')
        }
    }

    const close = () => {
        back.remove()
        document.removeEventListener('keydown', onKey)
    }
    const pick = (id: string) => {
        close()
        opts.onPick(id)
    }
    const onKey = (e: KeyboardEvent) => {
        if (e.key === 'Escape') close()
        if (e.key === 'Enter' && shown[0]) pick(shown[0].id)
    }

    back.addEventListener('click', (e) => {
        const t = (e.target as HTMLElement).closest<HTMLElement>('[data-pick],[data-tab],.picker-close')
        if (e.target === back || t?.classList.contains('picker-close')) return close()
        if (t?.dataset.pick) pick(t.dataset.pick)
        else if (t?.dataset.tab) {
            tab = t.dataset.tab
            search.value = ''
            render()
        }
    })
    back.addEventListener('mouseover', (e) => {
        const t = (e.target as HTMLElement).closest<HTMLElement>('[data-pick]')
        footer.textContent = t ? (GAME.items[t.dataset.pick!]?.name ?? '') : '\u00a0'
    })
    search.addEventListener('input', render)
    document.addEventListener('keydown', onKey)
    render()
    search.focus()
}
