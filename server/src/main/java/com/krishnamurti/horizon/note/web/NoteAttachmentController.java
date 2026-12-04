package com.krishnamurti.horizon.note.web;

import com.krishnamurti.horizon.file.api.FileOperationException;
import com.krishnamurti.horizon.file.api.model.FileFormat;
import com.krishnamurti.horizon.note.application.NoteAttachmentService;
import edu.umd.cs.findbugs.annotations.SuppressFBWarnings;
import jakarta.servlet.http.HttpServletRequest;
import jakarta.servlet.http.HttpServletResponse;
import java.io.IOException;
import java.nio.charset.StandardCharsets;
import java.util.UUID;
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
            @PathVariable Long id, @PathVariable String fileId, HttpServletResponse response)
            throws IOException {
        try (var content =
                attachmentService.openDownload(
                        id, requestMapper.parseCanonicalUuid(fileId, "fileId"))) {
            var metadata = content.metadata();
            response.setStatus(HttpServletResponse.SC_OK);
            response.setContentType(contentType(metadata.validatedFormat()));
            response.setContentLengthLong(metadata.sizeBytes());
            response.setHeader(
                    HttpHeaders.CONTENT_DISPOSITION,
                    ContentDisposition.attachment()
                            .filename(metadata.originalFilename(), StandardCharsets.UTF_8)
                            .build()
                            .toString());
            response.setHeader("X-Content-Type-Options", "nosniff");
            response.setHeader(HttpHeaders.CACHE_CONTROL, "private, no-store");
            content.stream().transferTo(response.getOutputStream());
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
}
