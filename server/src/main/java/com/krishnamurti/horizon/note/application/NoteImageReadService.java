package com.krishnamurti.horizon.note.application;

import com.krishnamurti.horizon.file.api.FileOperationException;
import com.krishnamurti.horizon.file.api.FileService;
import com.krishnamurti.horizon.file.api.model.FileContent;
import com.krishnamurti.horizon.file.api.model.FileFormat;
import com.krishnamurti.horizon.file.api.model.FileLifecycle;
import com.krishnamurti.horizon.file.api.model.FileMetadata;
import com.krishnamurti.horizon.file.api.model.FileSnapshot;
import com.krishnamurti.horizon.file.api.query.InspectFileQuery;
import com.krishnamurti.horizon.file.api.query.ReadFileQuery;
import java.io.IOException;
import java.util.Objects;
import java.util.Set;
import java.util.UUID;
import org.springframework.stereotype.Service;

/** Streams an authorized inline image after rechecking Note ownership and document references. */
@Service
public class NoteImageReadService {

    private static final Set<FileFormat> IMAGE_FORMATS =
            Set.of(FileFormat.JPEG, FileFormat.PNG, FileFormat.WEBP, FileFormat.GIF);

    private final NoteImageReadTransactions transactions;
    private final FileService fileService;
    private final NoteImageThumbnailService thumbnailService;

    public NoteImageReadService(
            NoteImageReadTransactions transactions,
            FileService fileService,
            NoteImageThumbnailService thumbnailService) {
        this.transactions = transactions;
        this.fileService = fileService;
        this.thumbnailService = thumbnailService;
    }

    /**
     * Opens the provider stream outside a Note transaction and closes it if the final owner,
     * association or document check no longer authorizes the image.
     */
    public FileContent openOriginal(Long noteId, UUID fileId) {
        NoteImageReadTransactions.ImageAdmission admitted = transactions.authorize(noteId, fileId);
        FileSnapshot snapshot = fileService.inspect(new InspectFileQuery(admitted.reference()));
        FileMetadata inspectedMetadata = readableMetadata(snapshot, fileId);

        FileContent content = fileService.openRead(new ReadFileQuery(admitted.reference()));
        if (!inspectedMetadata.equals(content.metadata())) {
            closeQuietly(content);
            throw unavailableImage();
        }

        try {
            NoteImageReadTransactions.ImageAdmission current =
                    transactions.authorize(noteId, fileId);
            if (!Objects.equals(admitted.attachedAt(), current.attachedAt())) {
                throw unavailableImage();
            }
            return content;
        } catch (RuntimeException exception) {
            closeQuietly(content);
            throw exception;
        }
    }

    /** Generates an ephemeral thumbnail and rechecks Note admission before returning its bytes. */
    public byte[] generateThumbnail(Long noteId, UUID fileId) {
        NoteImageReadTransactions.ImageAdmission admitted = transactions.authorize(noteId, fileId);
        FileSnapshot snapshot = fileService.inspect(new InspectFileQuery(admitted.reference()));
        FileMetadata inspectedMetadata = readableMetadata(snapshot, fileId);
        if (inspectedMetadata.sizeBytes() > NoteImageThumbnailService.MAX_SOURCE_BYTES) {
            throw new NoteImageThumbnailException(
                    NoteImageThumbnailException.Reason.UNAVAILABLE,
                    "Image thumbnail is unavailable");
        }

        byte[] thumbnail =
                thumbnailService.generate(
                        () -> fileService.openRead(new ReadFileQuery(admitted.reference())),
                        inspectedMetadata);
        NoteImageReadTransactions.ImageAdmission current = transactions.authorize(noteId, fileId);
        if (!Objects.equals(admitted.attachedAt(), current.attachedAt())) {
            throw unavailableImage();
        }
        return thumbnail;
    }

    private static FileMetadata readableMetadata(FileSnapshot snapshot, UUID fileId) {
        FileMetadata metadata = snapshot == null ? null : snapshot.metadata();
        if (snapshot == null
                || !fileId.equals(snapshot.fileId())
                || snapshot.lifecycle() != FileLifecycle.CLAIMED
                || metadata == null
                || metadata.originalFilename() == null
                || metadata.validatedFormat() == null
                || !IMAGE_FORMATS.contains(metadata.validatedFormat())
                || metadata.sizeBytes() <= 0) {
            throw unavailableImage();
        }
        return metadata;
    }

    private static void closeQuietly(FileContent content) {
        try {
            content.close();
        } catch (IOException ignored) {
            // Preserve the safe authorization or metadata failure.
        }
    }

    private static FileOperationException unavailableImage() {
        return new FileOperationException(
                FileOperationException.Reason.NOT_FOUND_OR_FORBIDDEN,
                "The requested Note image was not found");
    }
}
