// The lab's own tests (lab/README.md), run by `npm run test:lab`, apart from the game's `npm test`.
import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vitest/config';

export default defineConfig({
  root: fileURLToPath(new URL('..', import.meta.url)),
  test: {
    environment: 'node',
    include: ['lab/**/*.test.ts'],
    setupFiles: ['server/testsetup.ts'],
  },
});
