import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import type { AxiosResponse } from 'axios';
import { useQueryClient } from '@tanstack/react-query';
import { useAuthSession } from '@/user/session/AuthSessionProvider';
import { getCurrentOwnerRevision, getCurrentSessionEpoch } from '@/user/session/sessionRuntime';
import { noteApi } from '../api';
import type { NoteAttachmentSaveLane, NoteAttachmentEntry } from './NoteAttachmentCoordinator';
import { NoteAttachmentCoordinator } from './NoteAttachmentCoordinator';
import { noteAttachmentApi } from './attachmentApi';
import { noteAttachmentQueryKeys, setNoteDetailIfNewer } from '../queries';
import type { NoteFileUploadQueue } from '../NoteFileUploadQueue';
import type { NoteDetail } from '../types';

interface UseNoteAttachmentsOptions {
  ownerId: number;
  saveLane: NoteAttachmentSaveLane;
  uploadQueue?: NoteFileUploadQueue;
}

function requestResponse(note: NoteDetail): AxiosResponse<NoteDetail> {
  return { data: note } as AxiosResponse<NoteDetail>;
}

function sessionIdentity(session: ReturnType<typeof useAuthSession>, ownerId: number): string {
  return [
    ownerId,
    session.ownerRevision,
    session.epoch,
    session.verifiedUserId ?? 'none',
    session.phase,
  ].join(':');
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
    update(nextSession: ReturnType<typeof useAuthSession>, nextOwnerId: number) {
      currentSession = nextSession;
      currentOwnerId = nextOwnerId;
    },
  };
}

export function useNoteAttachments({ ownerId, saveLane, uploadQueue }: UseNoteAttachmentsOptions) {
  const queryClient = useQueryClient();
  const session = useAuthSession();
  const [runtime] = useState(() => createRuntime(session, ownerId));
  const identityOwnerRef = useRef(ownerId);
  const identityRef = useRef(sessionIdentity(session, ownerId));
  const [entries, setEntries] = useState<NoteAttachmentEntry[]>([]);
  const [coordinator] = useState(
    () =>
      new NoteAttachmentCoordinator({
        saveLane,
        uploadQueue,
        transport: {
          policy: async () => {
            const policyResponse = await queryClient.fetchQuery({
              queryKey: noteAttachmentQueryKeys.policy(runtime.ownerId),
              queryFn: ({ signal }) => noteAttachmentApi.policy(signal),
            });
            return policyResponse.data;
          },
          list: async (noteId, signal) => (await noteAttachmentApi.list(noteId, signal)).data,
          prepare: async (noteId, key, descriptor, signal) =>
            (await noteAttachmentApi.prepare(noteId, key, descriptor, signal)).data,
          transfer: async (noteId, fileId, file, onProgress, signal) =>
            (
              await noteAttachmentApi.transfer(
                noteId,
                fileId,
                file,
                (event) => onProgress(event.loaded ?? 0, event.total ?? 0),
                signal
              )
            ).data,
          inspect: async (noteId, fileId, signal) =>
            (await noteAttachmentApi.inspect(noteId, fileId, signal)).data,
          finalize: async (noteId, fileId, version, signal) =>
            (await noteAttachmentApi.finalize(noteId, fileId, version, signal)).data,
          remove: async (noteId, fileId, version, signal) =>
            (await noteAttachmentApi.remove(noteId, fileId, version, signal)).data,
          getNote: async (noteId, signal) => (await noteApi.get(noteId, signal)).data,
        },
        onChange: setEntries,
        onNoteChanged: (note) => {
          const currentSession = runtime.session;
          if (
            currentSession.phase !== 'verified' ||
            currentSession.verifiedUserId !== runtime.ownerId ||
            currentSession.epoch !== getCurrentSessionEpoch() ||
            currentSession.ownerRevision !== getCurrentOwnerRevision()
          )
            return;
          setNoteDetailIfNewer(queryClient, runtime.ownerId, requestResponse(note));
          void queryClient.invalidateQueries({
            queryKey: noteAttachmentQueryKeys.list(runtime.ownerId, note.id),
          });
          void queryClient.invalidateQueries({
            queryKey: ['notes', runtime.ownerId, 'list'],
          });
        },
        canDispatch: () => {
          const currentSession = runtime.session;
          return (
            currentSession.phase === 'verified' &&
            currentSession.verifiedUserId === runtime.ownerId &&
            currentSession.epoch === getCurrentSessionEpoch() &&
            currentSession.ownerRevision === getCurrentOwnerRevision()
          );
        },
      })
  );

  useLayoutEffect(() => {
    runtime.update(session, ownerId);
  }, [ownerId, runtime, session]);

  useEffect(() => {
    const identity = sessionIdentity(session, ownerId);
    if (identityRef.current !== identity) {
      if (identityOwnerRef.current === ownerId) coordinator.handleSessionChange();
      else coordinator.reset();
      identityRef.current = identity;
      identityOwnerRef.current = ownerId;
    }
  }, [coordinator, ownerId, session]);

  const addFiles = useCallback(
    (files: File[] | FileList) => coordinator.addFiles(files),
    [coordinator]
  );
  const retry = useCallback((id: string) => coordinator.retry(id), [coordinator]);
  const retryAll = useCallback(async () => {
    await coordinator.retryUnknownMutations();
    for (const entry of coordinator.snapshot()) {
      if (entry.retryable && entry.phase === 'failed') coordinator.retry(entry.id);
    }
    await coordinator.waitForIdle();
  }, [coordinator]);
  const abandon = useCallback((id: string) => coordinator.abandon(id), [coordinator]);
  const abandonFailed = useCallback(() => {
    for (const entry of coordinator.snapshot()) {
      if (entry.phase === 'failed' || entry.phase === 'expired') coordinator.abandon(entry.id);
    }
  }, [coordinator]);
  const remove = useCallback(
    (noteId: number, fileId: string) => coordinator.remove(noteId, fileId),
    [coordinator]
  );
  const waitForIdle = useCallback(() => coordinator.waitForIdle(), [coordinator]);
  const holdForNavigation = useCallback(() => coordinator.holdForNavigation(), [coordinator]);
  const releaseForNavigation = useCallback(() => coordinator.releaseForNavigation(), [coordinator]);
  const snapshotNow = useCallback(() => coordinator.snapshot(), [coordinator]);
  const discardAll = useCallback(() => coordinator.reset(), [coordinator]);
  const dispose = useCallback(() => coordinator.dispose(), [coordinator]);

  const saveSnapshot = saveLane.snapshot();
  const hasUnresolved =
    entries.some((entry) => entry.phase !== 'attached') ||
    saveSnapshot.attachmentMutationBusy ||
    saveSnapshot.attachmentOutcomeUnknown;
  const outcomeUnknown =
    saveSnapshot.attachmentOutcomeUnknown ||
    entries.some((entry) => entry.phase === 'outcome-unknown');
  const busy =
    saveSnapshot.attachmentMutationBusy ||
    entries.some((entry) =>
      ['queued', 'hashing', 'preparing', 'transferring', 'verifying', 'finalizing'].includes(
        entry.phase
      )
    );
  const visibleEntries =
    session.phase === 'verified' && session.verifiedUserId === ownerId ? entries : [];

  return {
    entries: visibleEntries,
    addFiles,
    retry,
    retryAll,
    abandon,
    abandonFailed,
    remove,
    waitForIdle,
    holdForNavigation,
    releaseForNavigation,
    snapshotNow,
    discardAll,
    dispose,
    busy,
    hasUnresolved,
    outcomeUnknown,
  };
}
