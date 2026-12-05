import { useInfiniteQuery, useQuery } from '@tanstack/react-query';
import type { QueryClient } from '@tanstack/react-query';
import type { AxiosResponse } from 'axios';
import { noteAttachmentApi } from './attachments/attachmentApi';
import { noteApi } from './api';
import type { NoteCollection, NoteDetail, NoteSort } from './types';

export const noteQueryKeys = {
  all: ['notes'] as const,
  list: (userId: number, collection: NoteCollection, sort: NoteSort) =>
    ['notes', userId, 'list', collection, sort] as const,
  detail: (userId: number, id: number) => ['notes', userId, 'detail', id] as const,
};

export const noteAttachmentQueryKeys = {
  all: ['notes', 'attachments'] as const,
  policy: (userId: number) => ['notes', userId, 'attachments', 'policy'] as const,
  list: (userId: number, noteId: number) => ['notes', userId, 'attachments', noteId] as const,
};

export const noteImageQueryKeys = {
  policy: (userId: number) => ['notes', userId, 'images', 'policy'] as const,
};

export function setNoteDetailIfNewer(
  queryClient: QueryClient,
  ownerId: number,
  response: AxiosResponse<NoteDetail>
) {
  queryClient.setQueryData<AxiosResponse<NoteDetail>>(
    noteQueryKeys.detail(ownerId, response.data.id),
    (current) => (current && current.data.version > response.data.version ? current : response)
  );
}

export function useNoteList(
  userId: number | undefined,
  collection: NoteCollection,
  sort: NoteSort
) {
  return useInfiniteQuery({
    queryKey:
      userId === undefined
        ? [...noteQueryKeys.all, undefined, 'list', collection, sort]
        : noteQueryKeys.list(userId, collection, sort),
    queryFn: ({ pageParam, signal }) => noteApi.list(collection, sort, pageParam, 20, signal),
    initialPageParam: 0,
    getNextPageParam: (lastPage) => (lastPage.data.hasNext ? lastPage.data.page + 1 : undefined),
    enabled: userId !== undefined,
    refetchOnWindowFocus: false,
    refetchOnMount: (query) => query.state.isInvalidated,
    // These private pages stay in memory for same-owner detail visits; logout and owner changes clear them.
    gcTime: Infinity,
  });
}

export function useNoteDetail(userId: number | undefined, id: number | null, enabled = true) {
  const queryKey =
    userId === undefined || id === null
      ? [...noteQueryKeys.all, userId, 'detail', id]
      : noteQueryKeys.detail(userId, id);
  return useQuery({
    queryKey,
    queryFn: async ({ signal, client, queryKey }) => {
      if (id === null) throw new Error('A valid Note ID is required');
      const response = await noteApi.get(id, signal);
      const current = client.getQueryData<AxiosResponse<NoteDetail>>(queryKey);
      return current && current.data.version > response.data.version ? current : response;
    },
    enabled: enabled && userId !== undefined && id !== null,
    retry: false,
    refetchOnWindowFocus: false,
  });
}

export function useNoteAttachments(userId: number | undefined, noteId: number | null) {
  return useQuery({
    queryKey:
      userId === undefined || noteId === null
        ? [...noteAttachmentQueryKeys.all, userId, noteId]
        : noteAttachmentQueryKeys.list(userId, noteId),
    queryFn: ({ signal }) => {
      if (noteId === null) throw new Error('A valid Note ID is required');
      return noteAttachmentApi.list(noteId, signal);
    },
    enabled: userId !== undefined && noteId !== null,
    retry: false,
    refetchOnWindowFocus: false,
  });
}

export function useNoteUploadPolicy(userId: number | undefined) {
  return useQuery({
    queryKey:
      userId === undefined
        ? [...noteAttachmentQueryKeys.all, userId, 'policy']
        : noteAttachmentQueryKeys.policy(userId),
    queryFn: ({ signal }) => noteAttachmentApi.policy(signal),
    enabled: userId !== undefined,
    retry: false,
    refetchOnWindowFocus: false,
  });
}
