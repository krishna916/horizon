import { afterEach, describe, expect, it, vi } from 'vitest';
import { computeFileSha256 } from './fileHash';

const CHUNK_SIZE = 1024 * 1024;

describe('computeFileSha256', () => {
  afterEach(() => vi.restoreAllMocks());

  it('matches the SHA-256 vectors for empty, text, and binary input', async () => {
    await expect(computeFileSha256(new Blob([]))).resolves.toBe(
      'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855'
    );
    await expect(computeFileSha256(new Blob(['abc']))).resolves.toBe(
      'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad'
    );
    await expect(computeFileSha256(new Blob([Uint8Array.from([0, 1, 2, 255])]))).resolves.toBe(
      '3d1f57c984978ef98a18378c8166c1cb8ede02c03eeb6aee7e2f121dfeee3e56'
    );
  });

  it('hashes multiple bounded chunks without reading the whole Blob at once', async () => {
    const bytes = new Uint8Array(CHUNK_SIZE * 2 + 37);
    for (let index = 0; index < bytes.length; index += 1) bytes[index] = index % 251;
    const file = new Blob([bytes]);
    const wholeFileRead =
      typeof file.arrayBuffer === 'function' ? vi.spyOn(file, 'arrayBuffer') : undefined;
    const slice = vi.spyOn(file, 'slice');

    const digest = await computeFileSha256(file);

    expect(digest).toMatch(/^[0-9a-f]{64}$/);
    if (wholeFileRead) expect(wholeFileRead).not.toHaveBeenCalled();
    expect(slice.mock.calls.length).toBeGreaterThan(2);
    expect(slice.mock.calls.every(([start, end]) => (end ?? 0) - (start ?? 0) <= CHUNK_SIZE)).toBe(
      true
    );
    expect(digest).toBe('d4a6a5c160293ee7f0ac94b89193501ce4f4ca3405a6ee625bace8b1f79fe873');
  });

  it('honors cancellation before the first chunk', async () => {
    const controller = new AbortController();
    controller.abort(new DOMException('Hash canceled', 'AbortError'));

    await expect(computeFileSha256(new Blob(['abc']), controller.signal)).rejects.toMatchObject({
      name: 'AbortError',
    });
  });

  it('honors cancellation after one chunk and does not read another', async () => {
    const controller = new AbortController();
    const chunk = new Blob([]);
    Object.defineProperty(chunk, 'arrayBuffer', {
      value: async () => {
        controller.abort(new DOMException('Hash canceled', 'AbortError'));
        return new ArrayBuffer(CHUNK_SIZE);
      },
    });
    const slice = vi.fn(() => chunk);
    const file = { size: CHUNK_SIZE * 2, slice } as unknown as Blob;

    await expect(computeFileSha256(file, controller.signal)).rejects.toMatchObject({
      name: 'AbortError',
    });
    expect(slice).toHaveBeenCalledTimes(1);
  });
});
