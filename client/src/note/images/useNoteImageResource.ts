import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { useAuthSession } from '@/user/session/AuthSessionProvider';
import { getCurrentOwnerRevision, getCurrentSessionEpoch } from '@/user/session/sessionRuntime';
import { noteImageApi } from './noteImageApi';
import type {
  NoteImageResources,
  NoteImageResourceLease,
  NoteImageResourceSnapshot,
  NoteImageResourceVariant,
} from './NoteImageResources';
import { useNoteImageResources } from './NoteImageResourcesContext';

interface UseNoteImageResourceOptions {
  readonly ownerId?: number | null;
  readonly noteId: number | null;
  readonly fileId: string;
  readonly variant: NoteImageResourceVariant;
  readonly resources?: NoteImageResources | null;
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
  resources,
  enabled = true,
}: UseNoteImageResourceOptions) {
  const workspaceResources = useNoteImageResources();
  const resourceRegistry = resources ?? workspaceResources;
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
  const [leaseGeneration, setLeaseGeneration] = useState(0);
  const snapshot = !resourceRegistry
    ? { status: 'unavailable' as const }
    : snapshotState.key === snapshotKey
      ? snapshotState.snapshot
      : { status: 'loading' as const };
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
      !resourceRegistry ||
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
    const lease = resourceRegistry.acquire({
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
        const disposition = response.headers['content-disposition'];
        if (variant !== 'original') return response.data;
        const filename = safeContentDispositionFilename(
          typeof disposition === 'string' ? disposition : undefined
        );
        return { blob: response.data, ...(filename ? { filename } : {}) };
      },
    });
    leaseRef.current = lease;
    const unsubscribe = lease.subscribe((next, invalidated) => {
      setSnapshotState({ key: snapshotKey, snapshot: next });
      if (invalidated && isCurrentIdentity())
        setLeaseGeneration((currentGeneration) => currentGeneration + 1);
    });
    return () => {
      unsubscribe();
      lease.release();
      if (leaseRef.current === lease) leaseRef.current = null;
    };
  }, [
    enabled,
    fileId,
    leaseGeneration,
    noteId,
    ownerId,
    resourceRegistry,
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
  const reportDecodeFailure = useCallback((expectedUrl: string) => {
    const lease = leaseRef.current;
    if (lease?.snapshot.status !== 'ready' || lease.snapshot.url !== expectedUrl) return;
    lease.reportDecodeFailure();
  }, []);

  return { ref: setElement, snapshot, retry, reportDecodeFailure, visible };
}

function safeContentDispositionFilename(header: string | undefined): string | undefined {
  if (!header) return undefined;
  const encodedMatch = /(?:^|;)\s*filename\*\s*=\s*UTF-8'[^']*'([^;]+)/iu.exec(header);
  const plainMatch = /(?:^|;)\s*filename\s*=\s*(?:"((?:[^"\\]|\\.)*)"|([^;]*))/iu.exec(header);
  let filename: string | undefined;
  try {
    if (encodedMatch?.[1]) filename = decodeURIComponent(encodedMatch[1].trim());
    else if (plainMatch) {
      const plainFilename = plainMatch[1] ?? plainMatch[2] ?? '';
      if (plainFilename.includes('\\')) return undefined;
      filename = plainFilename.trim();
    }
  } catch {
    return undefined;
  }
  if (
    !filename ||
    filename.length > 255 ||
    filename === '.' ||
    filename === '..' ||
    containsUnsafeFilenameCharacters(filename)
  )
    return undefined;
  return filename;
}

function containsUnsafeFilenameCharacters(filename: string): boolean {
  return Array.from(filename).some((character) => {
    const codePoint = character.codePointAt(0) ?? 0;
    return (
      codePoint <= 0x1f ||
      (codePoint >= 0x7f && codePoint <= 0x9f) ||
      character === '/' ||
      character === '\\'
    );
  });
}
