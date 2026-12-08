// The build's id as the page carries it (shared/build.ts), read out of the page vite.config.ts writes.
import { describe, expect, it } from 'vitest';
import { BUILD_META, buildIn } from './build';

describe("the build's id in its page", () => {
  it('is read where the build wrote it; a page not built has none', () => {
    expect(buildIn(`<!doctype html>\n<html lang="en">\n  <head>\n    <meta charset="UTF-8" />\n    <meta name="${BUILD_META}" content="c596705439e2731c">\n  </head>\n</html>`)).toBe('c596705439e2731c');
    expect(buildIn('<!doctype html><head><meta name="viewport" content="width=device-width" /></head>')).toBeNull();
    expect(buildIn(`<meta name="${BUILD_META}" content="__BUILD__">`)).toBeNull(); // (the id never written in)
  });
});
