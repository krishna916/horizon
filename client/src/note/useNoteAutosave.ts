import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import type { AxiosResponse } from 'axios';
import { useQueryClient } from '@tanstack/react-query';
import { useAuthSession } from '@/user/session/AuthSessionProvider';
import { getCurrentOwnerRevision, getCurrentSessionEpoch } from '@/user/session/sessionRuntime';
import { noteApi } from './api';
import { NoteSaveCoordinator } from './NoteSaveCoordinator';
import type { NoteSaveSnapshot } from './NoteSaveCoordinator';
import { useNoteDraftRecovery } from './NoteDraftRecoveryProvider';
import type { NoteDraftRecoveryEntry } from './NoteDraftRecoveryProvider';
import type { NoteDraft } from './noteDraft';
import { setNoteDetailIfNewer } from './queries';
import type { NoteDetail } from './types';
import { useNoteAttachments } from './attachments/useNoteAttachments';
import { NoteFileUploadQueue } from './NoteFileUploadQueue';
import { useNoteImages } from './images/useNoteImages';
import type { NoteImageRecoveryState } from './images/noteImageRecovery';

interface UseNoteAutosaveOptions {
  ownerId: number;
  initialNote: NoteDetail | null;
  initialDraft?: NoteDraft;
  editorRoute: string;
  recovery?: NoteDraftRecoveryEntry | null;
  onCreated: (note: NoteDetail) => void;
  onServerReconciled?: (note: NoteDetail) => void;
}

function requestResponse(note: NoteDetail): AxiosResponse<NoteDetail> {
  return { data: note } as AxiosResponse<NoteDetail>;
}

export function useNoteAutosave({
  ownerId,
  initialNote,
  initialDraft,
  editorRoute,
  recovery,
  onCreated,
  onServerReconciled,
}: UseNoteAutosaveOptions) {
  const queryClient = useQueryClient();
  const session = useAuthSession();
  const registerBeforeAndAfterRefresh = session.registerBeforeAndAfterRefresh;
  const recoveryContext = useNoteDraftRecovery();
  const sessionRef = useRef(session);
  const [ownerRevisionAtMount] = useState(() => session.ownerRevision);
  const recoveryRef = useRef(recoveryContext);
  const ownerIdRef = useRef(ownerId);
  const editorRouteRef = useRef(editorRoute);
  const sessionConfirmationWaitersRef = useRef(new Set<(confirmed: boolean) => void>());
  const refreshCaptureRef = useRef<{
    ownerId: number;
    ownerRevision: number;
    epoch: number;
    editorRoute: string;
  } | null>(null);
  const onCreatedRef = useRef(onCreated);
  const onServerReconciledRef = useRef(onServerReconciled);
  const lifecycleRef = useRef(0);
  const discardedRef = useRef(false);
  const observedExplicitLogoutRevisionRef = useRef(session.explicitLogoutRevision);
  const imageRecoveryRef = useRef<NoteImageRecoveryState | undefined>(recovery?.imageRecovery);
  const imageRecoverySnapshotKnownRef = useRef(false);
  const imageRecoveryCapturedForSessionRef = useRef(false);
  const imageRecoveryLogoutRevisionRef = useRef(session.explicitLogoutRevision);
  const [snapshotState, setSnapshotState] = useState<NoteSaveSnapshot | null>(null);
  const [uploadQueue] = useState(() => new NoteFileUploadQueue());

  const isCurrentSessionConfirmedForOwner = useCallback(() => {
    const current = sessionRef.current;
    return current.isCurrentSessionConfirmed() && current.verifiedUserId === ownerIdRef.current;
  }, []);
  const waitForSessionConfirmation = useCallback(
    (signal: AbortSignal) => {
      if (signal.aborted) return Promise.resolve(false);
      if (isCurrentSessionConfirmedForOwner()) return Promise.resolve(true);
      const current = sessionRef.current;
      if (current.phase !== 'verified' || current.verifiedUserId !== ownerIdRef.current)
        return Promise.resolve(false);

      return new Promise<boolean>((resolve) => {
        let settled = false;
        const finish = (confirmed: boolean) => {
          if (settled) return;
          settled = true;
          sessionConfirmationWaitersRef.current.delete(finish);
          signal.removeEventListener('abort', onAbort);
          resolve(confirmed);
        };
        const onAbort = () => finish(false);
        sessionConfirmationWaitersRef.current.add(finish);
        signal.addEventListener('abort', onAbort, { once: true });
        if (signal.aborted) onAbort();
      });
    },
    [isCurrentSessionConfirmedForOwner]
  );

  const publishSavedNote = useCallback(
    (note: NoteDetail, created: boolean) => {
      const currentSession = sessionRef.current;
      if (
        currentSession.phase !== 'verified' ||
        currentSession.verifiedUserId !== ownerIdRef.current ||
        currentSession.epoch !== getCurrentSessionEpoch() ||
        currentSession.ownerRevision !== getCurrentOwnerRevision()
      ) {
        return false;
      }
      setNoteDetailIfNewer(queryClient, ownerIdRef.current, requestResponse(note));
      void queryClient.invalidateQueries({
        queryKey: ['notes', ownerIdRef.current, 'list'],
      });
      void queryClient.invalidateQueries({
        queryKey: ['tags', 'suggestions', ownerIdRef.current],
      });
      if (created) onCreatedRef.current(note);
      return true;
    },
    [queryClient]
  );

  const [coordinator] = useState(() => {
    const restored = recovery ?? null;
    const draft = restored?.draft ??
      initialDraft ?? {
        title: initialNote?.title ?? '',
        content: initialNote?.content ?? null,
        tags: initialNote?.tags.map(({ id }) => ({ id })) ?? [],
      };
    return new NoteSaveCoordinator({
      initialDraft: draft,
      initialNote,
      recovery: restored
        ? {
            ...(restored.persistedVersion ? { persistedVersion: restored.persistedVersion } : {}),
            ...(restored.frozenCreateRequest
              ? { frozenCreateRequest: restored.frozenCreateRequest }
              : {}),
            ...(restored.frozenUpdateRequest
              ? { frozenUpdateRequest: restored.frozenUpdateRequest }
              : {}),
          }
        : undefined,
      transport: {
        create: async (body, key) => (await noteApi.create(body, key)).data,
        update: async (id, body) => (await noteApi.update(id, body)).data,
        get: async (id) => (await noteApi.get(id)).data,
      },
      canDispatch: () => {
        const currentSession = sessionRef.current;
        return (
          currentSession.phase === 'verified' &&
          currentSession.verifiedUserId === ownerIdRef.current &&
          currentSession.epoch === getCurrentSessionEpoch() &&
          currentSession.ownerRevision === getCurrentOwnerRevision()
        );
      },
      waitForSessionConfirmation,
      isCurrentSessionConfirmed: isCurrentSessionConfirmedForOwner,
      onChange: (next) => {
        if (discardedRef.current) return;
        if (
          sessionRef.current.epoch !== getCurrentSessionEpoch() ||
          sessionRef.current.ownerRevision !== getCurrentOwnerRevision()
        ) {
          return;
        }
        setSnapshotState(next);
        if (next.hasUnsavedChanges || next.hasTagOnlyDraft) {
          recoveryRef.current.stash(
            ownerIdRef.current,
            editorRouteRef.current,
            next.draft,
            next.persisted ?? undefined,
            next.frozenCreateRequest,
            next.frozenUpdateRequest,
            imageRecoveryRef.current
          );
        } else if (imageRecoveryRef.current) {
          recoveryRef.current.stash(
            ownerIdRef.current,
            editorRouteRef.current,
            next.draft,
            next.persisted ?? undefined,
            next.frozenCreateRequest,
            next.frozenUpdateRequest,
            imageRecoveryRef.current
          );
        } else if (next.phase === 'saved' || next.phase === 'clean') {
          recoveryRef.current.discard();
        }
      },
      onCreated: (note) => publishSavedNote(note, true),
      onUpdated: (note) => publishSavedNote(note, false),
      onServerReconciled: (note) => {
        if (publishSavedNote(note, false)) onServerReconciledRef.current?.(note);
      },
    });
  });

  const attachmentQueue = useNoteAttachments({ ownerId, saveLane: coordinator, uploadQueue });
  const onImageRecoveryChange = useCallback(
    (imageRecovery: NoteImageRecoveryState | undefined) => {
      imageRecoveryRef.current = imageRecovery;
      imageRecoverySnapshotKnownRef.current = true;
      imageRecoveryCapturedForSessionRef.current = sessionRef.current.phase !== 'verified';
      imageRecoveryLogoutRevisionRef.current = sessionRef.current.explicitLogoutRevision;
      if (discardedRef.current) return;
      const current = coordinator.snapshot();
      if (current.hasUnsavedChanges || current.hasTagOnlyDraft || imageRecovery !== undefined) {
        const saveRecovery = coordinator.recoverySnapshot();
        recoveryRef.current.stash(
          ownerIdRef.current,
          editorRouteRef.current,
          current.draft,
          saveRecovery.persistedVersion,
          saveRecovery.frozenCreateRequest,
          saveRecovery.frozenUpdateRequest,
          imageRecovery
        );
      } else if (current.phase === 'saved' || current.phase === 'clean') {
        recoveryRef.current.discard();
      }
    },
    [coordinator]
  );
  const currentSnapshot = snapshotState ?? coordinator.snapshot();
  const imageQueue = useNoteImages({
    ownerId,
    saveLane: coordinator,
    saveSnapshot: currentSnapshot,
    uploadQueue,
    recovery: recovery?.imageRecovery,
    onRecoverySnapshot: onImageRecoveryChange,
  });
  const {
    dispose: disposeAttachments,
    discardAll: discardAllAttachments,
    snapshotNow: attachmentSnapshotNow,
    holdForNavigation: holdAttachmentsForNavigation,
    releaseForNavigation: releaseAttachmentsForNavigation,
  } = attachmentQueue;
  const {
    dispose: disposeImages,
    discardAll: discardAllImages,
    snapshotNow: imageSnapshotNow,
    recoverySnapshot: imageRecoverySnapshotNow,
    holdForNavigation: holdImagesForNavigation,
    releaseForNavigation: releaseImagesForNavigation,
  } = imageQueue;

  const isVerifiedOwner = session.phase === 'verified' && session.verifiedUserId === ownerId;
  const retainedOwnerSession =
    session.ownerRevision === ownerRevisionAtMount &&
    (session.phase === 'verifying' || session.phase === 'retryable-error');
  const availableSnapshot =
    isVerifiedOwner || retainedOwnerSession
      ? currentSnapshot
      : {
          ...currentSnapshot,
          draft: { title: '', content: null, tags: [] },
          persisted: null,
          phase: 'paused' as const,
          hasUnsavedChanges: false,
          hasTagOnlyDraft: false,
          lifecycleBusy: false,
          attachmentMutationBusy: false,
          attachmentOutcomeUnknown: false,
          imageMutationBusy: false,
        };
  const snapshot =
    !isVerifiedOwner && availableSnapshot.hasTagOnlyDraft
      ? {
          ...availableSnapshot,
          draft: { ...availableSnapshot.draft, tags: [] },
        }
      : availableSnapshot;

  useLayoutEffect(() => {
    sessionRef.current = session;
    recoveryRef.current = recoveryContext;
    ownerIdRef.current = ownerId;
    editorRouteRef.current = editorRoute;
    onCreatedRef.current = onCreated;
    onServerReconciledRef.current = onServerReconciled;
  }, [editorRoute, onCreated, onServerReconciled, ownerId, recoveryContext, session]);

  useEffect(() => {
    const sameVerifiedOwner = session.phase === 'verified' && session.verifiedUserId === ownerId;
    const confirmed = sameVerifiedOwner && isCurrentSessionConfirmedForOwner();
    if (!confirmed && sameVerifiedOwner) return;
    for (const settle of [...sessionConfirmationWaitersRef.current]) settle(confirmed);
  }, [
    isCurrentSessionConfirmedForOwner,
    ownerId,
    session.epoch,
    session.phase,
    session.sessionCheckPending,
    session.verifiedUserId,
  ]);

  useEffect(() => {
    const unregister = registerBeforeAndAfterRefresh?.({
      beforeRefresh: () => {
        const current = sessionRef.current;
        refreshCaptureRef.current = {
          ownerId: ownerIdRef.current,
          ownerRevision: current.ownerRevision,
          epoch: current.epoch,
          editorRoute: editorRouteRef.current,
        };
      },
      afterRefresh: (isCurrentRefresh) => {
        const captured = refreshCaptureRef.current;
        refreshCaptureRef.current = null;
        if (!captured || !isCurrentRefresh()) return;
        const current = sessionRef.current;
        if (
          ownerIdRef.current !== captured.ownerId ||
          editorRouteRef.current !== captured.editorRoute ||
          current.verifiedUserId !== captured.ownerId ||
          current.ownerRevision !== captured.ownerRevision ||
          current.epoch !== captured.epoch
        ) {
          return;
        }
        void coordinator.checkVersionAfterReturn(
          () =>
            isCurrentRefresh() &&
            ownerIdRef.current === captured.ownerId &&
            editorRouteRef.current === captured.editorRoute &&
            sessionRef.current.verifiedUserId === captured.ownerId &&
            sessionRef.current.ownerRevision === captured.ownerRevision &&
            sessionRef.current.epoch === captured.epoch
        );
      },
    });
    return unregister;
  }, [coordinator, registerBeforeAndAfterRefresh]);

  useEffect(() => {
    const explicitLogout =
      observedExplicitLogoutRevisionRef.current !== session.explicitLogoutRevision;
    const differentOwnerConfirmed =
      session.phase === 'verified' && session.verifiedUserId !== ownerId;
    if (!explicitLogout && !differentOwnerConfirmed) return;
    if (explicitLogout) observedExplicitLogoutRevisionRef.current = session.explicitLogoutRevision;
    discardAllAttachments();
    discardAllImages();
    coordinator.discardLocalChanges();
    imageRecoveryRef.current = undefined;
    imageRecoverySnapshotKnownRef.current = false;
    imageRecoveryCapturedForSessionRef.current = false;
    imageRecoveryLogoutRevisionRef.current = session.explicitLogoutRevision;
    recoveryRef.current.discard();
  }, [
    coordinator,
    discardAllAttachments,
    discardAllImages,
    ownerId,
    recoveryContext,
    session.explicitLogoutRevision,
    session.phase,
    session.verifiedUserId,
  ]);

  useEffect(() => {
    if (session.phase === 'verified' && session.verifiedUserId === ownerId) {
      void coordinator.resume();
    } else {
      coordinator.pause();
    }
  }, [coordinator, session.epoch, ownerId, session.phase, session.verifiedUserId]);

  useEffect(() => {
    const lifecycle = ++lifecycleRef.current;
    return () => {
      const current = coordinator.snapshot();
      const canKeepImageRecovery =
        imageRecoveryLogoutRevisionRef.current === sessionRef.current.explicitLogoutRevision;
      const differentOwnerVerified =
        sessionRef.current.phase === 'verified' &&
        sessionRef.current.verifiedUserId !== ownerIdRef.current;
      let imageRecovery: NoteImageRecoveryState | undefined;
      if (canKeepImageRecovery && !differentOwnerVerified) {
        imageRecovery =
          imageRecoveryCapturedForSessionRef.current || !imageRecoverySnapshotKnownRef.current
            ? imageRecoveryRef.current
            : imageRecoverySnapshotNow();
      }
      imageRecoveryRef.current = imageRecovery;
      if (
        (current.hasUnsavedChanges || current.hasTagOnlyDraft || imageRecovery) &&
        !discardedRef.current
      ) {
        const saveRecovery = coordinator.recoverySnapshot();
        recoveryRef.current.stash(
          ownerIdRef.current,
          editorRouteRef.current,
          current.draft,
          saveRecovery.persistedVersion,
          saveRecovery.frozenCreateRequest,
          saveRecovery.frozenUpdateRequest,
          imageRecovery
        );
      }
      // React Strict Mode replays effect cleanup/setup without unmounting the editor.
      queueMicrotask(() => {
        // eslint-disable-next-line react-hooks/exhaustive-deps
        if (lifecycleRef.current === lifecycle) {
          disposeAttachments();
          disposeImages();
          uploadQueue.dispose();
          coordinator.dispose();
        }
      });
    };
  }, [disposeAttachments, disposeImages, imageRecoverySnapshotNow, uploadQueue, coordinator]);

  const edit = useCallback((draft: NoteDraft) => coordinator.edit(draft), [coordinator]);
  const flush = useCallback(() => coordinator.flush(), [coordinator]);
  const prepareLifecycleMutation = useCallback(
    () => coordinator.prepareLifecycleMutation(),
    [coordinator]
  );
  const completeLifecycleMutation = useCallback(
    (note: NoteDetail | null) => coordinator.completeLifecycleMutation(note),
    [coordinator]
  );
  const recoverLifecycleMutation = useCallback(
    (note: NoteDetail) => coordinator.recoverLifecycleMutation(note),
    [coordinator]
  );
  const adoptLifecycleVersion = useCallback(
    (note: NoteDetail) => coordinator.adoptLifecycleVersion(note),
    [coordinator]
  );
  const cancelLifecycleMutation = useCallback(
    () => coordinator.cancelLifecycleMutation(),
    [coordinator]
  );
  const retry = useCallback(() => coordinator.retry(), [coordinator]);
  const resolveConflict = useCallback(
    (choice: 'keep-local' | 'load-server') => coordinator.resolveConflict(choice),
    [coordinator]
  );
  const discardDraft = useCallback(() => {
    discardedRef.current = true;
    discardAllAttachments();
    discardAllImages();
    coordinator.dispose();
    recoveryContext.discard();
  }, [discardAllAttachments, discardAllImages, coordinator, recoveryContext]);
  const canLeaveNow = useCallback(() => {
    const latest = coordinator.snapshot();
    return (
      !latest.hasUnsavedChanges &&
      latest.phase !== 'saving' &&
      !latest.attachmentMutationBusy &&
      !latest.attachmentOutcomeUnknown &&
      !attachmentSnapshotNow().some((entry) => entry.phase !== 'attached') &&
      !imageQueue.hasUnresolved
    );
  }, [attachmentSnapshotNow, coordinator, imageQueue.hasUnresolved]);
  const holdQueuedWritesForNavigation = useCallback(() => {
    coordinator.holdQueuedWritesForNavigation();
    holdAttachmentsForNavigation();
    holdImagesForNavigation();
  }, [holdAttachmentsForNavigation, holdImagesForNavigation, coordinator]);
  const releaseQueuedWritesForNavigation = useCallback(() => {
    coordinator.releaseQueuedWritesForNavigation();
    releaseAttachmentsForNavigation();
    releaseImagesForNavigation();
  }, [releaseAttachmentsForNavigation, releaseImagesForNavigation, coordinator]);
  const getNavigationSaveStateNow = useCallback(() => {
    const latest = coordinator.snapshot();
    const attachmentEntries = attachmentSnapshotNow();
    const imageEntries = imageSnapshotNow();
    return {
      phase: latest.phase,
      requestIdError: latest.requestIdError,
      writeInFlight: latest.writeInFlight,
      outcomeUncertain: latest.outcomeUncertain,
      hasUnsavedChanges: latest.hasUnsavedChanges,
      hasTagOnlyDraft: latest.hasTagOnlyDraft,
      persistedNoteId: latest.persisted?.id ?? null,
      attachmentMutationBusy: latest.attachmentMutationBusy,
      attachmentOutcomeUnknown:
        latest.attachmentOutcomeUnknown ||
        attachmentEntries.some((entry) => entry.phase === 'outcome-unknown'),
      hasUnresolvedAttachments:
        latest.attachmentMutationBusy ||
        latest.attachmentOutcomeUnknown ||
        attachmentEntries.some((entry) => entry.phase !== 'attached'),
      imageMutationBusy: latest.imageMutationBusy || imageQueue.busy,
      imageOutcomeUnknown:
        latest.attachmentOutcomeUnknown ||
        imageQueue.outcomeUnknown ||
        imageEntries.some((entry) => entry.phase === 'outcome-unknown'),
      hasUnresolvedImages:
        latest.imageMutationBusy ||
        imageQueue.hasUnresolved ||
        imageEntries.some((entry) => entry.phase !== 'attached'),
    };
  }, [
    attachmentSnapshotNow,
    imageQueue.busy,
    imageQueue.hasUnresolved,
    imageQueue.outcomeUnknown,
    imageSnapshotNow,
    coordinator,
  ]);
  const persistedNoteIdNow = useCallback(
    () => coordinator.snapshot().persisted?.id ?? null,
    [coordinator]
  );

  return {
    snapshot,
    edit,
    flush,
    prepareLifecycleMutation,
    completeLifecycleMutation,
    adoptLifecycleVersion,
    recoverLifecycleMutation,
    cancelLifecycleMutation,
    retry,
    resolveConflict,
    discardDraft,
    canLeave:
      !snapshot.hasUnsavedChanges &&
      snapshot.phase !== 'saving' &&
      !attachmentQueue.hasUnresolved &&
      !imageQueue.hasUnresolved,
    canLeaveNow,
    holdQueuedWritesForNavigation,
    releaseQueuedWritesForNavigation,
    getNavigationSaveStateNow,
    persistedNoteIdNow,
    attachments: attachmentQueue,
    images: imageQueue,
  };
}
