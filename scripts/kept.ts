// The deploy's question (.github/workflows/deploy.yml), as step outputs: which `Kept` this build writes, and the oldest
// version whose tables it brings back, each step from there up to `KEPT` being in `UPGRADES` (server/room.ts).
import { KEPT, upgradesFrom } from '../server/room';

let from = KEPT;
while (upgradesFrom(from - 1)) from--;
console.log(`kept=${KEPT}\nfrom=${from}`);
