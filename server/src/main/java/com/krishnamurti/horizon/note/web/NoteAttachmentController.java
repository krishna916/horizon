package com.krishnamurti.horizon.note.web;

import com.krishnamurti.horizon.file.api.FileOperationException;
import com.krishnamurti.horizon.note.application.NoteAttachmentService;
import jakarta.servlet.http.HttpServletRequest;
import java.io.IOException;
import java.util.UUID;
import org.springframework.http.MediaType;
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
}
