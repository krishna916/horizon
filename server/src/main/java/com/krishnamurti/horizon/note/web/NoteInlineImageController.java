package com.krishnamurti.horizon.note.web;

import com.krishnamurti.horizon.file.api.FileOperationException;
import com.krishnamurti.horizon.note.application.NoteInlineImageService;
import edu.umd.cs.findbugs.annotations.SuppressFBWarnings;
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

/** Private Note routes for staging inline image File objects. */
@RestController
@RequestMapping("/api/v1/notes")
public class NoteInlineImageController {

    private final NoteInlineImageService imageService;
    private final NoteAttachmentRequestMapper requestMapper;
    private final NoteRequestMapper noteRequestMapper;
    private final NoteResponseMapper responseMapper;

    @SuppressFBWarnings(
            value = "EI_EXPOSE_REP2",
            justification =
                    "The injected collaborators are private final Spring-managed dependencies.")
    public NoteInlineImageController(
            NoteInlineImageService imageService,
            NoteAttachmentRequestMapper requestMapper,
            NoteRequestMapper noteRequestMapper,
            NoteResponseMapper responseMapper) {
        this.imageService = imageService;
        this.requestMapper = requestMapper;
        this.noteRequestMapper = noteRequestMapper;
        this.responseMapper = responseMapper;
    }

    @GetMapping("/images/policy")
    public NoteUploadPolicyResponse policy() {
        return imageService.policy();
    }

    @PostMapping("/{id}/images/prepare")
    public NoteUploadSnapshotResponse prepare(
            @PathVariable Long id,
            @RequestHeader(name = "Idempotency-Key", required = false) String idempotencyKey,
            @RequestBody PrepareNoteFileRequest request) {
        UUID key = requestMapper.parseCanonicalUuid(idempotencyKey, "Idempotency-Key");
        return imageService.prepare(id, key, requestMapper.toDescriptor(request));
    }

    @PutMapping("/{id}/images/{fileId}/content")
    public NoteTransferResponse transfer(
            @PathVariable Long id, @PathVariable String fileId, HttpServletRequest request)
            throws IOException {
        UUID canonicalFileId = requestMapper.parseCanonicalUuid(fileId, "fileId");
        if (!MediaType.APPLICATION_OCTET_STREAM_VALUE.equals(request.getContentType())) {
            throw new FileOperationException(
                    FileOperationException.Reason.UNSUPPORTED_FORMAT,
                    "Inline image content type must be application/octet-stream");
        }
        long contentLength = request.getContentLengthLong();
        if (contentLength <= 0) {
            throw new NoteRequestValidationException(
                    "Content-Length", "A known positive Content-Length is required.");
        }
        return imageService.transfer(id, canonicalFileId, contentLength, request.getInputStream());
    }

    @GetMapping("/{id}/images/{fileId}/upload")
    public NoteUploadSnapshotResponse inspect(@PathVariable Long id, @PathVariable String fileId) {
        return imageService.inspect(id, requestMapper.parseCanonicalUuid(fileId, "fileId"));
    }

    @PostMapping("/{id}/images/{fileId}/finalize")
    public NoteImageMutationResponse finalizeImage(
            @PathVariable Long id,
            @PathVariable String fileId,
            @RequestHeader(name = "Idempotency-Key", required = false) String idempotencyKey,
            @RequestHeader(name = "X-Expected-Version", required = false) String rawVersion,
            @RequestBody NoteImageMutationRequest request) {
        UUID operationId = requestMapper.parseCanonicalUuid(idempotencyKey, "Idempotency-Key");
        long expectedVersion = noteRequestMapper.parseExpectedVersionHeader(rawVersion);
        var result =
                imageService.finalizeImage(
                        id,
                        requestMapper.parseCanonicalUuid(fileId, "fileId"),
                        operationId,
                        expectedVersion,
                        noteRequestMapper.toImageMutationContent(request));
        return new NoteImageMutationResponse(
                result.committedVersion(),
                responseMapper.toDetail(result.note(), result.tags(), result.attachmentCount()));
    }

    @PostMapping("/{id}/images/remove")
    public NoteImageMutationResponse removeImages(
            @PathVariable Long id,
            @RequestHeader(name = "Idempotency-Key", required = false) String idempotencyKey,
            @RequestHeader(name = "X-Expected-Version", required = false) String rawVersion,
            @RequestBody NoteImageMutationRequest request) {
        UUID operationId = requestMapper.parseCanonicalUuid(idempotencyKey, "Idempotency-Key");
        long expectedVersion = noteRequestMapper.parseExpectedVersionHeader(rawVersion);
        var result =
                imageService.removeImages(
                        id,
                        operationId,
                        expectedVersion,
                        noteRequestMapper.toImageMutationContent(request));
        return new NoteImageMutationResponse(
                result.committedVersion(),
                responseMapper.toDetail(result.note(), result.tags(), result.attachmentCount()));
    }
}
