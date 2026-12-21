import type { Layout } from './grid.ts'

const ARROW: Record<number, string> = { 0: '^', 4: '>', 8: 'v', 12: '<' }

/** Text rendering for debugging and tests: one character per tile. */
export function ascii(layout: Layout): string {
    const b = layout.bounds()
    const rows: string[] = []
    for (let y = b.y0; y <= b.y1; y++) {
        let row = ''
        for (let x = b.x0; x <= b.x1; x++) {
            const e = layout.at(x, y)
            if (!e) row += '.'
            else if (e.kind === 'belt') row += ARROW[e.dir]
            else if (e.kind === 'ug') row += e.ugType === 'input' ? 'U' : 'u'
            else if (e.kind === 'splitter') row += 'S'
            else if (e.kind === 'pipe') row += '='
            else if (e.kind === 'ptg') row += 'p'
            else if (e.kind === 'pole') row += '+'
            else if (e.kind === 'inserter') row += e.name === 'long-handed-inserter' ? 'L' : 'i'
            else if (e.kind === 'beacon') row += 'B'
            else if (e.kind === 'machine') row += x === e.x && y === e.y ? (e.item ?? 'M')[0].toUpperCase() : '#'
            else row += '?'
        }
        rows.push(row)
    }
    return rows.join('\n')
}
