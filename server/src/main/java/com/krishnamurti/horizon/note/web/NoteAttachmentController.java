package com.krishnamurti.horizon.note.web;

import com.krishnamurti.horizon.file.api.FileOperationException;
import com.krishnamurti.horizon.file.api.model.FileContent;
import com.krishnamurti.horizon.file.api.model.FileFormat;
import com.krishnamurti.horizon.file.api.model.FileMetadata;
import com.krishnamurti.horizon.note.application.NoteAttachmentService;
import edu.umd.cs.findbugs.annotations.SuppressFBWarnings;
import jakarta.servlet.http.HttpServletRequest;
import jakarta.servlet.http.HttpServletResponse;
import java.io.EOFException;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.nio.charset.StandardCharsets;
import java.util.Locale;
import java.util.UUID;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.http.ContentDisposition;
import org.springframework.http.HttpHeaders;
import org.springframework.http.MediaType;
import org.springframework.web.bind.annotation.DeleteMapping;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PathVariable;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.PutMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RequestHeader;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RestController;

@RestController
@RequestMapping("/api/v1/notes")
public class NoteAttachmentController {

    private static final Logger LOGGER = LoggerFactory.getLogger(NoteAttachmentController.class);
    private static final String STORAGE_UNAVAILABLE_MESSAGE =
            "Attachment storage is temporarily unavailable.";

    private final NoteAttachmentService attachmentService;
    private final NoteAttachmentRequestMapper requestMapper;
    private final NoteRequestMapper noteRequestMapper;
    private final NoteResponseMapper responseMapper;

    @SuppressFBWarnings(
            value = "EI_EXPOSE_REP2",
            justification =
                    "The injected collaborators are private final Spring-managed dependencies.")
    public NoteAttachmentController(
            NoteAttachmentService attachmentService,
            NoteAttachmentRequestMapper requestMapper,
            NoteRequestMapper noteRequestMapper,
            NoteResponseMapper responseMapper) {
        this.attachmentService = attachmentService;
        this.requestMapper = requestMapper;
        this.noteRequestMapper = noteRequestMapper;
        this.responseMapper = responseMapper;
    }

    @GetMapping("/files/policy")
    public NoteUploadPolicyResponse policy() {
        return attachmentService.policy();
    }

    @PostMapping("/{id}/files/prepare")
    public NoteUploadSnapshotResponse prepare(
            @PathVariable Long id,
            @RequestHeader(name = "Idempotency-Key", required = false) String idempotencyKey,
            @RequestBody PrepareNoteFileRequest request) {
        UUID key = requestMapper.parseCanonicalUuid(idempotencyKey, "Idempotency-Key");
        return attachmentService.prepare(id, key, requestMapper.toDescriptor(request));
    }

    @PutMapping(path = "/{id}/files/{fileId}/content")
    public NoteTransferResponse transfer(
            @PathVariable Long id, @PathVariable String fileId, HttpServletRequest request)
            throws IOException {
        UUID canonicalFileId = requestMapper.parseCanonicalUuid(fileId, "fileId");
        if (!MediaType.APPLICATION_OCTET_STREAM_VALUE.equals(request.getContentType())) {
            throw new FileOperationException(
                    FileOperationException.Reason.UNSUPPORTED_FORMAT,
                    "Attachment content type must be application/octet-stream");
        }
        long contentLength = request.getContentLengthLong();
        if (contentLength <= 0) {
            throw new NoteRequestValidationException(
                    "Content-Length", "A known positive Content-Length is required.");
        }
        return attachmentService.transfer(
                id, canonicalFileId, contentLength, request.getInputStream());
    }

    @GetMapping("/{id}/files/{fileId}/upload")
    public NoteUploadSnapshotResponse inspect(@PathVariable Long id, @PathVariable String fileId) {
        return attachmentService.inspect(id, requestMapper.parseCanonicalUuid(fileId, "fileId"));
    }

    @GetMapping("/{id}/files")
    public NoteAttachmentListResponse list(@PathVariable Long id) {
        return attachmentService.list(id);
    }

    @GetMapping("/{id}/files/{fileId}/download")
    public void download(
            @PathVariable("id") String rawNoteId,
            @PathVariable String fileId,
            HttpServletResponse response)
            throws IOException {
        long noteId = parseNoteId(rawNoteId);
        UUID canonicalFileId = requestMapper.parseCanonicalUuid(fileId, "fileId");
        streamAttachment(
                attachmentService.openDownload(noteId, canonicalFileId),
                response,
                DeliveryPurpose.ORIGINAL_DOWNLOAD,
                noteId,
                canonicalFileId);
    }

    @GetMapping("/{id}/files/{fileId}/preview")
    public void preview(
            @PathVariable("id") String rawNoteId,
            @PathVariable String fileId,
            HttpServletResponse response)
            throws IOException {
        long noteId = parseNoteId(rawNoteId);
        UUID canonicalFileId = requestMapper.parseCanonicalUuid(fileId, "fileId");
        streamAttachment(
                attachmentService.openPreview(noteId, canonicalFileId),
                response,
                DeliveryPurpose.PREVIEW,
                noteId,
                canonicalFileId);
    }

    private static long parseNoteId(String rawNoteId) {
        try {
            return Long.parseLong(rawNoteId);
        } catch (NumberFormatException exception) {
            throw new NoteRequestValidationException("id", "Must be a 64-bit integer.");
        }
    }

    @PostMapping("/{id}/files/{fileId}/finalize")
    public NoteDetailResponse finalizeAttachment(
            @PathVariable Long id,
            @PathVariable String fileId,
            @RequestHeader(name = "X-Expected-Version", required = false) String rawVersion) {
        long expectedVersion = noteRequestMapper.parseExpectedVersionHeader(rawVersion);
        var result =
                attachmentService.finalizeAttachment(
                        id, requestMapper.parseCanonicalUuid(fileId, "fileId"), expectedVersion);
        return responseMapper.toDetail(result.note(), result.tags(), result.attachmentCount());
    }

    @DeleteMapping("/{id}/files/{fileId}")
    public NoteDetailResponse removeAttachment(
            @PathVariable Long id,
            @PathVariable String fileId,
            @RequestHeader(name = "X-Expected-Version", required = false) String rawVersion) {
        long expectedVersion = noteRequestMapper.parseExpectedVersionHeader(rawVersion);
        var result =
                attachmentService.removeAttachment(
                        id, requestMapper.parseCanonicalUuid(fileId, "fileId"), expectedVersion);
        return responseMapper.toDetail(result.note(), result.tags(), result.attachmentCount());
    }

    private static String contentType(FileFormat format) {
        return switch (format) {
            case JPEG -> "image/jpeg";
            case PNG -> "image/png";
            case WEBP -> "image/webp";
            case GIF -> "image/gif";
            case PDF -> "application/pdf";
            case DOCX -> "application/vnd.openxmlformats-officedocument.wordprocessingml.document";
            case XLSX -> "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet";
            case PPTX ->
                    "application/vnd.openxmlformats-officedocument.presentationml.presentation";
            case TXT -> "text/plain; charset=UTF-8";
            case MD -> "text/markdown; charset=UTF-8";
            case CSV -> "text/csv; charset=UTF-8";
            case MERMAID -> "text/plain; charset=UTF-8";
        };
    }

    private static void streamAttachment(
            FileContent content,
            HttpServletResponse response,
            DeliveryPurpose purpose,
            Long noteId,
            UUID fileId) {
        try (content) {
            FileMetadata metadata = content.metadata();
            response.setStatus(HttpServletResponse.SC_OK);
            response.setContentType(
                    purpose == DeliveryPurpose.PREVIEW
                            ? previewContentType(metadata.validatedFormat())
                            : contentType(metadata.validatedFormat()));
            response.setContentLengthLong(metadata.sizeBytes());
            response.setHeader(
                    HttpHeaders.CONTENT_DISPOSITION,
                    contentDisposition(metadata, purpose).toString());
            response.setHeader("X-Content-Type-Options", "nosniff");
            response.setHeader(HttpHeaders.CACHE_CONTROL, "private, no-store");
            copyVerifiedLength(
                    content.stream(), responseOutputStream(response), metadata.sizeBytes());
        } catch (IOException transferFailure) {
            String exceptionType = safeExceptionType(transferFailure);
            if (transferFailure instanceof ClientDisconnectedIOException) {
                LOGGER.debug(
                        "Client disconnected during attachment transfer: noteId={}, fileId={},"
                                + " exceptionType={}",
                        noteId,
                        fileId,
                        exceptionType);
                return;
            }
            if (!response.isCommitted()) {
                LOGGER.warn(
                        "Attachment storage read failed before response commit: noteId={},"
                                + " fileId={}, exceptionType={}",
                        noteId,
                        fileId,
                        exceptionType);
                response.reset();
                throw new FileOperationException(
                        FileOperationException.Reason.STORAGE_UNAVAILABLE,
                        STORAGE_UNAVAILABLE_MESSAGE);
            }
            LOGGER.warn(
                    "Attachment storage read failed after response commit: noteId={}, fileId={},"
                            + " exceptionType={}",
                    noteId,
                    fileId,
                    exceptionType);
            // Keep the fixed-length response short; do not append a second error body.
        }
    }

    private static OutputStream responseOutputStream(HttpServletResponse response)
            throws IOException {
        try {
            return response.getOutputStream();
        } catch (IOException failure) {
            throw classifyResponseWriteFailure(failure);
        }
    }

    private static void writeResponse(OutputStream output, byte[] bytes, int length)
            throws IOException {
        try {
            output.write(bytes, 0, length);
        } catch (IOException failure) {
            throw classifyResponseWriteFailure(failure);
        }
    }

    private static void writeResponse(OutputStream output, int value) throws IOException {
        try {
            output.write(value);
        } catch (IOException failure) {
            throw classifyResponseWriteFailure(failure);
        }
    }

    private static IOException classifyResponseWriteFailure(IOException failure) {
        return isClientDisconnect(failure) ? new ClientDisconnectedIOException(failure) : failure;
    }

    private static boolean isClientDisconnect(IOException failure) {
        for (Throwable cause = failure; cause != null; cause = cause.getCause()) {
            if ("ClientAbortException".equals(cause.getClass().getSimpleName())) return true;
            String message = cause.getMessage();
            if (message == null) continue;
            String normalized = message.toLowerCase(Locale.ROOT);
            if (normalized.contains("broken pipe")
                    || normalized.contains("connection reset")
                    || normalized.contains("connection aborted")
                    || normalized.contains("forcibly closed by remote host")) {
                return true;
            }
        }
        return false;
    }

    private static String safeExceptionType(IOException failure) {
        Throwable typeSource =
                failure instanceof ClientDisconnectedIOException && failure.getCause() != null
                        ? failure.getCause()
                        : failure;
        return typeSource.getClass().getSimpleName();
    }

    private static ContentDisposition contentDisposition(
            FileMetadata metadata, DeliveryPurpose purpose) {
        boolean inline =
                purpose == DeliveryPurpose.PREVIEW
                        && switch (metadata.validatedFormat()) {
                            case JPEG, PNG, WEBP, GIF, PDF -> true;
                            case DOCX, XLSX, PPTX, TXT, MD, CSV, MERMAID -> false;
                        };
        return (inline ? ContentDisposition.inline() : ContentDisposition.attachment())
                .filename(metadata.originalFilename(), StandardCharsets.UTF_8)
                .build();
    }

    private static String previewContentType(FileFormat format) {
        return switch (format) {
            case JPEG, PNG, WEBP, GIF, PDF -> contentType(format);
            case MD, MERMAID -> "text/plain; charset=UTF-8";
            case DOCX, XLSX, PPTX, TXT, CSV ->
                    throw new IllegalStateException(
                            "Preview policy admitted an unsupported format");
        };
    }

    private static void copyVerifiedLength(InputStream input, OutputStream output, long length)
            throws IOException {
        byte[] buffer = new byte[8_192];
        long remaining = length;
        while (remaining > 1) {
            int requested = (int) Math.min(buffer.length, remaining - 1);
            int read = input.read(buffer, 0, requested);
            if (read < 0) {
                throw new EOFException("Verified file content ended early");
            }
            if (read == 0) {
                int value = input.read();
                if (value < 0) {
                    throw new EOFException("Verified file content ended early");
                }
                buffer[0] = (byte) value;
                read = 1;
            }
            writeResponse(output, buffer, read);
            remaining -= read;
        }

        if (remaining == 1) {
            int last = input.read();
            if (last < 0) {
                throw new EOFException("Verified file content ended early");
            }
            if (input.read() != -1) {
                throw new IOException("File content exceeded its verified length");
            }
            writeResponse(output, last);
        } else if (input.read() != -1) {
            throw new IOException("File content exceeded its verified length");
        }
    }

    private enum DeliveryPurpose {
        ORIGINAL_DOWNLOAD,
        PREVIEW
    }

    private static final class ClientDisconnectedIOException extends IOException {

        private ClientDisconnectedIOException(IOException cause) {
            super(cause.getClass().getSimpleName(), cause);
        }
    }
}
