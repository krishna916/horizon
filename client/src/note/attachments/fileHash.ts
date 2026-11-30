import { sha256 } from '@noble/hashes/sha2.js';
import { bytesToHex } from '@noble/hashes/utils.js';

const CHUNK_SIZE = 1024 * 1024;

function throwIfAborted(signal?: AbortSignal): void {
  if (!signal?.aborted) return;
  if (signal.reason !== undefined) throw signal.reason;
  throw new DOMException('The file hash was canceled.', 'AbortError');
}

function yieldToBrowser(): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, 0));
}

function readChunk(chunk: Blob): Promise<ArrayBuffer> {
  if (typeof chunk.arrayBuffer === 'function') return chunk.arrayBuffer();
  if (typeof FileReader === 'undefined') {
    return Promise.reject(new Error('This browser cannot read file chunks as binary data.'));
  }

  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = () => reject(reader.error ?? new Error('The file chunk could not be read.'));
    reader.onabort = () => reject(new DOMException('The file read was canceled.', 'AbortError'));
    reader.onload = () => {
      if (reader.result instanceof ArrayBuffer) resolve(reader.result);
      else reject(new Error('The file chunk was not returned as binary data.'));
    };
    reader.readAsArrayBuffer(chunk);
  });
}

export async function computeFileSha256(file: Blob, signal?: AbortSignal): Promise<string> {
  throwIfAborted(signal);
  const hash = sha256.create();

  for (let offset = 0; offset < file.size; offset += CHUNK_SIZE) {
    throwIfAborted(signal);
    const chunk = file.slice(offset, Math.min(offset + CHUNK_SIZE, file.size));
    const bytes = new Uint8Array(await readChunk(chunk));
    throwIfAborted(signal);
    hash.update(bytes);
    if (offset + CHUNK_SIZE < file.size) {
      await yieldToBrowser();
      throwIfAborted(signal);
    }
  }

  throwIfAborted(signal);
  return bytesToHex(hash.digest());
}
