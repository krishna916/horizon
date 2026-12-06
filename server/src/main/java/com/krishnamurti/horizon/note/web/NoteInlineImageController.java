package com.krishnamurti.horizon.note.web;

import com.krishnamurti.horizon.file.api.FileOperationException;
import com.krishnamurti.horizon.file.api.model.FileFormat;
import com.krishnamurti.horizon.note.application.NoteImageReadService;
import com.krishnamurti.horizon.note.application.NoteInlineImageService;
import edu.umd.cs.findbugs.annotations.SuppressFBWarnings;
import jakarta.servlet.http.HttpServletRequest;
import jakarta.servlet.http.HttpServletResponse;
import java.io.IOException;
import java.nio.charset.StandardCharsets;
import java.util.UUID;
import org.springframework.http.ContentDisposition;
import org.springframework.http.HttpHeaders;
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
    private static final String IDEMPOTENCY_KEY_HEADER = "Idempotency-Key";
    private static final String FILE_ID_PATH_VARIABLE = "fileId";

    private final NoteInlineImageService imageService;
    private final NoteImageReadService imageReadService;
    private final NoteAttachmentRequestMapper requestMapper;
    private final NoteRequestMapper noteRequestMapper;
    private final NoteResponseMapper responseMapper;

    @SuppressFBWarnings(
            value = "EI_EXPOSE_REP2",
            justification =
                    "The injected collaborators are private final Spring-managed dependencies.")
    public NoteInlineImageController(
            NoteInlineImageService imageService,
            NoteImageReadService imageReadService,
            NoteAttachmentRequestMapper requestMapper,
            NoteRequestMapper noteRequestMapper,
            NoteResponseMapper responseMapper) {
        this.imageService = imageService;
        this.imageReadService = imageReadService;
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
            @RequestHeader(name = IDEMPOTENCY_KEY_HEADER, required = false) String idempotencyKey,
            @RequestBody PrepareNoteFileRequest request) {
        UUID key = requestMapper.parseCanonicalUuid(idempotencyKey, IDEMPOTENCY_KEY_HEADER);
        return imageService.prepare(id, key, requestMapper.toDescriptor(request));
    }

    @PutMapping("/{id}/images/{fileId}/content")
    public NoteTransferResponse transfer(
            @PathVariable Long id, @PathVariable String fileId, HttpServletRequest request)
            throws IOException {
        UUID canonicalFileId = requestMapper.parseCanonicalUuid(fileId, FILE_ID_PATH_VARIABLE);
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
        return imageService.inspect(
                id, requestMapper.parseCanonicalUuid(fileId, FILE_ID_PATH_VARIABLE));
    }

    @GetMapping("/{id}/images/{fileId}/content")
    public void readOriginal(
            @PathVariable Long id, @PathVariable String fileId, HttpServletResponse response)
            throws IOException {
        try (var content =
                imageReadService.openOriginal(
                        id, requestMapper.parseCanonicalUuid(fileId, FILE_ID_PATH_VARIABLE))) {
            var metadata = content.metadata();
            response.setStatus(HttpServletResponse.SC_OK);
            response.setContentType(contentType(metadata.validatedFormat()));
            response.setContentLengthLong(metadata.sizeBytes());
            response.setHeader(
                    HttpHeaders.CONTENT_DISPOSITION,
                    ContentDisposition.inline()
                            .filename(metadata.originalFilename(), StandardCharsets.UTF_8)
                            .build()
                            .toString());
            response.setHeader("X-Content-Type-Options", "nosniff");
            response.setHeader(HttpHeaders.CACHE_CONTROL, "private, no-store");
            content.stream().transferTo(response.getOutputStream());
        }
    }

    @GetMapping("/{id}/images/{fileId}/thumbnail")
    public void readThumbnail(
            @PathVariable Long id, @PathVariable String fileId, HttpServletResponse response)
            throws IOException {
        byte[] content =
                imageReadService.generateThumbnail(
                        id, requestMapper.parseCanonicalUuid(fileId, FILE_ID_PATH_VARIABLE));
        response.setStatus(HttpServletResponse.SC_OK);
        response.setContentType(MediaType.IMAGE_PNG_VALUE);
        response.setContentLengthLong(content.length);
        response.setHeader(
                HttpHeaders.CONTENT_DISPOSITION,
                ContentDisposition.inline()
                        .filename("note-image-thumbnail.png", StandardCharsets.UTF_8)
                        .build()
                        .toString());
        response.setHeader("X-Content-Type-Options", "nosniff");
        response.setHeader(HttpHeaders.CACHE_CONTROL, "private, no-store");
        response.getOutputStream().write(content);
    }

    @PostMapping("/{id}/images/{fileId}/finalize")
    public NoteImageMutationResponse finalizeImage(
            @PathVariable Long id,
            @PathVariable String fileId,
            @RequestHeader(name = IDEMPOTENCY_KEY_HEADER, required = false) String idempotencyKey,
            @RequestHeader(name = "X-Expected-Version", required = false) String rawVersion,
            @RequestBody NoteImageMutationRequest request) {
        UUID operationId = requestMapper.parseCanonicalUuid(idempotencyKey, IDEMPOTENCY_KEY_HEADER);
        long expectedVersion = noteRequestMapper.parseExpectedVersionHeader(rawVersion);
        var result =
                imageService.finalizeImage(
                        id,
                        requestMapper.parseCanonicalUuid(fileId, FILE_ID_PATH_VARIABLE),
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
            @RequestHeader(name = IDEMPOTENCY_KEY_HEADER, required = false) String idempotencyKey,
            @RequestHeader(name = "X-Expected-Version", required = false) String rawVersion,
            @RequestBody NoteImageMutationRequest request) {
        UUID operationId = requestMapper.parseCanonicalUuid(idempotencyKey, IDEMPOTENCY_KEY_HEADER);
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

    private static String contentType(FileFormat format) {
        return switch (format) {
            case JPEG -> "image/jpeg";
            case PNG -> "image/png";
            case WEBP -> "image/webp";
            case GIF -> "image/gif";
            default ->
                    throw new FileOperationException(
                            FileOperationException.Reason.NOT_FOUND_OR_FORBIDDEN,
                            "The requested Note image was not found");
        };
    }
}
