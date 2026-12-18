import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import type { AxiosProgressEvent } from 'axios';
import { noteAttachmentApi } from '../attachmentApi';
import type { Attachment } from '../../types';
import {
  classifyPreviewError,
  previewByteLimit,
  previewFailures,
  readPreviewBlobBytes,
  validatePreviewBlob,
} from './attachmentPreviewPolicy';
import type { PreviewFailure } from './attachmentPreviewPolicy';
import { getCurrentOwnerRevision, getCurrentSessionEpoch } from '@/user/session/sessionRuntime';

export interface PreviewRequest {
  noteId: number | null;
  attachment: Attachment | null;
  open: boolean;
  epoch: number;
  ownerRevision: number;
  verified: boolean;
}

export interface PreviewIdentity {
  noteId: number;
  fileId: string;
  sessionEpoch: number;
  ownerRevision: number;
  requestGeneration: number;
}

export type PreviewPayload =
  { kind: 'image' | 'pdf'; url: string } | { kind: 'markdown' | 'mermaid'; source: string };

export type PreviewState =
  | { status: 'idle' | 'loading' }
  | { status: 'ready'; identity: PreviewIdentity; payload: PreviewPayload }
  | { status: 'failed'; failure: PreviewFailure };

interface PreviewSnapshot {
  key: string;
  state: PreviewState;
}

interface OpenSessionIdentity {
  epoch: number;
  ownerRevision: number;
}

interface ActiveAttempt {
  generation: number;
  abort: () => void;
  revokeUrl: () => void;
}

const idleState: PreviewState = { status: 'idle' };

export function useAttachmentPreview({
  noteId,
  attachment,
  open,
  epoch,
  ownerRevision,
  verified,
}: PreviewRequest): { state: PreviewState; retry: () => void } {
  const hasAttachment = attachment !== null;
  const fileId = attachment?.fileId;
  const originalFilename = attachment?.originalFilename;
  const format = attachment?.format;
  const sizeBytes = attachment?.sizeBytes;
  const attachedAt = attachment?.attachedAt;
  const attachmentSnapshot = useMemo(
    () =>
      hasAttachment &&
      fileId !== undefined &&
      originalFilename !== undefined &&
      format !== undefined &&
      sizeBytes !== undefined &&
      attachedAt !== undefined
        ? { fileId, originalFilename, format, sizeBytes, attachedAt }
        : null,
    [attachedAt, fileId, format, hasAttachment, originalFilename, sizeBytes]
  );
  const requestKey = JSON.stringify([
    open,
    noteId,
    attachmentSnapshot?.fileId ?? null,
    attachmentSnapshot?.format ?? null,
    attachmentSnapshot?.sizeBytes ?? null,
    attachmentSnapshot?.originalFilename ?? null,
    attachmentSnapshot?.attachedAt ?? null,
    epoch,
    ownerRevision,
    verified,
  ]);

  const [snapshot, setSnapshot] = useState<PreviewSnapshot>({ key: '', state: idleState });
  const [retryGeneration, setRetryGeneration] = useState(0);
  const requestKeyRef = useRef(requestKey);
  const generationRef = useRef(0);
  const activeAttemptRef = useRef<ActiveAttempt | null>(null);
  const wasOpenRef = useRef(false);
  const openSessionIdentityRef = useRef<OpenSessionIdentity | null>(null);
  const ownerInvalidatedRef = useRef(false);
  const suspendedForBackForwardCacheRef = useRef(false);

  const state = snapshot.key === requestKey ? snapshot.state : idleState;

  useLayoutEffect(() => {
    requestKeyRef.current = requestKey;
  }, [requestKey]);

  useEffect(() => {
    const clearPrivatePreview = (event: PageTransitionEvent) => {
      suspendedForBackForwardCacheRef.current = event.persisted;
      generationRef.current += 1;
      const attempt = activeAttemptRef.current;
      activeAttemptRef.current = null;
      attempt?.abort();
      attempt?.revokeUrl();
      setSnapshot({ key: requestKeyRef.current, state: idleState });
    };
    const restoreAuthorizedPreview = (event: PageTransitionEvent) => {
      if (!event.persisted || !suspendedForBackForwardCacheRef.current) return;
      suspendedForBackForwardCacheRef.current = false;
      setSnapshot({ key: requestKeyRef.current, state: idleState });
      setRetryGeneration((generation) => generation + 1);
    };

    window.addEventListener('pagehide', clearPrivatePreview);
    window.addEventListener('pageshow', restoreAuthorizedPreview);
    return () => {
      window.removeEventListener('pagehide', clearPrivatePreview);
      window.removeEventListener('pageshow', restoreAuthorizedPreview);
    };
  }, []);

  useLayoutEffect(() => {
    if (!open) {
      wasOpenRef.current = false;
      openSessionIdentityRef.current = null;
      ownerInvalidatedRef.current = false;
      return;
    }

    if (!wasOpenRef.current) {
      wasOpenRef.current = true;
      openSessionIdentityRef.current = null;
      ownerInvalidatedRef.current = false;
    }
    if (!openSessionIdentityRef.current) {
      if (verified) openSessionIdentityRef.current = { epoch, ownerRevision };
      return;
    }
    if (
      openSessionIdentityRef.current.epoch !== epoch ||
      openSessionIdentityRef.current.ownerRevision !== ownerRevision
    ) {
      ownerInvalidatedRef.current = true;
    }
  }, [epoch, open, ownerRevision, verified]);

  useLayoutEffect(() => {
    const generation = ++generationRef.current;
    let active = true;
    let controller: AbortController | null = null;
    let ownedUrl: string | null = null;
    let progressExceededLimit = false;

    const isCurrentRequest = () =>
      active &&
      generationRef.current === generation &&
      requestKeyRef.current === requestKey &&
      !ownerInvalidatedRef.current;

    const isCurrentIdentity = () =>
      isCurrentRequest() &&
      getCurrentSessionEpoch() === epoch &&
      getCurrentOwnerRevision() === ownerRevision &&
      openSessionIdentityRef.current?.epoch === epoch &&
      openSessionIdentityRef.current.ownerRevision === ownerRevision;

    const publish = (nextState: PreviewState, allowSessionMismatch = false) => {
      if (!isCurrentRequest()) return;
      if (
        !allowSessionMismatch &&
        (getCurrentSessionEpoch() !== epoch || getCurrentOwnerRevision() !== ownerRevision)
      ) {
        return;
      }
      setSnapshot({ key: requestKey, state: nextState });
    };

    const revokeOwnedUrl = () => {
      if (ownedUrl === null) return;
      const url = ownedUrl;
      ownedUrl = null;
      try {
        URL.revokeObjectURL(url);
      } catch {
        // Revocation is best-effort and must remain idempotent during Strict Mode cleanup.
      }
    };

    const cleanup = () => {
      active = false;
      controller?.abort();
      revokeOwnedUrl();
      if (activeAttemptRef.current?.generation === generation) activeAttemptRef.current = null;
    };

    if (!open || noteId === null || attachmentSnapshot === null || !verified) {
      publish(idleState, true);
      return cleanup;
    }

    if (
      ownerInvalidatedRef.current ||
      getCurrentSessionEpoch() !== epoch ||
      getCurrentOwnerRevision() !== ownerRevision ||
      openSessionIdentityRef.current?.epoch !== epoch ||
      openSessionIdentityRef.current.ownerRevision !== ownerRevision
    ) {
      publish(idleState, true);
      return cleanup;
    }

    const limit = previewByteLimit(attachmentSnapshot.format);
    if (limit === null) {
      publish({ status: 'failed', failure: previewFailures.downloadOnly });
      return cleanup;
    }
    if (!Number.isSafeInteger(attachmentSnapshot.sizeBytes) || attachmentSnapshot.sizeBytes <= 0) {
      publish({ status: 'failed', failure: previewFailures.invalidContent });
      return cleanup;
    }
    if (attachmentSnapshot.sizeBytes > limit) {
      publish({ status: 'failed', failure: previewFailures.sizeLimit });
      return cleanup;
    }

    controller = new AbortController();
    const requestController = controller;
    const identity: PreviewIdentity = {
      noteId,
      fileId: attachmentSnapshot.fileId,
      sessionEpoch: epoch,
      ownerRevision,
      requestGeneration: generation,
    };
    const currentLimit = limit;
    const onDownloadProgress = (event: AxiosProgressEvent) => {
      if (!isCurrentIdentity() || requestController.signal.aborted) return;
      const totalExceedsLimit = typeof event.total === 'number' && event.total > currentLimit;
      if (event.loaded > currentLimit || totalExceedsLimit) {
        progressExceededLimit = true;
        publish({ status: 'failed', failure: previewFailures.sizeLimit });
        requestController.abort();
      }
    };

    publish({ status: 'loading' });
    activeAttemptRef.current = {
      generation,
      abort: () => requestController.abort(),
      revokeUrl: revokeOwnedUrl,
    };

    void (async () => {
      try {
        const response = await noteAttachmentApi.preview(
          noteId,
          attachmentSnapshot.fileId,
          requestController.signal,
          onDownloadProgress
        );
        if (!isCurrentIdentity() || requestController.signal.aborted) return;

        validatePreviewBlob(
          attachmentSnapshot,
          response.data,
          typeof response.headers?.['content-type'] === 'string'
            ? response.headers['content-type']
            : undefined
        );
        if (!isCurrentIdentity()) return;

        let payload: PreviewPayload;
        switch (attachmentSnapshot.format) {
          case 'JPEG':
          case 'PNG':
          case 'WEBP':
          case 'GIF':
            payload = { kind: 'image', url: URL.createObjectURL(response.data) };
            ownedUrl = payload.url;
            break;
          case 'PDF':
            payload = { kind: 'pdf', url: URL.createObjectURL(response.data) };
            ownedUrl = payload.url;
            break;
          case 'MD':
          case 'MERMAID': {
            const bytes = await readPreviewBlobBytes(response.data);
            if (!isCurrentIdentity()) return;
            const source = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
            payload = {
              kind: attachmentSnapshot.format === 'MD' ? 'markdown' : 'mermaid',
              source,
            };
            break;
          }
          case 'DOCX':
          case 'XLSX':
          case 'PPTX':
          case 'TXT':
          case 'CSV':
            publish({ status: 'failed', failure: previewFailures.downloadOnly });
            return;
        }

        if (!isCurrentIdentity()) {
          revokeOwnedUrl();
          return;
        }
        publish({ status: 'ready', identity, payload });
      } catch (error) {
        if (progressExceededLimit || !isCurrentRequest() || requestController.signal.aborted)
          return;
        if (getStatus(error) === 401) {
          publish(idleState, true);
          return;
        }
        if (!isCurrentIdentity()) return;
        const failure = await classifyPreviewError(error);
        if (!isCurrentIdentity()) return;
        publish({ status: 'failed', failure });
      }
    })();

    return cleanup;
  }, [
    attachmentSnapshot,
    epoch,
    noteId,
    open,
    ownerRevision,
    requestKey,
    retryGeneration,
    verified,
  ]);

  const retry = useCallback(() => {
    activeAttemptRef.current?.abort();
    activeAttemptRef.current?.revokeUrl();
    activeAttemptRef.current = null;
    const currentKey = requestKeyRef.current;
    setSnapshot({ key: currentKey, state: { status: 'loading' } });
    setRetryGeneration((generation) => generation + 1);
  }, []);

  return { state, retry };
}

function getStatus(error: unknown): number | undefined {
  if (!error || typeof error !== 'object' || !('response' in error)) return undefined;
  const response = error.response;
  if (!response || typeof response !== 'object' || !('status' in response)) return undefined;
  return typeof response.status === 'number' ? response.status : undefined;
}
