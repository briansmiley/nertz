/**
 * Every card back, the one place each is described: its key (what a player's choice is saved and sent as: never
 * change one), the name it is shown by, the kind it is shown under (and drawn from by a lot of that kind), and how it
 * is made. In the order they are shown to choose among (the gallery, your settings).
 *
 * How it is made: the `plain` cross-hatch (the stylesheet's); `drawn` in code, by the function of its key in
 * client/cards/backArt.ts (`figure`: a single figure on bare ground, fitted whole to a card without an edge, where a
 * pattern fills it); or a `picture`, public/cards/backs/<key>.png, printed in the player's own colour and shown `zoom`
 * times larger on a small card (another player's pile) so that only its middle shows: a fine pattern needs more, and
 * one that is a single figure is shown whole (1). A `credit` (every picture's, and a drawn back's taken from
 * elsewhere) says where it is from: a file on Wikimedia Commons (`https://commons.wikimedia.org/wiki/File:<file>`), or,
 * in client/cards/CREDITS.md's own words, who made it or what it is. That page says more, and
 * client/cards/backArt.test.ts checks that it, the pictures and the drawings agree with this.
 *
 * Kept free of anything only a browser has: the server reads this too, to check a player's chosen back.
 */

/** The kinds, in the order they are shown; each is also a lot (shared/protocol.ts `Lot`). */
export const BACK_KINDS = ['Patterns', 'Tilings', 'Maths', 'Plants', 'Ornate', 'Animals', 'Emblems', 'Celestial'] as const;

/** A file on Wikimedia Commons: its name there, who made it, and its licence. Or, if not from there, who made it or what it is. */
export type Credit = { file: string; by: string; licence: string } | string;
const MIDJOURNEY = 'made by the owner in Midjourney';
const OPENAI = "generated for the owner with OpenAI's image model";
const HATVIZ = "built by the method of Craig S. Kaplan's hatviz";

type Entry = { key: string; name: string; group: (typeof BACK_KINDS)[number] } & (
  | { made: 'plain' }
  | { made: 'drawn'; figure?: true; credit?: Credit }
  | { made: 'picture'; zoom: number; credit: Credit }
);

export const BACKS = [
  { key: 'plain', name: 'Plain', group: 'Patterns', made: 'plain' },
  { key: 'key', name: 'Greek key', group: 'Patterns', made: 'drawn' },
  { key: 'braid', name: 'Braids', group: 'Patterns', made: 'drawn' },
  { key: 'loops', name: 'Loops', group: 'Patterns', made: 'drawn' },
  { key: 'chain', name: 'Chain', group: 'Patterns', made: 'drawn' },
  { key: 'waves', name: 'Waves', group: 'Patterns', made: 'drawn' },
  { key: 'flow', name: 'Flow', group: 'Patterns', made: 'drawn' },
  { key: 'rings', name: 'Rings', group: 'Patterns', made: 'drawn' },
  { key: 'bubbles', name: 'Circles', group: 'Patterns', made: 'drawn' },
  { key: 'flower-of-life', name: 'Flower', group: 'Patterns', made: 'drawn' },
  { key: 'paisley', name: 'Paisley', group: 'Patterns', made: 'drawn' },
  { key: 'sashiko', name: 'Sashiko', group: 'Patterns', made: 'drawn' },
  { key: 'stars', name: 'Stars', group: 'Patterns', made: 'picture', zoom: 2.4, credit: { file: 'Swiss card deck - 1850 - Back side.jpg', by: 'Unknown author', licence: 'Public domain' } },
  { key: 'fleur', name: 'Fleur-de-lis', group: 'Patterns', made: 'drawn', credit: { file: 'Fleur de lis flat.svg (its outline)', by: 'BrazilianInBattleofVerdun', licence: 'CC0' } },
  { key: 'frames', name: 'Frames', group: 'Tilings', made: 'drawn' },
  { key: 'check', name: 'Check', group: 'Tilings', made: 'picture', zoom: 2.2, credit: { file: 'Back03.svg', by: 'Nicu Buculei', licence: 'CC0' } },
  { key: 'diamonds', name: 'Diamond tile', group: 'Tilings', made: 'drawn' },
  { key: 'herringbone', name: 'Herringbone', group: 'Tilings', made: 'drawn' },
  { key: 'honeycomb', name: 'Hexes', group: 'Tilings', made: 'drawn' },
  { key: 'starcross', name: 'Starcrossed', group: 'Tilings', made: 'drawn' },
  { key: 'houndstooth', name: 'Houndstooth', group: 'Tilings', made: 'drawn' },
  { key: 'shards', name: 'Shards', group: 'Tilings', made: 'drawn' },
  { key: 'pinwheel', name: 'Pinwheel', group: 'Tilings', made: 'drawn' },
  { key: 'mosaic', name: 'Mosaic', group: 'Tilings', made: 'drawn' },
  { key: 'flowers', name: 'Flowers', group: 'Tilings', made: 'drawn' },
  { key: 'voronoi', name: 'Voronoi', group: 'Tilings', made: 'drawn' },
  { key: 'mondrian', name: 'Mondrian', group: 'Tilings', made: 'drawn' },
  { key: 'penrose', name: 'Penrose', group: 'Tilings', made: 'drawn' },
  // (Three renditions of the hat tiling: outlines only, the turned-over hats white, and those with the hats round them shaded.)
  { key: 'hat-lines', name: 'Einstein 1', group: 'Tilings', made: 'drawn', credit: HATVIZ },
  { key: 'hat-two', name: 'Einstein 2', group: 'Tilings', made: 'drawn', credit: HATVIZ },
  { key: 'hat', name: 'Einstein 3', group: 'Tilings', made: 'drawn', credit: HATVIZ },
  { key: 'bathroom', name: 'Tiles', group: 'Tilings', made: 'drawn' },
  { key: 'corridor', name: 'Hexes', group: 'Tilings', made: 'drawn' },
  { key: 'overlook', name: 'Overlook', group: 'Tilings', made: 'drawn' },
  { key: 'facets', name: 'Facets', group: 'Tilings', made: 'drawn' },
  { key: 'hatch', name: 'Hatch', group: 'Tilings', made: 'drawn' },
  { key: 'blocks', name: 'Blocks', group: 'Tilings', made: 'drawn' },
  { key: 'fans', name: 'Fans', group: 'Tilings', made: 'drawn' },
  { key: 'tripods', name: 'Tripods', group: 'Tilings', made: 'drawn' },
  { key: 'hilbert', name: 'Hilbert', group: 'Maths', made: 'drawn' },
  { key: 'tree', name: 'Binary', group: 'Maths', made: 'drawn', figure: true },
  { key: 'dragon', name: 'Dragon', group: 'Maths', made: 'drawn', figure: true },
  { key: 'koch', name: 'Koch', group: 'Maths', made: 'drawn', figure: true },
  { key: 'mandelbrot', name: 'Mandelbrot', group: 'Maths', made: 'drawn', figure: true },
  { key: 'walk', name: 'Walk', group: 'Maths', made: 'drawn', figure: true },
  { key: 'life', name: 'Life', group: 'Maths', made: 'drawn' },
  { key: 'pulsar', name: 'Pulsar', group: 'Maths', made: 'drawn' },
  { key: 'penrose-triangle', name: 'Tribar', group: 'Maths', made: 'drawn', figure: true },
  { key: 'acanthus', name: 'Acanthus', group: 'Plants', made: 'picture', zoom: 1.7, credit: MIDJOURNEY },
  { key: 'fern', name: 'Fern', group: 'Plants', made: 'picture', zoom: 1.5, credit: MIDJOURNEY },
  { key: 'ginkgo', name: 'Ginkgo', group: 'Plants', made: 'picture', zoom: 1, credit: MIDJOURNEY },
  { key: 'ginkgo-ring', name: 'Ginkgo ring', group: 'Plants', made: 'picture', zoom: 1.4, credit: MIDJOURNEY },
  { key: 'ginkgo-scatter', name: 'Ginkgos', group: 'Plants', made: 'picture', zoom: 2, credit: MIDJOURNEY },
  { key: 'fronds', name: 'Fronds', group: 'Plants', made: 'picture', zoom: 1.15, credit: MIDJOURNEY },
  { key: 'daisy', name: 'Daisy', group: 'Plants', made: 'picture', zoom: 1.2, credit: MIDJOURNEY },
  { key: 'tulip', name: 'Tulip', group: 'Plants', made: 'picture', zoom: 1.2, credit: MIDJOURNEY },
  { key: 'poppies', name: 'Poppies', group: 'Plants', made: 'picture', zoom: 1.2, credit: MIDJOURNEY },
  { key: 'rose', name: 'Rose', group: 'Plants', made: 'picture', zoom: 1.25, credit: MIDJOURNEY },
  { key: 'iris', name: 'Iris', group: 'Plants', made: 'picture', zoom: 1.15, credit: MIDJOURNEY },
  { key: 'lily', name: 'Lily', group: 'Plants', made: 'picture', zoom: 1.2, credit: MIDJOURNEY },
  { key: 'sunflower', name: 'Sunflower', group: 'Plants', made: 'picture', zoom: 1.15, credit: MIDJOURNEY },
  { key: 'thistle', name: 'Thistle', group: 'Plants', made: 'picture', zoom: 1.2, credit: MIDJOURNEY },
  { key: 'clover', name: 'Clover', group: 'Plants', made: 'picture', zoom: 1.2, credit: MIDJOURNEY },
  { key: 'clover-2', name: 'Clover 2', group: 'Plants', made: 'picture', zoom: 1.2, credit: MIDJOURNEY },
  { key: 'waterlily', name: 'Water lily', group: 'Plants', made: 'picture', zoom: 1.2, credit: MIDJOURNEY },
  { key: 'lotus', name: 'Lotus', group: 'Plants', made: 'drawn', figure: true },
  { key: 'lilypads', name: 'Lily pads', group: 'Plants', made: 'picture', zoom: 1.2, credit: MIDJOURNEY },
  { key: 'oak', name: 'Oak', group: 'Plants', made: 'picture', zoom: 1.3, credit: MIDJOURNEY },
  { key: 'maple', name: 'Maple', group: 'Plants', made: 'picture', zoom: 1.2, credit: MIDJOURNEY },
  { key: 'dandelion-1', name: 'Dandelion', group: 'Plants', made: 'picture', zoom: 1.1, credit: MIDJOURNEY },
  { key: 'sequoia', name: 'Sequoia', group: 'Plants', made: 'picture', zoom: 1.25, credit: MIDJOURNEY },
  { key: 'birch', name: 'Birch', group: 'Plants', made: 'picture', zoom: 1.2, credit: MIDJOURNEY },
  { key: 'damask', name: 'Damask', group: 'Ornate', made: 'picture', zoom: 1.3, credit: OPENAI },
  { key: 'guilloche', name: 'Guilloche', group: 'Ornate', made: 'drawn', figure: true },
  { key: 'engraved', name: 'Engraved', group: 'Ornate', made: 'drawn' },
  { key: 'deco', name: 'Deco', group: 'Ornate', made: 'picture', zoom: 1, credit: 'traced from a photo of a printed deck the owner has' },
  { key: 'bicycle', name: 'Rider', group: 'Ornate', made: 'picture', zoom: 1, credit: { file: 'USPCC card backs (Bicycle Rider).png', by: 'Mabeenot', licence: 'CC BY-SA 4.0' } },
  { key: 'ornate', name: 'Ornate', group: 'Ornate', made: 'picture', zoom: 1.8, credit: 'made from a picture the owner found' },
  { key: 'rosette', name: 'Rosette', group: 'Ornate', made: 'picture', zoom: 1.8, credit: { file: 'Carta Francese retro Rosso.jpg', by: 'Trocche100 at Italian Wikipedia', licence: 'Public domain' } },
  { key: 'piatnik', name: 'Piatnik', group: 'Ornate', made: 'picture', zoom: 1.5, credit: { file: 'Kártya - Piatnik Nándor és fiai R.T. Budapest (14).jpg (its middle)', by: 'Derzsi Elekes Andor', licence: 'CC BY-SA 3.0 (attribution and share-alike: say so before deploying)' } },
  { key: 'atlas', name: 'Atlas', group: 'Ornate', made: 'picture', zoom: 1.4, credit: { file: 'Атласная колода экстра рубашка.jpg', by: 'Adolf Charlemagne, 1850', licence: 'Public domain' } },
  { key: 'lion', name: 'Lion', group: 'Ornate', made: 'picture', zoom: 1, credit: { file: 'Koszulka z wzoru rzymskiego.png', by: 'Marteau i Georges', licence: 'CC0' } },
  { key: 'cobble', name: 'Cobble', group: 'Ornate', made: 'picture', zoom: 2.8, credit: { file: 'Niebieska Koszulka z Wzoru Berlińskiego.png', by: 'Joh. Müller (Schaffhausen)', licence: 'Public domain' } },
  { key: 'carpet-tint', name: 'Carpet', group: 'Ornate', made: 'picture', zoom: 1.8, credit: { file: 'Russian style card back.jpg', by: 'Dondorf GmbH (Germany)', licence: 'Public domain' } },
  { key: 'tarot-star-tint', name: 'Medallion', group: 'Ornate', made: 'picture', zoom: 2, credit: MIDJOURNEY },
  { key: 'tarot-eye-tint', name: 'Vision', group: 'Ornate', made: 'picture', zoom: 1.9, credit: MIDJOURNEY },
  { key: 'fox', name: 'Fox', group: 'Animals', made: 'picture', zoom: 1.2, credit: OPENAI },
  { key: 'owl', name: 'Owl', group: 'Animals', made: 'picture', zoom: 1.2, credit: OPENAI },
  { key: 'loong', name: 'Loong', group: 'Animals', made: 'picture', zoom: 1.2, credit: OPENAI },
  { key: 'rabbit', name: 'Rabbit', group: 'Animals', made: 'picture', zoom: 1.2, credit: OPENAI },
  { key: 'crane', name: 'Crane', group: 'Animals', made: 'picture', zoom: 1.2, credit: OPENAI },
  { key: 'phoenix', name: 'Phoenix', group: 'Animals', made: 'picture', zoom: 1.2, credit: OPENAI },
  { key: 'deer', name: 'Deer', group: 'Animals', made: 'picture', zoom: 1.2, credit: OPENAI },
  { key: 'koi', name: 'Koi', group: 'Animals', made: 'picture', zoom: 1.2, credit: OPENAI },
  { key: 'falcon', name: 'Falcon', group: 'Animals', made: 'picture', zoom: 1.2, credit: OPENAI },
  { key: 'swallowtail', name: 'Swallowtail', group: 'Animals', made: 'picture', zoom: 1.2, credit: OPENAI },
  { key: 'butterflies', name: 'Butterflies', group: 'Animals', made: 'picture', zoom: 1.2, credit: OPENAI },
  { key: 'ants', name: 'Ants', group: 'Animals', made: 'picture', zoom: 1.2, credit: OPENAI },
  { key: 'aster', name: 'Aster', group: 'Animals', made: 'picture', zoom: 1.2, credit: OPENAI },
  { key: 'giraffes', name: 'Giraffes', group: 'Animals', made: 'picture', zoom: 1.2, credit: OPENAI },
  { key: 'python', name: 'Python', group: 'Animals', made: 'picture', zoom: 1.2, credit: OPENAI },
  { key: 'sphinx', name: 'Sphinx', group: 'Animals', made: 'picture', zoom: 1.2, credit: OPENAI },
  { key: 'panda', name: 'Panda', group: 'Animals', made: 'picture', zoom: 1.2, credit: OPENAI },
  { key: 'elephant', name: 'Elephant', group: 'Animals', made: 'picture', zoom: 1.2, credit: OPENAI },
  { key: 'wolf', name: 'Wolf', group: 'Animals', made: 'picture', zoom: 1.2, credit: OPENAI },
  { key: 'whale', name: 'Whale', group: 'Animals', made: 'picture', zoom: 1.2, credit: OPENAI },
  { key: 'seahorse', name: 'Seahorse', group: 'Animals', made: 'picture', zoom: 1.2, credit: OPENAI },
  { key: 'raccoon', name: 'Raccoon', group: 'Animals', made: 'picture', zoom: 1.2, credit: OPENAI },
  { key: 'otters', name: 'Otters', group: 'Animals', made: 'picture', zoom: 1.2, credit: OPENAI },
  { key: 'compass', name: 'Compass', group: 'Emblems', made: 'drawn', figure: true },
  { key: 'lightcone', name: 'Lightcone', group: 'Emblems', made: 'drawn', figure: true, credit: 'the logo of Lightcone Infrastructure' },
  { key: 'arbor', name: 'Arbor', group: 'Emblems', made: 'drawn', figure: true, credit: "the logo of Arbor, the owner's own organisation" },
  { key: 'giglio', name: 'Florence', group: 'Emblems', made: 'drawn', figure: true, credit: { file: 'Fleur de lis of Florence.svg (its outline)', by: 'F l a n k e r', licence: 'Public domain' } },
  { key: 'earth', name: 'Earth', group: 'Emblems', made: 'drawn', figure: true },
  { key: 'enterprise', name: 'Enterprise', group: 'Emblems', made: 'drawn', figure: true, credit: "the delta insignia of Star Trek's Starfleet" },
  { key: 'mystic-day', name: 'Sun', group: 'Celestial', made: 'drawn', figure: true },
  { key: 'sunburst', name: 'Sunburst', group: 'Celestial', made: 'drawn', figure: true },
  { key: 'mystic-sun', name: 'Moon', group: 'Celestial', made: 'drawn', figure: true },
  { key: 'mystic-moons', name: 'Moons', group: 'Celestial', made: 'drawn', figure: true },
  { key: 'mystic-star', name: 'Star', group: 'Celestial', made: 'drawn', figure: true },
  { key: 'mystic-eye', name: 'Eye', group: 'Celestial', made: 'drawn', figure: true },
  { key: 'seraph', name: 'Seraph', group: 'Celestial', made: 'picture', zoom: 1.25, credit: OPENAI },
  { key: 'ophan', name: 'Ophan', group: 'Celestial', made: 'picture', zoom: 1.25, credit: OPENAI },
  { key: 'flaming', name: 'Flaming', group: 'Celestial', made: 'picture', zoom: 1.25, credit: OPENAI },
  { key: 'shatter', name: 'Shatter', group: 'Celestial', made: 'picture', zoom: 1.4, credit: OPENAI },
] as const satisfies readonly Entry[];

export type BackEntry = (typeof BACKS)[number];
export type Back = BackEntry['key'];
/** The backs drawn in code: each has its draw function, of the same key, in client/cards/backArt.ts. */
export type DrawnBack = Extract<BackEntry, { made: 'drawn' }>['key'];
