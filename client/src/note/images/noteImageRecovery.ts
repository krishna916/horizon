import type { RichTextDocument } from '@/components/rich-text/richTextDocument';
import type { NoteUploadDescriptor } from '../types';
import type { ImageMutationOwner } from '../attachments/attachmentMutation';
import type { NoteImageRemovalCandidate, NoteImageSelectionAnchor } from './noteImageMechanics';

export interface NoteImageRecoveryMutation {
  readonly owner: ImageMutationOwner;
  readonly key: string;
  readonly expectedVersion: number;
  readonly content: RichTextDocument | null;
  readonly originalDocument: RichTextDocument | null;
  readonly editorRevision: number;
}

export interface NoteImageRecoveryStage {
  readonly id: string;
  readonly filename: string;
  readonly sizeBytes: number;
  readonly fileId: string | null;
  readonly uploadKey: string | null;
  readonly descriptor: NoteUploadDescriptor | null;
  readonly anchor: NoteImageSelectionAnchor;
  readonly placementMissing?: boolean;
  readonly editorDocument: RichTextDocument;
  readonly mutation?: NoteImageRecoveryMutation;
}

export interface NoteImageRecoveryRemoval {
  readonly candidate: NoteImageRemovalCandidate;
  readonly owner: ImageMutationOwner;
  readonly key: string;
  readonly target: { readonly id: number; readonly version: number };
}

export interface NoteImageRecoveryState {
  readonly generation: number;
  readonly noteId: number | null;
  readonly stages: readonly NoteImageRecoveryStage[];
  readonly pendingRemoval?: NoteImageRecoveryRemoval;
}

function cloneJsonValue(value: unknown): unknown {
  if (value === null || typeof value === 'string' || typeof value === 'boolean') return value;
  if (typeof value === 'number' && Number.isFinite(value)) return value;
  if (Array.isArray(value)) return value.map(cloneJsonValue);
  if (typeof value !== 'object') throw new TypeError('Recovery documents must contain JSON data.');

  const prototype = Object.getPrototypeOf(value);
  if (prototype !== Object.prototype && prototype !== null) {
    throw new TypeError('Recovery documents must contain JSON data.');
  }
  if (Reflect.ownKeys(value).some((key) => typeof key !== 'string')) {
    throw new TypeError('Recovery documents must contain JSON data.');
  }

  const copy: Record<string, unknown> = {};
  for (const [key, nested] of Object.entries(value)) {
    if (nested === undefined) continue;
    copy[key] = cloneJsonValue(nested);
  }
  return copy;
}

function cloneDocument(document: RichTextDocument | null): RichTextDocument | null {
  return document === null ? null : (cloneJsonValue(document) as RichTextDocument);
}

function cloneOwner(owner: ImageMutationOwner): ImageMutationOwner {
  return {
    id: owner.id,
    kind: owner.kind,
    noteId: owner.noteId,
    ...(owner.fileId ? { fileId: owner.fileId } : {}),
    generation: owner.generation,
  };
}

export function cloneNoteImageRecoveryState(
  recovery: NoteImageRecoveryState
): NoteImageRecoveryState;
export function cloneNoteImageRecoveryState(
  recovery: NoteImageRecoveryState | null | undefined
): NoteImageRecoveryState | undefined;
export function cloneNoteImageRecoveryState(
  recovery: NoteImageRecoveryState | null | undefined
): NoteImageRecoveryState | undefined {
  if (!recovery) return undefined;
  const stages = recovery.stages.map((stage) => ({
    id: stage.id,
    filename: stage.filename,
    sizeBytes: stage.sizeBytes,
    fileId: stage.fileId,
    uploadKey: stage.uploadKey,
    descriptor: stage.descriptor
      ? {
          originalFilename: stage.descriptor.originalFilename,
          declaredContentType: stage.descriptor.declaredContentType,
          expectedSize: stage.descriptor.expectedSize,
          expectedSha256: stage.descriptor.expectedSha256,
        }
      : null,
    anchor: { from: stage.anchor.from, to: stage.anchor.to, revision: stage.anchor.revision },
    ...(stage.placementMissing ? { placementMissing: true } : {}),
    editorDocument: cloneDocument(stage.editorDocument) ?? { type: 'doc', content: [] },
    ...(stage.mutation
      ? {
          mutation: {
            owner: cloneOwner(stage.mutation.owner),
            key: stage.mutation.key,
            expectedVersion: stage.mutation.expectedVersion,
            content: cloneDocument(stage.mutation.content),
            originalDocument: cloneDocument(stage.mutation.originalDocument),
            editorRevision: stage.mutation.editorRevision,
          },
        }
      : {}),
  }));
  const pendingRemoval = recovery.pendingRemoval
    ? {
        candidate: {
          id: recovery.pendingRemoval.candidate.id,
          revision: recovery.pendingRemoval.candidate.revision,
          originalDocument: cloneDocument(recovery.pendingRemoval.candidate.originalDocument) ?? {
            type: 'doc',
            content: [],
          },
          proposedDocument: cloneDocument(recovery.pendingRemoval.candidate.proposedDocument),
          selection: { ...recovery.pendingRemoval.candidate.selection },
          affectedImages: recovery.pendingRemoval.candidate.affectedImages.map((impact) => ({
            fileId: impact.fileId,
            removedOccurrences: impact.removedOccurrences,
          })),
        },
        owner: cloneOwner(recovery.pendingRemoval.owner),
        key: recovery.pendingRemoval.key,
        target: { ...recovery.pendingRemoval.target },
      }
    : undefined;

  return {
    generation: recovery.generation,
    noteId: recovery.noteId,
    stages,
    ...(pendingRemoval ? { pendingRemoval } : {}),
  };
}
