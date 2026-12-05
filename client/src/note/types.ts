import type { RichTextDocument } from '@/components/rich-text/richTextDocument';
import type { Tag, TagSelection } from '@/tag/types';

export type NoteCollection = 'active' | 'archived';
export type NoteSort = 'updated_desc' | 'updated_asc' | 'title_asc';
export type NoteViewMode = 'cards' | 'list';

export interface NoteSummary {
  id: number;
  title: string | null;
  preview: RichTextDocument | null;
  tags: Tag[];
  attachmentCount: number;
  imageCount: number;
  version: number;
  inbox: boolean;
  archivedAt: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface NoteDetail extends Omit<NoteSummary, 'preview'> {
  content: RichTextDocument | null;
}

export interface CreateNoteRequest {
  title: string | null;
  content: RichTextDocument | null;
  tags: TagSelection[];
  creationIntent?: 'FILE_FIRST';
}

export type FileFormat =
  | 'JPEG'
  | 'PNG'
  | 'WEBP'
  | 'GIF'
  | 'PDF'
  | 'DOCX'
  | 'XLSX'
  | 'PPTX'
  | 'TXT'
  | 'MD'
  | 'CSV'
  | 'MERMAID';

export type UploadLifecycle =
  'PREPARED' | 'VERIFIED' | 'CLAIMED' | 'EXPIRED' | 'CLEANUP_REQUESTED' | 'PURGED';

export type TransferDisposition =
  'VERIFIED' | 'ALREADY_VERIFIED' | 'RETRYABLE_FAILURE' | 'OUTCOME_UNKNOWN';

export interface NoteUploadPolicy {
  maxFileSizeBytes: number;
  supportedFormats: FileFormat[];
}

export interface NoteUploadDescriptor {
  originalFilename: string;
  declaredContentType: string;
  expectedSize: number;
  expectedSha256: string;
}

export interface UploadSnapshot {
  fileId: string;
  lifecycle: UploadLifecycle;
  expiresAt: string | null;
  attachedAt: string | null;
  removedAt: string | null;
}

export interface NoteTransferResponse {
  disposition: TransferDisposition;
  upload: UploadSnapshot;
}

export interface NoteImageMutationResponse {
  committedVersion: number;
  note: NoteDetail;
}

export interface Attachment {
  fileId: string;
  originalFilename: string;
  format: FileFormat;
  sizeBytes: number;
  attachedAt: string;
}

export interface AttachmentListResponse {
  items: Attachment[];
}

export interface UpdateNoteRequest {
  expectedVersion: number;
  title?: string | null;
  content?: RichTextDocument | null;
  tags?: TagSelection[];
}

export interface NoteListResponse {
  items: NoteSummary[];
  page: number;
  size: number;
  hasNext: boolean;
  counts: { active: number; archived: number };
}

export type NoteLifecycleOperation = 'archive' | 'restore' | 'delete';

export type NoteLifecycleTarget = Pick<NoteSummary, 'id' | 'version' | 'archivedAt'>;

export interface NoteDeletionReceipt {
  id: number;
  version: number;
}

export type NoteLifecycleResult =
  { kind: 'note'; note: NoteDetail } | { kind: 'deleted'; receipt: NoteDeletionReceipt };
