import { describe, expect, it } from 'vitest';
import type { NoteImageRecoveryState } from './noteImageRecovery';
import { cloneNoteImageRecoveryState } from './noteImageRecovery';

const recovery: NoteImageRecoveryState = {
  generation: 3,
  noteId: 42,
  stages: [
    {
      id: 'stage-1',
      filename: 'photo.png',
      sizeBytes: 5,
      fileId: '488aee42-c020-43b5-8d04-a7514dd1027c',
      uploadKey: 'upload-key',
      descriptor: {
        originalFilename: 'photo.png',
        declaredContentType: 'image/png',
        expectedSize: 5,
        expectedSha256: 'a'.repeat(64),
      },
      anchor: { from: 1, to: 1, revision: 4 },
      editorDocument: {
        type: 'doc',
        content: [{ type: 'paragraph', content: [{ type: 'text', text: 'draft' }] }],
      },
    },
  ],
};

describe('NoteImageRecovery', () => {
  it('copies only safe staged metadata and JSON documents', () => {
    const copied = cloneNoteImageRecoveryState(recovery);

    expect(copied).toEqual(recovery);
    expect(copied).not.toBe(recovery);
    expect(copied.stages[0]).not.toBe(recovery.stages[0]);
    expect(copied.stages[0]?.editorDocument).not.toBe(recovery.stages[0]?.editorDocument);
    expect(JSON.stringify(copied)).not.toMatch(/"(?:file|blob|url|objectUrl)"\s*:/i);
  });

  it('rejects binary or URL objects instead of retaining them in recovery', () => {
    const file = new File(['bytes'], 'photo.png', { type: 'image/png' });
    const unsafe = {
      ...recovery,
      stages: [
        {
          ...recovery.stages[0]!,
          editorDocument: { type: 'doc', content: [], selectedFile: file },
        },
      ],
    } as unknown as NoteImageRecoveryState;

    expect(() => cloneNoteImageRecoveryState(unsafe)).toThrow(/JSON data/i);
  });

  it('keeps frozen mutation requests and removal candidates isolated copies', () => {
    const mutationRecovery: NoteImageRecoveryState = {
      ...recovery,
      stages: [
        {
          ...recovery.stages[0]!,
          mutation: {
            owner: {
              id: 'operation-key',
              kind: 'image-finalize',
              noteId: 42,
              fileId: '488aee42-c020-43b5-8d04-a7514dd1027c',
              generation: 3,
            },
            key: 'operation-key',
            expectedVersion: 8,
            content: recovery.stages[0]!.editorDocument,
            originalDocument: recovery.stages[0]!.editorDocument,
            editorRevision: 4,
          },
        },
      ],
      pendingRemoval: {
        candidate: {
          id: 'remove-1',
          revision: 4,
          originalDocument: recovery.stages[0]!.editorDocument,
          proposedDocument: null,
          selection: { anchor: 1, head: 1 },
          affectedImages: [
            { fileId: '488aee42-c020-43b5-8d04-a7514dd1027c', removedOccurrences: 1 },
          ],
        },
        owner: {
          id: 'remove-key',
          kind: 'image-remove',
          noteId: 42,
          generation: 3,
        },
        key: 'remove-key',
        target: { id: 42, version: 8 },
      },
    };

    const copied = cloneNoteImageRecoveryState(mutationRecovery);

    expect(copied.stages[0]?.mutation).toEqual(mutationRecovery.stages[0]?.mutation);
    expect(copied.pendingRemoval).toEqual(mutationRecovery.pendingRemoval);
    expect(copied.stages[0]?.mutation?.content).not.toBe(
      mutationRecovery.stages[0]?.mutation?.content
    );
    expect(copied.pendingRemoval?.candidate).not.toBe(mutationRecovery.pendingRemoval?.candidate);
  });
});
