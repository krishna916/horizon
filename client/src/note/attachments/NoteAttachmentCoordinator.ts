import type { NoteSaveSnapshot, NoteMutationTarget } from '../NoteSaveCoordinator';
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
  prepareAttachmentMutation: () => Promise<NoteMutationTarget | null>;
  completeAttachmentMutation: (note: NoteDetail) => boolean;
  reconcileAttachmentMutation: (note: NoteDetail) => boolean;
  cancelAttachmentMutation: () => void;
  markAttachmentMutationUnknown: () => void;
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
  private activeCount = 0;
  private disposed = false;
  private navigationHeld = false;
  private policyPromise: Promise<NoteUploadPolicy> | null = null;
  private pendingRemoval: { noteId: number; fileId: string } | null = null;
  private activeRemoval: { noteId: number; fileId: string } | null = null;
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
      const wasRemovalOutcomeUnknown = this.pendingRemoval !== null;
      const reconciled = await this.retryUnknownMutations();
      if (!reconciled || this.saveLane.snapshot().attachmentOutcomeUnknown) return false;
      if (wasRemovalOutcomeUnknown) return reconciled;
    }
    return this.serializeMutation(async () => {
      if (!this.isCurrentGeneration(generation)) return false;
      const target = await this.saveLane.prepareAttachmentMutation();
      if (!target || target.id !== noteId || !this.isCurrentGeneration(generation)) {
        this.saveLane.cancelAttachmentMutation();
        return false;
      }
      const controller = new AbortController();
      this.activeMutationController = controller;
      this.activeRemoval = { noteId, fileId };
      try {
        const note = await this.transport.remove(noteId, fileId, target.version, controller.signal);
        if (!this.isCurrentGeneration(generation)) return false;
        const completed = this.saveLane.completeAttachmentMutation(note);
        this.onNoteChanged?.(note);
        if (completed) return true;
        if (this.saveLane.snapshot().phase === 'conflict') return false;
        this.saveLane.markAttachmentMutationUnknown();
        this.pendingRemoval = { noteId, fileId };
        return this.reconcileRemoval(noteId, fileId, controller.signal, generation);
      } catch {
        if (!this.isCurrentGeneration(generation)) return false;
        this.saveLane.markAttachmentMutationUnknown();
        this.pendingRemoval = { noteId, fileId };
        const reconciled = await this.reconcileRemoval(
          noteId,
          fileId,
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
        return this.reconcileRemoval(pending.noteId, pending.fileId, controller.signal, generation);
      });
      if (this.activeMutationController === controller) {
        this.activeMutationController = null;
        this.activeRemoval = null;
      }
      if (this.saveLane.snapshot().attachmentOutcomeUnknown) return false;
      this.pendingRemoval = null;
      if (!removed) return this.remove(pending.noteId, pending.fileId);
      return !this.saveLane.snapshot().attachmentOutcomeUnknown;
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
    this.policyPromise = null;
    this.pendingRemoval = null;
    this.publish();
    this.resolveIdleIfNeeded();
  }

  handleSessionChange(): void {
    if (this.disposed) return;
    this.generation += 1;
    if (this.activeRemoval) {
      this.saveLane.markAttachmentMutationUnknown();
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
      if (entry.phase === 'finalizing') this.saveLane.markAttachmentMutationUnknown();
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
    this.policyPromise = null;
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
      const reason = getAttachmentPolicyError(entry.file!, policy);
      if (reason) {
        this.fail(entry, formatPolicyError(reason), false);
        continue;
      }
      this.pump();
    }
    this.resolveIdleIfNeeded();
  }

  private getPolicy(): Promise<NoteUploadPolicy> {
    if (!this.policyPromise) {
      this.policyPromise = this.transport.policy().catch((error: unknown) => {
        this.policyPromise = null;
        throw error;
      });
    }
    return this.policyPromise;
  }

  private pump(): void {
    if (this.disposed || this.navigationHeld || !this.isCurrent()) return;
    while (this.activeCount < this.maxActive) {
      const entry = this.order
        .map((id) => this.entries.get(id))
        .find((candidate) => candidate?.phase === 'queued' && !candidate.active);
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
    if (entry.fileId) {
      if (this.saveLane.snapshot().attachmentOutcomeUnknown) {
        const noteId = this.saveLane.snapshot().persisted?.id;
        if (!noteId) {
          this.fail(
            entry,
            'The Note is unavailable while an attachment result is unresolved.',
            true,
            true
          );
          return;
        }
        const reconciliation = await this.reconcileFinalization(entry, noteId);
        if (reconciliation === 'attached') return;
        if (reconciliation === 'conflict') {
          this.fail(
            entry,
            'The Note changed on the server. Resolve the Note conflict before retrying.',
            false
          );
          return;
        }
        if (reconciliation === 'verified') {
          await this.finalize(entry, true);
          return;
        }
        if (reconciliation === 'terminal') {
          entry.phase = 'expired';
          entry.error =
            'This upload reservation has expired. Select the file again to start a new upload.';
          entry.file = null;
          entry.retryable = false;
          this.publish();
          return;
        }
        this.fail(
          entry,
          'The attachment finalization outcome is still unknown. Check again before retrying.',
          true,
          true
        );
        return;
      }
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
        declaredContentType: getDeclaredContentType(file.type),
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
      return await this.transport.inspect(noteId, entry.fileId, entry.controller.signal);
    } catch (error) {
      this.fail(
        entry,
        `Upload status could not be confirmed. ${failureMessage(error)}`,
        true,
        true
      );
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
        const target = await this.saveLane.prepareAttachmentMutation();
        if (!target || target.id !== noteId || !this.isCurrentEntry(entry)) {
          this.saveLane.cancelAttachmentMutation();
          this.fail(
            entry,
            'The Note could not be prepared for attachment finalization. Retry.',
            true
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
            target.version,
            entry.controller.signal
          );
          if (!this.isCurrentEntry(entry)) return;
          const completed = this.saveLane.completeAttachmentMutation(note);
          if (!completed && this.saveLane.snapshot().phase === 'conflict') {
            this.onNoteChanged?.(note);
            this.fail(
              entry,
              'The Note changed on the server. Resolve the Note conflict before retrying.',
              false
            );
            return;
          }
          if (completed) {
            this.onNoteChanged?.(note);
            this.markAttached(entry);
            return;
          }
          this.saveLane.markAttachmentMutationUnknown();
          const reconciled = await this.reconcileFinalization(entry, noteId);
          if (reconciled === 'attached') return;
          if (reconciled === 'conflict') {
            this.fail(
              entry,
              'The Note changed on the server. Resolve the Note conflict before retrying.',
              false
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
          if (reconciled === 'verified' && attempt === 0 && allowVerifiedRetry) continue;
          this.fail(
            entry,
            'The attachment result could not be confirmed. Check its status before retrying.',
            true,
            true
          );
          return;
        } catch (error) {
          if (!this.isCurrentEntry(entry)) return;
          this.saveLane.markAttachmentMutationUnknown();
          const reconciled = await this.reconcileFinalization(entry, noteId);
          if (reconciled === 'attached') return;
          if (reconciled === 'conflict') {
            this.fail(
              entry,
              'The Note changed on the server. Resolve the Note conflict before retrying.',
              false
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
          if (reconciled === 'verified' && attempt === 0 && this.isRetryable(error)) continue;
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
    noteId: number
  ): Promise<'attached' | 'verified' | 'terminal' | 'conflict' | 'unknown'> {
    try {
      const [upload, attachments, note] = await Promise.all([
        this.transport.inspect(noteId, entry.fileId!, entry.controller.signal),
        this.transport.list(noteId, entry.controller.signal),
        this.transport.getNote(noteId, entry.controller.signal),
      ]);
      if (!this.isCurrentEntry(entry)) return 'unknown';
      const baselineMatches = this.saveLane.reconcileAttachmentMutation(note);
      this.onNoteChanged?.(note);
      if (!baselineMatches) return 'conflict';
      if (attachments.items.some((attachment) => attachment.fileId === entry.fileId)) {
        this.markAttached(entry);
        return 'attached';
      }
      if (upload.lifecycle === 'VERIFIED') return 'verified';
      if (
        upload.lifecycle === 'EXPIRED' ||
        upload.lifecycle === 'CLEANUP_REQUESTED' ||
        upload.lifecycle === 'PURGED'
      )
        return 'terminal';
      return 'unknown';
    } catch {
      return 'unknown';
    }
  }

  private async reconcileClaimed(entry: InternalEntry): Promise<void> {
    await this.serializeMutation(async () => {
      const noteId = this.saveLane.snapshot().persisted?.id;
      if (!noteId || !entry.fileId || !this.isCurrentEntry(entry)) return;
      const target = await this.saveLane.prepareAttachmentMutation();
      if (!target || target.id !== noteId) {
        this.saveLane.cancelAttachmentMutation();
        this.fail(entry, 'The Note could not be reconciled with the claimed upload.', true, true);
        return;
      }
      this.saveLane.markAttachmentMutationUnknown();
      try {
        const [attachments, note] = await Promise.all([
          this.transport.list(noteId, entry.controller.signal),
          this.transport.getNote(noteId, entry.controller.signal),
        ]);
        if (!this.isCurrentEntry(entry)) return;
        const baselineMatches = this.saveLane.reconcileAttachmentMutation(note);
        this.onNoteChanged?.(note);
        if (!baselineMatches) {
          this.fail(
            entry,
            'The Note changed on the server. Resolve the Note conflict first.',
            false
          );
          return;
        }
        if (attachments.items.some((attachment) => attachment.fileId === entry.fileId)) {
          this.markAttached(entry);
        } else {
          this.fail(
            entry,
            'Upload status is claimed but the attachment is not listed. Check again before retrying.',
            true,
            true
          );
        }
      } catch {
        this.fail(
          entry,
          'The claimed upload could not be reconciled. Check its status before retrying.',
          true,
          true
        );
      }
    });
  }

  private async reconcileRemoval(
    noteId: number,
    fileId: string,
    signal?: AbortSignal,
    generation = this.generation
  ): Promise<boolean> {
    try {
      const [attachments, note] = await Promise.all([
        this.transport.list(noteId, signal),
        this.transport.getNote(noteId, signal),
      ]);
      if (!this.isCurrentGeneration(generation)) return false;
      const baselineMatches = this.saveLane.reconcileAttachmentMutation(note);
      this.onNoteChanged?.(note);
      if (!baselineMatches) {
        this.pendingRemoval = null;
        return false;
      }
      if (!attachments.items.some((attachment) => attachment.fileId === fileId)) {
        this.pendingRemoval = null;
        return true;
      }
      this.saveLane.cancelAttachmentMutation();
      this.pendingRemoval = null;
      return false;
    } catch {
      if (!this.isCurrentGeneration(generation)) return false;
      this.saveLane.markAttachmentMutationUnknown();
      return false;
    }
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
