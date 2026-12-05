export interface AttachmentMutationOwner {
  readonly id: string;
  readonly kind: 'finalize' | 'remove';
  readonly noteId: number;
  readonly fileId: string;
  readonly generation: number;
}

export interface ImageMutationOwner {
  readonly id: string;
  readonly kind: 'image-finalize' | 'image-remove';
  readonly noteId: number;
  readonly fileId?: string;
  readonly generation: number;
}

export type NoteVersionedMutationOwner = AttachmentMutationOwner | ImageMutationOwner;
