// The game as `npm run dev` serves it, with every card let go written down (lab/README.md, "Drops").
import { appendFileSync, mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { mergeConfig, type Plugin } from 'vite';
import game from '../../vite.config';
import { FILE } from './file';

const at = (path: string): string => fileURLToPath(new URL(path, import.meta.url));

const drops: Plugin = {
  name: 'nertz-lab-drops',
  enforce: 'pre',
  resolveId: (id, from) => (id === './hand' && from?.split('?')[0] === at('../../client/Table.tsx') ? at('./hand.ts') : undefined),
  configureServer(server) {
    server.middlewares.use('/__drops', (req, res) => {
      let body = '';
      req.on('data', (part: Buffer) => (body += part.toString()));
      req.on('end', () => {
        mkdirSync(dirname(FILE), { recursive: true });
        appendFileSync(FILE, `${JSON.stringify(JSON.parse(body))}\n`);
        res.statusCode = 204;
        res.end();
      });
    });
  },
};

export default mergeConfig(game, { root: at('../..'), plugins: [drops] });
