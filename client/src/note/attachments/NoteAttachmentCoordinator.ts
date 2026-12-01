import type { NoteSaveSnapshot, NoteMutationTarget } from '../NoteSaveCoordinator';
import type { AttachmentMutationOwner } from './attachmentMutation';
import { createNoteRequestId } from '../noteRequestId';
import { computeFileSha256 } from './fileHash';
import {
  getAttachmentPolicyError,
  getDeclaredContentType,
  getFormatForFilename,
} from './attachmentPolicy';
import type {
  AttachmentListResponse,
  NoteDetail,
  NoteTransferResponse,
  NoteUploadDescriptor,
  NoteUploadPolicy,
  UploadSnapshot,
} from '../types';

export type NoteAttachmentPhase =
  | 'queued'
  | 'hashing'
  | 'preparing'
  | 'transferring'
  | 'verifying'
  | 'finalizing'
  | 'attached'
  | 'failed'
  | 'expired'
  | 'outcome-unknown';

export interface NoteAttachmentEntry {
  id: string;
  filename: string;
  sizeBytes: number;
  phase: NoteAttachmentPhase;
  progress: number;
  fileId: string | null;
  error: string | null;
  retryable: boolean;
}

export interface NoteAttachmentTransport {
  policy: () => Promise<NoteUploadPolicy>;
  list: (noteId: number, signal?: AbortSignal) => Promise<AttachmentListResponse>;
  prepare: (
    noteId: number,
    idempotencyKey: string,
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
    expectedVersion: number,
    signal?: AbortSignal
  ) => Promise<NoteDetail>;
  remove: (
    noteId: number,
    fileId: string,
    expectedVersion: number,
    signal?: AbortSignal
  ) => Promise<NoteDetail>;
  getNote: (noteId: number, signal?: AbortSignal) => Promise<NoteDetail>;
}

export interface NoteAttachmentSaveLane {
  ensurePersistedForFile: () => Promise<NoteMutationTarget | null>;
  prepareAttachmentMutation: (owner: AttachmentMutationOwner) => Promise<NoteMutationTarget | null>;
  completeAttachmentMutation: (note: NoteDetail, owner: AttachmentMutationOwner) => boolean;
  reconcileAttachmentMutation: (note: NoteDetail, owner: AttachmentMutationOwner) => boolean;
  cancelAttachmentMutation: (owner: AttachmentMutationOwner) => void;
  markAttachmentMutationUnknown: (owner: AttachmentMutationOwner) => void;
  snapshot: () => NoteSaveSnapshot;
}

export interface NoteAttachmentCoordinatorOptions {
  saveLane: NoteAttachmentSaveLane;
  transport: NoteAttachmentTransport;
  onChange: (entries: NoteAttachmentEntry[]) => void;
  onNoteChanged?: (note: NoteDetail) => void;
  canDispatch?: () => boolean;
  hashFile?: (file: File, signal?: AbortSignal) => Promise<string>;
  createRequestId?: () => string;
  maxActive?: number;
}

interface InternalEntry extends NoteAttachmentEntry {
  file: File | null;
  requestKey: string | null;
  descriptor: NoteUploadDescriptor | null;
  controller: AbortController;
  generation: number;
  active: boolean;
  validated: boolean;
  mutationOwner: AttachmentMutationOwner | null;
  mutationVersion: number | null;
}

const DEFAULT_MAX_ACTIVE = 3;

function failureMessage(error: unknown): string {
  if (typeof error === 'object' && error !== null && 'message' in error) {
    const message = error.message;
    if (typeof message === 'string' && message.trim()) return message;
  }
  return 'The attachment could not be uploaded. Try again.';
}

function responseStatus(error: unknown): number | null {
  if (typeof error !== 'object' || error === null || !('response' in error)) return null;
  const response = error.response;
  if (typeof response !== 'object' || response === null || !('status' in response)) return null;
  return typeof response.status === 'number' ? response.status : null;
}

function isRetryableTransportFailure(error: unknown): boolean {
  const status = responseStatus(error);
  return status === null || status === 408 || status === 429 || status >= 500;
}

function formatPolicyError(reason: ReturnType<typeof getAttachmentPolicyError>): string {
  switch (reason) {
    case 'policy-unavailable':
      return 'Upload rules could not be loaded. Try again when online.';
    case 'empty-file':
      return 'Empty files cannot be attached.';
    case 'file-too-large':
      return 'This file is larger than the upload limit.';
    case 'unsupported-format':
      return 'This file format is not supported.';
    default:
      return 'The attachment could not be validated.';
  }
}

export class NoteAttachmentCoordinator {
  private readonly saveLane: NoteAttachmentSaveLane;
  private readonly transport: NoteAttachmentTransport;
  private readonly onChange: (entries: NoteAttachmentEntry[]) => void;
  private readonly onNoteChanged?: (note: NoteDetail) => void;
  private readonly canDispatch?: () => boolean;
  private readonly hashFile: (file: File, signal?: AbortSignal) => Promise<string>;
  private readonly createRequestId: () => string;
  private readonly maxActive: number;
  private readonly entries = new Map<string, InternalEntry>();
  private readonly order: string[] = [];
  private generation = 0;
  private sequence = 0;
  private mutationSequence = 0;
  private activeCount = 0;
  private disposed = false;
  private navigationHeld = false;
  private pendingRemoval: {
    noteId: number;
    fileId: string;
    owner: AttachmentMutationOwner;
    expectedVersion: number;
  } | null = null;
  private activeRemoval: {
    noteId: number;
    fileId: string;
    owner: AttachmentMutationOwner;
    expectedVersion: number;
  } | null = null;
  private activeMutationController: AbortController | null = null;
  private hashTail: Promise<void> = Promise.resolve();
  private mutationTail: Promise<void> = Promise.resolve();
  private idleWaiters: Array<() => void> = [];

  constructor(options: NoteAttachmentCoordinatorOptions) {
    this.saveLane = options.saveLane;
    this.transport = options.transport;
    this.onChange = options.onChange;
    this.onNoteChanged = options.onNoteChanged;
    this.canDispatch = options.canDispatch;
    this.hashFile = options.hashFile ?? computeFileSha256;
    this.createRequestId = options.createRequestId ?? createNoteRequestId;
    this.maxActive = Math.max(1, options.maxActive ?? DEFAULT_MAX_ACTIVE);
  }

  addFiles(files: File[] | FileList): string[] {
    if (this.disposed || !this.isCurrent()) return [];
    const added: string[] = [];
    const selected = Array.from(files);
    for (const file of selected) {
      const id = `attachment-${++this.sequence}`;
      let requestKey: string | null = null;
      let phase: NoteAttachmentPhase = 'queued';
      let error: string | null = null;
      try {
        requestKey = this.createRequestId();
      } catch (failure) {
        phase = 'failed';
        error = failureMessage(failure);
      }
      const entry: InternalEntry = {
        id,
        filename: file.name,
        sizeBytes: file.size,
        phase,
        progress: 0,
        fileId: null,
        error,
        retryable: false,
        file,
        requestKey,
        descriptor: null,
        controller: new AbortController(),
        generation: this.generation,
        active: false,
        validated: false,
        mutationOwner: null,
        mutationVersion: null,
      };
      this.entries.set(id, entry);
      this.order.push(id);
      added.push(id);
    }
    this.publish();
    if (added.some((id) => this.entries.get(id)?.phase === 'queued')) {
      void this.validateAndQueue(added);
    }
    return added;
  }

  snapshot(): NoteAttachmentEntry[] {
    return this.order.flatMap((id) => {
      const entry = this.entries.get(id);
      return entry ? [this.publicEntry(entry)] : [];
    });
  }

  async waitForIdle(): Promise<void> {
    if (this.activeCount === 0 && !this.hasQueuedWork()) return;
    await new Promise<void>((resolve) => this.idleWaiters.push(resolve));
  }

  retry(id: string): void {
    const entry = this.entries.get(id);
    if (
      this.disposed ||
      !entry ||
      !entry.retryable ||
      !['failed', 'outcome-unknown'].includes(entry.phase) ||
      !this.isCurrent()
    )
      return;
    entry.phase = 'queued';
    entry.error = null;
    entry.progress = entry.fileId ? 100 : 0;
    entry.retryable = false;
    entry.generation = this.generation;
    entry.controller = new AbortController();
    this.publish();
    if (!entry.validated && entry.file) {
      void this.validateAndQueue([entry.id]);
      return;
    }
    this.pump();
  }

  holdForNavigation(): void {
    this.navigationHeld = true;
  }

  releaseForNavigation(): void {
    if (this.disposed || !this.navigationHeld) return;
    this.navigationHeld = false;
    this.pump();
  }

  abandon(id: string): boolean {
    const entry = this.entries.get(id);
    if (!entry || !['failed', 'expired'].includes(entry.phase) || entry.active) return false;
    entry.controller.abort();
    entry.file = null;
    entry.requestKey = null;
    entry.descriptor = null;
    this.entries.delete(id);
    const index = this.order.indexOf(id);
    if (index >= 0) this.order.splice(index, 1);
    this.publish();
    this.resolveIdleIfNeeded();
    return true;
  }

  async remove(noteId: number, fileId: string): Promise<boolean> {
    const generation = this.generation;
    if (this.saveLane.snapshot().attachmentOutcomeUnknown) {
      const pendingRemoval = this.pendingRemoval;
      const reconciled = await this.retryUnknownMutations();
      if (this.saveLane.snapshot().attachmentOutcomeUnknown) return false;
      if (pendingRemoval?.noteId === noteId && pendingRemoval.fileId === fileId) return reconciled;
      if (this.saveLane.snapshot().phase === 'conflict') return false;
    }
    return this.serializeMutation(async () => {
      if (!this.isCurrentGeneration(generation)) return false;
      const owner = this.createMutationOwner('remove', noteId, fileId, generation);
      const target = await this.saveLane.prepareAttachmentMutation(owner);
      if (!target || target.id !== noteId || !this.isCurrentGeneration(generation)) {
        this.saveLane.cancelAttachmentMutation(owner);
        return false;
      }
      const controller = new AbortController();
      this.activeMutationController = controller;
      this.activeRemoval = { noteId, fileId, owner, expectedVersion: target.version };
      try {
        const note = await this.transport.remove(noteId, fileId, target.version, controller.signal);
        if (!this.isCurrentGeneration(generation)) return false;
        const completed = this.saveLane.completeAttachmentMutation(note, owner);
        this.onNoteChanged?.(note);
        if (completed) return true;
        if (this.saveLane.snapshot().phase === 'conflict') return true;
        this.saveLane.markAttachmentMutationUnknown(owner);
        this.pendingRemoval = { noteId, fileId, owner, expectedVersion: target.version };
        return this.reconcileRemoval(
          noteId,
          fileId,
          owner,
          target.version,
          controller.signal,
          generation
        );
      } catch {
        if (!this.isCurrentGeneration(generation)) return false;
        this.saveLane.markAttachmentMutationUnknown(owner);
        this.pendingRemoval = { noteId, fileId, owner, expectedVersion: target.version };
        const reconciled = await this.reconcileRemoval(
          noteId,
          fileId,
          owner,
          target.version,
          controller.signal,
          generation
        );
        if (!this.saveLane.snapshot().attachmentOutcomeUnknown) this.pendingRemoval = null;
        return reconciled;
      } finally {
        if (this.activeMutationController === controller) {
          this.activeMutationController = null;
          this.activeRemoval = null;
        }
      }
    });
  }

  async retryUnknownMutations(): Promise<boolean> {
    if (this.disposed || !this.isCurrent()) return false;
    if (this.pendingRemoval) {
      const pending = this.pendingRemoval;
      const generation = this.generation;
      const controller = new AbortController();
      this.activeMutationController = controller;
      this.activeRemoval = { ...pending };
      const removed = await this.serializeMutation(async () => {
        if (!this.isCurrentGeneration(generation)) return false;
        return this.reconcileRemoval(
          pending.noteId,
          pending.fileId,
          pending.owner,
          pending.expectedVersion,
          controller.signal,
          generation
        );
      });
      if (this.activeMutationController === controller) {
        this.activeMutationController = null;
        this.activeRemoval = null;
      }
      if (this.saveLane.snapshot().attachmentOutcomeUnknown) return false;
      this.pendingRemoval = null;
      return removed;
    }
    const unknown = this.order
      .map((id) => this.entries.get(id))
      .filter(
        (entry): entry is InternalEntry =>
          entry !== undefined && entry.phase === 'outcome-unknown' && entry.retryable
      );
    if (unknown.length > 0) {
      for (const entry of unknown) this.retry(entry.id);
      await this.waitForIdle();
      return unknown.every((entry) => entry.phase !== 'outcome-unknown');
    }
    return !this.saveLane.snapshot().attachmentOutcomeUnknown;
  }

  reset(): void {
    if (this.disposed) return;
    this.generation += 1;
    this.activeMutationController?.abort();
    this.activeMutationController = null;
    this.activeRemoval = null;
    for (const entry of this.entries.values()) entry.controller.abort();
    this.entries.clear();
    this.order.length = 0;
    this.activeCount = 0;
    this.pendingRemoval = null;
    this.publish();
    this.resolveIdleIfNeeded();
  }

  handleSessionChange(): void {
    if (this.disposed) return;
    this.generation += 1;
    if (this.activeRemoval) {
      this.saveLane.markAttachmentMutationUnknown(this.activeRemoval.owner);
      this.pendingRemoval = { ...this.activeRemoval };
    }
    this.activeMutationController?.abort();
    this.activeMutationController = null;
    this.activeRemoval = null;
    const retained: InternalEntry[] = [];
    for (const entry of this.entries.values()) {
      entry.controller.abort();
      const canReconcile =
        entry.fileId !== null ||
        (entry.phase === 'preparing' && entry.requestKey !== null && entry.descriptor !== null);
      if (!canReconcile || entry.phase === 'attached') continue;
      if (entry.mutationOwner) {
        if (entry.phase === 'finalizing') {
          this.saveLane.markAttachmentMutationUnknown(entry.mutationOwner);
        } else {
          this.saveLane.cancelAttachmentMutation(entry.mutationOwner);
        }
      }
      retained.push({
        ...entry,
        file: null,
        phase: 'outcome-unknown',
        error: 'The session changed. Check the upload status before continuing.',
        retryable: true,
        generation: this.generation,
        controller: new AbortController(),
        active: false,
      });
    }
    this.entries.clear();
    this.order.length = 0;
    this.activeCount = 0;
    for (const entry of retained) {
      this.entries.set(entry.id, entry);
      this.order.push(entry.id);
    }
    this.publish();
    this.resolveIdleIfNeeded();
  }

  dispose(): void {
    if (this.disposed) return;
    this.reset();
    this.disposed = true;
  }

  private async validateAndQueue(ids: string[]): Promise<void> {
    let policy: NoteUploadPolicy | null = null;
    try {
      policy = await this.getPolicy();
    } catch {
      // A missing policy fails closed before any Note is created.
    }
    if (!this.isCurrent()) return;
    for (const id of ids) {
      const entry = this.entries.get(id);
      if (!entry || entry.phase !== 'queued') continue;
      if (!entry.file) {
        this.fail(entry, 'The selected file is no longer available. Select it again.', false);
        continue;
      }
      const reason = getAttachmentPolicyError(entry.file, policy);
      if (reason) {
        this.fail(entry, formatPolicyError(reason), reason === 'policy-unavailable');
        continue;
      }
      entry.validated = true;
      this.pump();
    }
    this.resolveIdleIfNeeded();
  }

  private getPolicy(): Promise<NoteUploadPolicy> {
    return this.transport.policy();
  }

  private pump(): void {
    if (this.disposed || this.navigationHeld || !this.isCurrent()) return;
    while (this.activeCount < this.maxActive) {
      const entry = this.order
        .map((id) => this.entries.get(id))
        .find(
          (candidate) => candidate?.phase === 'queued' && candidate.validated && !candidate.active
        );
      if (!entry) break;
      entry.active = true;
      this.activeCount += 1;
      void this.process(entry)
        .catch((error: unknown) => {
          if (this.isCurrentEntry(entry)) this.fail(entry, failureMessage(error), true);
        })
        .finally(() => {
          entry.active = false;
          if (entry.generation === this.generation) {
            this.activeCount = Math.max(0, this.activeCount - 1);
          }
          this.publish();
          this.pump();
          this.resolveIdleIfNeeded();
        });
    }
    this.resolveIdleIfNeeded();
  }

  private async process(entry: InternalEntry): Promise<void> {
    if (!this.isCurrentEntry(entry)) return;
    if (entry.mutationOwner) {
      const reconciliation = await this.serializeMutation(() =>
        this.reconcileFinalization(entry, entry.mutationOwner!.noteId, entry.mutationOwner!)
      );
      if (reconciliation === 'attached') return;
      if (reconciliation === 'conflict') {
        this.fail(
          entry,
          'The Note changed on the server. Resolve the Note conflict before retrying.',
          true
        );
      } else if (reconciliation === 'verified') {
        this.fail(
          entry,
          'The finalization was not committed. Resolve the Note version, then retry this verified attachment.',
          true
        );
      } else if (reconciliation === 'terminal') {
        entry.phase = 'expired';
        entry.error =
          'This upload reservation has expired. Select the file again to start a new upload.';
        entry.file = null;
        entry.retryable = false;
        this.publish();
      } else {
        this.fail(
          entry,
          'The attachment finalization outcome is still unknown. Check again before retrying.',
          true,
          true
        );
      }
      return;
    }
    if (entry.fileId) {
      const upload = await this.inspect(entry);
      if (!upload) return;
      if (upload.lifecycle === 'CLAIMED') {
        await this.reconcileClaimed(entry);
        return;
      }
      if (upload.lifecycle !== 'VERIFIED' && upload.lifecycle !== 'PREPARED') {
        entry.phase = 'expired';
        entry.error =
          'This upload reservation has expired. Select the file again to start a new upload.';
        entry.file = null;
        entry.requestKey = null;
        entry.descriptor = null;
        entry.retryable = false;
        this.publish();
        return;
      }
      if (upload.lifecycle === 'VERIFIED') {
        await this.finalize(entry, true);
        return;
      }
      await this.transfer(entry);
      return;
    }

    const file = entry.file;
    if (!entry.requestKey) {
      this.fail(entry, 'The selected file is no longer available. Select it again.', false);
      return;
    }
    if (!entry.descriptor) {
      if (!file) {
        this.fail(
          entry,
          'The selected file was cleared after the session changed. Select it again.',
          false
        );
        return;
      }
      entry.phase = 'hashing';
      this.publish();
      const sha256 = await this.serialHash(entry, file);
      if (!sha256 || !this.isCurrentEntry(entry)) return;
      const format = getFormatForFilename(file.name);
      if (!format) {
        this.fail(entry, 'This file format is not supported.', false);
        return;
      }
      entry.descriptor = {
        originalFilename: file.name,
        declaredContentType: getDeclaredContentType(file.name),
        expectedSize: file.size,
        expectedSha256: sha256,
      };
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
    let prepared: UploadSnapshot;
    try {
      prepared = await this.transport.prepare(
        target.id,
        entry.requestKey,
        entry.descriptor,
        entry.controller.signal
      );
    } catch (error) {
      if (!this.isRetryable(error)) {
        this.fail(entry, failureMessage(error), false);
        return;
      }
      try {
        if (!this.isCurrentEntry(entry)) return;
        prepared = await this.transport.prepare(
          target.id,
          entry.requestKey,
          entry.descriptor,
          entry.controller.signal
        );
      } catch (retryError) {
        this.fail(entry, failureMessage(retryError), true);
        return;
      }
    }
    if (!this.isCurrentEntry(entry)) return;
    entry.fileId = prepared.fileId;
    if (prepared.lifecycle === 'CLAIMED') {
      await this.reconcileClaimed(entry);
    } else if (prepared.lifecycle === 'VERIFIED') {
      entry.progress = 100;
      await this.finalize(entry, true);
    } else if (prepared.lifecycle === 'PREPARED') {
      await this.transfer(entry);
    } else {
      entry.phase = 'expired';
      entry.error =
        'This upload reservation has expired. Select the file again to start a new upload.';
      entry.file = null;
      entry.requestKey = null;
      entry.descriptor = null;
      this.publish();
    }
  }

  private async serialHash(entry: InternalEntry, file: File): Promise<string | null> {
    const previous = this.hashTail;
    let release!: () => void;
    this.hashTail = new Promise<void>((resolve) => (release = resolve));
    await previous;
    try {
      if (!this.isCurrentEntry(entry)) return null;
      return await this.hashFile(file, entry.controller.signal);
    } finally {
      release();
    }
  }

  private async transfer(entry: InternalEntry): Promise<void> {
    if (!entry.file || !entry.fileId || !this.isCurrentEntry(entry)) {
      this.fail(entry, 'The selected file is no longer available. Select it again.', false);
      return;
    }
    const noteId = this.saveLane.snapshot().persisted?.id;
    if (!noteId) {
      this.fail(entry, 'The Note is not ready for upload. Retry after it has been saved.', true);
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
          const percentage = total > 0 ? Math.min(100, Math.floor((loaded / total) * 100)) : 0;
          entry.progress = Math.max(entry.progress, percentage);
          if (percentage >= 100) entry.phase = 'verifying';
          this.publish();
        },
        entry.controller.signal
      );
      if (!this.isCurrentEntry(entry)) return;
      entry.phase = 'verifying';
      entry.progress = 100;
      this.publish();
      if (response.disposition === 'VERIFIED' || response.disposition === 'ALREADY_VERIFIED') {
        await this.finalize(entry, true);
      } else if (response.disposition === 'OUTCOME_UNKNOWN') {
        await this.reconcileTransfer(entry);
      } else {
        this.fail(entry, 'The file transfer needs to be retried.', true);
      }
    } catch (error) {
      if (!this.isCurrentEntry(entry)) return;
      if (!this.isRetryable(error)) {
        this.fail(entry, failureMessage(error), false);
        return;
      }
      await this.reconcileTransfer(entry);
    }
  }

  private async reconcileTransfer(entry: InternalEntry): Promise<void> {
    const upload = await this.inspect(entry);
    if (!upload) return;
    if (upload.lifecycle === 'VERIFIED') {
      entry.phase = 'verifying';
      entry.progress = 100;
      this.publish();
      await this.finalize(entry, true);
    } else if (upload.lifecycle === 'PREPARED') {
      this.fail(entry, 'The transfer was not verified. Retry to send the same file again.', true);
    } else if (upload.lifecycle === 'CLAIMED') {
      await this.reconcileClaimed(entry);
    } else {
      entry.phase = 'expired';
      entry.error =
        'This upload reservation has expired. Select the file again to start a new upload.';
      entry.file = null;
      entry.requestKey = null;
      entry.descriptor = null;
      entry.retryable = false;
      this.publish();
    }
  }

  private async inspect(entry: InternalEntry): Promise<UploadSnapshot | null> {
    if (!entry.fileId || !this.isCurrentEntry(entry)) return null;
    const noteId = this.saveLane.snapshot().persisted?.id;
    if (!noteId) {
      this.fail(entry, 'The Note is no longer available for upload.', false);
      return null;
    }
    entry.phase = 'verifying';
    this.publish();
    try {
      const upload = await this.transport.inspect(noteId, entry.fileId, entry.controller.signal);
      return this.isCurrentEntry(entry) ? upload : null;
    } catch (error) {
      if (!this.isCurrentEntry(entry)) return null;
      if (responseStatus(error) === 404) {
        return this.replayMissingReservation(entry, noteId);
      }
      this.fail(
        entry,
        `Upload status could not be confirmed. ${failureMessage(error)}`,
        true,
        true
      );
      return null;
    }
  }

  private async replayMissingReservation(
    entry: InternalEntry,
    noteId: number
  ): Promise<UploadSnapshot | null> {
    const { fileId, requestKey, descriptor } = entry;
    if (!fileId || !requestKey || !descriptor) {
      this.fail(
        entry,
        'The original upload reservation is unavailable. Select the file again to retry.',
        false
      );
      return null;
    }
    try {
      const replay = await this.transport.prepare(
        noteId,
        requestKey,
        descriptor,
        entry.controller.signal
      );
      if (!this.isCurrentEntry(entry)) return null;
      if (replay.fileId !== fileId) {
        this.fail(
          entry,
          'The original upload reservation no longer matches this Note. Select the file again.',
          false
        );
        return null;
      }
      if (
        replay.lifecycle === 'EXPIRED' ||
        replay.lifecycle === 'CLEANUP_REQUESTED' ||
        replay.lifecycle === 'PURGED'
      ) {
        return replay;
      }
      this.fail(
        entry,
        'The original upload reservation is no longer linked to this Note. Select the file again.',
        false
      );
      return null;
    } catch (error) {
      if (!this.isCurrentEntry(entry)) return null;
      const status = responseStatus(error);
      if (status === 404 || status === 409 || (status !== null && status < 500)) {
        this.fail(
          entry,
          'The original upload reservation is unavailable for this Note. Select the file again.',
          false
        );
      } else {
        this.fail(
          entry,
          `Upload status could not be confirmed. ${failureMessage(error)}`,
          true,
          true
        );
      }
      return null;
    }
  }

  private async finalize(entry: InternalEntry, allowVerifiedRetry: boolean): Promise<void> {
    await this.serializeMutation(async () => {
      for (let attempt = 0; attempt < (allowVerifiedRetry ? 2 : 1); attempt += 1) {
        if (!entry.fileId || !this.isCurrentEntry(entry)) return;
        const noteId = this.saveLane.snapshot().persisted?.id;
        if (!noteId) {
          this.fail(entry, 'The Note is no longer available for finalizing this upload.', true);
          return;
        }
        const owner = this.mutationOwnerForEntry(entry, noteId);
        const target = await this.saveLane.prepareAttachmentMutation(owner);
        if (!target || target.id !== noteId || !this.isCurrentEntry(entry)) {
          this.saveLane.cancelAttachmentMutation(owner);
          this.fail(
            entry,
            'The Note could not be prepared for attachment finalization. Retry.',
            true
          );
          return;
        }
        const mutationVersion = entry.mutationVersion ?? target.version;
        entry.mutationVersion = mutationVersion;
        if (mutationVersion !== target.version) {
          this.saveLane.cancelAttachmentMutation(owner);
          this.fail(
            entry,
            'The Note version changed before this attachment could be finalized. Resolve the Note conflict and retry.',
            false
          );
          return;
        }
        entry.phase = 'finalizing';
        entry.progress = 100;
        this.publish();
        try {
          const note = await this.transport.finalize(
            noteId,
            entry.fileId,
            mutationVersion,
            entry.controller.signal
          );
          if (!this.isCurrentEntry(entry)) return;
          const completed = this.saveLane.completeAttachmentMutation(note, owner);
          if (!completed && this.saveLane.snapshot().phase === 'conflict') {
            this.onNoteChanged?.(note);
            this.markAttached(entry);
            return;
          }
          if (completed) {
            this.onNoteChanged?.(note);
            this.markAttached(entry);
            return;
          }
          this.saveLane.markAttachmentMutationUnknown(owner);
          const reconciled = await this.reconcileFinalization(entry, noteId, owner);
          if (reconciled === 'attached') return;
          if (reconciled === 'conflict') {
            this.fail(
              entry,
              'The Note changed on the server. Resolve the Note conflict before retrying.',
              true
            );
            return;
          }
          if (reconciled === 'terminal') {
            entry.phase = 'expired';
            entry.error =
              'This upload reservation has expired. Select the file again to start a new upload.';
            entry.file = null;
            entry.requestKey = null;
            entry.descriptor = null;
            entry.retryable = false;
            this.publish();
            return;
          }
          if (reconciled === 'verified') {
            this.fail(
              entry,
              'The finalization was not committed. Resolve the Note version, then retry this verified attachment.',
              true
            );
            return;
          }
          this.fail(
            entry,
            'The attachment result could not be confirmed. Check its status before retrying.',
            true,
            true
          );
          return;
        } catch {
          if (!this.isCurrentEntry(entry)) return;
          this.saveLane.markAttachmentMutationUnknown(owner);
          const reconciled = await this.reconcileFinalization(entry, noteId, owner);
          if (reconciled === 'attached') return;
          if (reconciled === 'conflict') {
            this.fail(
              entry,
              'The Note changed on the server. Resolve the Note conflict before retrying.',
              true
            );
            return;
          }
          if (reconciled === 'terminal') {
            entry.phase = 'expired';
            entry.error =
              'This upload reservation has expired. Select the file again to start a new upload.';
            entry.file = null;
            entry.retryable = false;
            this.publish();
            return;
          }
          if (reconciled === 'verified') {
            this.fail(
              entry,
              'The attachment is verified but not finalized. Retry to finish attaching it.',
              true
            );
            return;
          }
          this.fail(
            entry,
            'The attachment finalization outcome is unknown. Check its status before retrying.',
            true,
            true
          );
          return;
        }
      }
    });
  }

  private async reconcileFinalization(
    entry: InternalEntry,
    noteId: number,
    owner: AttachmentMutationOwner
  ): Promise<'attached' | 'verified' | 'terminal' | 'conflict' | 'unknown'> {
    if (!entry.fileId || entry.mutationVersion === null) return 'unknown';
    try {
      const note = await this.transport.finalize(
        noteId,
        entry.fileId,
        entry.mutationVersion,
        entry.controller.signal
      );
      if (!this.isCurrentEntry(entry)) return 'unknown';
      this.saveLane.reconcileAttachmentMutation(note, owner);
      this.onNoteChanged?.(note);
      this.markAttached(entry);
      return 'attached';
    } catch (error) {
      if (!this.isCurrentEntry(entry) || responseStatus(error) !== 409) return 'unknown';
      try {
        const note = await this.transport.getNote(noteId, entry.controller.signal);
        if (!this.isCurrentEntry(entry)) return 'unknown';
        const baselineMatches = this.saveLane.reconcileAttachmentMutation(note, owner);
        if (!baselineMatches && this.saveLane.snapshot().phase !== 'conflict') return 'unknown';
        this.onNoteChanged?.(note);
        entry.mutationOwner = null;
        entry.mutationVersion = null;
        return baselineMatches ? 'verified' : 'conflict';
      } catch {
        return 'unknown';
      }
    }
  }

  private async reconcileRemoval(
    noteId: number,
    fileId: string,
    owner: AttachmentMutationOwner,
    expectedVersion: number,
    signal?: AbortSignal,
    generation = this.generation
  ): Promise<boolean> {
    try {
      const note = await this.transport.remove(noteId, fileId, expectedVersion, signal);
      if (!this.isCurrentGeneration(generation)) return false;
      this.saveLane.reconcileAttachmentMutation(note, owner);
      this.onNoteChanged?.(note);
      this.pendingRemoval = null;
      return true;
    } catch (error) {
      if (!this.isCurrentGeneration(generation)) return false;
      if (responseStatus(error) !== 409) {
        this.saveLane.markAttachmentMutationUnknown(owner);
        return false;
      }
      try {
        const note = await this.transport.getNote(noteId, signal);
        if (!this.isCurrentGeneration(generation)) return false;
        const baselineMatches = this.saveLane.reconcileAttachmentMutation(note, owner);
        if (!baselineMatches && this.saveLane.snapshot().phase !== 'conflict') return false;
        this.onNoteChanged?.(note);
        this.pendingRemoval = null;
        return false;
      } catch {
        return false;
      }
    }
  }

  private async reconcileClaimed(entry: InternalEntry): Promise<void> {
    await this.serializeMutation(async () => {
      const noteId = this.saveLane.snapshot().persisted?.id;
      if (!noteId || !entry.fileId || !this.isCurrentEntry(entry)) return;
      const owner = this.mutationOwnerForEntry(entry, noteId);
      const target = await this.saveLane.prepareAttachmentMutation(owner);
      if (!target || target.id !== noteId || !this.isCurrentEntry(entry)) {
        this.saveLane.cancelAttachmentMutation(owner);
        this.fail(entry, 'The Note could not be reconciled with the claimed upload.', true, true);
        return;
      }
      if (entry.mutationVersion === null) entry.mutationVersion = target.version;
      if (entry.mutationVersion !== target.version) {
        this.saveLane.cancelAttachmentMutation(owner);
        this.fail(entry, 'Resolve the Note conflict before reconciling this attachment.', false);
        return;
      }
      this.saveLane.markAttachmentMutationUnknown(owner);
      const reconciliation = await this.reconcileFinalization(entry, noteId, owner);
      if (reconciliation === 'attached') return;
      if (reconciliation === 'conflict') {
        this.fail(
          entry,
          'The Note changed on the server. Resolve the Note conflict before retrying.',
          true
        );
      } else if (reconciliation === 'terminal') {
        entry.phase = 'expired';
        entry.error =
          'This upload reservation has expired. Select the file again to start a new upload.';
        entry.file = null;
        entry.retryable = false;
        this.publish();
      } else {
        this.fail(
          entry,
          'The claimed upload could not be reconciled. Check its status before retrying.',
          true,
          true
        );
      }
    });
  }

  /*
   * The mutation lane is deliberately serialized at this feature boundary.
   * Each owner is immutable across retries so an unrelated response cannot
   * release another file's versioned Note mutation hold.
   */

  private mutationOwnerForEntry(entry: InternalEntry, noteId: number): AttachmentMutationOwner {
    if (
      entry.mutationOwner?.kind === 'finalize' &&
      entry.mutationOwner.noteId === noteId &&
      entry.mutationOwner.fileId === entry.fileId
    )
      return entry.mutationOwner;

    const owner = this.createMutationOwner('finalize', noteId, entry.fileId!, entry.generation);
    entry.mutationOwner = owner;
    entry.mutationVersion = null;
    return owner;
  }

  private createMutationOwner(
    kind: AttachmentMutationOwner['kind'],
    noteId: number,
    fileId: string,
    generation: number
  ): AttachmentMutationOwner {
    const sequence = ++this.mutationSequence;
    return {
      id: `${kind}:${noteId}:${fileId}:${generation}:${sequence}`,
      kind,
      noteId,
      fileId,
      generation,
    };
  }

  private async serializeMutation<T>(operation: () => Promise<T>): Promise<T> {
    const previous = this.mutationTail;
    let release!: () => void;
    this.mutationTail = new Promise<void>((resolve) => (release = resolve));
    await previous;
    try {
      return await operation();
    } finally {
      release();
    }
  }

  private markAttached(entry: InternalEntry): void {
    entry.phase = 'attached';
    entry.progress = 100;
    entry.error = null;
    entry.retryable = false;
    entry.file = null;
    entry.requestKey = null;
    entry.descriptor = null;
    entry.mutationOwner = null;
    entry.mutationVersion = null;
    this.publish();
  }

  private fail(
    entry: InternalEntry,
    message: string,
    retryable: boolean,
    outcomeUnknown = false
  ): void {
    if (!this.isCurrentEntry(entry)) return;
    entry.phase = outcomeUnknown ? 'outcome-unknown' : 'failed';
    entry.error = message;
    entry.retryable = retryable;
    this.publish();
  }

  private isRetryable(error: unknown): boolean {
    return isRetryableTransportFailure(error);
  }

  private isCurrentEntry(entry: InternalEntry): boolean {
    return (
      !this.disposed &&
      entry.generation === this.generation &&
      this.entries.get(entry.id) === entry &&
      this.isCurrent()
    );
  }

  private isCurrent(): boolean {
    return !this.disposed && (this.canDispatch?.() ?? true);
  }

  private isCurrentGeneration(generation: number): boolean {
    return generation === this.generation && this.isCurrent();
  }

  private publicEntry(entry: InternalEntry): NoteAttachmentEntry {
    return {
      id: entry.id,
      filename: entry.filename,
      sizeBytes: entry.sizeBytes,
      phase: entry.phase,
      progress: entry.progress,
      fileId: entry.fileId,
      error: entry.error,
      retryable: entry.retryable,
    };
  }

  private publish(): void {
    if (!this.disposed) this.onChange(this.snapshot());
  }

  private hasQueuedWork(): boolean {
    return this.order.some((id) => this.entries.get(id)?.phase === 'queued');
  }

  private resolveIdleIfNeeded(): void {
    if (this.activeCount !== 0 || this.hasQueuedWork()) return;
    const waiters = this.idleWaiters.splice(0);
    for (const resolve of waiters) resolve();
  }
}
