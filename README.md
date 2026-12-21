# Factorio Layout Generator

Pick an item and a rate; get a compact, ratio-correct, powered Factorio 2.0 / Space Age
blueprint for the whole production chain, starting from plates and the four oil-product
fluids (water, heavy oil, light oil, petroleum gas).

- **Ratios**: exact rational solve of the recipe tree, then a whole number of machines per
  step. Belt lanes and inserter throughput are checked against the real rates.
- **Compactness**: machines sit in rows with belts and pipes along their long sides, and a
  producer that feeds a single consumer is merged into the consumer's block by **direct
  insertion** (e.g. copper cable straight into green circuits).
- **Routing**: belts (with undergrounds and splitters) and pipes (with pipe-to-ground and a
  strict no-mixing rule) are routed by A* in a channel west of each column of blocks.
- **Layout**: *Column* stacks every block in one column; *Row* puts every block side by
  side in one row, top-aligned, belts running along the row above and below them; *Custom*
  takes a maximum width or height in tiles (of the finished, rotated blueprint) and uses as
  many columns as the width allows, or as few as the height allows, so the other side comes
  out as short as possible; *2D* (default) splits the producer-first block order into
  several columns, each with its own channel, and keeps the most square result among a few column counts (one column
  included, which wins when the blocks are already wider than tall). Belts that change
  column go round the blocks through the gaps and margins; channels, gaps and margins widen
  together until everything routes, and the single column is the fallback.
- **Max compute time** (5 s by default, 1-120 s): 2D routes more column counts while time
  is left, then Row, 2D and Custom spend the rest tightening the result, narrowing one
  channel, the block gaps or the margins by a tile and keeping each change that still
  routes and validates. The first two 2D layouts always run, even past the limit, and
  Custom gets the full limit per belt tier to find a fit. Since the search stops on the
  clock, a busy machine can return a slightly looser layout for the same settings.
- **Rearrange blocks with the time left** (on by default): once tightening stops, Row, 2D
  and Custom try other arrangements: two blocks swapped, or a block moved to the next
  column, keeping each one that routes, validates and is smaller, then tighten again.
  Arrangements that cannot win even before routing are skipped. Measured in 2D on 24
  recipes: -2.2 % total area at the default 5 s, -6.3 % at 20 s on the 8 biggest, up to
  -22 % (processing units); most small recipes are unchanged. It uses the whole compute
  time when it keeps finding candidates.
- **Parallel copies** (on by default, can be switched off): an inserter drops items on one
  lane only, so a machine row's output is capped at half a belt (30/s on turbo belt), and
  a raw input at one full belt. When even the chosen or fastest belt cannot carry a flow,
  the whole chain is built several times at a fraction of the rate, stacked along the
  input edge one tile apart, each copy with its own input belts. A belt column east of the
  copies joins their products on one belt. Poles are placed in one copy, copied, and one
  wire links neighbouring copies. Each copy rounds its machines up, so a few more machines
  than a single chain may be built. Switched off, the generator reports "belt too slow".
- **Two items per belt**: when a machine needs more ingredients than its sides have belts,
  two items share one belt, one per lane. The router places the lane merge in the channel: a
  belt with nothing behind it, side-loaded from both sides (one item from each).
- **Power**: medium poles by default, greedy coverage plus a spanning tree of copper wires.
- **Validation**: every result is re-checked from the entities alone: which items can reach
  each belt tile, which fluids share a pipe network, whether every fluid input has a source.

Raw inputs enter on one edge (green markers in the preview) and the product leaves on the
opposite one (orange marker). The **Input side** compass picks that edge; the layout is
built with inputs on the west and rotated as a whole.

**Fixed input tiles (main bus)**, off by default: once ticked, the Inputs table gets a Tile
column where each raw input gets the tile of the input edge it must enter at, counted from
1 from the left (inputs on top or bottom) or from the top (inputs on the left or right).
`2,3` asks for two belts. Empty leaves the choice to the generator, whose pick shows in
grey. Tiles count in the routing frame, which in Custom mode is exactly the max width or
height when it runs along the input edge. That frame becomes the blueprint's snapping grid,
so the cursor shows it in game and empty rows at the edge do not shift the inputs; the
preview draws it with its tile numbers. A pinned input enters only at its tile, and its
other machines branch off that belt. Pins of items the product does not take are ignored,
and switching the option off keeps them for later.

## Running

```sh
npm install
npm run dev        # web UI on http://localhost:5173
npm test           # vitest
npm run build      # static site in dist/
```

Command line, handy for quick checks:

```sh
node scripts/generate.ts processing-unit 0.5 --map
node scripts/generate.ts processing-unit 0.5 --column --map
node scripts/generate.ts processing-unit 0.5 --row --map
node scripts/generate.ts processing-unit 0.5 --width 60 --map
node scripts/generate.ts electromagnetic-science-pack 0.5 --time 30
node scripts/generate.ts advanced-circuit 1 --side S --width 40 --pin iron-plate=2 --pin copper-plate=3
node scripts/generate.ts processing-unit 2            # 2 parallel copies; --no-parallel to refuse
node scripts/generate.ts electronic-circuit 5 --belt 1 --side S --assembler 2 --no-di
```

It prints the machine counts, validation result, an ASCII map (`--map`) and the blueprint
string. The UI's "Open in FBE" button opens the result in
[Factorio Blueprint Editor](https://fbe.factorygamefan.com) through the URL fragment, so the
blueprint never reaches a server.

## Game data

`src/data/game.json` and `public/icons.webp` are generated and committed. To rebuild them,
check out [factoriolab](https://github.com/factoriolab/factoriolab) and
[factorio-blueprint-editor](https://github.com/FactoryGameFan/factorio-blueprint-editor)
next to this repo and run:

```sh
npm run build-data   # or: node scripts/build-data.ts <factoriolabDir> <fbeDir>
```

factoriolab supplies the recipe list with Space Age producers, names and the icon atlas; the
FBE exporter dump supplies prototype geometry (sizes, fluid box connections, inserter reach,
pole ranges, underground lengths) and the in-game ingredient order, which decides which fluid
box each fluid uses.

## How it works

`src/engine/`, pure TypeScript with no DOM, so the same code runs in the web worker, the CLI
and the tests:

| stage | file | what it does |
| --- | --- | --- |
| solve | `solve.ts` | recipe DAG down to raw items, exact machine counts (`data/rational.ts`) |
| plan | `plan.ts` | one block per recipe; picks the direct-insertion producer for each consumer |
| block | `block.ts` | orients machines for their fluid boxes, picks the belt/pipe/via row stack for each side, sizes inserters, lays out DI cells (max-flow check) |
| place + route | `generate.ts`, `route.ts` | places blocks in a column, a row or several columns, builds nets, A* routing with undergrounds and splitters, widens channels until everything fits |
| power | `power.ts` | pole coverage and copper wires |
| validate | `validate.ts` | independent belt/pipe checks on the final entities |
| serialize | `blueprint.ts` | 2.0 blueprint JSON, `0` + base64(deflate) |

If a block does not fit (too many inserters for one machine side), the generator drops direct
insertion for it, then tries the next machine able to craft the recipe (assembler 3 → 2 → 1 →
others). With `Tapis: Auto` it picks the slowest belt tier that carries every flow.

## Settings that matter in game

- **Capacity bonus** is your "Inserter capacity bonus" research level. The default (2) gives
  non-bulk inserters a hand size of 2. If your save has less, set it, or inserters will
  under-deliver.
- **Bulk inserters where fast inserters cannot keep up**: lets the generator upgrade adjacent inserters to bulk inserters where fast
  ones are too slow.
- **Default assembling machine**: the assembler tier used for every assembler recipe. A machine
  picked for one recipe in the table overrides it.

## Known limits (MVP)

- Parallel copies duplicate the whole chain rather than only the overloaded recipe, and
  stop at 8 copies. The products are joined only while they fit on one lane, otherwise
  they leave on one belt per copy. With fixed input tiles, each copy repeats them one copy
  further along the edge.
- 2D columns keep the production order, so a belt between distant columns takes a long way
  round; blocks are not reordered to shorten it.
- Tightening only shrinks channels, gaps and margins; the single-column layout is not
  tightened.
- Fluid connections on a machine's short side (electromagnetic plant making electrolyte)
  are piped through a one-tile gap beside each machine, so those lines are wider;
  only one short side may be in use, and not together with direct insertion. Foundry,
  cryogenic plant and biochamber are in the data but barely exercised.
- A pinned input needing more belts than tiles given fails with a message asking for more
  tiles; the snapping grid has not been checked in game yet.
- No byproduct recipes, no modules or beacons, no oil refining.
- Machines are rounded up per block, so a step split between a direct-insertion line and a
  shared block may use one more machine than the global ceiling.
- Assumes a crafting machine fills its fluid boxes in recipe ingredient order (water on the left
  input of a chemical plant making sulfur). Check this in game if a two-fluid recipe stalls.

## Credits

Recipe data and the icon atlas come from factoriolab (MIT); prototype geometry from the
factorio-blueprint-editor exporter (MIT). Factorio and its icons are © Wube Software.
