import { isAxiosError } from 'axios';
import { useAuthSession } from '@/user/session/AuthSessionProvider';
import { RichTextEditor } from '@/components/rich-text/RichTextEditor';
import { resolveRichTextEditorBody } from '@/components/rich-text/resolveRichTextEditorBody';
import { TagSelector } from '@/tag/TagSelector';
import {
  useNoteAttachments as useNoteAttachmentList,
  useNoteDetail,
  useNoteUploadPolicy,
} from './queries';
import { parseNoteId } from './noteNavigation';
import { useNoteDraftRecovery } from './NoteDraftRecoveryProvider';
import { NoteEditorNavigationGuard } from './NoteEditorNavigationGuard';
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { useNoteAutosave } from './useNoteAutosave';
import { useNoteModal } from './useNoteModal';
import { useNoteLifecycle } from './NoteLifecycleProvider';
import { NoteLifecycleActions } from './NoteLifecycleActions';
import { NoteFilesSection } from './attachments/NoteFilesSection';
import { Paperclip } from 'lucide-react';
import { Button } from '@/components/ui/button';
import type { NoteLifecycleOperation, NoteLifecycleTarget } from './types';
import type { NoteDetail } from './types';
import type { NoteDraft } from './noteDraft';
import type { NoteDraftRecoveryEntry } from './NoteDraftRecoveryProvider';
import { NoteImagesSection } from './images/NoteImagesSection';
import { usePageFocusTarget } from '@/lib/usePageFocusTarget';
import { useFocusHandoff } from '@/lib/useFocusHandoff';
import { useNoteFocus } from './NoteFocusContext';
import type { NoteNoticeFocusIntent } from './NoteFocusContext';
import { focusTargetSafely } from '@/lib/focus';

function stillOwnsFocus(origin: Element | null): boolean {
  return (
    document.activeElement === origin ||
    (document.activeElement === document.body && origin?.isConnected === false)
  );
}

const blankDraft: NoteDraft = { title: '', content: null, tags: [] };

function isUnavailableNote(
  routeNoteId: string | null,
  id: number | null,
  query: ReturnType<typeof useNoteDetail>
) {
  if (routeNoteId === null) return false;
  if (id === null) return true;
  return (
    query.isError &&
    isAxiosError(query.error) &&
    [403, 404].includes(query.error.response?.status ?? 0)
  );
}

function isLoadingExistingNote(
  routeNoteId: string | null,
  query: ReturnType<typeof useNoteDetail>
) {
  return routeNoteId !== null && query.isPending;
}

function hasExistingNoteLoadError(
  routeNoteId: string | null,
  query: ReturnType<typeof useNoteDetail>
) {
  return routeNoteId !== null && !query.data;
}

function statusText(snapshot: {
  phase: string;
  persisted: { id: number; version: number } | null;
}): string {
  if (snapshot.phase === 'saving') return 'Saving…';
  if (snapshot.phase === 'saved' || snapshot.phase === 'clean') {
    return snapshot.persisted ? 'Saved' : 'Not saved yet';
  }
  if (snapshot.phase === 'failed') return 'Save failed';
  if (snapshot.phase === 'conflict') return 'This note changed elsewhere';
  if (snapshot.phase === 'paused') return 'Save paused';
  return 'Unsaved changes';
}

function NoteSessionStatus({
  phase,
  onBack,
  onRetry,
}: {
  readonly phase: string;
  readonly onBack: () => void | Promise<void>;
  readonly onRetry: () => Promise<void>;
}) {
  return (
    <section className="mx-auto w-full max-w-[808px] px-5 py-5 sm:px-8" aria-label="Note editor">
      <button
        type="button"
        data-note-focus-target="back"
        onClick={() => void onBack()}
        className="text-sm font-medium hover:underline"
      >
        Back to Notes
      </button>
      {phase === 'retryable-error' ? (
        <div role="alert" className="mt-6 flex items-center gap-3 text-sm">
          <p>We couldn’t verify your session.</p>
          <button type="button" onClick={() => void onRetry()} className="underline">
            Retry
          </button>
        </div>
      ) : (
        <output className="mt-6 block text-sm text-muted-foreground">
          Verifying your session…
        </output>
      )}
    </section>
  );
}

export function NoteEditorPage({
  routeNoteId,
  ownerId: retainedOwnerId,
  identityKey,
  onBack,
  onCreated,
}: {
  readonly routeNoteId: string | null;
  readonly ownerId?: number;
  readonly identityKey?: string;
  readonly onBack: (options?: { focusCollection?: boolean }) => void | Promise<void>;
  readonly onCreated: (note: NoteDetail) => void;
}) {
  const { phase, verifiedUserId, verifySession } = useAuthSession();
  const noteFocus = useNoteFocus();
  const { request } = useFocusHandoff();
  const recoveryContext = useNoteDraftRecovery();
  const id = routeNoteId === null ? null : parseNoteId(routeNoteId);
  const userId = phase === 'verified' ? (verifiedUserId ?? undefined) : undefined;
  const editorOwnerId = userId ?? retainedOwnerId;
  const logicalIdentity = identityKey ?? (routeNoteId === null ? 'new' : `note:${routeNoteId}`);
  const query = useNoteDetail(editorOwnerId, id, phase === 'verified' && userId !== undefined);
  const editorRoute = routeNoteId === null ? '/notes/new' : `/notes/${routeNoteId}`;
  const resolvePageFocusTarget = useCallback(() => {
    return document.querySelector<HTMLElement>(
      routeNoteId === null ? '[data-note-focus-target="title"]' : '[data-note-focus-target="back"]'
    );
  }, [routeNoteId]);

  const focusAfterNoticeAction = useCallback(
    (intent: NoteNoticeFocusIntent, origin: Element | null) => {
      if (!stillOwnsFocus(origin) || intent.kind === 'delete-retry') return;
      request(() => document.querySelector<HTMLElement>('[data-note-focus-target="back"]'));
    },
    [request]
  );
  useLayoutEffect(
    () => noteFocus?.registerNoticeFocus(focusAfterNoticeAction),
    [focusAfterNoticeAction, noteFocus]
  );

  usePageFocusTarget(
    editorRoute,
    resolvePageFocusTarget,
    phase === 'verified' &&
      userId !== undefined &&
      (routeNoteId === null || query.data !== undefined || query.isError)
  );
  const retainedRecovery =
    userId === undefined ? null : recoveryContext.peekForVerifiedOwner(userId);
  const recovery = retainedRecovery?.editorRoute === editorRoute ? retainedRecovery : null;
  if (
    phase !== 'verified' &&
    phase !== 'unauthenticated' &&
    editorOwnerId !== undefined &&
    (routeNoteId === null || query.data !== undefined)
  ) {
    return (
      <ActiveNoteEditor
        key={`${editorOwnerId}:${logicalIdentity}`}
        ownerId={editorOwnerId}
        routeNoteId={routeNoteId}
        initialNote={query.data?.data ?? null}
        recovery={null}
        onBack={onBack}
        onCreated={onCreated}
      />
    );
  }

  if (phase !== 'verified' || userId === undefined) {
    return <NoteSessionStatus phase={phase} onBack={onBack} onRetry={verifySession} />;
  }

  if (isUnavailableNote(routeNoteId, id, query)) {
    return (
      <section className="mx-auto w-full max-w-[808px] px-5 py-5 sm:px-8">
        <button
          type="button"
          data-note-focus-target="back"
          onClick={() => void onBack()}
          className="text-sm font-medium hover:underline"
        >
          Back to Notes
        </button>
        <h1 className="mt-8 text-2xl font-medium">Note unavailable</h1>
        <p className="mt-2 text-sm text-muted-foreground">This note is unavailable.</p>
      </section>
    );
  }

  if (isLoadingExistingNote(routeNoteId, query)) {
    return (
      <section className="mx-auto w-full max-w-[808px] px-5 py-5 sm:px-8">
        <button
          type="button"
          data-note-focus-target="back"
          onClick={() => void onBack()}
          className="text-sm font-medium hover:underline"
        >
          Back to Notes
        </button>
        <output
          className="mt-8 block animate-pulse rounded-lg bg-muted/50 p-8 motion-reduce:animate-none"
          aria-busy="true"
        >
          Loading note…
        </output>
      </section>
    );
  }

  if (hasExistingNoteLoadError(routeNoteId, query)) {
    return (
      <section className="mx-auto w-full max-w-[808px] px-5 py-5 sm:px-8">
        <button
          type="button"
          data-note-focus-target="back"
          onClick={() => void onBack()}
          className="text-sm font-medium hover:underline"
        >
          Back to Notes
        </button>
        <div role="alert" className="mt-8 flex items-center gap-3 text-sm">
          <p className="text-muted-foreground">We couldn’t load this note. Please try again.</p>
          <button type="button" onClick={() => void query.refetch()} className="underline">
            Retry
          </button>
        </div>
      </section>
    );
  }

  const initialNote = query.data?.data ?? null;
  return (
    <ActiveNoteEditor
      key={`${userId}:${logicalIdentity}`}
      ownerId={userId}
      routeNoteId={routeNoteId}
      initialNote={initialNote}
      recovery={recovery}
      onBack={onBack}
      onCreated={onCreated}
    />
  );
}

function ActiveNoteEditor({
  ownerId,
  routeNoteId,
  initialNote,
  recovery,
  onBack,
  onCreated,
}: {
  readonly ownerId: number;
  readonly routeNoteId: string | null;
  readonly initialNote: NoteDetail | null;
  readonly recovery: NoteDraftRecoveryEntry | null;
  readonly onBack: (options?: { focusCollection?: boolean }) => void | Promise<void>;
  readonly onCreated: (note: NoteDetail) => void;
}) {
  const { phase: sessionPhase, verifiedUserId: sessionUserId } = useAuthSession();
  const [conflictChoice, setConflictChoice] = useState<'keep-local' | 'load-server' | null>(null);
  const [conflictResolutionError, setConflictResolutionError] = useState<string | null>(null);
  const [actionPending, setActionPending] = useState(false);
  const actionPendingRef = useRef(false);
  const [lifecycleRetryError, setLifecycleRetryError] = useState<string | null>(null);
  const [localLifecycleNote, setLocalLifecycleNote] = useState(initialNote);
  const [conflictConfirmPending, setConflictConfirmPending] = useState(false);
  const conflictConfirmPendingRef = useRef(false);
  const conflictChoiceOriginRef = useRef<HTMLButtonElement | null>(null);
  const titleRef = useRef<HTMLInputElement>(null);
  const editorScopeRef = useRef<HTMLElement>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const {
    snapshot,
    edit,
    flush,
    prepareLifecycleMutation,
    completeLifecycleMutation,
    recoverLifecycleMutation,
    cancelLifecycleMutation,
    retry,
    resolveConflict,
    discardDraft,
    canLeaveNow,
    holdQueuedWritesForNavigation,
    releaseQueuedWritesForNavigation,
    getNavigationSaveStateNow,
    persistedNoteIdNow,
    attachments,
    images,
  } = useNoteAutosave({
    ownerId,
    initialNote,
    initialDraft: initialNote ? undefined : blankDraft,
    editorRoute: routeNoteId === null ? '/notes/new' : `/notes/${routeNoteId}`,
    recovery,
    onCreated: (note) => {
      setLocalLifecycleNote(note);
      onCreated(note);
    },
    onServerReconciled: setLocalLifecycleNote,
  });
  const lifecycle = useNoteLifecycle();
  const registerEditor = lifecycle.registerEditor;
  const lifecycleState = lifecycle.stateFor(
    ownerId,
    localLifecycleNote?.id ?? initialNote?.id ?? -1
  );
  const lifecycleNote = [
    initialNote,
    localLifecycleNote,
    lifecycleState.note,
  ].reduce<NoteDetail | null>(
    (latest, note) => (!note || (latest && latest.version > note.version) ? latest : note),
    null
  );
  const lifecycleBusy = snapshot.lifecycleBusy || actionPending || lifecycleState.recoveryRequired;
  const lifecycleActionPending =
    snapshot.lifecycleBusy ||
    actionPending ||
    snapshot.phase === 'saving' ||
    snapshot.attachmentMutationBusy;
  const lifecycleActionRequestPending =
    actionPending || snapshot.phase === 'saving' || snapshot.attachmentMutationBusy;
  const lifecycleActionBlocked =
    snapshot.phase === 'failed' ||
    snapshot.phase === 'conflict' ||
    snapshot.outcomeUncertain ||
    snapshot.attachmentOutcomeUnknown ||
    lifecycleState.recoveryRequired;
  const { request: requestFocus } = useFocusHandoff();
  const attachmentNoteId = persistedNoteIdNow() ?? lifecycleNote?.id ?? null;
  const attachmentListQuery = useNoteAttachmentList(ownerId, attachmentNoteId);
  const attachmentPolicyQuery = useNoteUploadPolicy(ownerId);
  const filePickerRulesUnavailable =
    attachmentPolicyQuery.isError ||
    (!attachmentPolicyQuery.isPending && !attachmentPolicyQuery.data?.data);
  const filePickerPending =
    lifecycleBusy ||
    snapshot.attachmentMutationBusy ||
    snapshot.imageMutationBusy ||
    sessionPhase !== 'verified' ||
    sessionUserId !== ownerId ||
    attachmentPolicyQuery.isPending;
  const filePickerBlocked = filePickerPending || filePickerRulesUnavailable;

  useEffect(() => {
    const noteId = lifecycleNote?.id;
    if (noteId === undefined) return;
    return registerEditor(noteId, {
      prepare: prepareLifecycleMutation,
      complete: (note) => {
        completeLifecycleMutation(note);
        if (note) setLocalLifecycleNote(note);
        else void onBack({ focusCollection: true });
      },
      recover: (note) => {
        const recovered = recoverLifecycleMutation(note);
        if (recovered) setLocalLifecycleNote(note);
        return recovered;
      },
      cancel: cancelLifecycleMutation,
    });
  }, [
    cancelLifecycleMutation,
    completeLifecycleMutation,
    recoverLifecycleMutation,
    lifecycleNote?.id,
    onBack,
    prepareLifecycleMutation,
    registerEditor,
  ]);

  async function runLifecycleAction(
    operation: NoteLifecycleOperation,
    retryTarget?: NoteLifecycleTarget,
    isRetry = false
  ): Promise<boolean> {
    if (
      !snapshot.persisted ||
      lifecycleBusy ||
      lifecycleActionBlocked ||
      actionPendingRef.current ||
      snapshot.attachmentMutationBusy ||
      snapshot.attachmentOutcomeUnknown
    )
      return false;
    actionPendingRef.current = true;
    setLifecycleRetryError(null);
    setActionPending(true);
    let prepared = false;
    let succeeded = false;
    let preparedTarget: Awaited<ReturnType<typeof prepareLifecycleMutation>> = null;
    try {
      preparedTarget = await prepareLifecycleMutation();
      if (!preparedTarget) return false;
      prepared = true;
      if (
        isRetry &&
        retryTarget &&
        (preparedTarget.id !== retryTarget.id || preparedTarget.version !== retryTarget.version)
      ) {
        prepared = false;
        cancelLifecycleMutation(preparedTarget);
        setLifecycleRetryError(
          'This note changed elsewhere. Review the latest version before trying again.'
        );
        return false;
      }
      const result = await lifecycle.run(
        ownerId,
        {
          id: preparedTarget.id,
          version: preparedTarget.version,
          archivedAt: lifecycleNote?.archivedAt ?? null,
        },
        operation
      );
      if (result?.kind === 'note') {
        setLocalLifecycleNote(result.note);
        completeLifecycleMutation(result.note, preparedTarget);
        succeeded = true;
      } else if (result?.kind === 'deleted') {
        completeLifecycleMutation(null, preparedTarget);
        await onBack({ focusCollection: true });
        succeeded = true;
      } else {
        const outcomeUnknown = lifecycle.stateFor(ownerId, preparedTarget.id).outcomeUnknown;
        if (!outcomeUnknown) cancelLifecycleMutation(preparedTarget);
      }
    } catch {
      if (prepared && preparedTarget) cancelLifecycleMutation(preparedTarget);
    } finally {
      actionPendingRef.current = false;
      setActionPending(false);
    }
    return succeeded;
  }

  async function runSmallRestore() {
    const origin = document.activeElement;
    const succeeded = await runLifecycleAction('restore');
    const stillOwnsFocus =
      document.activeElement === origin ||
      (document.activeElement === document.body &&
        origin instanceof Element &&
        !origin.isConnected);
    if (succeeded && stillOwnsFocus) {
      requestFocus(() =>
        document.querySelector<HTMLElement>('[data-session-focus-key="notes-more-actions"]')
      );
    }
  }

  function updateTitle(title: string) {
    if (lifecycleBusy || snapshot.imageMutationBusy) return;
    edit({ ...snapshot.draft, title });
  }

  function retrySave() {
    requestFocus(() => titleRef.current);
    void retry();
  }

  function updateContent(content: NoteDraft['content']) {
    edit({ ...snapshot.draft, content });
  }

  const conflictDialogVisible =
    conflictChoice !== null &&
    (sessionPhase === 'verifying' ||
      snapshot.phase === 'conflict' ||
      snapshot.resolvingConflict ||
      conflictConfirmPending);

  const [observedConflictState, setObservedConflictState] = useState({
    sessionPhase,
    savePhase: snapshot.phase,
    resolvingConflict: snapshot.resolvingConflict,
  });
  if (
    observedConflictState.sessionPhase !== sessionPhase ||
    observedConflictState.savePhase !== snapshot.phase ||
    observedConflictState.resolvingConflict !== snapshot.resolvingConflict
  ) {
    setObservedConflictState({
      sessionPhase,
      savePhase: snapshot.phase,
      resolvingConflict: snapshot.resolvingConflict,
    });
    if (
      conflictChoice !== null &&
      sessionPhase !== 'verifying' &&
      !conflictConfirmPending &&
      snapshot.phase !== 'conflict' &&
      !snapshot.resolvingConflict
    ) {
      setConflictChoice(null);
    }
  }
  const closeConflictDialog = useCallback(() => {
    if (conflictConfirmPendingRef.current) return;
    setConflictChoice(null);
  }, []);
  const restoreConflictFocus = useCallback(() => {
    const source = conflictChoiceOriginRef.current;
    focusTargetSafely(source?.isConnected ? source : titleRef.current, undefined, {
      allowAriaDisabled: true,
    });
    conflictChoiceOriginRef.current = null;
  }, []);
  const conflictDialogRef = useNoteModal(
    conflictDialogVisible,
    closeConflictDialog,
    restoreConflictFocus,
    false,
    false
  );

  function openConflictDialog(choice: 'keep-local' | 'load-server', source: HTMLButtonElement) {
    setConflictResolutionError(null);
    conflictChoiceOriginRef.current = source;
    setConflictChoice(choice);
  }

  async function confirmConflictChoice() {
    const choice = conflictChoice;
    if (
      !choice ||
      sessionPhase !== 'verified' ||
      conflictConfirmPendingRef.current ||
      snapshot.resolvingConflict ||
      (choice === 'keep-local' && snapshot.imageMutationConflictNeedsServer)
    )
      return;
    conflictConfirmPendingRef.current = true;
    setConflictConfirmPending(true);
    setConflictResolutionError(null);
    try {
      await resolveConflict(choice);
      const latestSaveState = getNavigationSaveStateNow();
      setConflictResolutionError(
        latestSaveState.phase === 'conflict' && !latestSaveState.requestIdError
          ? "Couldn't load the latest version. Try again."
          : null
      );
    } catch {
      const latestSaveState = getNavigationSaveStateNow();
      setConflictResolutionError(
        latestSaveState.phase === 'conflict' && !latestSaveState.requestIdError
          ? "Couldn't load the latest version. Try again."
          : null
      );
    } finally {
      setConflictChoice(null);
      conflictConfirmPendingRef.current = false;
      setConflictConfirmPending(false);
    }
  }

  return (
    <NoteEditorNavigationGuard
      canLeaveNow={canLeaveNow}
      holdQueuedWritesForNavigation={holdQueuedWritesForNavigation}
      releaseQueuedWritesForNavigation={releaseQueuedWritesForNavigation}
      getNavigationSaveStateNow={getNavigationSaveStateNow}
      persistedNoteIdNow={persistedNoteIdNow}
      phase={snapshot.phase}
      hasTagOnlyDraft={snapshot.hasTagOnlyDraft}
      writeInFlight={snapshot.writeInFlight}
      outcomeUncertain={snapshot.outcomeUncertain}
      flush={flush}
      retry={retry}
      discardDraft={discardDraft}
      attachmentEntries={attachments.entries}
      waitForAttachments={attachments.waitForIdle}
      retryAttachments={attachments.retryAll}
      abandonFailedAttachments={attachments.abandonFailed}
      imageEntries={images.entries}
      waitForImages={images.waitForIdle}
      retryImages={images.retryAll}
      abandonFailedImages={images.abandonFailed}
    >
      <article
        ref={editorScopeRef}
        className="mx-auto w-full max-w-[808px] px-5 pb-16 pt-4 sm:px-8 sm:pt-6"
      >
        <div className="sticky top-0 z-10 -mx-5 mb-8 flex min-h-12 items-center justify-between gap-4 border-b border-border/70 bg-background/95 px-5 py-2 backdrop-blur sm:-mx-8 sm:px-8">
          <button
            type="button"
            data-note-focus-target="back"
            onClick={() => void onBack()}
            className="inline-flex min-h-9 items-center rounded-md px-2 text-sm font-medium text-muted-foreground hover:bg-muted hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
          >
            Back to Notes
          </button>
          <div className="flex items-center gap-3 text-sm" aria-live="polite">
            <span
              className={snapshot.phase === 'failed' ? 'text-destructive' : 'text-muted-foreground'}
            >
              {statusText(snapshot)}
            </span>
            {snapshot.phase === 'failed' && (
              <button type="button" onClick={retrySave} className="font-medium underline">
                Retry
              </button>
            )}
            {snapshot.requestIdError && (
              <span role="alert" className="text-sm text-destructive">
                {snapshot.requestIdError}
              </span>
            )}
            {snapshot.persisted && lifecycleNote && (
              <NoteLifecycleActions
                target={{
                  id: lifecycleNote.id,
                  version: snapshot.persisted.version,
                  archivedAt: lifecycleNote.archivedAt,
                }}
                label={lifecycleNote.title?.trim() || 'Untitled note'}
                placement="editor"
                disabled={lifecycleActionBlocked}
                pending={lifecycleActionPending}
                requestPending={lifecycleActionRequestPending}
                onExecute={async (operation, target) => {
                  await runLifecycleAction(operation, target);
                }}
                onRetry={(operation, target) => runLifecycleAction(operation, target, true)}
              />
            )}
            {lifecycleRetryError && (
              <p role="alert" className="text-sm text-destructive">
                {lifecycleRetryError}
              </p>
            )}
          </div>
        </div>

        <div className="mx-auto w-full max-w-[736px]">
          <input
            ref={titleRef}
            aria-label="Note title"
            data-note-focus-target="title"
            value={snapshot.draft.title}
            onChange={(event) => updateTitle(event.target.value)}
            placeholder="Untitled note"
            maxLength={255}
            readOnly={lifecycleBusy || snapshot.imageMutationBusy}
            aria-disabled={lifecycleBusy || snapshot.imageMutationBusy || undefined}
            className="w-full border-0 bg-transparent p-0 text-3xl font-medium leading-tight tracking-tight text-foreground outline-none placeholder:text-muted-foreground/55 focus-visible:ring-0 sm:text-4xl"
          />
          <div
            className="mb-6 mt-3 min-h-5 text-xs text-muted-foreground"
            aria-label="Note details"
          >
            {lifecycleNote ? (
              <span>
                {lifecycleNote.archivedAt ? 'Archived' : 'Note'} · Updated{' '}
                {new Date(lifecycleNote.updatedAt).toLocaleDateString()}
                {lifecycleNote.archivedAt && snapshot.persisted && (
                  <button
                    type="button"
                    aria-disabled={
                      lifecycleActionBlocked ||
                      lifecycleBusy ||
                      snapshot.attachmentMutationBusy ||
                      undefined
                    }
                    onClick={() => void runSmallRestore()}
                    className="ml-2 underline aria-disabled:cursor-not-allowed aria-disabled:opacity-50"
                  >
                    Restore
                  </button>
                )}
              </span>
            ) : (
              <span>Private note</span>
            )}
          </div>

          <div className="mb-6">
            <TagSelector
              value={snapshot.draft.tags ?? []}
              onChange={(tags) => edit({ ...snapshot.draft, tags })}
              userId={ownerId}
              knownTags={snapshot.knownTags}
              disabled={lifecycleBusy}
              locked={snapshot.imageMutationBusy}
              createLabel="add"
            />
            {snapshot.tagValidationError && (
              <p role="alert" className="mt-2 text-sm text-destructive">
                {snapshot.tagValidationError}
              </p>
            )}
          </div>

          {snapshot.phase === 'conflict' && (
            <section
              className="mb-6 rounded-lg border border-border bg-muted/30 p-4"
              aria-label="Version conflict"
            >
              <p className="text-sm font-medium">A newer version is available.</p>
              <p className="mt-1 text-sm text-muted-foreground">
                {snapshot.imageMutationConflictNeedsServer
                  ? 'Load the latest version to reconcile the image change before saving again.'
                  : 'Choose which version to keep. Your draft stays here until you confirm.'}
              </p>
              <div className="mt-3 flex flex-wrap gap-2">
                <button
                  type="button"
                  onClick={(event) => openConflictDialog('keep-local', event.currentTarget)}
                  disabled={snapshot.imageMutationConflictNeedsServer}
                  className="rounded-md border border-border px-3 py-2 text-sm font-medium hover:bg-muted"
                >
                  Keep my version
                </button>
                <button
                  type="button"
                  onClick={(event) => openConflictDialog('load-server', event.currentTarget)}
                  className="rounded-md border border-border px-3 py-2 text-sm font-medium hover:bg-muted"
                >
                  Load latest version
                </button>
              </div>
              {conflictResolutionError && (
                <p role="alert" className="mt-2 text-sm text-destructive">
                  {conflictResolutionError}
                </p>
              )}
            </section>
          )}

          <RichTextEditor
            value={snapshot.draft.content}
            onChange={updateContent}
            ariaLabel="Note content"
            disabled={lifecycleBusy}
            locked={snapshot.imageMutationBusy}
            externalReplacementKey={snapshot.replacementRevision}
            noteImages={images.noteImages}
            toolbarEnd={
              <Button
                type="button"
                size="sm"
                variant="ghost"
                aria-label="Attach file"
                title="Attach file"
                className="aria-disabled:cursor-not-allowed aria-disabled:opacity-50"
                disabled={filePickerRulesUnavailable}
                aria-disabled={filePickerPending || undefined}
                onMouseDown={(event) => event.preventDefault()}
                onClick={() => {
                  if (!filePickerBlocked) fileInputRef.current?.click();
                }}
              >
                <Paperclip aria-hidden="true" />
                File
              </Button>
            }
          />
          <NoteImagesSection
            entries={images.entries}
            onRetry={images.retry}
            onCancel={images.cancel}
            onReselect={images.reselect}
            onReselectFile={images.reselectFile}
            disabled={lifecycleBusy}
            onFocusEditor={() => resolveRichTextEditorBody(editorScopeRef.current)}
          />
        </div>

        <NoteFilesSection
          noteId={attachmentNoteId}
          files={attachmentListQuery.data?.data.items ?? []}
          filesLoading={attachmentNoteId !== null && attachmentListQuery.isPending}
          filesError={attachmentListQuery.isError}
          retryFiles={() => attachmentListQuery.refetch()}
          policy={attachmentPolicyQuery.data?.data ?? null}
          policyLoading={attachmentPolicyQuery.isPending}
          policyError={attachmentPolicyQuery.isError}
          retryPolicy={() => attachmentPolicyQuery.refetch()}
          entries={attachments.entries}
          inputRef={fileInputRef}
          onFilesSelected={attachments.addFiles}
          onRetry={attachments.retry}
          onAbandon={attachments.abandon}
          onRemove={attachments.remove}
          disabled={lifecycleBusy}
        />

        {conflictChoice && conflictDialogVisible && (
          <div className="fixed inset-0 z-30 grid place-items-center bg-black/30 p-4">
            <dialog
              ref={conflictDialogRef}
              aria-modal="true"
              aria-labelledby="conflict-confirm-title"
              className="relative m-0 w-full max-w-md rounded-xl border border-border bg-background p-6 shadow-xl"
            >
              <h2 id="conflict-confirm-title" className="text-lg font-medium">
                {conflictChoice === 'keep-local'
                  ? 'Keep your version?'
                  : 'Load the latest version?'}
              </h2>
              <p className="mt-2 text-sm text-muted-foreground">
                {conflictChoice === 'keep-local'
                  ? 'Your current draft will be saved over the latest version.'
                  : 'This replaces your current draft with the latest saved version.'}
              </p>
              <div className="mt-5 flex justify-end gap-2">
                <button
                  type="button"
                  aria-disabled={conflictConfirmPending || snapshot.resolvingConflict || undefined}
                  onClick={closeConflictDialog}
                  className="rounded-md px-3 py-2 text-sm hover:bg-muted"
                >
                  Cancel
                </button>
                <button
                  type="button"
                  onClick={() => void confirmConflictChoice()}
                  disabled={
                    conflictChoice === 'keep-local' && snapshot.imageMutationConflictNeedsServer
                  }
                  aria-disabled={
                    sessionPhase !== 'verified' ||
                    conflictConfirmPending ||
                    snapshot.resolvingConflict ||
                    undefined
                  }
                  className="rounded-md bg-foreground px-3 py-2 text-sm font-medium text-background"
                >
                  Confirm
                </button>
              </div>
            </dialog>
          </div>
        )}
      </article>
    </NoteEditorNavigationGuard>
  );
}
