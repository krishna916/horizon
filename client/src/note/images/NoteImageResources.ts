export type NoteImageResourceVariant = 'original' | 'thumbnail';

export interface LoadedNoteImageResource {
  readonly blob: Blob;
  readonly filename?: string;
}

export interface NoteImageResourceRequest {
  readonly ownerId: number;
  readonly epoch: number;
  readonly noteId: number;
  readonly fileId: string;
  readonly variant: NoteImageResourceVariant;
  readonly load: (signal: AbortSignal) => Promise<Blob | LoadedNoteImageResource>;
}

export interface NoteImageResourceSnapshot {
  readonly status: 'loading' | 'ready' | 'unavailable';
  readonly url?: string;
  readonly filename?: string;
}

export interface NoteImageResourceLease {
  readonly snapshot: NoteImageResourceSnapshot;
  subscribe: (
    listener: (snapshot: NoteImageResourceSnapshot, invalidated: boolean) => void
  ) => () => void;
  retry: () => void;
  reportDecodeFailure: () => void;
  release: () => void;
}

interface ResourceEntry {
  readonly key: string;
  readonly request: NoteImageResourceRequest;
  readonly listeners: Set<(snapshot: NoteImageResourceSnapshot, invalidated: boolean) => void>;
  refs: number;
  snapshot: NoteImageResourceSnapshot;
  controller: AbortController | null;
  queued: boolean;
  slotHeld: boolean;
  url: string | null;
  retired: boolean;
}

export interface NoteImageResourcesOptions {
  readonly maxActive?: number;
  readonly maxQueued?: number;
  readonly createObjectUrl?: (blob: Blob) => string;
  readonly revokeObjectUrl?: (url: string) => void;
}

const ORIGINAL_MIME_TYPES = new Set(['image/jpeg', 'image/png', 'image/webp', 'image/gif']);
const MAX_ORIGINAL_BYTES = 100 * 1024 * 1024;
const MAX_THUMBNAIL_BYTES = 1024 * 1024;

function resourceKey(request: NoteImageResourceRequest): string {
  return JSON.stringify([
    request.ownerId,
    request.epoch,
    request.noteId,
    request.fileId,
    request.variant,
  ]);
}

function validateBlob(blob: Blob, variant: NoteImageResourceVariant): boolean {
  const mimeType = blob.type.split(';', 1)[0]?.trim().toLowerCase();
  if (blob.size <= 0) return false;
  if (variant === 'thumbnail') return mimeType === 'image/png' && blob.size <= MAX_THUMBNAIL_BYTES;
  return (
    mimeType !== undefined && ORIGINAL_MIME_TYPES.has(mimeType) && blob.size <= MAX_ORIGINAL_BYTES
  );
}

function isLoadedResource(value: Blob | LoadedNoteImageResource): value is LoadedNoteImageResource {
  return typeof value === 'object' && value !== null && 'blob' in value;
}

export class NoteImageResources {
  private readonly entries = new Map<string, ResourceEntry>();
  private readonly queue: ResourceEntry[] = [];
  private readonly maxActive: number;
  private readonly maxQueued: number;
  private readonly createObjectUrl: (blob: Blob) => string;
  private readonly revokeObjectUrl: (url: string) => void;
  private activeCount = 0;
  private disposed = false;

  constructor(options: NoteImageResourcesOptions = {}) {
    this.maxActive = Math.max(1, Math.floor(options.maxActive ?? 3));
    this.maxQueued = Math.max(0, Math.floor(options.maxQueued ?? 24));
    this.createObjectUrl =
      options.createObjectUrl ??
      ((blob) => {
        if (typeof URL.createObjectURL !== 'function')
          throw new Error('Temporary image previews are unavailable in this browser.');
        return URL.createObjectURL(blob);
      });
    this.revokeObjectUrl =
      options.revokeObjectUrl ??
      ((url) => {
        if (typeof URL.revokeObjectURL === 'function') URL.revokeObjectURL(url);
      });
  }

  acquire(request: NoteImageResourceRequest): NoteImageResourceLease {
    // A fresh lease can follow StrictMode's simulated effect cleanup on the same provider.
    this.disposed = false;
    const key = resourceKey(request);
    let entry = this.entries.get(key);
    if (!entry) {
      entry = {
        key,
        request,
        listeners: new Set(),
        refs: 0,
        snapshot: { status: 'loading' },
        controller: null,
        queued: false,
        slotHeld: false,
        url: null,
        retired: false,
      };
      this.entries.set(key, entry);
    }
    entry.refs += 1;
    if (!entry.queued && !entry.controller && !entry.url && entry.snapshot.status === 'loading') {
      this.enqueue(entry);
    }

    let released = false;
    return {
      get snapshot() {
        return entry!.snapshot;
      },
      subscribe: (listener) => {
        if (released) return () => undefined;
        entry!.listeners.add(listener);
        listener(entry!.snapshot, entry!.retired);
        return () => entry!.listeners.delete(listener);
      },
      retry: () => {
        if (
          released ||
          entry!.retired ||
          this.entries.get(entry!.key) !== entry ||
          entry!.refs === 0 ||
          entry!.snapshot.status !== 'unavailable'
        )
          return;
        entry!.snapshot = { status: 'loading' };
        this.notify(entry!);
        this.enqueue(entry!);
      },
      reportDecodeFailure: () => {
        if (
          released ||
          entry!.retired ||
          this.entries.get(entry!.key) !== entry ||
          entry!.snapshot.status !== 'ready'
        )
          return;
        if (entry!.url) this.revokeObjectUrl(entry!.url);
        entry!.url = null;
        entry!.snapshot = { status: 'unavailable' };
        this.notify(entry!);
      },
      release: () => {
        if (released) return;
        released = true;
        entry!.refs = Math.max(0, entry!.refs - 1);
        if (entry!.refs === 0) this.releaseEntry(entry!);
      },
    };
  }

  invalidateOwner(ownerId: number): void {
    this.invalidate((entry) => entry.request.ownerId === ownerId);
  }

  invalidateSession(ownerId: number, epoch: number): void {
    this.invalidate((entry) => entry.request.ownerId === ownerId && entry.request.epoch === epoch);
  }

  invalidateNote(ownerId: number, noteId: number): void {
    this.invalidate(
      (entry) => entry.request.ownerId === ownerId && entry.request.noteId === noteId
    );
  }

  invalidateFile(ownerId: number, noteId: number, fileId: string): void {
    this.invalidate(
      (entry) =>
        entry.request.ownerId === ownerId &&
        entry.request.noteId === noteId &&
        entry.request.fileId === fileId
    );
  }

  invalidateAll(): void {
    this.invalidate(() => true);
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    for (const entry of [...this.entries.values()]) this.releaseEntry(entry);
  }

  private enqueue(entry: ResourceEntry): void {
    if (this.disposed || entry.refs === 0 || entry.queued || entry.controller || entry.url) return;
    if (this.queue.length >= this.maxQueued && this.activeCount >= this.maxActive) {
      entry.snapshot = { status: 'unavailable' };
      this.notify(entry);
      return;
    }
    entry.queued = true;
    this.queue.push(entry);
    this.pump();
  }

  private pump(): void {
    while (!this.disposed && this.activeCount < this.maxActive && this.queue.length > 0) {
      const entry = this.queue.shift();
      if (!entry) break;
      entry.queued = false;
      if (entry.refs === 0 || this.entries.get(entry.key) !== entry) continue;
      const controller = new AbortController();
      entry.controller = controller;
      entry.slotHeld = true;
      this.activeCount += 1;
      entry.snapshot = { status: 'loading' };
      this.notify(entry);
      void entry.request
        .load(controller.signal)
        .then((loaded) => {
          if (
            controller.signal.aborted ||
            entry.refs === 0 ||
            this.entries.get(entry.key) !== entry
          )
            return;
          const hasMetadata = isLoadedResource(loaded);
          const blob = hasMetadata ? loaded.blob : loaded;
          const filename = hasMetadata ? safeDisplayFilename(loaded.filename) : undefined;
          if (!validateBlob(blob, entry.request.variant)) {
            entry.snapshot = { status: 'unavailable' };
            return;
          }
          const url = this.createObjectUrl(blob);
          if (
            controller.signal.aborted ||
            entry.refs === 0 ||
            this.entries.get(entry.key) !== entry
          ) {
            this.revokeObjectUrl(url);
            return;
          }
          entry.url = url;
          entry.snapshot = { status: 'ready', url, ...(filename ? { filename } : {}) };
        })
        .catch(() => {
          if (!controller.signal.aborted && entry.refs > 0 && this.entries.get(entry.key) === entry)
            entry.snapshot = { status: 'unavailable' };
        })
        .finally(() => {
          if (entry.controller === controller) entry.controller = null;
          this.releaseSlot(entry);
          if (entry.refs > 0 && this.entries.get(entry.key) === entry) this.notify(entry);
          this.pump();
        });
    }
  }

  private releaseEntry(entry: ResourceEntry): void {
    if (this.entries.get(entry.key) !== entry) return;
    this.entries.delete(entry.key);
    if (entry.queued) {
      entry.queued = false;
      const queuedIndex = this.queue.indexOf(entry);
      if (queuedIndex >= 0) this.queue.splice(queuedIndex, 1);
    }
    entry.controller?.abort();
    entry.controller = null;
    if (entry.url) this.revokeObjectUrl(entry.url);
    entry.url = null;
    entry.retired = true;
    entry.snapshot = { status: 'unavailable' };
    this.notify(entry);
    entry.listeners.clear();
    this.pump();
  }

  private releaseSlot(entry: ResourceEntry): void {
    if (!entry.slotHeld) return;
    entry.slotHeld = false;
    this.activeCount = Math.max(0, this.activeCount - 1);
  }

  private invalidate(predicate: (entry: ResourceEntry) => boolean): void {
    for (const entry of [...this.entries.values()]) {
      if (predicate(entry)) this.releaseEntry(entry);
    }
  }

  private notify(entry: ResourceEntry): void {
    for (const listener of entry.listeners) listener(entry.snapshot, entry.retired);
  }
}

function safeDisplayFilename(value: string | undefined): string | undefined {
  if (!value) return undefined;
  const filename = value.trim();
  if (filename.length === 0 || filename.length > 255 || containsUnsafeFilenameCharacters(filename))
    return undefined;
  return filename;
}

function containsUnsafeFilenameCharacters(filename: string): boolean {
  return Array.from(filename).some((character) => {
    const codePoint = character.codePointAt(0) ?? 0;
    return (
      codePoint <= 0x1f ||
      (codePoint >= 0x7f && codePoint <= 0x9f) ||
      character === '/' ||
      character === '\\'
    );
  });
}
