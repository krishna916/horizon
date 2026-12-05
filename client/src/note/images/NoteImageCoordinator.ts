import type { RichTextDocument } from '@/components/rich-text/richTextDocument';
import { computeFileSha256 } from '../attachments/fileHash';
import { getDeclaredContentType, getFormatForFilename } from '../attachments/attachmentPolicy';
import type { NoteSaveSnapshot, NoteMutationTarget } from '../NoteSaveCoordinator';
import type { ImageMutationOwner } from '../attachments/attachmentMutation';
import { NoteFileUploadQueue } from '../NoteFileUploadQueue';
import type {
  NoteDetail,
  NoteImageMutationResponse,
  NoteTransferResponse,
  NoteUploadDescriptor,
  NoteUploadPolicy,
  UploadSnapshot,
} from '../types';
import { createNoteRequestId } from '../noteRequestId';
import { noteRichTextDocumentsEqual } from './noteImageDocument';
import { cloneNoteImageRecoveryState } from './noteImageRecovery';
import type {
  NoteImageRecoveryMutation,
  NoteImageRecoveryStage,
  NoteImageRecoveryState,
} from './noteImageRecovery';
import type {
  NoteImageEditorAdapter,
  NoteImageRemovalCandidate,
  NoteImageSelectionAnchor,
} from './noteImageMechanics';

export type NoteImagePhase =
  | 'queued'
  | 'hashing'
  | 'preparing'
  | 'transferring'
  | 'verifying'
  | 'finalizing'
  | 'needs-placement'
  | 'needs-file'
  | 'attached'
  | 'failed'
  | 'outcome-unknown'
  | 'expired';

export interface NoteImageEntry {
  readonly id: string;
  readonly filename: string;
  readonly sizeBytes: number;
  readonly phase: NoteImagePhase;
  readonly progress: number;
  readonly fileId: string | null;
  readonly error: string | null;
  readonly retryable: boolean;
  readonly requiresFile: boolean;
}

export interface NoteImageTransport {
  policy: (signal?: AbortSignal) => Promise<NoteUploadPolicy>;
  prepare: (
    noteId: number,
    key: string,
    descriptor: NoteUploadDescriptor,
    signal?: AbortSignal
  ) => Promise<UploadSnapshot>;
  transfer: (
    noteId: number,
    fileId: string,
    file: File,
    onProgress: (loaded: number, total: number) => void,
    signal?: AbortSignal
  ) => Promise<NoteTransferResponse>;
  inspect: (noteId: number, fileId: string, signal?: AbortSignal) => Promise<UploadSnapshot>;
  finalize: (
    noteId: number,
    fileId: string,
    key: string,
    version: number,
    content: RichTextDocument | null,
    signal?: AbortSignal
  ) => Promise<NoteImageMutationResponse>;
  remove: (
    noteId: number,
    key: string,
    version: number,
    content: RichTextDocument | null,
    signal?: AbortSignal
  ) => Promise<NoteImageMutationResponse>;
  getNote: (noteId: number, signal?: AbortSignal) => Promise<NoteDetail>;
}

export interface NoteImageSaveLane {
  snapshot: () => NoteSaveSnapshot;
  ensurePersistedForFile: () => Promise<NoteMutationTarget | null>;
  prepareImageMutation: (owner: ImageMutationOwner) => Promise<NoteMutationTarget | null>;
  completeImageMutation: (
    note: NoteDetail,
    committedVersion: number,
    expectedVersion: number,
    content: RichTextDocument | null,
    owner: ImageMutationOwner
  ) => boolean;
  isImageMutationOwnerHeld: (owner: ImageMutationOwner) => boolean;
  cancelImageMutation: (owner: ImageMutationOwner) => void;
  markImageMutationUnknown: (owner: ImageMutationOwner) => void;
  reconcileRecoveredImageMutation: (
    note: NoteDetail,
    expectedVersion: number,
    originalContent: RichTextDocument | null,
    committedContent: RichTextDocument | null,
    owner: ImageMutationOwner
  ) => 'committed' | 'unchanged' | 'conflict';
}

export interface NoteImageCoordinatorOptions {
  readonly saveLane: NoteImageSaveLane;
  readonly uploadQueue?: NoteFileUploadQueue;
  readonly transport: NoteImageTransport;
  readonly onChange: (entries: NoteImageEntry[]) => void;
  readonly onNoteChanged?: (note: NoteDetail) => void;
  readonly canDispatch?: () => boolean;
  readonly recovery?: NoteImageRecoveryState;
  readonly hashFile?: (file: File, signal?: AbortSignal) => Promise<string>;
  readonly createRequestId?: () => string;
}

type FrozenImageMutation = NoteImageRecoveryMutation;

interface InternalEntry extends Omit<
  NoteImageEntry,
  'phase' | 'progress' | 'fileId' | 'error' | 'retryable' | 'requiresFile'
> {
  phase: NoteImagePhase;
  progress: number;
  fileId: string | null;
  error: string | null;
  retryable: boolean;
  requiresFile: boolean;
  file: File | null;
  uploadKey: string | null;
  descriptor: NoteUploadDescriptor | null;
  controller: AbortController;
  generation: number;
  active: boolean;
  validated: boolean;
  adapter: NoteImageEditorAdapter;
  anchor: NoteImageSelectionAnchor;
  requiresPlacement: boolean;
  mutation: FrozenImageMutation | null;
  reconciling: boolean;
  finalizationSlot: FinalizationSlot;
}

interface FinalizationSlot {
  readonly predecessor: Promise<void>;
  readonly release: () => void;
  released: boolean;
  running: Promise<void> | null;
}

interface PendingRemoval {
  readonly candidate: NoteImageRemovalCandidate;
  readonly adapter: NoteImageEditorAdapter;
  readonly owner: ImageMutationOwner;
  readonly key: string;
  readonly target: NoteMutationTarget;
  readonly controller: AbortController;
  readonly recovered: boolean;
  reconciling: boolean;
}

const IMAGE_FORMATS = new Set(['JPEG', 'PNG', 'WEBP', 'GIF']);

function responseStatus(error: unknown): number | null {
  if (typeof error !== 'object' || error === null || !('response' in error)) return null;
  const response = error.response;
  if (typeof response !== 'object' || response === null || !('status' in response)) return null;
  return typeof response.status === 'number' ? response.status : null;
}

function errorMessage(error: unknown): string {
  if (typeof error === 'object' && error !== null && 'message' in error) {
    const message = error.message;
    if (typeof message === 'string' && message.trim()) return message;
  }
  return 'The image could not be saved. Retry to check its status.';
}

function policyError(file: File, policy: NoteUploadPolicy | null): string | null {
  if (
    !policy ||
    !Number.isFinite(policy.maxFileSizeBytes) ||
    policy.maxFileSizeBytes <= 0 ||
    !Array.isArray(policy.supportedFormats)
  )
    return 'The image upload policy is unavailable. Retry when the connection is restored.';
  if (file.size <= 0) return 'Choose an image that is not empty.';
  if (file.size > policy.maxFileSizeBytes) return 'This image is larger than the upload limit.';
  const format = getFormatForFilename(file.name);
  if (!format || !IMAGE_FORMATS.has(format) || !policy.supportedFormats.includes(format))
    return 'Choose a JPEG, PNG, WebP, or GIF image.';
  return null;
}

function cloneDocument(document: RichTextDocument | null): RichTextDocument | null {
  return document === null ? null : (JSON.parse(JSON.stringify(document)) as RichTextDocument);
}

export class NoteImageCoordinator {
  private readonly saveLane: NoteImageSaveLane;
  private readonly transport: NoteImageTransport;
  private readonly onChange: (entries: NoteImageEntry[]) => void;
  private readonly onNoteChanged?: (note: NoteDetail) => void;
  private readonly canDispatch?: () => boolean;
  private readonly hashFile: (file: File, signal?: AbortSignal) => Promise<string>;
  private readonly createRequestId: () => string;
  private readonly uploadQueue: NoteFileUploadQueue;
  private readonly ownsUploadQueue: boolean;
  private readonly entries = new Map<string, InternalEntry>();
  private readonly order: string[] = [];
  private generation = 0;
  private sequence = 0;
  private disposed = false;
  private navigationHeld = false;
  private activeCount = 0;
  private pendingRemoval: PendingRemoval | null = null;
  private recoveryRestored = false;
  private removalTail: Promise<void> = Promise.resolve();
  private finalizationTail: Promise<void> = Promise.resolve();
  private idleWaiters: Array<() => void> = [];

  constructor(options: NoteImageCoordinatorOptions) {
    this.saveLane = options.saveLane;
    this.transport = options.transport;
    this.onChange = options.onChange;
    this.onNoteChanged = options.onNoteChanged;
    this.canDispatch = options.canDispatch;
    this.hashFile = options.hashFile ?? computeFileSha256;
    this.createRequestId = options.createRequestId ?? createNoteRequestId;
    this.uploadQueue = options.uploadQueue ?? new NoteFileUploadQueue();
    this.ownsUploadQueue = options.uploadQueue === undefined;
  }

  addFiles(files: readonly File[], position: number, adapter: NoteImageEditorAdapter): string[] {
    if (this.disposed || this.navigationHeld || !this.isCurrent()) return [];
    const added: string[] = [];
    const anchor = adapter.captureAnchor();
    for (const file of files) {
      const id = `note-image-${this.generation}-${this.sequence++}`;
      let uploadKey: string | null = null;
      let error: string | null = null;
      try {
        uploadKey = this.createRequestId();
      } catch (reason) {
        error = errorMessage(reason);
      }
      adapter.insertPlaceholder(id, position);
      const entry: InternalEntry = {
        id,
        filename: file.name,
        sizeBytes: file.size,
        phase: error ? 'failed' : 'queued',
        progress: 0,
        fileId: null,
        error,
        retryable: error === null,
        requiresFile: false,
        file,
        uploadKey,
        descriptor: null,
        controller: new AbortController(),
        generation: this.generation,
        active: false,
        validated: false,
        adapter,
        anchor: Object.freeze({ ...anchor, from: position, to: position }),
        requiresPlacement: false,
        mutation: null,
        reconciling: false,
        finalizationSlot: this.createFinalizationSlot(),
      };
      if (error) this.releaseFinalizationSlot(entry);
      this.entries.set(id, entry);
      this.order.push(id);
      added.push(id);
    }
    this.publish();
    if (added.some((id) => this.entries.get(id)?.phase === 'queued'))
      void this.validateAndQueue(added);
    return added;
  }

  recoverySnapshot(): NoteImageRecoveryState | undefined {
    const stages: NoteImageRecoveryStage[] = this.order.flatMap((id) => {
      const entry = this.entries.get(id);
      if (!entry || entry.phase === 'attached') return [];
      let editorDocument: RichTextDocument;
      try {
        editorDocument = entry.adapter.getDocument();
      } catch {
        editorDocument = entry.mutation?.originalDocument ??
          this.saveLane.snapshot().draft.content ?? {
            type: 'doc',
            content: [],
          };
      }
      return [
        {
          id: entry.id,
          filename: entry.filename,
          sizeBytes: entry.sizeBytes,
          fileId: entry.fileId,
          uploadKey: entry.uploadKey,
          descriptor: entry.descriptor,
          anchor: entry.anchor,
          editorDocument,
          ...(entry.mutation ? { mutation: entry.mutation } : {}),
        },
      ];
    });
    const current = this.saveLane.snapshot();
    const state: NoteImageRecoveryState = {
      generation: this.generation,
      noteId: current.persisted?.id ?? null,
      stages,
      ...(this.pendingRemoval
        ? {
            pendingRemoval: {
              candidate: this.pendingRemoval.candidate,
              owner: this.pendingRemoval.owner,
              key: this.pendingRemoval.key,
              target: this.pendingRemoval.target,
            },
          }
        : {}),
    };
    return stages.length > 0 || state.pendingRemoval
      ? cloneNoteImageRecoveryState(state)
      : undefined;
  }

  restore(adapter: NoteImageEditorAdapter, recovery?: NoteImageRecoveryState | null): void {
    if (this.disposed || this.recoveryRestored || !this.isCurrent()) return;
    const safeRecovery = cloneNoteImageRecoveryState(recovery);
    this.recoveryRestored = true;
    if (!safeRecovery) return;

    const currentNoteId = this.saveLane.snapshot().persisted?.id ?? null;
    const currentDocument = adapter.getDocument();
    for (const stage of safeRecovery.stages) {
      const noteBindingMatches = stage.fileId === null || safeRecovery.noteId === currentNoteId;
      const fileId = noteBindingMatches ? stage.fileId : null;
      const uploadKey = noteBindingMatches ? stage.uploadKey : null;
      const descriptor = noteBindingMatches ? stage.descriptor : null;
      const expectedDocument = stage.mutation?.originalDocument ?? stage.editorDocument;
      let anchorValid =
        noteRichTextDocumentsEqual(currentDocument, expectedDocument) &&
        Number.isInteger(stage.anchor.from) &&
        Number.isInteger(stage.anchor.to) &&
        stage.anchor.from >= 0 &&
        stage.anchor.to >= stage.anchor.from;
      const mutation = stage.mutation
        ? {
            ...stage.mutation,
            owner: { ...stage.mutation.owner, generation: this.generation },
          }
        : null;
      if (anchorValid) {
        try {
          adapter.insertPlaceholder(stage.id, stage.anchor.from);
          anchorValid = adapter.resolveAnchor(stage.id) !== null;
        } catch {
          anchorValid = false;
        }
      }
      if (!anchorValid) adapter.removePlaceholder(stage.id);
      const restoredAnchor = anchorValid
        ? { ...stage.anchor, revision: adapter.captureAnchor().revision }
        : stage.anchor;
      const entry: InternalEntry = {
        id: stage.id,
        filename: stage.filename,
        sizeBytes: stage.sizeBytes,
        phase: mutation
          ? 'outcome-unknown'
          : !anchorValid
            ? 'needs-placement'
            : fileId
              ? 'queued'
              : 'needs-file',
        progress: 0,
        fileId,
        error: mutation
          ? 'Checking the original image commit before retrying.'
          : !anchorValid
            ? 'Choose a new position in the note before continuing this image.'
            : fileId
              ? null
              : 'Select the image again to continue this upload.',
        retryable: Boolean(mutation || (anchorValid && fileId)),
        requiresFile: !mutation && fileId === null,
        file: null,
        uploadKey,
        descriptor,
        controller: new AbortController(),
        generation: this.generation,
        active: false,
        validated: mutation !== null || fileId !== null,
        adapter,
        anchor: restoredAnchor,
        requiresPlacement: !anchorValid,
        mutation: mutation ? { ...mutation, editorRevision: restoredAnchor.revision } : null,
        reconciling: false,
        finalizationSlot: this.createFinalizationSlot(),
      };
      if (!noteBindingMatches && !mutation) {
        entry.phase = anchorValid ? 'needs-file' : 'needs-placement';
        entry.error = 'Select this image again to stage it for this Note.';
      }
      if (!anchorValid) {
        entry.phase = 'needs-placement';
        entry.retryable = false;
      }
      if (!mutation && (!anchorValid || entry.requiresFile)) this.releaseFinalizationSlot(entry);
      this.entries.set(entry.id, entry);
      this.order.push(entry.id);
      if (mutation) void this.reconcileRecoveredFinalize(entry);
    }

    const removal = safeRecovery.pendingRemoval;
    if (removal) {
      const originalMatches = noteRichTextDocumentsEqual(
        currentDocument,
        removal.candidate.originalDocument
      );
      const candidate: NoteImageRemovalCandidate = {
        ...removal.candidate,
        revision: adapter.captureAnchor().revision,
      };
      this.pendingRemoval = {
        candidate,
        adapter,
        owner: { ...removal.owner, generation: this.generation },
        key: removal.key,
        target: { ...removal.target },
        controller: new AbortController(),
        recovered: true,
        reconciling: false,
      };
      if (originalMatches) void this.reconcileRecoveredRemoval(this.pendingRemoval);
    }
    this.publish();
  }

  async reselectFile(id: string, selectedFile: File): Promise<void> {
    const entry = this.entries.get(id);
    if (
      !entry ||
      !entry.requiresFile ||
      this.disposed ||
      !this.isCurrentEntry(entry) ||
      entry.mutation
    )
      return;
    this.ensureFinalizationSlot(entry);
    entry.phase = 'hashing';
    entry.error = null;
    this.publish();
    try {
      const sha256 = await this.uploadQueue.hash(
        selectedFile,
        entry.controller.signal,
        this.hashFile
      );
      if (!this.isCurrentEntry(entry)) return;
      const format = getFormatForFilename(selectedFile.name);
      if (!sha256 || !format || !IMAGE_FORMATS.has(format)) {
        entry.phase = 'needs-file';
        entry.error = 'Choose a JPEG, PNG, WebP, or GIF image.';
        this.releaseFinalizationSlot(entry);
        this.publish();
        return;
      }
      if (
        entry.descriptor &&
        (entry.descriptor.expectedSize !== selectedFile.size ||
          entry.descriptor.expectedSha256.toLowerCase() !== sha256.toLowerCase() ||
          getFormatForFilename(entry.descriptor.originalFilename) !== format)
      ) {
        entry.phase = 'needs-file';
        entry.error =
          'This file does not match the staged upload. Cancel it to start a new upload.';
        this.releaseFinalizationSlot(entry);
        this.publish();
        return;
      }
      if (!entry.uploadKey) entry.uploadKey = this.newOperationKey();
      entry.descriptor ??= {
        originalFilename: selectedFile.name,
        declaredContentType: getDeclaredContentType(selectedFile.name),
        expectedSize: selectedFile.size,
        expectedSha256: sha256,
      };
      entry.file =
        selectedFile.name === entry.descriptor.originalFilename
          ? selectedFile
          : new File([selectedFile], entry.descriptor.originalFilename, {
              type: entry.descriptor.declaredContentType,
              lastModified: selectedFile.lastModified,
            });
      entry.requiresFile = false;
      entry.error = null;
      entry.phase = entry.requiresPlacement ? 'needs-placement' : 'queued';
      entry.validated = false;
      if (entry.requiresPlacement) this.releaseFinalizationSlot(entry);
      this.publish();
      if (entry.phase === 'queued') void this.validateAndQueue([id]);
    } catch (error) {
      if (!this.isCurrentEntry(entry)) return;
      entry.phase = 'needs-file';
      entry.error = errorMessage(error);
      this.releaseFinalizationSlot(entry);
      this.publish();
    }
  }

  retry(id: string): void {
    const entry = this.entries.get(id);
    if (
      this.disposed ||
      !entry ||
      !entry.retryable ||
      (entry.phase !== 'failed' && entry.phase !== 'outcome-unknown')
    )
      return;
    entry.error = null;
    entry.phase = 'queued';
    entry.validated = entry.fileId !== null || entry.mutation !== null;
    this.publish();
    if (entry.validated) this.pump();
    else void this.validateAndQueue([id]);
  }

  async retryAll(): Promise<void> {
    if (this.pendingRemoval) {
      if (this.saveLane.isImageMutationOwnerHeld(this.pendingRemoval.owner))
        void this.sendRemoval(this.pendingRemoval);
      else void this.reconcileRecoveredRemoval(this.pendingRemoval);
    }
    for (const entry of this.snapshot()) if (entry.retryable) this.retry(entry.id);
    await this.waitForIdle();
  }

  abandonFailed(): void {
    for (const entry of this.entries.values()) {
      if (
        !entry.mutation &&
        (entry.phase === 'failed' ||
          entry.phase === 'expired' ||
          entry.phase === 'needs-placement' ||
          entry.phase === 'needs-file')
      )
        this.cancel(entry.id);
    }
  }

  reselect(id: string): void {
    const entry = this.entries.get(id);
    if (!entry || entry.phase !== 'needs-placement' || !this.isCurrentEntry(entry)) return;
    this.ensureFinalizationSlot(entry);
    const anchor = entry.adapter.captureAnchor();
    entry.anchor = anchor;
    entry.adapter.insertPlaceholder(entry.id, anchor.from);
    entry.requiresPlacement = false;
    entry.phase = entry.requiresFile ? 'needs-file' : 'queued';
    entry.error = null;
    entry.validated = !entry.requiresFile && entry.fileId !== null;
    this.publish();
    if (!entry.requiresFile) {
      if (entry.fileId !== null) this.pump();
      else void this.validateAndQueue([id]);
    }
  }

  cancel(id: string): void {
    const entry = this.entries.get(id);
    if (!entry || entry.phase === 'attached' || entry.phase === 'outcome-unknown') return;
    if (entry.mutation) return;
    this.releaseFinalizationSlot(entry);
    entry.controller.abort();
    entry.adapter.removePlaceholder(entry.id);
    this.entries.delete(id);
    const index = this.order.indexOf(id);
    if (index >= 0) this.order.splice(index, 1);
    this.publish();
    this.resolveIdleIfNeeded();
  }

  async confirmRemoval(
    candidate: NoteImageRemovalCandidate,
    adapter: NoteImageEditorAdapter
  ): Promise<RichTextDocument | null | undefined> {
    const pending = this.pendingRemoval;
    if (pending?.candidate.id === candidate.id) return this.sendRemoval(pending);
    const operationKey = this.newOperationKey();
    const owner: ImageMutationOwner = {
      id: operationKey,
      kind: 'image-remove',
      noteId: this.saveLane.snapshot().persisted?.id ?? -1,
      generation: this.generation,
    };
    const controller = new AbortController();
    const target = await this.saveLane.prepareImageMutation(owner);
    if (!target || this.disposed || !this.isCurrent()) {
      this.saveLane.cancelImageMutation(owner);
      return undefined;
    }
    if (
      !adapter.isCurrentRemovalCandidate(candidate) ||
      !noteRichTextDocumentsEqual(
        this.saveLane.snapshot().draft.content,
        candidate.originalDocument
      )
    ) {
      this.saveLane.cancelImageMutation(owner);
      return candidate.proposedDocument;
    }
    const frozen: PendingRemoval = {
      candidate,
      adapter,
      owner,
      key: operationKey,
      target,
      controller,
      recovered: false,
      reconciling: false,
    };
    this.pendingRemoval = frozen;
    return this.sendRemoval(frozen);
  }

  async waitForIdle(): Promise<void> {
    if (!this.hasBusyEntries() && !this.pendingRemoval) return;
    await new Promise<void>((resolve) => this.idleWaiters.push(resolve));
  }

  holdForNavigation(): void {
    this.navigationHeld = true;
  }

  releaseForNavigation(): void {
    this.navigationHeld = false;
    this.pump();
  }

  snapshot(): NoteImageEntry[] {
    return this.order.flatMap((id) => {
      const entry = this.entries.get(id);
      if (!entry) return [];
      const {
        id: entryId,
        filename,
        sizeBytes,
        phase,
        progress,
        fileId,
        error,
        retryable,
        requiresFile,
      } = entry;
      return [
        {
          id: entryId,
          filename,
          sizeBytes,
          phase,
          progress,
          fileId,
          error,
          retryable,
          requiresFile,
        },
      ];
    });
  }

  hasPendingRemoval(): boolean {
    return this.pendingRemoval !== null;
  }

  reset(): void {
    this.generation += 1;
    this.recoveryRestored = false;
    for (const entry of this.entries.values()) {
      this.releaseFinalizationSlot(entry);
      entry.controller.abort();
      entry.adapter.removePlaceholder(entry.id);
    }
    this.entries.clear();
    this.order.splice(0);
    if (this.pendingRemoval) {
      this.pendingRemoval.controller.abort();
      if (!this.saveLane.snapshot().attachmentOutcomeUnknown)
        this.saveLane.cancelImageMutation(this.pendingRemoval.owner);
      this.pendingRemoval = null;
    }
    this.activeCount = 0;
    this.finalizationTail = Promise.resolve();
    this.publish();
    this.resolveIdleIfNeeded();
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.reset();
    if (this.ownsUploadQueue) this.uploadQueue.dispose();
  }

  private async validateAndQueue(ids: readonly string[]): Promise<void> {
    let policy: NoteUploadPolicy | null = null;
    try {
      policy = await this.transport.policy();
    } catch {
      // A missing policy fails closed before creating a Note or a File reservation.
    }
    if (!this.isCurrent()) return;
    for (const id of ids) {
      const entry = this.entries.get(id);
      if (!entry || entry.phase !== 'queued' || entry.fileId !== null) continue;
      if (!entry.file) {
        this.fail(entry, 'Select the image again to continue this upload.', false);
        continue;
      }
      const reason = policyError(entry.file, policy);
      if (reason) {
        this.fail(entry, reason, reason.startsWith('The image upload policy'));
        continue;
      }
      entry.validated = true;
    }
    this.pump();
  }

  private pump(): void {
    if (this.disposed || this.navigationHeld || !this.isCurrent()) return;
    while (this.activeCount < 3) {
      const entry = this.order
        .map((id) => this.entries.get(id))
        .find(
          (candidate) => candidate?.phase === 'queued' && candidate.validated && !candidate.active
        );
      if (!entry) break;
      entry.active = true;
      this.activeCount += 1;
      void this.uploadQueue
        .run(entry.controller.signal, () => this.process(entry))
        .catch((error: unknown) => {
          if (this.isCurrentEntry(entry)) this.fail(entry, errorMessage(error), true);
        })
        .finally(() => {
          entry.active = false;
          if (entry.generation === this.generation)
            this.activeCount = Math.max(0, this.activeCount - 1);
          this.publish();
          this.pump();
          this.resolveIdleIfNeeded();
        });
    }
    this.resolveIdleIfNeeded();
  }

  private async process(entry: InternalEntry): Promise<void> {
    if (!this.isCurrentEntry(entry)) return;
    if (entry.mutation) {
      await this.retryFrozenMutation(entry);
      return;
    }
    if (!entry.fileId) {
      if (!entry.file || !entry.uploadKey) {
        this.fail(entry, 'Select the image again to start a new upload.', false);
        return;
      }
      if (!entry.descriptor) {
        entry.phase = 'hashing';
        this.publish();
        try {
          const sha256 = await this.uploadQueue.hash(
            entry.file,
            entry.controller.signal,
            this.hashFile
          );
          if (!this.isCurrentEntry(entry)) return;
          const format = getFormatForFilename(entry.file.name);
          if (!sha256 || !format || !IMAGE_FORMATS.has(format)) {
            this.fail(entry, 'Choose a JPEG, PNG, WebP, or GIF image.', false);
            return;
          }
          entry.descriptor = {
            originalFilename: entry.file.name,
            declaredContentType: getDeclaredContentType(entry.file.name),
            expectedSize: entry.file.size,
            expectedSha256: sha256,
          };
        } catch (error) {
          if (this.isCurrentEntry(entry)) this.fail(entry, errorMessage(error), true);
          return;
        }
      }
      const target = await this.saveLane.ensurePersistedForFile();
      if (!target || !this.isCurrentEntry(entry)) {
        this.fail(
          entry,
          'The Note could not be saved before upload. Resolve the save issue and retry.',
          true
        );
        return;
      }
      entry.phase = 'preparing';
      this.publish();
      try {
        const prepared = await this.transport.prepare(
          target.id,
          entry.uploadKey,
          entry.descriptor,
          entry.controller.signal
        );
        if (!this.isCurrentEntry(entry)) return;
        entry.fileId = prepared.fileId;
        await this.handleUploadSnapshot(entry, prepared, target.id);
      } catch (error) {
        if (!this.isCurrentEntry(entry)) return;
        if (responseStatus(error) === null || (responseStatus(error) ?? 0) >= 500) {
          try {
            const replay = await this.transport.prepare(
              target.id,
              entry.uploadKey,
              entry.descriptor,
              entry.controller.signal
            );
            if (!this.isCurrentEntry(entry)) return;
            entry.fileId = replay.fileId;
            await this.handleUploadSnapshot(entry, replay, target.id);
            return;
          } catch (retryError) {
            this.fail(entry, errorMessage(retryError), true);
            return;
          }
        }
        this.fail(entry, errorMessage(error), false);
      }
      return;
    }

    const noteId = this.saveLane.snapshot().persisted?.id;
    if (!noteId) {
      this.fail(entry, 'The Note is no longer available for this image.', false);
      return;
    }
    entry.phase = 'verifying';
    this.publish();
    try {
      const upload = await this.transport.inspect(noteId, entry.fileId, entry.controller.signal);
      if (this.isCurrentEntry(entry)) await this.handleUploadSnapshot(entry, upload, noteId);
    } catch (error) {
      if (!this.isCurrentEntry(entry)) return;
      const status = responseStatus(error);
      if (status === null || status >= 500) {
        this.fail(
          entry,
          'Upload status is unknown. Retry to check before sending bytes again.',
          true,
          true
        );
      } else if (status === 404 && entry.uploadKey && entry.descriptor) {
        await this.replayMissingReservation(entry, noteId);
      } else {
        this.fail(entry, errorMessage(error), false);
      }
    }
  }

  private async handleUploadSnapshot(
    entry: InternalEntry,
    upload: UploadSnapshot,
    noteId: number
  ): Promise<void> {
    if (!this.isCurrentEntry(entry)) return;
    entry.fileId = upload.fileId;
    if (
      upload.lifecycle === 'EXPIRED' ||
      upload.lifecycle === 'CLEANUP_REQUESTED' ||
      upload.lifecycle === 'PURGED'
    ) {
      entry.file = null;
      entry.fileId = null;
      entry.uploadKey = null;
      entry.phase = 'expired';
      entry.requiresFile = true;
      entry.error = 'This image reservation expired. Select the image again to upload it.';
      entry.retryable = false;
      this.releaseFinalizationSlot(entry);
      this.publish();
    } else if (upload.lifecycle === 'CLAIMED') {
      await this.reconcileClaimed(entry, noteId);
    } else if (upload.lifecycle === 'VERIFIED') {
      entry.progress = 100;
      await this.finalize(entry);
    } else if (upload.lifecycle === 'PREPARED') {
      await this.transfer(entry, noteId);
    } else {
      this.fail(
        entry,
        'The image upload state is inconsistent. Check again before retrying.',
        true,
        true
      );
    }
  }

  private async replayMissingReservation(entry: InternalEntry, noteId: number): Promise<void> {
    if (!entry.uploadKey || !entry.descriptor) {
      this.fail(
        entry,
        'The original image reservation is unavailable. Select the image again.',
        false
      );
      return;
    }
    try {
      const replay = await this.transport.prepare(
        noteId,
        entry.uploadKey,
        entry.descriptor,
        entry.controller.signal
      );
      if (!this.isCurrentEntry(entry)) return;
      if (entry.fileId && replay.fileId !== entry.fileId) {
        this.fail(entry, 'The original image reservation no longer matches this Note.', false);
        return;
      }
      entry.fileId = replay.fileId;
      await this.handleUploadSnapshot(entry, replay, noteId);
    } catch (error) {
      this.fail(
        entry,
        errorMessage(error),
        responseStatus(error) === null || (responseStatus(error) ?? 0) >= 500
      );
    }
  }

  private async transfer(entry: InternalEntry, noteId: number): Promise<void> {
    if (!entry.file || !entry.fileId || !this.isCurrentEntry(entry)) {
      entry.phase = 'needs-file';
      entry.requiresFile = true;
      entry.error = 'Select the image again to continue this upload.';
      entry.retryable = false;
      this.releaseFinalizationSlot(entry);
      this.publish();
      return;
    }
    entry.phase = 'transferring';
    entry.progress = 0;
    this.publish();
    try {
      const response = await this.transport.transfer(
        noteId,
        entry.fileId,
        entry.file,
        (loaded, total) => {
          if (!this.isCurrentEntry(entry)) return;
          const progress = total > 0 ? Math.floor((loaded / total) * 100) : 0;
          entry.progress = Math.max(entry.progress, Math.min(100, progress));
          if (entry.progress >= 100) entry.phase = 'verifying';
          this.publish();
        },
        entry.controller.signal
      );
      if (!this.isCurrentEntry(entry)) return;
      if (response.disposition === 'VERIFIED' || response.disposition === 'ALREADY_VERIFIED') {
        entry.progress = 100;
        await this.finalize(entry);
      } else if (response.disposition === 'OUTCOME_UNKNOWN') {
        await this.inspectAfterTransfer(entry, noteId);
      } else {
        this.fail(entry, 'The image transfer needs to be retried.', true);
      }
    } catch (error) {
      if (!this.isCurrentEntry(entry)) return;
      const status = responseStatus(error);
      if (status !== null && status < 500) {
        this.fail(entry, errorMessage(error), false);
        return;
      }
      await this.inspectAfterTransfer(entry, noteId);
    }
  }

  private async inspectAfterTransfer(entry: InternalEntry, noteId: number): Promise<void> {
    if (!entry.fileId || !this.isCurrentEntry(entry)) return;
    try {
      const upload = await this.transport.inspect(noteId, entry.fileId, entry.controller.signal);
      await this.handleUploadSnapshot(entry, upload, noteId);
    } catch {
      this.fail(
        entry,
        'The transfer result is unknown. Check upload status before retrying.',
        true,
        true
      );
    }
  }

  private async finalize(entry: InternalEntry): Promise<void> {
    if (!entry.fileId || !this.isCurrentEntry(entry)) return;
    entry.phase = 'finalizing';
    this.publish();
    await this.runFinalizationInOrder(entry, () => this.finalizeInTurn(entry));
  }

  private async finalizeInTurn(entry: InternalEntry): Promise<void> {
    if (!entry.fileId || !this.isCurrentEntry(entry)) return;
    const initialTarget = this.saveLane.snapshot().persisted;
    if (!initialTarget) {
      this.fail(entry, 'The Note is not ready for this image.', true);
      return;
    }
    let operationKey: string;
    try {
      operationKey = this.newOperationKey();
    } catch (error) {
      this.fail(entry, errorMessage(error), false);
      return;
    }
    const owner: ImageMutationOwner = {
      id: operationKey,
      kind: 'image-finalize',
      noteId: initialTarget.id,
      fileId: entry.fileId,
      generation: entry.generation,
    };
    const target = await this.saveLane.prepareImageMutation(owner);
    if (!target || !this.isCurrentEntry(entry)) {
      this.saveLane.cancelImageMutation(owner);
      this.fail(entry, 'The Note could not be saved before committing this image.', true);
      return;
    }
    const originalDocument = entry.adapter.getDocument();
    if (!noteRichTextDocumentsEqual(originalDocument, this.saveLane.snapshot().draft.content)) {
      this.saveLane.cancelImageMutation(owner);
      this.fail(
        entry,
        'The editor changed before the image could be placed. Retry after it saves.',
        true
      );
      return;
    }
    const anchor = entry.adapter.captureAnchor();
    const proposed = entry.adapter.buildInsertionCandidate(entry.id, entry.fileId);
    if (proposed === null) {
      this.saveLane.cancelImageMutation(owner);
      entry.phase = 'needs-placement';
      entry.requiresPlacement = true;
      entry.error = 'Choose a new position in the note, then reinsert this verified image.';
      entry.retryable = false;
      this.releaseFinalizationSlot(entry);
      this.publish();
      return;
    }
    const frozen: FrozenImageMutation = {
      owner,
      key: operationKey,
      expectedVersion: target.version,
      content: cloneDocument(proposed),
      originalDocument: cloneDocument(originalDocument),
      editorRevision: anchor.revision,
    };
    entry.mutation = frozen;
    entry.phase = 'finalizing';
    this.publish();
    await this.sendFinalize(entry, frozen);
  }

  private async sendFinalize(entry: InternalEntry, frozen: FrozenImageMutation): Promise<void> {
    try {
      const response = await this.transport.finalize(
        frozen.owner.noteId,
        frozen.owner.fileId!,
        frozen.key,
        frozen.expectedVersion,
        frozen.content,
        entry.controller.signal
      );
      if (!this.isCurrentEntry(entry)) return;
      this.onNoteChanged?.(response.note);
      const committed = this.saveLane.completeImageMutation(
        response.note,
        response.committedVersion,
        frozen.expectedVersion,
        frozen.content,
        frozen.owner
      );
      if (response.committedVersion !== frozen.expectedVersion + 1) {
        entry.phase = 'outcome-unknown';
        entry.error =
          'The server could not confirm the expected image commit version. Retry to reconcile it.';
        entry.retryable = true;
        this.saveLane.markImageMutationUnknown(frozen.owner);
        this.publish();
        return;
      }
      const applied = entry.adapter.applyCommittedInsertion(
        entry.id,
        frozen.editorRevision,
        frozen.originalDocument,
        frozen.content,
        frozen.content
      );
      if (applied !== 'applied') {
        entry.phase = 'failed';
        entry.error =
          'The image was saved, but its editor position changed. Review the Note before continuing.';
        entry.retryable = false;
        entry.mutation = null;
        this.publish();
        return;
      }
      if (!committed) {
        entry.phase = 'failed';
        entry.error = 'The image was saved, and a newer Note version needs conflict resolution.';
        entry.retryable = false;
        entry.mutation = null;
        entry.file = null;
        this.publish();
        return;
      }
      entry.mutation = null;
      entry.file = null;
      entry.phase = 'attached';
      entry.progress = 100;
      entry.error = null;
      entry.retryable = false;
      this.publish();
    } catch (error) {
      if (!this.isCurrentEntry(entry)) return;
      const status = responseStatus(error);
      if (status === 409) {
        this.saveLane.markImageMutationUnknown(frozen.owner);
        entry.phase = 'outcome-unknown';
        entry.error = 'The image commit needs reconciliation. Retry to check the same operation.';
        entry.retryable = true;
      } else if (status === 401 || status === null || status >= 500) {
        this.saveLane.markImageMutationUnknown(frozen.owner);
        entry.phase = 'outcome-unknown';
        entry.error = 'The image commit result is unknown. Retry to check the same operation.';
        entry.retryable = true;
      } else {
        this.saveLane.cancelImageMutation(frozen.owner);
        entry.mutation = null;
        entry.phase = 'failed';
        entry.error = errorMessage(error);
        entry.retryable = status === 422;
      }
      this.publish();
    }
  }

  private async reconcileRecoveredFinalize(entry: InternalEntry): Promise<void> {
    await this.runFinalizationInOrder(entry, () => this.reconcileRecoveredFinalizeInTurn(entry));
  }

  private async reconcileRecoveredFinalizeInTurn(entry: InternalEntry): Promise<void> {
    const frozen = entry.mutation;
    if (!frozen || entry.reconciling || !this.isCurrentEntry(entry)) return;
    entry.reconciling = true;
    entry.phase = 'outcome-unknown';
    entry.retryable = true;
    entry.error = 'Checking whether the original image commit completed.';
    this.publish();
    try {
      const latest = await this.transport.getNote(frozen.owner.noteId, entry.controller.signal);
      if (!this.isCurrentEntry(entry)) return;
      this.onNoteChanged?.(latest);
      const outcome = this.saveLane.reconcileRecoveredImageMutation(
        latest,
        frozen.expectedVersion,
        frozen.originalDocument,
        frozen.content,
        frozen.owner
      );
      if (outcome === 'committed') {
        const applied = entry.adapter.applyCommittedInsertion(
          entry.id,
          frozen.editorRevision,
          frozen.originalDocument,
          frozen.content,
          frozen.content
        );
        entry.mutation = null;
        entry.file = null;
        entry.requiresFile = false;
        entry.retryable = false;
        if (applied === 'applied') {
          entry.phase = 'attached';
          entry.progress = 100;
          entry.error = null;
        } else {
          entry.phase = 'failed';
          entry.error =
            'The image commit was confirmed, but its saved position changed. Review the Note.';
        }
        this.publish();
        return;
      }
      if (outcome === 'conflict') {
        entry.phase = 'outcome-unknown';
        entry.error =
          'The Note changed during image recovery. Resolve the Note conflict before continuing.';
        entry.retryable = false;
        this.publish();
        return;
      }
      if (
        !noteRichTextDocumentsEqual(entry.adapter.getDocument(), frozen.originalDocument) ||
        entry.adapter.resolveAnchor(entry.id) === null
      ) {
        this.saveLane.cancelImageMutation(frozen.owner);
        entry.phase = 'needs-placement';
        entry.requiresPlacement = true;
        entry.retryable = false;
        entry.error = 'The image was not committed. Choose a new position before retrying it.';
        this.publish();
        return;
      }
      const target = await this.saveLane.prepareImageMutation(frozen.owner);
      if (!this.isCurrentEntry(entry)) {
        this.saveLane.cancelImageMutation(frozen.owner);
        return;
      }
      if (
        !target ||
        target.id !== frozen.owner.noteId ||
        target.version !== frozen.expectedVersion
      ) {
        this.saveLane.cancelImageMutation(frozen.owner);
        entry.phase = 'outcome-unknown';
        entry.error = 'The Note version changed before the original image commit could be retried.';
        entry.retryable = false;
        this.publish();
        return;
      }
      entry.phase = 'finalizing';
      entry.error = null;
      this.publish();
      await this.sendFinalize(entry, frozen);
    } catch {
      if (!this.isCurrentEntry(entry)) return;
      entry.phase = 'outcome-unknown';
      entry.error = 'The image commit remains unknown. Retry to check the same operation.';
      entry.retryable = true;
      this.publish();
    } finally {
      entry.reconciling = false;
      this.resolveIdleIfNeeded();
    }
  }

  private async reconcileRecoveredRemoval(pending: PendingRemoval): Promise<void> {
    if (pending.reconciling || !this.isCurrent()) return;
    pending.reconciling = true;
    try {
      const latest = await this.transport.getNote(pending.target.id, pending.controller.signal);
      if (!this.isCurrent() || this.pendingRemoval !== pending) return;
      this.onNoteChanged?.(latest);
      const outcome = this.saveLane.reconcileRecoveredImageMutation(
        latest,
        pending.target.version,
        pending.candidate.originalDocument,
        pending.candidate.proposedDocument,
        pending.owner
      );
      if (outcome === 'committed') {
        if (pending.recovered)
          pending.adapter.applyConfirmedDocument(pending.candidate, latest.content);
        this.pendingRemoval = null;
        this.publish();
        this.resolveIdleIfNeeded();
        return;
      }
      if (outcome === 'conflict') return;
      if (
        !noteRichTextDocumentsEqual(
          pending.adapter.getDocument(),
          pending.candidate.originalDocument
        )
      )
        return;
      const target = await this.saveLane.prepareImageMutation(pending.owner);
      if (!this.isCurrent() || this.pendingRemoval !== pending) {
        this.saveLane.cancelImageMutation(pending.owner);
        return;
      }
      if (!target || target.id !== pending.target.id || target.version !== pending.target.version) {
        this.saveLane.cancelImageMutation(pending.owner);
        return;
      }
      await this.sendRemoval(pending);
    } catch {
      // Keep the original frozen key/body and wait for an explicit retry.
    } finally {
      pending.reconciling = false;
      this.resolveIdleIfNeeded();
    }
  }

  private async retryFrozenMutation(entry: InternalEntry): Promise<void> {
    await this.runFinalizationInOrder(entry, () => this.retryFrozenMutationInTurn(entry));
  }

  private async retryFrozenMutationInTurn(entry: InternalEntry): Promise<void> {
    const frozen = entry.mutation;
    if (!frozen) return;
    if (!this.saveLane.isImageMutationOwnerHeld(frozen.owner)) {
      await this.reconcileRecoveredFinalizeInTurn(entry);
      return;
    }
    entry.phase = 'finalizing';
    entry.error = null;
    this.publish();
    await this.sendFinalize(entry, frozen);
  }

  private async reconcileClaimed(entry: InternalEntry, noteId: number): Promise<void> {
    await this.runFinalizationInOrder(entry, () => this.reconcileClaimedInTurn(entry, noteId));
  }

  private async reconcileClaimedInTurn(entry: InternalEntry, noteId: number): Promise<void> {
    const frozen = entry.mutation;
    if (!frozen) {
      this.fail(
        entry,
        'The image is already claimed. Reload the Note before retrying this upload.',
        false,
        true
      );
      return;
    }
    try {
      const note = await this.transport.getNote(noteId, entry.controller.signal);
      if (!this.isCurrentEntry(entry)) return;
      this.onNoteChanged?.(note);
      const committed = this.saveLane.completeImageMutation(
        note,
        frozen.expectedVersion + 1,
        frozen.expectedVersion,
        frozen.content,
        frozen.owner
      );
      if (committed && noteRichTextDocumentsEqual(note.content, frozen.content)) {
        const applied = entry.adapter.applyCommittedInsertion(
          entry.id,
          frozen.editorRevision,
          frozen.originalDocument,
          frozen.content,
          frozen.content
        );
        if (applied === 'applied') {
          entry.mutation = null;
          entry.file = null;
          entry.phase = 'attached';
          entry.progress = 100;
          entry.error = null;
          entry.retryable = false;
          this.publish();
          return;
        }
      }
      entry.phase = 'failed';
      entry.error =
        'The Note changed while checking the image commit. Resolve the conflict before retrying.';
      entry.retryable = false;
      entry.mutation = null;
      this.publish();
    } catch {
      this.fail(
        entry,
        'The Note image commit remains unknown. Retry after the connection returns.',
        true,
        true
      );
    }
  }

  private async sendRemoval(pending: PendingRemoval): Promise<RichTextDocument | null | undefined> {
    let result: RichTextDocument | null | undefined;
    const operation = this.removalTail.then(async () => {
      if (
        !this.isCurrent() ||
        pending.owner.generation !== this.generation ||
        this.pendingRemoval !== pending ||
        !this.saveLane.isImageMutationOwnerHeld(pending.owner)
      )
        return;
      try {
        const response = await this.transport.remove(
          pending.target.id,
          pending.key,
          pending.target.version,
          pending.candidate.proposedDocument,
          pending.controller.signal
        );
        if (pending.owner.generation !== this.generation || this.pendingRemoval !== pending) return;
        this.onNoteChanged?.(response.note);
        const committed = this.saveLane.completeImageMutation(
          response.note,
          response.committedVersion,
          pending.target.version,
          pending.candidate.proposedDocument,
          pending.owner
        );
        const applied =
          pending.recovered && committed
            ? pending.adapter.applyConfirmedDocument(pending.candidate, response.note.content)
            : 'applied';
        if (committed && applied === 'applied') result = response.note.content;
        else {
          result = pending.candidate.proposedDocument;
        }
        this.pendingRemoval = null;
      } catch (error) {
        if (pending.owner.generation !== this.generation || this.pendingRemoval !== pending) return;
        const status = responseStatus(error);
        if (status === 409) {
          try {
            const latest = await this.transport.getNote(
              pending.target.id,
              pending.controller.signal
            );
            if (
              latest.version === pending.target.version + 1 &&
              noteRichTextDocumentsEqual(latest.content, pending.candidate.proposedDocument)
            ) {
              this.onNoteChanged?.(latest);
              this.saveLane.completeImageMutation(
                latest,
                latest.version,
                pending.target.version,
                pending.candidate.proposedDocument,
                pending.owner
              );
              result = latest.content;
              this.pendingRemoval = null;
              return;
            }
          } catch {
            // Keep the same immutable request and held lane until its result can be confirmed.
          }
        }
        this.saveLane.markImageMutationUnknown(pending.owner);
        this.pendingRemoval = pending;
        result = undefined;
      }
    });
    this.removalTail = operation.then(
      () => undefined,
      () => undefined
    );
    await operation;
    this.resolveIdleIfNeeded();
    return result;
  }

  private newOperationKey(): string {
    return this.createRequestId();
  }

  private createFinalizationSlot(): FinalizationSlot {
    const predecessor = this.finalizationTail;
    let release!: () => void;
    const completed = new Promise<void>((resolve) => {
      release = resolve;
    });
    this.finalizationTail = predecessor.then(() => completed);
    return { predecessor, release, released: false, running: null };
  }

  private ensureFinalizationSlot(entry: InternalEntry): void {
    if (entry.finalizationSlot.released) entry.finalizationSlot = this.createFinalizationSlot();
  }

  private releaseFinalizationSlot(entry: InternalEntry): void {
    if (entry.finalizationSlot.released) return;
    entry.finalizationSlot.released = true;
    entry.finalizationSlot.release();
  }

  private shouldReleaseFinalizationSlot(entry: InternalEntry): boolean {
    return (
      entry.phase === 'attached' ||
      entry.phase === 'needs-placement' ||
      entry.phase === 'needs-file' ||
      entry.phase === 'expired' ||
      (entry.phase === 'failed' && !entry.retryable)
    );
  }

  private async runFinalizationInOrder(
    entry: InternalEntry,
    operation: () => Promise<void>
  ): Promise<void> {
    const slot = entry.finalizationSlot;
    if (slot.running) return slot.running;
    const running = (async () => {
      await slot.predecessor;
      if (!this.isCurrentEntry(entry)) {
        this.releaseFinalizationSlot(entry);
        return;
      }
      try {
        await operation();
      } finally {
        if (this.shouldReleaseFinalizationSlot(entry)) this.releaseFinalizationSlot(entry);
      }
    })();
    slot.running = running;
    try {
      await running;
    } finally {
      if (slot.running === running) slot.running = null;
      this.resolveIdleIfNeeded();
    }
  }

  private fail(
    entry: InternalEntry,
    error: string,
    retryable: boolean,
    outcomeUnknown = false
  ): void {
    entry.phase = outcomeUnknown ? 'outcome-unknown' : 'failed';
    entry.error = error;
    entry.retryable = retryable;
    if (entry.phase === 'failed' && !retryable) this.releaseFinalizationSlot(entry);
    this.publish();
  }

  private isCurrent(): boolean {
    return !this.disposed && (this.canDispatch?.() ?? true);
  }

  private isCurrentEntry(entry: InternalEntry): boolean {
    return (
      this.isCurrent() &&
      entry.generation === this.generation &&
      this.entries.get(entry.id) === entry
    );
  }

  private publish(): void {
    if (!this.disposed) this.onChange(this.snapshot());
  }

  private resolveIdleIfNeeded(): void {
    if (this.hasBusyEntries() || this.pendingRemoval !== null) return;
    for (const resolve of this.idleWaiters.splice(0)) resolve();
  }

  private hasBusyEntries(): boolean {
    return [...this.entries.values()].some(
      (entry) =>
        entry.reconciling ||
        entry.finalizationSlot.running !== null ||
        ['queued', 'hashing', 'preparing', 'transferring', 'verifying', 'finalizing'].includes(
          entry.phase
        )
    );
  }
}
