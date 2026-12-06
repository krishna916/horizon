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
import { noteImageEditorDocumentMatches, noteRichTextDocumentsEqual } from './noteImageDocument';
import { cloneNoteImageRecoveryState } from './noteImageRecovery';
import type {
  NoteImageRecoveryMutation,
  NoteImageRecoveryStage,
  NoteImageRecoveryState,
} from './noteImageRecovery';
import type {
  NoteImageEditorAdapter,
  NoteImagePlaceholderPresentation,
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
  readonly placeholderVisible: boolean;
}

export type NoteImageMutationOutcome =
  | { readonly kind: 'committed'; readonly committedVersion: number; readonly note: NoteDetail }
  | {
      readonly kind: 'conflict';
      readonly latest?: NoteDetail;
      /** Present only when this operation's receipt was confirmed before the newer state conflicted. */
      readonly committedVersion?: number;
    }
  | { readonly kind: 'stale' }
  | { readonly kind: 'rejected'; readonly retryable: boolean; readonly message: string }
  | { readonly kind: 'outcome-unknown'; readonly message: string };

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
  cancelImageMutation: (owner: ImageMutationOwner) => boolean;
  markImageMutationUnknown: (owner: ImageMutationOwner) => void;
  conflictImageMutation: (owner: ImageMutationOwner, latest?: NoteDetail) => boolean;
  holdRecoveredImageMutation?: (owner: ImageMutationOwner) => boolean;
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

interface FinalizationGate {
  readonly promise: Promise<void>;
  readonly released: boolean;
  readonly release: () => void;
}

function createFinalizationGate(initiallyReleased = false): FinalizationGate {
  let released = initiallyReleased;
  let resolve!: () => void;
  const promise = initiallyReleased
    ? Promise.resolve()
    : new Promise<void>((complete) => {
        resolve = complete;
      });
  return {
    promise,
    get released() {
      return released;
    },
    release() {
      if (released) return;
      released = true;
      resolve();
    },
  };
}

interface FinalizationSlot {
  readonly predecessor: FinalizationGate;
  readonly gate: FinalizationGate;
  locallyReleased: boolean;
  running: Promise<void> | null;
  waitingForPredecessor: boolean;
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
  inFlight: boolean;
  running: Promise<NoteImageMutationOutcome> | null;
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

function isValidImageMutationReceipt(
  response: NoteImageMutationResponse,
  noteId: number,
  expectedVersion: number,
  committedContent: RichTextDocument | null
): boolean {
  return (
    Number.isSafeInteger(response.committedVersion) &&
    response.committedVersion === expectedVersion + 1 &&
    response.note.id === noteId &&
    Number.isSafeInteger(response.note.version) &&
    response.note.version >= response.committedVersion &&
    (response.note.version > response.committedVersion ||
      noteRichTextDocumentsEqual(response.note.content, committedContent))
  );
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
  private recoveredMutationFence = false;
  private removalTail: Promise<void> = Promise.resolve();
  private finalizationTail = createFinalizationGate(true);
  private idleWaiters: Array<() => void> = [];
  private readonly deferredFinalizationReleases = new Set<FinalizationSlot>();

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
        placeholderVisible: true,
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
      const mappedPosition = entry.adapter.resolveAnchor(entry.id);
      const currentRevision = entry.adapter.captureAnchor().revision;
      return [
        {
          id: entry.id,
          filename: entry.filename,
          sizeBytes: entry.sizeBytes,
          fileId: entry.fileId,
          uploadKey: entry.uploadKey,
          descriptor: entry.descriptor,
          anchor:
            mappedPosition === null
              ? entry.anchor
              : { from: mappedPosition, to: mappedPosition, revision: currentRevision },
          ...(mappedPosition === null ? { placementMissing: true } : {}),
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

    const recoveredOwner =
      safeRecovery.pendingRemoval?.owner ??
      safeRecovery.stages.find((stage) => stage.mutation)?.mutation?.owner;
    const recoveredMutationOwner = recoveredOwner
      ? { ...recoveredOwner, generation: this.generation }
      : null;
    if (recoveredMutationOwner && this.saveLane.holdRecoveredImageMutation) {
      this.saveLane.holdRecoveredImageMutation(recoveredMutationOwner);
    }

    const currentNoteId = this.saveLane.snapshot().persisted?.id ?? null;
    const currentDocument = adapter.getDocument();
    for (const stage of safeRecovery.stages) {
      this.restoreStageEntry(
        stage,
        adapter,
        currentNoteId,
        currentDocument,
        safeRecovery.noteId,
        recoveredMutationOwner
      );
    }

    this.restorePendingRemoval(safeRecovery.pendingRemoval, adapter, recoveredMutationOwner);
    this.recoveredMutationFence = Boolean(
      this.pendingRemoval?.recovered ||
      [...this.entries.values()].some((entry) => entry.mutation !== null)
    );
    this.prioritizeRecoveredFinalizations();
    this.publish();
    if (this.pendingRemoval?.recovered) void this.reconcileRecoveredRemoval(this.pendingRemoval);
    else {
      for (const entry of this.entries.values()) {
        if (entry.mutation) void this.reconcileRecoveredFinalize(entry);
      }
    }
    if (!this.recoveredMutationFence) this.pump();
  }

  private restoreStageEntry(
    stage: NoteImageRecoveryStage,
    adapter: NoteImageEditorAdapter,
    currentNoteId: number | null,
    currentDocument: RichTextDocument,
    recoveryNoteId: number | null,
    recoveredMutationOwner: ImageMutationOwner | null
  ): void {
    const noteBindingMatches = stage.fileId === null || recoveryNoteId === currentNoteId;
    const fileId = noteBindingMatches ? stage.fileId : null;
    const mutation = this.restoreMutation(stage.mutation, recoveredMutationOwner);
    const expectedDocument = mutation?.originalDocument ?? stage.editorDocument;
    const restoredAnchor = this.restoreStageAnchor(
      stage,
      adapter,
      currentDocument,
      expectedDocument
    );
    const anchorValid = restoredAnchor !== null;
    const entry = this.createRestoredStageEntry(
      stage,
      adapter,
      fileId,
      mutation,
      restoredAnchor,
      anchorValid,
      noteBindingMatches
    );
    if (restoredAnchor === null) adapter.removePlaceholder(stage.id);
    if (!noteBindingMatches && !mutation) {
      entry.phase = anchorValid ? 'needs-file' : 'needs-placement';
      entry.error = 'Select this image again to stage it for this Note.';
    }
    if (!anchorValid && !mutation) {
      entry.phase = 'needs-placement';
      entry.retryable = false;
    }
    if (!mutation && (!anchorValid || entry.requiresFile)) this.releaseFinalizationSlot(entry);
    this.entries.set(entry.id, entry);
    this.order.push(entry.id);
  }

  private createRestoredStageEntry(
    stage: NoteImageRecoveryStage,
    adapter: NoteImageEditorAdapter,
    fileId: string | null,
    mutation: FrozenImageMutation | null,
    restoredAnchor: NoteImageSelectionAnchor | null,
    anchorValid: boolean,
    noteBindingMatches: boolean
  ): InternalEntry {
    return {
      id: stage.id,
      filename: stage.filename,
      sizeBytes: stage.sizeBytes,
      phase: this.recoveredStagePhase(mutation, anchorValid, fileId),
      progress: 0,
      fileId,
      error: this.recoveredStageError(mutation, anchorValid, fileId),
      retryable: Boolean(mutation || (anchorValid && fileId)),
      requiresFile: !mutation && fileId === null,
      file: null,
      uploadKey: noteBindingMatches ? stage.uploadKey : null,
      descriptor: noteBindingMatches ? stage.descriptor : null,
      controller: new AbortController(),
      generation: this.generation,
      active: false,
      validated: mutation !== null || fileId !== null,
      adapter,
      anchor: restoredAnchor ?? stage.anchor,
      requiresPlacement: !anchorValid,
      placeholderVisible: anchorValid,
      mutation: mutation
        ? { ...mutation, editorRevision: restoredAnchor?.revision ?? stage.anchor.revision }
        : null,
      reconciling: false,
      finalizationSlot: this.createFinalizationSlot(),
    };
  }

  private restoreMutation(
    mutation: NoteImageRecoveryStage['mutation'],
    recoveredMutationOwner: ImageMutationOwner | null
  ): FrozenImageMutation | null {
    if (!mutation) return null;
    return {
      ...mutation,
      owner:
        recoveredMutationOwner?.id === mutation.owner.id
          ? recoveredMutationOwner
          : { ...mutation.owner, generation: this.generation },
    };
  }

  private restoreStageAnchor(
    stage: NoteImageRecoveryStage,
    adapter: NoteImageEditorAdapter,
    currentDocument: RichTextDocument,
    expectedDocument: RichTextDocument
  ): NoteImageSelectionAnchor | null {
    const valid =
      !stage.placementMissing &&
      noteRichTextDocumentsEqual(currentDocument, expectedDocument) &&
      Number.isInteger(stage.anchor.from) &&
      Number.isInteger(stage.anchor.to) &&
      stage.anchor.from >= 0 &&
      stage.anchor.to >= stage.anchor.from;
    if (!valid) return null;
    try {
      adapter.insertPlaceholder(stage.id, stage.anchor.from);
      if (adapter.resolveAnchor(stage.id) === null) return null;
      return { ...stage.anchor, revision: adapter.captureAnchor().revision };
    } catch {
      return null;
    }
  }

  private recoveredStagePhase(
    mutation: FrozenImageMutation | null,
    anchorValid: boolean,
    fileId: string | null
  ): NoteImageEntry['phase'] {
    if (mutation) return 'outcome-unknown';
    if (!anchorValid) return 'needs-placement';
    return fileId ? 'queued' : 'needs-file';
  }

  private recoveredStageError(
    mutation: FrozenImageMutation | null,
    anchorValid: boolean,
    fileId: string | null
  ): string | null {
    if (mutation) return 'Checking the original image commit before retrying.';
    if (!anchorValid) return 'Choose a new position in the note before continuing this image.';
    return fileId ? null : 'Select the image again to continue this upload.';
  }

  private restorePendingRemoval(
    removal: NoteImageRecoveryState['pendingRemoval'],
    adapter: NoteImageEditorAdapter,
    recoveredMutationOwner: ImageMutationOwner | null
  ): void {
    if (!removal) return;
    const candidate: NoteImageRemovalCandidate = {
      ...removal.candidate,
      revision: adapter.captureAnchor().revision,
    };
    this.pendingRemoval = {
      candidate,
      adapter,
      owner:
        recoveredMutationOwner?.id === removal.owner.id
          ? recoveredMutationOwner
          : { ...removal.owner, generation: this.generation },
      key: removal.key,
      target: { ...removal.target },
      controller: new AbortController(),
      recovered: true,
      reconciling: false,
      inFlight: false,
      running: null,
    };
  }

  async reselectFile(id: string, selectedFile: File): Promise<void> {
    const entry = this.entries.get(id);
    if (!this.canReselectFile(entry)) return;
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
      const fileError = this.reselectedFileError(entry, selectedFile, sha256, format);
      if (fileError) {
        entry.phase = 'needs-file';
        entry.error = fileError;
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
      entry.validated = entry.fileId !== null;
      if (entry.requiresPlacement) this.releaseFinalizationSlot(entry);
      this.publish();
      if (entry.phase === 'queued') {
        if (entry.validated) this.pump();
        else void this.validateAndQueue([id]);
      }
    } catch (error) {
      if (!this.isCurrentEntry(entry)) return;
      entry.phase = 'needs-file';
      entry.error = errorMessage(error);
      this.releaseFinalizationSlot(entry);
      this.publish();
    }
  }

  private reselectedFileError(
    entry: InternalEntry,
    selectedFile: File,
    sha256: Awaited<ReturnType<NoteFileUploadQueue['hash']>>,
    format: ReturnType<typeof getFormatForFilename>
  ): string | null {
    if (!sha256 || !format || !IMAGE_FORMATS.has(format))
      return 'Choose a JPEG, PNG, WebP, or GIF image.';
    if (
      entry.descriptor &&
      (entry.descriptor.expectedSize !== selectedFile.size ||
        entry.descriptor.expectedSha256.toLowerCase() !== sha256.toLowerCase() ||
        getFormatForFilename(entry.descriptor.originalFilename) !== format)
    )
      return 'This file does not match the staged upload. Cancel it to start a new upload.';
    return null;
  }

  private canReselectFile(entry: InternalEntry | undefined): entry is InternalEntry {
    return Boolean(
      entry && entry.requiresFile && !this.disposed && this.isCurrentEntry(entry) && !entry.mutation
    );
  }

  retry(id: string): void {
    const entry = this.entries.get(id);
    if (this.disposed || !entry || !this.canRetryEntry(entry)) return;
    this.ensureFinalizationSlot(entry);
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
  ): Promise<NoteImageMutationOutcome> {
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
      return {
        kind: 'rejected',
        retryable: true,
        message: 'The Note could not be prepared for image removal.',
      };
    }
    if (
      !adapter.isCurrentRemovalCandidate(candidate) ||
      !noteImageEditorDocumentMatches(
        candidate.originalDocument,
        this.saveLane.snapshot().draft.content
      )
    ) {
      this.saveLane.cancelImageMutation(owner);
      return { kind: 'stale' };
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
      inFlight: false,
      running: null,
    };
    this.pendingRemoval = frozen;
    this.publish();
    return this.sendRemoval(frozen);
  }

  async waitForIdle(): Promise<void> {
    if (!this.hasBusyEntries() && !this.pendingRemoval?.inFlight) return;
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
        requiresFile,
      } = entry;
      let placeholderVisible = false;
      try {
        placeholderVisible = entry.adapter.resolveAnchor(entry.id) !== null;
      } catch {
        // The summary retains actions when the editor has already detached the widget.
      }
      return [
        {
          id: entryId,
          filename,
          sizeBytes,
          phase,
          progress,
          fileId,
          error,
          retryable: this.canRetryEntry(entry),
          requiresFile,
          placeholderVisible,
        },
      ];
    });
  }

  onSaveLaneChanged(): void {
    this.publish();
    if (this.recoveredMutationFence) {
      const lane = this.saveLane.snapshot();
      const laneCanReconcile =
        !lane.attachmentMutationBusy &&
        !lane.attachmentOutcomeUnknown &&
        lane.phase !== 'conflict' &&
        lane.phase !== 'failed' &&
        lane.phase !== 'paused';
      if (laneCanReconcile) {
        if (this.pendingRemoval?.recovered) {
          void this.reconcileRecoveredRemoval(this.pendingRemoval);
          return;
        }
        const recovered = [...this.entries.values()].find((entry) => entry.mutation !== null);
        if (recovered) {
          void this.reconcileRecoveredFinalize(recovered);
          return;
        }
      }
    }
    this.resumeRecoveredMutationFence();
  }

  hasPendingRemoval(): boolean {
    return this.pendingRemoval !== null;
  }

  reset(): void {
    this.generation += 1;
    this.recoveryRestored = false;
    this.recoveredMutationFence = false;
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
    this.finalizationTail = createFinalizationGate(true);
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
          (candidate) =>
            candidate?.phase === 'queued' &&
            candidate.validated &&
            !candidate.active &&
            (!this.recoveredMutationFence || candidate.mutation !== null)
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
    if (entry.fileId) {
      await this.inspectExistingUpload(entry, entry.fileId);
      return;
    }
    await this.stageNewUpload(entry);
  }

  private async stageNewUpload(entry: InternalEntry): Promise<void> {
    if (!entry.fileId) {
      if (!entry.file || !entry.uploadKey) {
        this.fail(entry, 'Select the image again to start a new upload.', false);
        return;
      }
      if (!entry.descriptor && !(await this.ensureUploadDescriptor(entry))) return;
      const target = await this.saveLane.ensurePersistedForFile();
      if (!target || !this.isCurrentEntry(entry)) {
        this.fail(
          entry,
          'The Note could not be saved before upload. Resolve the save issue and retry.',
          true
        );
        return;
      }
      await this.prepareUploadReservation(entry, target.id);
    }
  }

  private async ensureUploadDescriptor(entry: InternalEntry): Promise<boolean> {
    entry.phase = 'hashing';
    this.publish();
    try {
      const sha256 = await this.uploadQueue.hash(
        entry.file!,
        entry.controller.signal,
        this.hashFile
      );
      if (!this.isCurrentEntry(entry)) return false;
      const format = getFormatForFilename(entry.file!.name);
      if (!sha256 || !format || !IMAGE_FORMATS.has(format)) {
        this.fail(entry, 'Choose a JPEG, PNG, WebP, or GIF image.', false);
        return false;
      }
      entry.descriptor = {
        originalFilename: entry.file!.name,
        declaredContentType: getDeclaredContentType(entry.file!.name),
        expectedSize: entry.file!.size,
        expectedSha256: sha256,
      };
      return true;
    } catch (error) {
      if (this.isCurrentEntry(entry)) this.fail(entry, errorMessage(error), true);
      return false;
    }
  }

  private async prepareUploadReservation(entry: InternalEntry, noteId: number): Promise<void> {
    entry.phase = 'preparing';
    this.publish();
    try {
      const prepared = await this.transport.prepare(
        noteId,
        entry.uploadKey!,
        entry.descriptor!,
        entry.controller.signal
      );
      if (!this.isCurrentEntry(entry)) return;
      entry.fileId = prepared.fileId;
      await this.handleUploadSnapshot(entry, prepared, noteId);
    } catch (error) {
      if (!this.isCurrentEntry(entry)) return;
      if (responseStatus(error) === null || (responseStatus(error) ?? 0) >= 500) {
        try {
          const replay = await this.transport.prepare(
            noteId,
            entry.uploadKey!,
            entry.descriptor!,
            entry.controller.signal
          );
          if (!this.isCurrentEntry(entry)) return;
          entry.fileId = replay.fileId;
          await this.handleUploadSnapshot(entry, replay, noteId);
          return;
        } catch (retryError) {
          this.fail(entry, errorMessage(retryError), true);
          return;
        }
      }
      this.fail(entry, errorMessage(error), false);
    }
  }

  private async inspectExistingUpload(entry: InternalEntry, fileId: string): Promise<void> {
    const noteId = this.saveLane.snapshot().persisted?.id;
    if (!noteId) {
      this.fail(entry, 'The Note is no longer available for this image.', false);
      return;
    }
    entry.phase = 'verifying';
    this.publish();
    try {
      const upload = await this.transport.inspect(noteId, fileId, entry.controller.signal);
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
    this.scheduleFinalization(entry, () => this.finalizeInTurn(entry));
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
    if (!noteImageEditorDocumentMatches(originalDocument, this.saveLane.snapshot().draft.content)) {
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
      this.reconcileFinalizeResponse(entry, frozen, response);
    } catch (error) {
      if (!this.isCurrentEntry(entry)) return;
      this.handleFinalizeFailure(entry, frozen, error);
    }
  }

  private reconcileFinalizeResponse(
    entry: InternalEntry,
    frozen: FrozenImageMutation,
    response: NoteImageMutationResponse
  ): void {
    if (
      !isValidImageMutationReceipt(
        response,
        frozen.owner.noteId,
        frozen.expectedVersion,
        frozen.content
      )
    ) {
      entry.phase = 'outcome-unknown';
      entry.error =
        'The server response did not confirm this exact image commit. Retry to reconcile it.';
      entry.retryable = true;
      this.saveLane.markImageMutationUnknown(frozen.owner);
      this.publish();
      return;
    }
    const newerNote = response.note.version > response.committedVersion;
    const applied = newerNote
      ? entry.adapter.applyAuthoritativeDocument(response.note.content, [
          frozen.originalDocument,
          frozen.content,
        ])
      : entry.adapter.applyCommittedInsertion(
          entry.id,
          frozen.owner.fileId!,
          frozen.editorRevision,
          frozen.originalDocument,
          frozen.content,
          frozen.content
        );
    if (applied !== 'applied') {
      this.handleFinalizeDocumentConflict(entry, frozen, response.note);
      return;
    }
    if (!noteImageEditorDocumentMatches(entry.adapter.getDocument(), response.note.content)) {
      this.saveLane.markImageMutationUnknown(frozen.owner);
      entry.phase = 'outcome-unknown';
      entry.error = 'The editor did not accept the confirmed image change. Retry to reconcile it.';
      entry.retryable = true;
      this.publish();
      return;
    }
    this.onNoteChanged?.(response.note);
    const committed = this.saveLane.completeImageMutation(
      response.note,
      response.committedVersion,
      frozen.expectedVersion,
      frozen.content,
      frozen.owner
    );
    if (!committed) {
      this.handleFinalizeLaneConflict(entry, frozen, response.note, newerNote);
      return;
    }
    entry.mutation = null;
    entry.file = null;
    entry.phase = 'attached';
    entry.progress = 100;
    entry.error = null;
    entry.retryable = false;
    this.publish();
  }

  private handleFinalizeDocumentConflict(
    entry: InternalEntry,
    frozen: FrozenImageMutation,
    note: NoteDetail
  ): void {
    if (!this.saveLane.conflictImageMutation(frozen.owner, note)) {
      this.saveLane.markImageMutationUnknown(frozen.owner);
      entry.phase = 'outcome-unknown';
      entry.error = 'The confirmed image change still needs reconciliation with this Note.';
      entry.retryable = true;
      this.publish();
      return;
    }
    this.onNoteChanged?.(note);
    entry.phase = 'failed';
    entry.error = 'The Note changed while the image was being saved. Review the current Note.';
    entry.retryable = false;
    entry.mutation = null;
    entry.file = null;
    this.publish();
  }

  private handleFinalizeLaneConflict(
    entry: InternalEntry,
    frozen: FrozenImageMutation,
    note: NoteDetail,
    newerNote: boolean
  ): void {
    this.saveLane.conflictImageMutation(frozen.owner, note);
    const lane = this.saveLane.snapshot();
    if (lane.attachmentMutationBusy || lane.attachmentOutcomeUnknown) {
      this.saveLane.markImageMutationUnknown(frozen.owner);
      entry.phase = 'outcome-unknown';
      entry.error = 'The confirmed image change still needs reconciliation with this Note.';
      entry.retryable = true;
    } else {
      entry.phase = 'failed';
      entry.error = newerNote
        ? 'The image commit was confirmed, and a newer Note version needs conflict resolution.'
        : 'The image commit was confirmed, but the Note needs conflict resolution.';
      entry.retryable = false;
      entry.mutation = null;
      entry.file = null;
    }
    this.publish();
  }

  private handleFinalizeFailure(
    entry: InternalEntry,
    frozen: FrozenImageMutation,
    error: unknown
  ): void {
    if (responseStatus(error) === 409 && this.saveLane.conflictImageMutation(frozen.owner)) {
      entry.phase = 'failed';
      entry.error =
        'The Note changed before this image commit. Load the current Note before retrying.';
      entry.retryable = true;
      entry.mutation = null;
      entry.file = null;
      this.releaseFinalizationSlot(entry);
    } else {
      this.saveLane.markImageMutationUnknown(frozen.owner);
      entry.phase = 'outcome-unknown';
      entry.error = 'The image commit result is unknown. Retry to check the same operation.';
      entry.retryable = true;
    }
    this.publish();
  }

  private async reconcileRecoveredFinalize(entry: InternalEntry): Promise<void> {
    this.scheduleFinalization(entry, () => this.reconcileRecoveredFinalizeInTurn(entry));
  }

  private async reconcileRecoveredFinalizeInTurn(entry: InternalEntry): Promise<void> {
    const frozen = entry.mutation;
    if (!frozen || entry.reconciling || !this.isCurrentEntry(entry)) return;
    entry.reconciling = true;
    entry.phase = 'outcome-unknown';
    entry.retryable = true;
    entry.error = 'Replaying the original image operation to check its receipt.';
    this.publish();
    try {
      if (!this.saveLane.isImageMutationOwnerHeld(frozen.owner)) {
        const target = await this.saveLane.prepareImageMutation(frozen.owner);
        if (!this.isCurrentEntry(entry) || !target || target.id !== frozen.owner.noteId) {
          this.saveLane.cancelImageMutation(frozen.owner);
          entry.error = 'The image operation could not reacquire the Note mutation lane.';
          entry.retryable = true;
          this.publish();
          return;
        }
      }
      this.saveLane.markImageMutationUnknown(frozen.owner);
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
      this.resumeRecoveredMutationFence();
      this.resolveIdleIfNeeded();
    }
  }

  private async reconcileRecoveredRemoval(pending: PendingRemoval): Promise<void> {
    if (pending.reconciling || !this.isCurrent()) return;
    pending.reconciling = true;
    try {
      if (!this.saveLane.isImageMutationOwnerHeld(pending.owner)) {
        const target = await this.saveLane.prepareImageMutation(pending.owner);
        if (
          !this.isCurrent() ||
          this.pendingRemoval !== pending ||
          !target ||
          target.id !== pending.target.id
        ) {
          this.saveLane.cancelImageMutation(pending.owner);
          return;
        }
      }
      this.saveLane.markImageMutationUnknown(pending.owner);
      await this.sendRemoval(pending);
    } catch {
      // Preserve the original key/body and keep the mutation lane fenced.
    } finally {
      pending.reconciling = false;
      this.resumeRecoveredMutationFence();
      this.resolveIdleIfNeeded();
    }
  }

  private async retryFrozenMutation(entry: InternalEntry): Promise<void> {
    this.scheduleFinalization(entry, () => this.retryFrozenMutationInTurn(entry));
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
    this.resumeRecoveredMutationFence();
  }

  private async reconcileClaimed(entry: InternalEntry, noteId: number): Promise<void> {
    this.scheduleFinalization(entry, () => this.reconcileClaimedInTurn(entry, noteId));
  }

  private async reconcileClaimedInTurn(entry: InternalEntry, noteId: number): Promise<void> {
    const frozen = entry.mutation;
    if (!frozen || frozen.owner.noteId !== noteId) {
      this.fail(
        entry,
        'The image is already claimed. Reload the Note before retrying this upload.',
        false,
        true
      );
      return;
    }
    await this.reconcileRecoveredFinalizeInTurn(entry);
  }

  private sendRemoval(pending: PendingRemoval): Promise<NoteImageMutationOutcome> {
    if (pending.running) return pending.running;
    pending.inFlight = true;
    const operation = this.removalTail.then(() => this.processRemoval(pending));
    pending.running = operation;
    this.removalTail = operation.then(
      () => undefined,
      () => undefined
    );
    const finish = () => {
      if (pending.running === operation) pending.running = null;
      pending.inFlight = false;
      this.publish();
      this.resumeRecoveredMutationFence();
      this.resolveIdleIfNeeded();
    };
    void operation.then(finish, finish);
    return operation;
  }

  private async processRemoval(pending: PendingRemoval): Promise<NoteImageMutationOutcome> {
    if (!this.isCurrent() || !this.isCurrentRemoval(pending)) return { kind: 'stale' };
    if (!this.saveLane.isImageMutationOwnerHeld(pending.owner)) {
      return {
        kind: 'outcome-unknown',
        message: 'The image removal remains fenced. Retry after the Note mutation lane is ready.',
      };
    }
    try {
      const response = await this.transport.remove(
        pending.target.id,
        pending.key,
        pending.target.version,
        pending.candidate.proposedDocument,
        pending.controller.signal
      );
      if (!this.isCurrentRemoval(pending)) return { kind: 'stale' };
      return this.reconcileRemovalResponse(pending, response);
    } catch (error) {
      if (!this.isCurrentRemoval(pending)) return { kind: 'stale' };
      return this.handleRemovalFailure(pending, error);
    }
  }

  private isCurrentRemoval(pending: PendingRemoval): boolean {
    return pending.owner.generation === this.generation && this.pendingRemoval === pending;
  }

  private reconcileRemovalResponse(
    pending: PendingRemoval,
    response: NoteImageMutationResponse
  ): NoteImageMutationOutcome {
    if (
      !isValidImageMutationReceipt(
        response,
        pending.target.id,
        pending.target.version,
        pending.candidate.proposedDocument
      )
    ) {
      this.saveLane.markImageMutationUnknown(pending.owner);
      return {
        kind: 'outcome-unknown',
        message:
          'The server response did not confirm this exact image removal. Retry to reconcile it.',
      };
    }
    const applied = pending.adapter.applyAuthoritativeDocument(response.note.content, [
      pending.candidate.originalDocument,
      pending.candidate.proposedDocument,
      response.note.content,
    ]);
    if (
      applied !== 'applied' ||
      !noteImageEditorDocumentMatches(pending.adapter.getDocument(), response.note.content)
    ) {
      return this.reconcileRemovalDocumentConflict(pending, response);
    }
    this.onNoteChanged?.(response.note);
    const committed = this.saveLane.completeImageMutation(
      response.note,
      response.committedVersion,
      pending.target.version,
      pending.candidate.proposedDocument,
      pending.owner
    );
    if (!committed) return this.reconcileRemovalLaneConflict(pending, response);
    this.pendingRemoval = null;
    return {
      kind: 'committed',
      committedVersion: response.committedVersion,
      note: response.note,
    };
  }

  private reconcileRemovalDocumentConflict(
    pending: PendingRemoval,
    response: NoteImageMutationResponse
  ): NoteImageMutationOutcome {
    this.onNoteChanged?.(response.note);
    if (this.saveLane.conflictImageMutation(pending.owner, response.note)) {
      this.pendingRemoval = null;
      return {
        kind: 'conflict',
        latest: response.note,
        committedVersion: response.committedVersion,
      };
    }
    this.saveLane.markImageMutationUnknown(pending.owner);
    return {
      kind: 'outcome-unknown',
      message: 'The confirmed image removal still needs reconciliation with this Note.',
    };
  }

  private reconcileRemovalLaneConflict(
    pending: PendingRemoval,
    response: NoteImageMutationResponse
  ): NoteImageMutationOutcome {
    this.saveLane.conflictImageMutation(pending.owner, response.note);
    const lane = this.saveLane.snapshot();
    if (lane.attachmentMutationBusy || lane.attachmentOutcomeUnknown) {
      this.saveLane.markImageMutationUnknown(pending.owner);
      return {
        kind: 'outcome-unknown',
        message: 'The confirmed image removal still needs reconciliation with this Note.',
      };
    }
    this.pendingRemoval = null;
    return {
      kind: 'conflict',
      latest: response.note,
      committedVersion: response.committedVersion,
    };
  }

  private handleRemovalFailure(pending: PendingRemoval, error: unknown): NoteImageMutationOutcome {
    if (responseStatus(error) === 409 && this.saveLane.conflictImageMutation(pending.owner)) {
      this.pendingRemoval = null;
      return { kind: 'conflict' };
    }
    this.saveLane.markImageMutationUnknown(pending.owner);
    return {
      kind: 'outcome-unknown',
      message: 'The image removal result is unknown. Retry the same operation to reconcile it.',
    };
  }

  private newOperationKey(): string {
    return this.createRequestId();
  }

  private prioritizeRecoveredFinalizations(): void {
    const entries = this.order
      .map((id) => this.entries.get(id))
      .filter(
        (entry): entry is InternalEntry =>
          entry !== undefined && !entry.finalizationSlot.locallyReleased
      );
    const recovered = entries.filter((entry) => entry.mutation !== null);
    if (recovered.length === 0) return;
    this.finalizationTail = createFinalizationGate(true);
    for (const entry of [...recovered, ...entries.filter((item) => item.mutation === null)]) {
      entry.finalizationSlot = this.createFinalizationSlot();
    }
  }

  private resumeRecoveredMutationFence(): void {
    if (!this.recoveredMutationFence) return;
    const lane = this.saveLane.snapshot();
    if (
      lane.attachmentMutationBusy ||
      lane.attachmentOutcomeUnknown ||
      lane.phase === 'conflict' ||
      lane.phase === 'failed' ||
      lane.phase === 'paused'
    )
      return;
    if (
      this.pendingRemoval?.recovered ||
      [...this.entries.values()].some((entry) => entry.mutation !== null)
    )
      return;
    this.recoveredMutationFence = false;
    this.pump();
  }

  private createFinalizationSlot(): FinalizationSlot {
    const predecessor = this.finalizationTail;
    const gate = createFinalizationGate();
    this.finalizationTail = gate;
    return {
      predecessor,
      gate,
      locallyReleased: false,
      running: null,
      waitingForPredecessor: false,
    };
  }

  private ensureFinalizationSlot(entry: InternalEntry): void {
    if (entry.finalizationSlot.locallyReleased)
      entry.finalizationSlot = this.createFinalizationSlot();
  }

  private releaseFinalizationSlot(entry: InternalEntry, slot = entry.finalizationSlot): void {
    if (slot.locallyReleased) return;
    slot.locallyReleased = true;
    if (slot.predecessor.released) {
      slot.gate.release();
      return;
    }
    this.deferredFinalizationReleases.add(slot);
    void slot.predecessor.promise.then(() => {
      slot.gate.release();
      this.deferredFinalizationReleases.delete(slot);
      this.resolveIdleIfNeeded();
    });
  }

  private scheduleFinalization(entry: InternalEntry, operation: () => Promise<void>): void {
    void this.runFinalizationInOrder(entry, operation).catch((error: unknown) => {
      if (this.isCurrentEntry(entry)) this.fail(entry, errorMessage(error), true);
    });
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
      if (!slot.predecessor.released) {
        slot.waitingForPredecessor = true;
        await slot.predecessor.promise;
        slot.waitingForPredecessor = false;
      }
      if (!this.isCurrentEntry(entry) || entry.finalizationSlot !== slot) {
        this.releaseFinalizationSlot(entry, slot);
        return;
      }
      try {
        await operation();
      } finally {
        if (this.shouldReleaseFinalizationSlot(entry)) this.releaseFinalizationSlot(entry, slot);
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
    if (this.disposed) return;
    for (const entry of this.entries.values()) {
      const presentation: NoteImagePlaceholderPresentation = {
        filename: entry.filename,
        phase: placeholderPhaseLabel(entry.phase),
        progress: entry.progress,
        error: entry.error,
        retryable: this.canRetryEntry(entry),
        cancelable:
          !entry.mutation && !['attached', 'finalizing', 'outcome-unknown'].includes(entry.phase),
        onRetry: () => this.retry(entry.id),
        onCancel: () => this.cancel(entry.id),
      };
      try {
        entry.adapter.updatePlaceholder?.(entry.id, presentation);
      } catch {
        // The editor may have been detached during navigation or recovery.
      }
    }
    this.onChange(this.snapshot());
  }

  private resolveIdleIfNeeded(): void {
    if (this.hasBusyEntries() || this.pendingRemoval?.inFlight) return;
    for (const resolve of this.idleWaiters.splice(0)) resolve();
  }

  private canRetryEntry(entry: InternalEntry): boolean {
    if (!entry.retryable || !['failed', 'outcome-unknown'].includes(entry.phase)) return false;
    if (entry.mutation !== null) return true;
    const lane = this.saveLane.snapshot();
    return (
      !lane.attachmentMutationBusy &&
      !lane.attachmentOutcomeUnknown &&
      lane.phase !== 'conflict' &&
      lane.phase !== 'failed' &&
      lane.phase !== 'paused'
    );
  }

  private hasBusyEntries(): boolean {
    if (
      [...this.deferredFinalizationReleases].some(
        (slot) => slot.predecessor.released && !slot.gate.released
      )
    )
      return true;
    return [...this.entries.values()].some((entry) => {
      const blockedByRecoveredFence =
        this.recoveredMutationFence && entry.mutation === null && entry.phase === 'queued';
      const blockedBehindPredecessor =
        entry.finalizationSlot.waitingForPredecessor &&
        !entry.finalizationSlot.predecessor.released;
      return (
        entry.reconciling ||
        (entry.finalizationSlot.running !== null && !blockedBehindPredecessor) ||
        (!blockedByRecoveredFence &&
          ['queued', 'hashing', 'preparing', 'transferring', 'verifying'].includes(entry.phase)) ||
        (entry.phase === 'finalizing' && !blockedBehindPredecessor)
      );
    });
  }
}

function placeholderPhaseLabel(phase: NoteImagePhase): string {
  switch (phase) {
    case 'queued':
      return 'Waiting to upload';
    case 'hashing':
    case 'preparing':
      return 'Preparing upload';
    case 'transferring':
      return 'Uploading';
    case 'verifying':
      return 'Verifying upload';
    case 'finalizing':
      return 'Saving image in Note';
    case 'needs-placement':
      return 'Choose a position in the Note';
    case 'needs-file':
      return 'Select this image again';
    case 'attached':
      return 'Image added';
    case 'failed':
      return 'Upload failed';
    case 'outcome-unknown':
      return 'Checking image status';
    case 'expired':
      return 'Upload expired';
  }
}
