import {
  hasMeaningfulNoteDraft,
  normalizeNoteDraft,
  noteDraftMatchesNote,
  noteDraftsEqual,
  reconcileNoteDraftTags,
  type NoteDraft,
} from './noteDraft';
import type { NoteDetail } from './types';
import type {
  AttachmentMutationOwner,
  ImageMutationOwner,
  NoteVersionedMutationOwner,
} from './attachments/attachmentMutation';
import { createNoteRequestId } from './noteRequestId';
import type { Tag } from '@/tag/types';

export type NoteSavePhase =
  'clean' | 'dirty' | 'saving' | 'saved' | 'failed' | 'conflict' | 'paused';

export interface NoteSaveSnapshot {
  draft: NoteDraft;
  localRevision: number;
  confirmedRevision: number;
  persisted: { id: number; version: number } | null;
  phase: NoteSavePhase;
  hasUnsavedChanges: boolean;
  hasTagOnlyDraft: boolean;
  tagValidationError: string | null;
  requestIdError: string | null;
  knownTags: Tag[];
  writeInFlight: boolean;
  outcomeUncertain: boolean;
  resolvingConflict: boolean;
  lifecycleBusy: boolean;
  attachmentMutationBusy: boolean;
  attachmentOutcomeUnknown: boolean;
  imageMutationBusy: boolean;
  imageMutationConflictNeedsServer: boolean;
  replacementRevision: number;
  frozenCreateRequest?: { body: ReturnType<typeof normalizeNoteDraft>; key: string };
  frozenUpdateRequest?: FrozenNoteUpdate;
}

export interface NoteMutationTarget {
  id: number;
  version: number;
}

export interface NoteTransport {
  create: (body: ReturnType<typeof normalizeNoteDraft>, key: string) => Promise<NoteDetail>;
  update: (
    id: number,
    body: {
      expectedVersion: number;
      title: string | null;
      content: NonNullable<ReturnType<typeof normalizeNoteDraft>['content']> | null;
      tags: ReturnType<typeof normalizeNoteDraft>['tags'];
    }
  ) => Promise<NoteDetail>;
  get: (id: number) => Promise<NoteDetail>;
}

export interface NoteSaveRecoveryState {
  persistedVersion: { id: number; version: number } | undefined;
  frozenCreateRequest: { body: ReturnType<typeof normalizeNoteDraft>; key: string } | undefined;
  frozenUpdateRequest: FrozenNoteUpdate | undefined;
}

interface NoteSaveCoordinatorOptions {
  initialDraft: NoteDraft;
  initialNote: NoteDetail | null;
  transport: NoteTransport;
  onChange: (snapshot: NoteSaveSnapshot) => void;
  onCreated?: (note: NoteDetail) => void;
  onUpdated?: (note: NoteDetail) => void;
  onServerReconciled?: (note: NoteDetail) => void;
  canDispatch?: () => boolean;
  waitForSessionConfirmation?: (signal: AbortSignal) => Promise<boolean>;
  isCurrentSessionConfirmed?: () => boolean;
  debounceMs?: number;
  recovery?: {
    persistedVersion?: { id: number; version: number };
    frozenCreateRequest?: { body: ReturnType<typeof normalizeNoteDraft>; key: string };
    frozenUpdateRequest?: FrozenNoteUpdate;
  };
}

interface FrozenCreate {
  body: ReturnType<typeof normalizeNoteDraft>;
  key: string;
  revision: number;
}

export interface FrozenNoteUpdate {
  id: number;
  body: {
    expectedVersion: number;
    title: string | null;
    content: ReturnType<typeof normalizeNoteDraft>['content'];
    tags: ReturnType<typeof normalizeNoteDraft>['tags'];
  };
  draft: NoteDraft;
  revision: number;
}

function noteDraft(note: NoteDetail): NoteDraft {
  return {
    title: note.title ?? '',
    content: note.content,
    tags: note.tags.map(({ id }) => ({ id })),
  };
}

function errorStatus(error: unknown): number | null {
  if (typeof error !== 'object' || error === null || !('response' in error)) return null;
  const response = error.response;
  if (typeof response !== 'object' || response === null || !('status' in response)) return null;
  return typeof response.status === 'number' ? response.status : null;
}

function tagValidationMessage(error: unknown): string | null {
  if (
    errorStatus(error) !== 400 ||
    typeof error !== 'object' ||
    error === null ||
    !('response' in error)
  ) {
    return null;
  }
  const response = error.response;
  if (typeof response !== 'object' || response === null || !('data' in response)) return null;
  const data = response.data;
  if (typeof data !== 'object' || data === null || !('errors' in data)) return null;
  const errors = data.errors;
  if (typeof errors !== 'object' || errors === null || !('tags' in errors)) return null;
  const tags = errors.tags;
  if (typeof tags === 'string' && tags.trim()) return tags.trim();
  if (Array.isArray(tags)) {
    const message = tags.find(
      (entry): entry is string => typeof entry === 'string' && entry.trim().length > 0
    );
    if (message) return message.trim();
  }
  return 'Some selected tags could not be saved. Review your tags and try again.';
}

function initialBaseline(options: NoteSaveCoordinatorOptions): NoteDraft {
  return options.initialNote ? noteDraft(options.initialNote) : { ...options.initialDraft };
}

function initialPersisted(
  note: NoteDetail | null | undefined
): { id: number; version: number } | null {
  return note ? { id: note.id, version: note.version } : null;
}

export class NoteSaveCoordinator {
  private draft: NoteDraft;
  private localRevision = 0;
  private confirmedRevision = 0;
  private replacementRevision = 0;
  private persisted: { id: number; version: number } | null;
  private baseline: NoteDraft;
  private phase: NoteSavePhase = 'clean';
  private readonly transport: NoteTransport;
  private readonly onChange: (snapshot: NoteSaveSnapshot) => void;
  private readonly onCreated?: (note: NoteDetail) => void;
  private readonly onUpdated?: (note: NoteDetail) => void;
  private readonly onServerReconciled?: (note: NoteDetail) => void;
  private readonly canDispatch?: () => boolean;
  private readonly waitForSessionConfirmation?: (signal: AbortSignal) => Promise<boolean>;
  private readonly isCurrentSessionConfirmed?: () => boolean;
  private readonly debounceMs: number;
  private debounceTimer: ReturnType<typeof setTimeout> | null = null;
  private debounceElapsed = false;
  private inFlight: Promise<void> | null = null;
  private outcomeUncertain = false;
  private tagValidationError: string | null = null;
  private requestIdError: string | null = null;
  private knownTags: Tag[];
  private resolvingConflict = false;
  private pendingCreate: FrozenCreate | null = null;
  private pendingCreateIntent: 'FILE_FIRST' | null = null;
  private pendingUpdate: FrozenNoteUpdate | null = null;
  private sessionConfirmationAbortController: AbortController | null = null;
  private paused = false;
  private navigationHeld = false;
  private disposed = false;
  private lifecyclePreparing = false;
  private lifecycleHeld = false;
  private lifecycleTarget: { id: number; version: number } | null = null;
  private lifecycleDeleted = false;
  private attachmentMutationPreparing = false;
  private attachmentMutationHeld = false;
  private attachmentOutcomeUnknown = false;
  private attachmentMutationOwner: NoteVersionedMutationOwner | null = null;
  private attachmentMutationPreparingOwner: NoteVersionedMutationOwner | null = null;
  private imageMutationConflictNeedsServer = false;
  private generation = 0;

  constructor(options: NoteSaveCoordinatorOptions) {
    this.draft = { ...options.initialDraft };
    this.knownTags = options.initialNote ? [...options.initialNote.tags] : [];
    this.baseline = initialBaseline(options);
    this.persisted = initialPersisted(options.initialNote);
    this.phase = options.initialNote ? 'saved' : 'clean';
    this.transport = options.transport;
    this.onChange = options.onChange;
    this.onCreated = options.onCreated;
    this.onUpdated = options.onUpdated;
    this.onServerReconciled = options.onServerReconciled;
    this.canDispatch = options.canDispatch;
    this.waitForSessionConfirmation = options.waitForSessionConfirmation;
    this.isCurrentSessionConfirmed = options.isCurrentSessionConfirmed;
    this.debounceMs = options.debounceMs ?? 900;
    this.restorePendingCreate(options);
    this.restorePendingUpdate(options);
    this.restoreVersionState(options);
    this.restoreDraftState(options.initialNote);
  }

  edit(draft: NoteDraft): void {
    if (
      this.disposed ||
      this.lifecycleHeld ||
      this.lifecycleDeleted ||
      this.isImageMutationOwner(this.attachmentMutationOwner) ||
      this.isImageMutationOwner(this.attachmentMutationPreparingOwner)
    )
      return;
    if (noteDraftsEqual(this.draft, draft)) {
      if (this.draft.title !== draft.title) {
        this.draft = { ...this.draft, title: draft.title };
        this.publish();
      }
      return;
    }
    this.draft = { ...draft };
    this.localRevision += 1;
    this.debounceElapsed = false;

    if (this.phase === 'conflict' || this.phase === 'failed' || this.paused) {
      this.phase = this.paused ? 'paused' : this.phase;
    } else if (
      !this.persisted &&
      !hasMeaningfulNoteDraft(this.draft) &&
      !this.pendingCreate &&
      !this.pendingCreateIntent
    ) {
      this.confirmedRevision = this.localRevision;
      this.phase = 'clean';
      this.clearTimer();
    } else {
      this.phase = this.paused ? 'paused' : 'dirty';
      if (
        !this.paused &&
        !this.navigationHeld &&
        !this.attachmentMutationPreparing &&
        !this.attachmentMutationHeld
      )
        this.scheduleSave();
    }
    this.publish();
  }

  async flush(): Promise<void> {
    if (
      this.disposed ||
      this.paused ||
      this.navigationHeld ||
      this.lifecycleHeld ||
      this.attachmentMutationHeld ||
      this.lifecycleDeleted ||
      this.phase === 'conflict' ||
      this.phase === 'failed'
    )
      return;
    this.clearTimer();
    this.debounceElapsed = true;

    if (this.inFlight) {
      const active = this.inFlight;
      await active;
      if (this.shouldContinue()) await this.flush();
      return;
    }

    if (!this.hasWork()) return;
    this.phase = 'saving';
    this.publish();
    const generation = this.generation;
    const operation = Promise.resolve().then(() => this.saveOnce(generation));
    this.inFlight = operation;
    this.publish();
    await operation;
    if (this.inFlight === operation) {
      this.inFlight = null;
      this.publish();
    }
    if (this.shouldContinue()) await this.flush();
  }

  async ensurePersistedForFile(): Promise<NoteMutationTarget | null> {
    if (
      this.disposed ||
      this.paused ||
      this.navigationHeld ||
      this.lifecycleHeld ||
      this.lifecycleDeleted ||
      this.phase === 'conflict'
    )
      return null;

    if (this.inFlight) await this.inFlight;
    if (this.disposed || this.paused || this.lifecycleDeleted) return null;
    if (this.persisted) return { ...this.persisted };
    if (this.phase === 'failed' && !this.outcomeUncertain && this.tagValidationError) return null;

    if (!this.pendingCreate) this.pendingCreateIntent = 'FILE_FIRST';

    this.requestIdError = null;
    this.phase = 'dirty';
    this.debounceElapsed = true;
    await this.flush();
    const persisted = this.snapshot().persisted;
    return persisted ? { ...persisted } : null;
  }

  async prepareAttachmentMutation(
    owner: AttachmentMutationOwner
  ): Promise<NoteMutationTarget | null> {
    return this.prepareVersionedMutation(owner);
  }

  async prepareImageMutation(owner: ImageMutationOwner): Promise<NoteMutationTarget | null> {
    return this.prepareVersionedMutation(owner);
  }

  holdRecoveredImageMutation(owner: ImageMutationOwner): boolean {
    if (
      this.disposed ||
      this.attachmentMutationOwner !== null ||
      this.attachmentMutationPreparingOwner !== null ||
      this.lifecycleHeld ||
      this.lifecyclePreparing ||
      this.persisted?.id !== owner.noteId
    )
      return false;
    this.clearTimer();
    this.attachmentMutationOwner = owner;
    this.attachmentMutationHeld = true;
    this.attachmentOutcomeUnknown = true;
    this.publish();
    return true;
  }

  private async prepareVersionedMutation(
    owner: NoteVersionedMutationOwner
  ): Promise<NoteMutationTarget | null> {
    if (!this.canStartVersionedMutationPreparation()) return null;
    if (!this.persisted && !this.hasWork() && !this.inFlight) return null;

    this.attachmentMutationPreparingOwner = owner;
    this.attachmentMutationPreparing = true;
    this.clearTimer();
    this.publish();
    try {
      return await this.drainVersionedMutationPreparation(owner);
    } finally {
      this.finishVersionedMutationPreparation(owner);
    }
  }

  private async drainVersionedMutationPreparation(
    owner: NoteVersionedMutationOwner
  ): Promise<NoteMutationTarget | null> {
    while (this.canContinueVersionedMutationPreparation(owner)) {
      if (this.inFlight) await this.inFlight;
      if (!this.canContinueVersionedMutationPreparation(owner)) break;
      if (this.hasWork()) {
        if (await this.flushVersionedMutationWorkWithoutProgress()) break;
        continue;
      }
      if (!this.inFlight && this.persisted) {
        return this.claimVersionedMutation(owner);
      }
    }
    return null;
  }

  private finishVersionedMutationPreparation(owner: NoteVersionedMutationOwner): void {
    if (this.attachmentMutationPreparingOwner === owner) {
      this.attachmentMutationPreparingOwner = null;
      this.attachmentMutationPreparing = false;
    }
    if (!this.attachmentMutationHeld && this.phase === 'dirty' && this.hasWork() && !this.paused) {
      this.scheduleSave();
    }
    this.publish();
  }

  private canStartVersionedMutationPreparation(): boolean {
    return (
      this.attachmentMutationOwner === null &&
      this.attachmentMutationPreparingOwner === null &&
      !this.attachmentPreparationBlocked()
    );
  }

  private canContinueVersionedMutationPreparation(owner: NoteVersionedMutationOwner): boolean {
    return (
      this.attachmentMutationPreparingOwner === owner &&
      !this.disposed &&
      !this.paused &&
      !this.navigationHeld &&
      !this.lifecycleHeld
    );
  }

  private async flushVersionedMutationWorkWithoutProgress(): Promise<boolean> {
    const revisionBeforeFlush = this.localRevision;
    const versionBeforeFlush = this.persisted?.version ?? null;
    await this.flush();
    return (
      !this.inFlight &&
      this.hasWork() &&
      this.localRevision === revisionBeforeFlush &&
      this.persisted?.version === versionBeforeFlush
    );
  }

  private claimVersionedMutation(owner: NoteVersionedMutationOwner): NoteMutationTarget {
    this.attachmentMutationOwner = owner;
    this.attachmentMutationPreparingOwner = null;
    this.attachmentMutationPreparing = false;
    this.attachmentMutationHeld = true;
    this.publish();
    return { ...this.persisted! };
  }

  completeAttachmentMutation(note: NoteDetail, owner: AttachmentMutationOwner): boolean {
    return this.finishAttachmentMutation(note, owner);
  }

  completeImageMutation(
    note: NoteDetail,
    committedVersion: number,
    expectedVersion: number,
    committedContent: NoteDraft['content'],
    owner: ImageMutationOwner
  ): boolean {
    if (
      this.disposed ||
      !this.attachmentMutationHeld ||
      this.attachmentMutationOwner !== owner ||
      !this.persisted ||
      this.persisted.id !== note.id ||
      this.persisted.version !== expectedVersion
    )
      return false;

    if (committedVersion !== expectedVersion + 1 || note.version < committedVersion) return false;

    const committedDraft = { ...this.draft, content: committedContent };
    const exactCommit =
      note.version === committedVersion && noteDraftMatchesNote(committedDraft, note);

    if (note.version >= this.persisted.version) {
      this.persisted = { id: note.id, version: note.version };
      this.knownTags = [...note.tags];
      this.baseline = noteDraft(note);
      this.onServerReconciled?.(note);
    }
    if (note.version === committedVersion) {
      this.draft = reconcileNoteDraftTags(committedDraft, committedDraft.tags ?? [], note.tags);
      this.localRevision += 1;
      this.confirmedRevision = exactCommit ? this.localRevision : this.confirmedRevision;
    } else {
      // Preserve the confirmed local candidate for conflict review, but require the user to
      // load the latest Note before another save can be sent with its image references.
      this.draft = reconcileNoteDraftTags(committedDraft, committedDraft.tags ?? [], note.tags);
      this.localRevision += 1;
      this.confirmedRevision = this.localRevision;
      this.imageMutationConflictNeedsServer = true;
    }
    this.attachmentMutationHeld = false;
    this.attachmentOutcomeUnknown = false;
    this.attachmentMutationOwner = null;
    if (note.version === committedVersion) this.imageMutationConflictNeedsServer = false;
    this.phase = exactCommit ? 'saved' : 'conflict';
    this.publish();
    return exactCommit;
  }

  conflictImageMutation(owner: ImageMutationOwner, latest?: NoteDetail): boolean {
    if (
      this.disposed ||
      !this.isImageMutationOwner(owner) ||
      !this.attachmentMutationHeld ||
      this.attachmentMutationOwner !== owner ||
      this.persisted?.id !== owner.noteId ||
      this.lifecyclePreparing ||
      this.lifecycleHeld ||
      this.lifecycleDeleted ||
      (latest !== undefined &&
        (latest.id !== owner.noteId || latest.version < this.persisted.version)) ||
      (this.canDispatch !== undefined && !this.canDispatch())
    )
      return false;

    this.imageMutationConflictNeedsServer = latest === undefined;
    if (latest && this.persisted?.id === latest.id && latest.version >= this.persisted.version) {
      this.persisted = { id: latest.id, version: latest.version };
      this.baseline = noteDraft(latest);
      this.draft = noteDraft(latest);
      this.knownTags = [...latest.tags];
      this.localRevision += 1;
      this.confirmedRevision = this.localRevision;
      this.replacementRevision += 1;
      this.onServerReconciled?.(latest);
    }
    this.attachmentMutationHeld = false;
    this.attachmentOutcomeUnknown = false;
    this.attachmentMutationOwner = null;
    this.phase = 'conflict';
    this.publish();
    return true;
  }

  isImageMutationOwner(owner: NoteVersionedMutationOwner | null): owner is ImageMutationOwner {
    return owner !== null && owner.kind.startsWith('image-');
  }

  isAttachmentMutationOwner(owner: AttachmentMutationOwner): boolean {
    return !this.disposed && this.attachmentMutationHeld && this.attachmentMutationOwner === owner;
  }

  isImageMutationOwnerHeld(owner: ImageMutationOwner): boolean {
    return !this.disposed && this.attachmentMutationHeld && this.attachmentMutationOwner === owner;
  }

  reconcileAttachmentMutation(note: NoteDetail, owner: AttachmentMutationOwner): boolean {
    return this.finishAttachmentMutation(note, owner);
  }

  cancelAttachmentMutation(owner: AttachmentMutationOwner): void {
    this.cancelVersionedMutation(owner);
  }

  cancelImageMutation(owner: ImageMutationOwner): boolean {
    if (
      this.disposed ||
      !this.isImageMutationOwner(owner) ||
      this.persisted?.id !== owner.noteId ||
      this.lifecyclePreparing ||
      this.lifecycleHeld ||
      this.lifecycleDeleted ||
      (this.canDispatch !== undefined && !this.canDispatch())
    )
      return false;
    if (this.attachmentMutationOwner === owner) {
      if (this.attachmentOutcomeUnknown) return false;
      this.attachmentMutationOwner = null;
      this.attachmentMutationHeld = false;
    } else if (this.attachmentMutationPreparingOwner === owner) {
      this.attachmentMutationPreparingOwner = null;
      this.attachmentMutationPreparing = false;
    } else {
      return false;
    }
    this.imageMutationConflictNeedsServer = false;
    if (this.phase === 'dirty' && this.hasWork() && !this.paused && !this.navigationHeld) {
      this.scheduleSave();
    }
    this.publish();
    return true;
  }

  private cancelVersionedMutation(owner: NoteVersionedMutationOwner): void {
    if (this.disposed) return;
    if (this.attachmentMutationPreparingOwner === owner) {
      this.attachmentMutationPreparingOwner = null;
      this.attachmentMutationPreparing = false;
    }
    if (this.attachmentMutationOwner !== owner || this.attachmentOutcomeUnknown) return;
    this.attachmentMutationOwner = null;
    this.attachmentMutationHeld = false;
    if (this.phase === 'dirty' && this.hasWork() && !this.paused && !this.navigationHeld) {
      this.scheduleSave();
    }
    this.publish();
  }

  markAttachmentMutationUnknown(owner: AttachmentMutationOwner): void {
    this.markVersionedMutationUnknown(owner);
  }

  markImageMutationUnknown(owner: ImageMutationOwner): void {
    this.markVersionedMutationUnknown(owner);
  }

  private markVersionedMutationUnknown(owner: NoteVersionedMutationOwner): void {
    if (this.disposed || !this.attachmentMutationHeld || this.attachmentMutationOwner !== owner)
      return;
    this.attachmentOutcomeUnknown = true;
    this.publish();
  }

  private finishAttachmentMutation(note: NoteDetail, owner: AttachmentMutationOwner): boolean {
    if (
      this.disposed ||
      !this.attachmentMutationHeld ||
      this.attachmentMutationOwner !== owner ||
      !this.persisted ||
      this.persisted.id !== note.id ||
      note.version < this.persisted.version
    )
      return false;

    const baselineMatches = noteDraftMatchesNote(this.baseline, note);
    this.persisted = { id: note.id, version: note.version };
    this.knownTags = [...note.tags];
    this.onServerReconciled?.(note);
    this.attachmentMutationHeld = false;
    this.attachmentOutcomeUnknown = false;
    this.attachmentMutationOwner = null;

    if (!baselineMatches) {
      this.phase = 'conflict';
    } else {
      this.baseline = noteDraft(note);
      if (noteDraftMatchesNote(this.draft, note)) {
        this.confirmedRevision = this.localRevision;
        this.phase = 'saved';
      } else {
        this.phase = 'dirty';
        if (!this.paused && !this.navigationHeld) this.scheduleSave();
      }
    }
    this.publish();
    return baselineMatches;
  }

  async prepareLifecycleMutation(): Promise<{ id: number; version: number } | null> {
    if (
      this.disposed ||
      this.lifecyclePreparing ||
      this.lifecycleHeld ||
      this.lifecycleDeleted ||
      this.paused ||
      this.navigationHeld ||
      this.phase === 'failed' ||
      this.phase === 'conflict' ||
      this.outcomeUncertain
    )
      return null;

    if (!this.persisted && !this.hasWork() && !this.inFlight) return null;

    const generation = this.generation;
    this.lifecyclePreparing = true;
    this.clearTimer();
    this.publish();
    try {
      while (this.isCurrentGeneration(generation) && !this.lifecyclePreparationBlocked()) {
        if (this.inFlight) await this.inFlight;
        if (!this.isCurrentGeneration(generation)) return null;
        if (this.lifecyclePreparationBlocked()) break;
        if (this.hasWork()) {
          const revisionBeforeFlush = this.localRevision;
          const versionBeforeFlush = this.persisted?.version ?? null;
          await this.flush();
          if (!this.isCurrentGeneration(generation)) return null;
          if (
            !this.inFlight &&
            this.hasWork() &&
            this.localRevision === revisionBeforeFlush &&
            this.persisted?.version === versionBeforeFlush
          )
            return null;
          continue;
        }
        if (this.inFlight) continue;
        if (!this.hasWork()) {
          this.lifecycleHeld = true;
          this.lifecycleTarget = this.persisted ? { ...this.persisted } : null;
          return this.lifecycleTarget;
        }
      }
      return null;
    } finally {
      if (this.isCurrentGeneration(generation)) {
        this.lifecyclePreparing = false;
        if (!this.lifecycleHeld) {
          if (this.phase === 'dirty' && this.hasWork() && !this.paused) this.scheduleSave();
        }
        this.publish();
      }
    }
  }

  completeLifecycleMutation(
    note: NoteDetail | null,
    target?: { id: number; version: number }
  ): void {
    if (
      this.disposed ||
      !this.lifecycleHeld ||
      (target !== undefined && target !== this.lifecycleTarget)
    )
      return;
    this.clearTimer();
    this.pendingCreate = null;
    this.pendingUpdate = null;
    this.outcomeUncertain = false;
    this.tagValidationError = null;
    this.lifecycleHeld = false;
    this.lifecyclePreparing = false;
    this.lifecycleTarget = null;
    if (note) {
      this.persisted = { id: note.id, version: note.version };
      this.knownTags = [...note.tags];
      this.baseline = { ...this.draft, tags: [...(this.draft.tags ?? [])] };
      this.confirmedRevision = this.localRevision;
      this.phase = 'saved';
    } else {
      this.lifecycleDeleted = true;
      this.phase = 'saved';
    }
    this.publish();
  }

  recoverLifecycleMutation(note: NoteDetail): boolean {
    if (
      this.disposed ||
      !this.persisted ||
      this.persisted.id !== note.id ||
      this.inFlight !== null ||
      this.outcomeUncertain ||
      this.paused ||
      this.navigationHeld
    )
      return false;

    this.clearTimer();
    this.lifecycleHeld = false;
    this.lifecyclePreparing = false;
    this.lifecycleTarget = null;
    this.persisted = { id: note.id, version: note.version };
    this.knownTags = [...note.tags];
    this.onServerReconciled?.(note);

    if (noteDraftMatchesNote(this.baseline, note)) {
      this.phase = this.hasWork() ? 'dirty' : 'saved';
      if (this.phase === 'dirty' && !this.paused && !this.navigationHeld) this.scheduleSave();
    } else {
      this.phase = 'conflict';
    }
    this.publish();
    return true;
  }

  adoptLifecycleVersion(note: NoteDetail): void {
    if (
      this.disposed ||
      !this.persisted ||
      this.persisted.id !== note.id ||
      note.version <= this.persisted.version
    )
      return;
    this.persisted = { id: note.id, version: note.version };
    this.publish();
  }

  cancelLifecycleMutation(target?: { id: number; version: number }): void {
    if (
      this.disposed ||
      (!this.lifecycleHeld && !this.lifecyclePreparing) ||
      (target !== undefined && target !== this.lifecycleTarget)
    )
      return;
    this.lifecycleHeld = false;
    this.lifecyclePreparing = false;
    this.lifecycleTarget = null;
    if (this.phase === 'dirty' && this.hasWork() && !this.paused) this.scheduleSave();
    this.publish();
  }

  async retry(): Promise<void> {
    if (this.phase !== 'failed') return;
    this.tagValidationError = null;
    this.requestIdError = null;
    this.phase = 'dirty';
    this.debounceElapsed = true;
    this.publish();
    await this.flush();
  }

  async resolveConflict(choice: 'keep-local' | 'load-server'): Promise<void> {
    if (this.resolvingConflict) return;
    const generation = this.generation;
    this.resolvingConflict = true;
    this.publish();
    try {
      await this.resolveConflictOnce(choice);
    } finally {
      if (this.isCurrentGeneration(generation)) {
        this.resolvingConflict = false;
        this.publish();
      }
    }
  }

  private async resolveConflictOnce(choice: 'keep-local' | 'load-server'): Promise<void> {
    if (!this.canResolveConflict(choice)) return;
    if (this.inFlight) await this.inFlight;
    if (!this.canResolveConflict(choice)) return;

    const generation = this.generation;
    const confirmedRevision = this.localRevision;
    const latest = await this.fetchConflictServerNote(generation);
    if (!latest || !this.isCurrentConflictGeneration(generation)) return;
    if (this.isOlderConflictServerNote(latest)) {
      this.publish();
      return;
    }
    this.knownTags = [...latest.tags];

    if (choice === 'load-server') {
      this.loadConflictServerNote(latest, confirmedRevision);
      return;
    }

    await this.keepLocalConflictDraft(latest);
  }

  private canResolveConflict(choice: 'keep-local' | 'load-server'): boolean {
    return (
      !this.disposed &&
      !this.paused &&
      this.phase === 'conflict' &&
      this.persisted !== null &&
      !(choice === 'keep-local' && this.imageMutationConflictNeedsServer)
    );
  }

  private async fetchConflictServerNote(generation: number): Promise<NoteDetail | null> {
    try {
      return await this.transport.get(this.persisted!.id);
    } catch {
      if (this.isCurrentConflictGeneration(generation)) this.publish();
      return null;
    }
  }

  private isCurrentConflictGeneration(generation: number): boolean {
    return !this.disposed && !this.paused && generation === this.generation;
  }

  private isOlderConflictServerNote(latest: NoteDetail): boolean {
    return Boolean(
      this.persisted && this.persisted.id === latest.id && this.persisted.version > latest.version
    );
  }

  private loadConflictServerNote(latest: NoteDetail, confirmedRevision: number): void {
    if (this.localRevision !== confirmedRevision) {
      this.publish();
      return;
    }
    this.draft = noteDraft(latest);
    this.tagValidationError = null;
    this.baseline = { ...this.draft };
    this.persisted = { id: latest.id, version: latest.version };
    this.pendingUpdate = null;
    this.pendingCreate = null;
    this.localRevision += 1;
    this.confirmedRevision = this.localRevision;
    this.replacementRevision += 1;
    this.imageMutationConflictNeedsServer = false;
    this.phase = 'saved';
    this.onServerReconciled?.(latest);
    this.publish();
  }

  private async keepLocalConflictDraft(latest: NoteDetail): Promise<void> {
    this.draft = reconcileNoteDraftTags(this.draft, this.draft.tags ?? [], latest.tags);
    const local = { ...this.draft };
    if (noteDraftMatchesNote(local, latest)) {
      this.baseline = noteDraft(latest);
      this.draft = { ...this.baseline, title: local.title };
      this.persisted = { id: latest.id, version: latest.version };
      this.pendingUpdate = null;
      this.localRevision += 1;
      this.confirmedRevision = this.localRevision;
      this.phase = 'saved';
      this.onServerReconciled?.(latest);
      this.publish();
      return;
    }

    const normalized = normalizeNoteDraft(local);
    this.persisted = { id: latest.id, version: latest.version };
    this.pendingUpdate = {
      id: latest.id,
      body: {
        expectedVersion: latest.version,
        title: normalized.title,
        content: normalized.content,
        tags: normalized.tags,
      },
      draft: local,
      revision: this.localRevision,
    };
    this.phase = 'dirty';
    this.debounceElapsed = true;
    this.onServerReconciled?.(latest);
    this.publish();
    await this.flush();
  }

  discardLocalChanges(): void {
    if (this.disposed) return;
    this.generation += 1;
    this.sessionConfirmationAbortController?.abort();
    this.sessionConfirmationAbortController = null;
    this.clearTimer();
    this.pendingCreate = null;
    this.pendingCreateIntent = null;
    this.pendingUpdate = null;
    this.outcomeUncertain = false;
    this.tagValidationError = null;
    this.requestIdError = null;
    this.replacementRevision += 1;
    this.lifecyclePreparing = false;
    this.lifecycleHeld = false;
    this.lifecycleTarget = null;
    this.navigationHeld = false;
    this.resolvingConflict = false;
    this.attachmentMutationPreparing = false;
    this.attachmentMutationHeld = false;
    this.attachmentOutcomeUnknown = false;
    this.attachmentMutationOwner = null;
    this.attachmentMutationPreparingOwner = null;
    this.imageMutationConflictNeedsServer = false;
    this.draft = this.persisted ? { ...this.baseline } : { title: '', content: null, tags: [] };
    this.localRevision += 1;
    this.confirmedRevision = this.localRevision;
    this.debounceElapsed = false;
    this.phase = this.persisted ? 'saved' : 'clean';
    this.paused = true;
    this.publish();
  }

  pause(): void {
    if (this.disposed || this.paused) return;
    this.paused = true;
    this.sessionConfirmationAbortController?.abort();
    this.clearTimer();
    this.phase = 'paused';
    this.publish();
  }

  holdQueuedWritesForNavigation(): void {
    if (this.disposed || this.navigationHeld) return;
    this.navigationHeld = true;
    this.clearTimer();
  }

  releaseQueuedWritesForNavigation(): void {
    if (this.disposed || !this.navigationHeld) return;
    this.navigationHeld = false;
    if (!this.paused && this.phase === 'dirty' && this.hasWork()) this.scheduleSave();
  }

  async resume(): Promise<void> {
    if (this.disposed) return;
    if (!this.paused) {
      if (this.phase === 'dirty' && this.hasWork()) this.scheduleSave();
      return;
    }
    this.paused = false;
    if (!(await this.refreshPersistedVersion())) return;
    this.phase = this.hasWork() ? 'dirty' : 'saved';
    this.publish();
    if (this.hasWork()) await this.flush();
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.generation += 1;
    this.sessionConfirmationAbortController?.abort();
    this.clearTimer();
  }

  snapshot(): NoteSaveSnapshot {
    return {
      draft: { ...this.draft },
      localRevision: this.localRevision,
      confirmedRevision: this.confirmedRevision,
      persisted: this.persisted ? { ...this.persisted } : null,
      phase: this.phase,
      hasTagOnlyDraft:
        !this.persisted &&
        !hasMeaningfulNoteDraft(this.draft) &&
        normalizeNoteDraft(this.draft).tags.length > 0,
      tagValidationError: this.tagValidationError,
      requestIdError: this.requestIdError,
      knownTags: [...this.knownTags],
      replacementRevision: this.replacementRevision,
      hasUnsavedChanges:
        this.hasWork() ||
        this.localRevision > this.confirmedRevision ||
        this.phase === 'failed' ||
        this.phase === 'conflict',
      writeInFlight: this.inFlight !== null,
      outcomeUncertain: this.outcomeUncertain,
      resolvingConflict: this.resolvingConflict,
      lifecycleBusy: this.lifecyclePreparing || this.lifecycleHeld,
      attachmentMutationBusy: this.attachmentMutationPreparing || this.attachmentMutationHeld,
      attachmentOutcomeUnknown: this.attachmentOutcomeUnknown,
      imageMutationBusy:
        this.isImageMutationOwner(this.attachmentMutationPreparingOwner) ||
        this.isImageMutationOwner(this.attachmentMutationOwner),
      imageMutationConflictNeedsServer: this.imageMutationConflictNeedsServer,
      ...(this.pendingCreate
        ? {
            frozenCreateRequest: {
              body: { ...this.pendingCreate.body },
              key: this.pendingCreate.key,
            },
          }
        : {}),
      ...(this.pendingUpdate
        ? {
            frozenUpdateRequest: {
              ...this.pendingUpdate,
              body: { ...this.pendingUpdate.body },
              draft: { ...this.pendingUpdate.draft },
            },
          }
        : {}),
    };
  }

  recoverySnapshot(): NoteSaveRecoveryState {
    return {
      persistedVersion: this.persisted ? { ...this.persisted } : undefined,
      frozenCreateRequest: this.pendingCreate
        ? { body: { ...this.pendingCreate.body }, key: this.pendingCreate.key }
        : undefined,
      frozenUpdateRequest: this.pendingUpdate
        ? {
            ...this.pendingUpdate,
            body: { ...this.pendingUpdate.body },
            draft: { ...this.pendingUpdate.draft },
          }
        : undefined,
    };
  }

  private async saveOnce(generation: number): Promise<void> {
    if (this.disposed || this.paused || generation !== this.generation) return;
    if (this.navigationHeld) {
      this.phase = this.hasWork() ? 'dirty' : 'saved';
      this.publish();
      return;
    }
    if (this.canDispatch && !this.canDispatch()) {
      this.paused = true;
      this.phase = 'paused';
      this.publish();
      return;
    }

    if (!this.persisted) {
      await this.createNote(generation);
      return;
    }

    await this.updateNote(generation);
  }

  private restorePendingCreate(options: NoteSaveCoordinatorOptions): void {
    const pendingCreate = options.recovery?.frozenCreateRequest;
    if (!options.initialNote && pendingCreate) {
      this.pendingCreate = { ...pendingCreate, revision: 0 };
      this.outcomeUncertain = true;
    }
  }

  private restorePendingUpdate(options: NoteSaveCoordinatorOptions): void {
    const pendingUpdate = options.recovery?.frozenUpdateRequest;
    if (!options.initialNote || !pendingUpdate || pendingUpdate.id !== options.initialNote.id)
      return;
    this.pendingUpdate = {
      ...pendingUpdate,
      body: { ...pendingUpdate.body },
      draft: { ...pendingUpdate.draft },
    };
    this.outcomeUncertain = true;
    this.paused = true;
    this.phase = 'paused';
  }

  private restoreVersionState(options: NoteSaveCoordinatorOptions): void {
    const initialNote = options.initialNote;
    const recoveryVersion = options.recovery?.persistedVersion;
    if (options.recovery?.frozenUpdateRequest) return;
    if (!initialNote || !recoveryVersion || recoveryVersion.id !== initialNote.id) return;
    if (recoveryVersion.version === initialNote.version) return;
    this.phase = noteDraftMatchesNote(this.draft, initialNote) ? 'saved' : 'conflict';
  }

  private restoreDraftState(initialNote: NoteDetail | null | undefined): void {
    if (initialNote) {
      this.draft = reconcileNoteDraftTags(this.draft, this.draft.tags ?? [], initialNote.tags);
    }
    if (this.phase === 'conflict') return;
    const hasChanges = initialNote
      ? !noteDraftsEqual(this.draft, this.baseline)
      : hasMeaningfulNoteDraft(this.draft);
    if (hasChanges) this.phase = 'dirty';
  }

  private async refreshPersistedVersion(): Promise<boolean> {
    const persisted = this.persisted;
    if (!persisted) return true;
    const generation = this.generation;
    try {
      const latest = await this.transport.get(persisted.id);
      if (this.disposed || this.paused || generation !== this.generation) return false;
      this.knownTags = [...latest.tags];
      if (this.pendingUpdate && noteDraftMatchesNote(this.pendingUpdate.draft, latest)) {
        this.acknowledgeUpdate(this.pendingUpdate, latest);
      } else if (latest.version !== persisted.version) {
        this.phase = 'conflict';
        this.publish();
        return false;
      }
      persisted.version = latest.version;
      return true;
    } catch {
      if (this.disposed || this.paused || generation !== this.generation) return false;
      this.phase = 'failed';
      this.publish();
      return false;
    }
  }

  async checkVersionAfterReturn(isCurrentRefresh: () => boolean): Promise<void> {
    const persisted = this.persisted;
    const generation = this.generation;
    if (!persisted || !this.isIdleForReturnVersionCheck() || !isCurrentRefresh()) return;

    try {
      const latest = await this.transport.get(persisted.id);
      if (
        this.disposed ||
        this.paused ||
        generation !== this.generation ||
        this.persisted !== persisted ||
        !this.isIdleForReturnVersionCheck() ||
        !isCurrentRefresh()
      ) {
        return;
      }
      if (latest.id === persisted.id && latest.version > persisted.version) {
        this.phase = 'conflict';
        this.publish();
      }
    } catch {
      // This check is advisory; a later save or explicit conflict action handles fetch errors.
    }
  }

  private isIdleForReturnVersionCheck(): boolean {
    return (
      !this.disposed &&
      !this.paused &&
      !this.navigationHeld &&
      this.inFlight === null &&
      !this.lifecyclePreparing &&
      !this.lifecycleHeld &&
      !this.lifecycleDeleted &&
      !this.attachmentMutationPreparing &&
      !this.attachmentMutationHeld &&
      this.attachmentMutationOwner === null &&
      this.attachmentMutationPreparingOwner === null &&
      !this.attachmentOutcomeUnknown &&
      !this.imageMutationConflictNeedsServer &&
      this.phase !== 'saving' &&
      this.phase !== 'failed' &&
      this.phase !== 'conflict' &&
      !this.outcomeUncertain
    );
  }

  private async waitForCurrentSession(generation: number): Promise<boolean> {
    if (!this.waitForSessionConfirmation) return true;
    if (this.isCurrentSessionConfirmed?.() === true) return true;

    const controller = new AbortController();
    this.sessionConfirmationAbortController = controller;
    try {
      while (true) {
        if (
          controller.signal.aborted ||
          this.disposed ||
          this.paused ||
          generation !== this.generation
        )
          return false;
        const currentConfirmation = this.isCurrentSessionConfirmed?.();
        if (currentConfirmation === true) return true;

        const confirmed = await this.waitForSessionConfirmation(controller.signal);
        if (!confirmed) return false;
        if (this.isCurrentSessionConfirmed?.() === undefined) return true;
      }
    } catch {
      return false;
    } finally {
      if (this.sessionConfirmationAbortController === controller) {
        this.sessionConfirmationAbortController = null;
      }
    }
  }

  private async createNote(generation: number): Promise<void> {
    if (this.waitForSessionConfirmation) {
      if (!(await this.waitForCurrentSession(generation))) return;
    }
    if (this.disposed || this.paused || generation !== this.generation) return;

    if (!this.pendingCreate) {
      if (!this.freezePendingCreate()) return;
    }

    const request = this.pendingCreate!;
    try {
      const created = await this.transport.create(request.body, request.key);
      if (this.disposed || this.paused || generation !== this.generation) return;
      this.completeCreate(request, created);
    } catch (error) {
      if (this.disposed || generation !== this.generation) return;
      this.failCreate(request, error);
    }
  }

  private freezePendingCreate(): boolean {
    if (!hasMeaningfulNoteDraft(this.draft) && !this.pendingCreateIntent) {
      this.confirmedRevision = this.localRevision;
      this.phase = 'clean';
      this.publish();
      return false;
    }
    let key: string;
    try {
      key = createNoteRequestId();
    } catch (error) {
      this.outcomeUncertain = false;
      this.requestIdError =
        error instanceof Error
          ? error.message
          : 'Secure random generation is unavailable. Use a supported browser and try again.';
      this.phase = 'failed';
      this.publish();
      return false;
    }
    const body = normalizeNoteDraft(this.draft);
    this.pendingCreate = {
      body: this.pendingCreateIntent ? { ...body, creationIntent: this.pendingCreateIntent } : body,
      key,
      revision: this.localRevision,
    };
    this.pendingCreateIntent = null;
    return true;
  }

  private completeCreate(request: FrozenCreate, created: NoteDetail): void {
    this.outcomeUncertain = false;
    this.requestIdError = null;
    this.pendingCreate = null;
    this.pendingCreateIntent = null;
    this.persisted = { id: created.id, version: created.version };
    this.knownTags = [...created.tags];
    this.tagValidationError = null;
    this.draft = reconcileNoteDraftTags(this.draft, request.body.tags, created.tags);
    this.baseline = noteDraft(created);
    this.confirmedRevision = request.revision;
    this.phase = this.hasWork() ? 'dirty' : 'saved';
    this.publish();
    this.onCreated?.(created);
  }

  private failCreate(request: FrozenCreate, error: unknown): void {
    this.outcomeUncertain = errorStatus(error) !== 400;
    this.tagValidationError = tagValidationMessage(error);
    if (!this.outcomeUncertain) {
      if (request.body.creationIntent === 'FILE_FIRST') this.pendingCreateIntent = 'FILE_FIRST';
      this.pendingCreate = null;
    }
    this.phase = 'failed';
    this.publish();
  }

  private async updateNote(generation: number): Promise<void> {
    const persisted = this.persisted;
    if (!persisted) return;
    if (!this.pendingUpdate) {
      if (noteDraftsEqual(this.draft, this.baseline)) {
        this.confirmedRevision = this.localRevision;
        this.phase = 'saved';
        this.publish();
        return;
      }
      const normalized = normalizeNoteDraft(this.draft);
      this.pendingUpdate = {
        id: persisted.id,
        body: {
          expectedVersion: persisted.version,
          title: normalized.title,
          content: normalized.content,
          tags: normalized.tags,
        },
        draft: { ...this.draft },
        revision: this.localRevision,
      };
    }

    const request = this.pendingUpdate;
    try {
      const updated = await this.transport.update(request.id, request.body);
      if (this.disposed || this.paused || generation !== this.generation) return;
      this.knownTags = [...updated.tags];
      this.acknowledgeUpdate(request, updated);
    } catch (error) {
      if (this.disposed || generation !== this.generation) return;
      this.outcomeUncertain = true;
      await this.handleUpdateFailure(error, request, generation);
    }
  }

  private async handleUpdateFailure(
    error: unknown,
    request: FrozenNoteUpdate,
    generation: number
  ): Promise<void> {
    const status = errorStatus(error);
    if (status === 400) {
      this.pendingUpdate = null;
      this.outcomeUncertain = false;
      this.tagValidationError = tagValidationMessage(error);
      this.phase = 'failed';
      this.publish();
      return;
    }
    if (status === 409) {
      this.outcomeUncertain = false;
      this.phase = 'conflict';
      this.publish();
      return;
    }
    if (status === 401) {
      this.paused = true;
      this.phase = 'paused';
      this.publish();
      return;
    }
    await this.reconcileFailedUpdate(request, generation);
  }

  private async reconcileFailedUpdate(
    request: FrozenNoteUpdate,
    generation: number
  ): Promise<void> {
    try {
      const latest = await this.transport.get(request.id);
      if (this.disposed || this.paused || generation !== this.generation) return;
      this.knownTags = [...latest.tags];
      if (noteDraftMatchesNote(request.draft, latest)) {
        this.acknowledgeUpdate(request, latest);
      } else if (latest.version === request.body.expectedVersion) {
        this.outcomeUncertain = false;
        this.phase = 'failed';
        this.publish();
      } else {
        this.outcomeUncertain = false;
        this.phase = 'conflict';
        this.publish();
      }
    } catch {
      if (this.disposed || generation !== this.generation) return;
      this.phase = 'failed';
      this.publish();
    }
  }

  private acknowledgeUpdate(request: FrozenNoteUpdate, updated: NoteDetail): void {
    this.pendingUpdate = null;
    this.outcomeUncertain = false;
    this.tagValidationError = null;
    this.knownTags = [...updated.tags];
    this.persisted = { id: request.id, version: updated.version };
    this.draft = reconcileNoteDraftTags(this.draft, request.draft.tags ?? [], updated.tags);
    this.baseline = noteDraft(updated);
    this.confirmedRevision = request.revision;
    this.phase = this.hasWork() ? 'dirty' : 'saved';
    this.publish();
    this.onUpdated?.(updated);
  }

  private lifecyclePreparationBlocked(): boolean {
    return (
      this.disposed ||
      this.paused ||
      this.phase === 'failed' ||
      this.phase === 'conflict' ||
      this.outcomeUncertain ||
      this.attachmentMutationPreparing ||
      this.attachmentMutationHeld ||
      this.attachmentOutcomeUnknown
    );
  }

  private attachmentPreparationBlocked(): boolean {
    return (
      this.disposed || this.attachmentMutationPreparing || this.attachmentPreparationInterrupted()
    );
  }

  private attachmentPreparationInterrupted(): boolean {
    return (
      this.disposed ||
      this.attachmentMutationOwner !== null ||
      this.attachmentMutationHeld ||
      this.attachmentOutcomeUnknown ||
      this.lifecyclePreparing ||
      this.lifecycleHeld ||
      this.lifecycleDeleted ||
      this.paused ||
      this.navigationHeld ||
      this.phase === 'failed' ||
      this.phase === 'conflict' ||
      this.outcomeUncertain
    );
  }

  private hasWork(): boolean {
    if (this.pendingCreate || this.pendingCreateIntent || this.pendingUpdate) return true;
    if (!this.persisted) return hasMeaningfulNoteDraft(this.draft);
    return !noteDraftsEqual(this.draft, this.baseline);
  }

  private shouldContinue(): boolean {
    return (
      this.debounceElapsed &&
      this.hasWork() &&
      !this.paused &&
      !this.navigationHeld &&
      !this.lifecycleHeld &&
      !this.attachmentMutationHeld &&
      !this.lifecycleDeleted &&
      this.phase !== 'failed' &&
      this.phase !== 'conflict'
    );
  }

  private scheduleSave(): void {
    if (
      this.disposed ||
      this.navigationHeld ||
      this.lifecycleHeld ||
      this.attachmentMutationPreparing ||
      this.attachmentMutationHeld ||
      this.lifecycleDeleted ||
      this.paused
    )
      return;
    this.clearTimer();
    this.debounceTimer = setTimeout(() => {
      this.debounceTimer = null;
      this.debounceElapsed = true;
      void this.flush();
    }, this.debounceMs);
  }

  private clearTimer(): void {
    if (this.debounceTimer !== null) clearTimeout(this.debounceTimer);
    this.debounceTimer = null;
  }

  private isCurrentGeneration(generation: number): boolean {
    return !this.disposed && generation === this.generation;
  }

  private publish(): void {
    if (!this.disposed) this.onChange(this.snapshot());
  }
}
