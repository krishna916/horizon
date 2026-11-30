import { afterEach, describe, expect, it, vi } from 'vitest';
import { createNoteRequestId } from './noteRequestId';

describe('createNoteRequestId', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('creates a canonical lowercase UUID v4 using secure randomness when randomUUID is absent', () => {
    const bytes = Uint8Array.from({ length: 16 }, (_, index) => index);
    const getRandomValues = vi.fn((target: Uint8Array) => {
      target.set(bytes);
      return target;
    });
    vi.stubGlobal('crypto', { getRandomValues });
    const random = vi.spyOn(Math, 'random').mockImplementation(() => {
      throw new Error('Math.random must not be used for request IDs');
    });

    expect(createNoteRequestId()).toBe('00010203-0405-4607-8809-0a0b0c0d0e0f');
    expect(getRandomValues).toHaveBeenCalledOnce();
    expect(getRandomValues.mock.calls[0]?.[0]).toHaveLength(16);
    expect(random).not.toHaveBeenCalled();
  });

  it('fails with an actionable error when secure randomness is unavailable', () => {
    vi.stubGlobal('crypto', {});

    expect(() => createNoteRequestId()).toThrow(/secure random/i);
  });
});
