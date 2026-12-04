export interface AttachmentMutationOwner {
  readonly id: string;
  readonly kind: 'finalize' | 'remove';
  readonly noteId: number;
  readonly fileId: string;
  readonly generation: number;
}
