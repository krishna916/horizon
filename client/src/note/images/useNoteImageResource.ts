import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { useAuthSession } from '@/user/session/AuthSessionProvider';
import { getCurrentOwnerRevision, getCurrentSessionEpoch } from '@/user/session/sessionRuntime';
import { noteImageApi } from './noteImageApi';
import { noteImageResources } from './NoteImageResources';
import type {
  NoteImageResourceLease,
  NoteImageResourceSnapshot,
  NoteImageResourceVariant,
} from './NoteImageResources';

interface UseNoteImageResourceOptions {
  readonly ownerId?: number | null;
  readonly noteId: number | null;
  readonly fileId: string;
  readonly variant: NoteImageResourceVariant;
  readonly enabled?: boolean;
}

function safeMimeType(
  value: string | null | undefined,
  variant: NoteImageResourceVariant
): boolean {
  const type = value?.split(';', 1)[0]?.trim().toLowerCase();
  if (variant === 'thumbnail') return type === 'image/png';
  return (
    type === 'image/jpeg' || type === 'image/png' || type === 'image/webp' || type === 'image/gif'
  );
}

export function useNoteImageResource({
  ownerId: requestedOwnerId,
  noteId,
  fileId,
  variant,
  enabled = true,
}: UseNoteImageResourceOptions) {
  const session = useAuthSession();
  const ownerId =
    requestedOwnerId === undefined ? (session.verifiedUserId ?? null) : requestedOwnerId;
  const [element, setElement] = useState<HTMLElement | null>(null);
  const [observation, setObservation] = useState<{
    readonly key: { readonly element: HTMLElement | null; readonly enabled: boolean };
    readonly visible: boolean;
  } | null>(null);
  const observationKey = useMemo(() => ({ element, enabled }), [element, enabled]);
  const visible =
    enabled &&
    element !== null &&
    (typeof IntersectionObserver === 'undefined' ||
      (observation?.key === observationKey && observation.visible));
  const snapshotKey = JSON.stringify([
    enabled,
    visible,
    ownerId,
    noteId,
    fileId,
    variant,
    session.phase,
    session.verifiedUserId,
    session.epoch,
    session.ownerRevision,
  ]);
  const [snapshotState, setSnapshotState] = useState<{
    readonly key: string;
    readonly snapshot: NoteImageResourceSnapshot;
  }>({ key: snapshotKey, snapshot: { status: 'loading' } });
  const snapshot =
    snapshotState.key === snapshotKey ? snapshotState.snapshot : { status: 'loading' as const };
  const identityRef = useRef({ session, ownerId });
  const leaseRef = useRef<NoteImageResourceLease | null>(null);

  useLayoutEffect(() => {
    identityRef.current = { session, ownerId };
  }, [ownerId, session]);

  useEffect(() => {
    if (!enabled || !element || typeof IntersectionObserver === 'undefined') return;
    const observer = new IntersectionObserver((observations) => {
      setObservation({
        key: observationKey,
        visible: observations.some((observation) => observation.isIntersecting),
      });
    });
    observer.observe(element);
    return () => observer.disconnect();
  }, [element, enabled, observationKey]);

  useEffect(() => {
    const current = identityRef.current;
    if (
      !enabled ||
      !visible ||
      noteId === null ||
      !fileId ||
      ownerId === null ||
      current.session.phase !== 'verified' ||
      current.session.verifiedUserId !== ownerId
    )
      return;

    const ownerRevision = current.session.ownerRevision;
    const sessionEpoch = current.session.epoch;
    const isCurrentIdentity = () => {
      const latest = identityRef.current.session;
      return (
        latest.phase === 'verified' &&
        latest.verifiedUserId === ownerId &&
        latest.epoch === sessionEpoch &&
        latest.ownerRevision === ownerRevision &&
        getCurrentSessionEpoch() === sessionEpoch &&
        getCurrentOwnerRevision() === ownerRevision
      );
    };
    const lease = noteImageResources.acquire({
      ownerId,
      epoch: sessionEpoch,
      noteId,
      fileId,
      variant,
      load: async (signal) => {
        if (!isCurrentIdentity()) throw new DOMException('Session changed', 'AbortError');
        const response =
          variant === 'original'
            ? await noteImageApi.getOriginal(noteId, fileId, signal)
            : await noteImageApi.getThumbnail(noteId, fileId, signal);
        if (!isCurrentIdentity()) throw new DOMException('Session changed', 'AbortError');
        const contentType = response.headers['content-type'];
        if (!safeMimeType(typeof contentType === 'string' ? contentType : undefined, variant)) {
          throw new TypeError('The image response has an unsupported media type.');
        }
        return response.data;
      },
    });
    leaseRef.current = lease;
    const unsubscribe = lease.subscribe((next) =>
      setSnapshotState({ key: snapshotKey, snapshot: next })
    );
    return () => {
      unsubscribe();
      lease.release();
      if (leaseRef.current === lease) leaseRef.current = null;
    };
  }, [
    enabled,
    fileId,
    noteId,
    ownerId,
    session.epoch,
    session.ownerRevision,
    session.phase,
    session.verifiedUserId,
    snapshotKey,
    variant,
    visible,
  ]);

  const retry = useCallback(() => {
    leaseRef.current?.retry();
  }, []);

  return { ref: setElement, snapshot, retry, visible };
}
