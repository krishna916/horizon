import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

const stylesheet = readFileSync(resolve(process.cwd(), 'src/index.css'), 'utf8');

describe('z-index scale', () => {
  it('defines the named layers in ascending order with their current values', () => {
    const layerPattern = new RegExp('^\\s*(--z-' + '[\\w-]+):\\s*(\\d+);$', 'gm');
    const declarations = [...stylesheet.matchAll(layerPattern)].map(([, name, value]) => [
      name,
      Number(value),
    ]);

    expect(declarations).toEqual([
      ['--z-raised', 10],
      ['--z-popover', 20],
      ['--z-overlay-backdrop', 40],
      ['--z-overlay', 50],
      ['--z-menu', 50],
      ['--z-session-screen', 50],
      ['--z-tooltip', 70],
      ['--z-dialog-backdrop', 100],
      ['--z-dialog', 101],
      ['--z-confirm-backdrop', 110],
      ['--z-confirm', 111],
    ]);
  });
});
