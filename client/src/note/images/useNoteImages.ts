import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import type { AxiosResponse } from 'axios';
import { useQueryClient } from '@tanstack/react-query';
import { useAuthSession } from '@/user/session/AuthSessionProvider';
import { getCurrentOwnerRevision, getCurrentSessionEpoch } from '@/user/session/sessionRuntime';
import type { NoteSaveCoordinator, NoteSaveSnapshot } from '../NoteSaveCoordinator';
import type { NoteFileUploadQueue } from '../NoteFileUploadQueue';
import type { NoteDetail } from '../types';
import { noteImageApi } from './noteImageApi';
import { NoteImageCoordinator } from './NoteImageCoordinator';
import { useNoteImageResources } from './NoteImageResourcesContext';
import type { NoteImageEntry, NoteImageMutationOutcome } from './NoteImageCoordinator';
import type { NoteImageRecoveryState } from './noteImageRecovery';
import type { NoteImageEditorContext } from './noteImageExtension';
import type { NoteImageEditorAdapter, NoteImageRemovalCandidate } from './noteImageMechanics';
import { imageReferenceCounts } from './noteImageDocument';
import { noteImageQueryKeys, setNoteDetailIfNewer } from '../queries';

interface UseNoteImagesOptions {
  readonly ownerId: number;
  readonly saveLane: NoteSaveCoordinator;
  readonly saveSnapshot: NoteSaveSnapshot;
  readonly uploadQueue: NoteFileUploadQueue;
  readonly recovery?: NoteImageRecoveryState | null;
  readonly onRecoverySnapshot?: (recovery: NoteImageRecoveryState | undefined) => void;
}

function requestResponse(note: NoteDetail): AxiosResponse<NoteDetail> {
  return { data: note } as AxiosResponse<NoteDetail>;
}

function identity(session: ReturnType<typeof useAuthSession>, ownerId: number): string {
  return [
    ownerId,
    session.ownerRevision,
    session.epoch,
    session.verifiedUserId ?? 'none',
    session.phase,
  ].join(':');
}

function isVerifiedOwner(session: ReturnType<typeof useAuthSession>, ownerId: number): boolean {
  return session.phase === 'verified' && session.verifiedUserId === ownerId;
}

function createRuntime(session: ReturnType<typeof useAuthSession>, ownerId: number) {
  let currentSession = session;
  let currentOwnerId = ownerId;
  return {
    get session() {
      return currentSession;
    },
    get ownerId() {
      return currentOwnerId;
    },
    update(next: ReturnType<typeof useAuthSession>, nextOwnerId: number) {
      currentSession = next;
      currentOwnerId = nextOwnerId;
    },
  };
}

export function useNoteImages({
  ownerId,
  saveLane,
  saveSnapshot,
  uploadQueue,
  recovery,
  onRecoverySnapshot,
}: UseNoteImagesOptions) {
  const queryClient = useQueryClient();
  const session = useAuthSession();
  const [runtime] = useState(() => createRuntime(session, ownerId));
  const imageResources = useNoteImageResources();
  const identityRef = useRef(identity(session, ownerId));
  const recoveryRef = useRef<NoteImageRecoveryState | undefined>(recovery ?? undefined);
  const recoveryPropRef = useRef(recovery);
  const lastSessionRef = useRef({ session, ownerId });
  const explicitLogoutRevisionRef = useRef(session.explicitLogoutRevision);
  const onRecoverySnapshotRef = useRef(onRecoverySnapshot);
  const adapterRef = useRef<NoteImageEditorAdapter | null>(null);
  const suppressRecoveryCallback = useRef(false);
  const [entries, setEntries] = useState<NoteImageEntry[]>([]);
  const [coordinator] = useState(() => {
    const coordinatorHolder: { value?: NoteImageCoordinator } = {};
    const createdCoordinator = new NoteImageCoordinator({
      saveLane,
      uploadQueue,
      transport: {
        policy: async (signal) => {
          const response = await queryClient.fetchQuery({
            queryKey: noteImageQueryKeys.policy(runtime.ownerId),
            queryFn: ({ signal: querySignal }) => noteImageApi.policy(signal ?? querySignal),
          });
          return response.data;
        },
        prepare: async (noteId, key, descriptor, signal) =>
          (await noteImageApi.prepare(noteId, key, descriptor, signal)).data,
        transfer: async (noteId, fileId, file, onProgress, signal) =>
          (
            await noteImageApi.transfer(
              noteId,
              fileId,
              file,
              (event) => onProgress(event.loaded ?? 0, event.total ?? 0),
              signal
            )
          ).data,
        inspect: async (noteId, fileId, signal) =>
          (await noteImageApi.inspect(noteId, fileId, signal)).data,
        finalize: async (noteId, fileId, key, version, content, signal) =>
          (await noteImageApi.finalize(noteId, fileId, key, version, content, signal)).data,
        remove: async (noteId, key, version, content, signal) =>
          (await noteImageApi.remove(noteId, key, version, content, signal)).data,
        getNote: async (noteId, signal) => (await noteImageApi.getNote(noteId, signal)).data,
      },
      onChange: (next) => {
        setEntries(next);
        if (!suppressRecoveryCallback.current) {
          onRecoverySnapshotRef.current?.(coordinatorHolder.value?.recoverySnapshot());
        }
      },
      onNoteChanged: (note) => {
        const current = runtime.session;
        if (
          current.phase !== 'verified' ||
          current.verifiedUserId !== runtime.ownerId ||
          current.epoch !== getCurrentSessionEpoch() ||
          current.ownerRevision !== getCurrentOwnerRevision()
        )
          return;
        setNoteDetailIfNewer(queryClient, runtime.ownerId, requestResponse(note));
        void queryClient.invalidateQueries({ queryKey: ['notes', runtime.ownerId, 'list'] });
      },
      canDispatch: () => {
        const current = runtime.session;
        return (
          current.phase === 'verified' &&
          current.verifiedUserId === runtime.ownerId &&
          current.epoch === getCurrentSessionEpoch() &&
          current.ownerRevision === getCurrentOwnerRevision()
        );
      },
    });
    coordinatorHolder.value = createdCoordinator;
    return createdCoordinator;
  });

  useLayoutEffect(() => {
    runtime.update(session, ownerId);
    if (recoveryPropRef.current !== recovery) {
      recoveryPropRef.current = recovery;
      recoveryRef.current = recovery ?? undefined;
    }
    onRecoverySnapshotRef.current = onRecoverySnapshot;
  }, [ownerId, onRecoverySnapshot, recovery, runtime, session]);

  useEffect(() => {
    const nextIdentity = identity(session, ownerId);
    if (identityRef.current !== nextIdentity) {
      imageResources?.invalidateAll();
      const previous = lastSessionRef.current;
      const explicitLogout = explicitLogoutRevisionRef.current !== session.explicitLogoutRevision;
      const ownerChanged = previous.ownerId !== ownerId;
      const verifiedOwner = isVerifiedOwner(session, ownerId);
      const leftVerifiedOwner =
        !ownerChanged && isVerifiedOwner(previous.session, ownerId) && !verifiedOwner;
      if (explicitLogout || ownerChanged || (session.phase === 'verified' && !verifiedOwner)) {
        recoveryRef.current = undefined;
        onRecoverySnapshotRef.current?.(undefined);
      } else if (leftVerifiedOwner) {
        recoveryRef.current = coordinator.recoverySnapshot();
        onRecoverySnapshotRef.current?.(recoveryRef.current);
      } else if (session.phase !== 'verified') {
        onRecoverySnapshotRef.current?.(recoveryRef.current);
      }
      suppressRecoveryCallback.current = true;
      coordinator.reset();
      suppressRecoveryCallback.current = false;
      identityRef.current = nextIdentity;
    }
    explicitLogoutRevisionRef.current = session.explicitLogoutRevision;
    lastSessionRef.current = { session, ownerId };
    if (isVerifiedOwner(session, ownerId) && adapterRef.current) {
      coordinator.restore(adapterRef.current, recoveryRef.current);
    }
  }, [coordinator, imageResources, ownerId, session]);

  useEffect(() => {
    coordinator.onSaveLaneChanged();
  }, [
    coordinator,
    saveSnapshot.attachmentMutationBusy,
    saveSnapshot.attachmentOutcomeUnknown,
    saveSnapshot.phase,
    saveSnapshot.persisted?.id,
    saveSnapshot.persisted?.version,
  ]);

  const onImageFiles = useCallback(
    (files: readonly File[], position: number, adapter: NoteImageEditorAdapter) => {
      coordinator.addFiles(files, position, adapter);
    },
    [coordinator]
  );
  const onConfirmRemoval = useCallback(
    async (candidate: NoteImageRemovalCandidate, adapter: NoteImageEditorAdapter) => {
      const outcome = await coordinator.confirmRemoval(candidate, adapter);
      const affectedNoteId =
        outcome.kind === 'committed'
          ? outcome.note.id
          : outcome.kind === 'conflict'
            ? (outcome.latest?.id ?? saveLane.snapshot().persisted?.id)
            : undefined;
      if (
        affectedNoteId !== undefined &&
        (outcome.kind === 'committed' ||
          (outcome.kind === 'conflict' && outcome.committedVersion !== undefined))
      ) {
        const remaining = imageReferenceCounts(candidate.proposedDocument);
        for (const { fileId } of candidate.affectedImages) {
          if ((remaining.get(fileId) ?? 0) === 0)
            imageResources?.invalidateFile(ownerId, affectedNoteId, fileId);
        }
      }
      return outcome;
    },
    [coordinator, imageResources, ownerId, saveLane]
  );
  const onEditorReady = useCallback(
    (adapter: NoteImageEditorAdapter) => {
      adapterRef.current = adapter;
      if (session.phase === 'verified' && session.verifiedUserId === ownerId)
        coordinator.restore(adapter, recoveryRef.current);
    },
    [coordinator, ownerId, session.phase, session.verifiedUserId]
  );
  const onEditorDocumentChanged = useCallback(() => {
    if (!suppressRecoveryCallback.current)
      onRecoverySnapshotRef.current?.(coordinator.recoverySnapshot());
  }, [coordinator]);
  const retry = useCallback((id: string) => coordinator.retry(id), [coordinator]);
  const retryAll = useCallback(() => coordinator.retryAll(), [coordinator]);
  const cancel = useCallback((id: string) => coordinator.cancel(id), [coordinator]);
  const abandonFailed = useCallback(() => coordinator.abandonFailed(), [coordinator]);
  const reselect = useCallback((id: string) => coordinator.reselect(id), [coordinator]);
  const reselectFile = useCallback(
    (id: string, file: File) => coordinator.reselectFile(id, file),
    [coordinator]
  );
  const waitForIdle = useCallback(() => coordinator.waitForIdle(), [coordinator]);
  const holdForNavigation = useCallback(() => coordinator.holdForNavigation(), [coordinator]);
  const releaseForNavigation = useCallback(() => coordinator.releaseForNavigation(), [coordinator]);
  const snapshotNow = useCallback(() => coordinator.snapshot(), [coordinator]);
  const recoverySnapshot = useCallback(() => coordinator.recoverySnapshot(), [coordinator]);
  const discardAll = useCallback(() => {
    recoveryRef.current = undefined;
    coordinator.reset();
  }, [coordinator]);
  const dispose = useCallback(() => coordinator.dispose(), [coordinator]);

  const visibleEntries =
    session.phase === 'verified' && session.verifiedUserId === ownerId ? entries : [];
  const busy =
    saveSnapshot.imageMutationBusy ||
    coordinator.hasPendingRemoval() ||
    visibleEntries.some((entry) =>
      ['queued', 'hashing', 'preparing', 'transferring', 'verifying', 'finalizing'].includes(
        entry.phase
      )
    );
  const hasUnresolved =
    visibleEntries.some((entry) => entry.phase !== 'attached') || saveSnapshot.imageMutationBusy;
  const outcomeUnknown =
    saveSnapshot.attachmentOutcomeUnknown ||
    visibleEntries.some((entry) => entry.phase === 'outcome-unknown') ||
    coordinator.hasPendingRemoval();
  const noteImages: NoteImageEditorContext & {
    readonly onConfirmRemoval: (
      candidate: NoteImageRemovalCandidate,
      adapter: NoteImageEditorAdapter
    ) => Promise<NoteImageMutationOutcome>;
    readonly onEditorReady: (adapter: NoteImageEditorAdapter) => void;
  } = {
    ownerId,
    noteId: saveSnapshot.persisted ? String(saveSnapshot.persisted.id) : null,
    resources: imageResources,
    onImageFiles,
    onConfirmRemoval,
    onEditorReady,
    onEditorDocumentChanged,
  };

  return {
    entries: visibleEntries,
    noteImages,
    retry,
    retryAll,
    cancel,
    abandonFailed,
    reselect,
    reselectFile,
    waitForIdle,
    holdForNavigation,
    releaseForNavigation,
    snapshotNow,
    recoverySnapshot,
    discardAll,
    dispose,
    busy,
    hasUnresolved: hasUnresolved || coordinator.hasPendingRemoval(),
    outcomeUnknown,
  };
}
