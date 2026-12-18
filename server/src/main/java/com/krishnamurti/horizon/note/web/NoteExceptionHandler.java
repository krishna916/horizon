package com.krishnamurti.horizon.note.web;

import com.krishnamurti.horizon.file.api.FileOperationException;
import com.krishnamurti.horizon.note.application.InvalidNoteTagReferenceException;
import com.krishnamurti.horizon.note.application.NoteAttachmentPreviewException;
import com.krishnamurti.horizon.note.application.NoteCreationConflictException;
import com.krishnamurti.horizon.note.application.NoteImageReferenceConflictException;
import com.krishnamurti.horizon.note.application.NoteImageThumbnailException;
import com.krishnamurti.horizon.note.application.NoteNotFoundException;
import com.krishnamurti.horizon.note.application.NoteVersionConflictException;
import com.krishnamurti.horizon.note.domain.InvalidNoteException;
import com.krishnamurti.horizon.tag.api.InvalidTagNameException;
import java.net.URI;
import java.util.Map;
import org.springframework.core.Ordered;
import org.springframework.core.annotation.Order;
import org.springframework.http.HttpStatus;
import org.springframework.http.ProblemDetail;
import org.springframework.http.ResponseEntity;
import org.springframework.http.converter.HttpMessageNotReadableException;
import org.springframework.web.bind.annotation.ExceptionHandler;
import org.springframework.web.bind.annotation.ResponseStatus;
import org.springframework.web.bind.annotation.RestControllerAdvice;

/** Note-specific RFC 9457 Problem Details for validation, conflicts, and owner-safe reads. */
@RestControllerAdvice(
        assignableTypes = {
            NoteController.class,
            NoteAttachmentController.class,
            NoteInlineImageController.class
        })
@Order(Ordered.HIGHEST_PRECEDENCE)
public class NoteExceptionHandler {

    private static final String NOTES_PATH = "/api/v1/notes";

    @ExceptionHandler(NoteNotFoundException.class)
    @ResponseStatus(HttpStatus.NOT_FOUND)
    public ProblemDetail handleNotFound(NoteNotFoundException exception) {
        ProblemDetail detail = ProblemDetail.forStatus(HttpStatus.NOT_FOUND);
        detail.setTitle("Note Not Found");
        detail.setDetail("The requested Note was not found.");
        detail.setInstance(URI.create(NOTES_PATH));
        return detail;
    }

    @ExceptionHandler({
        NoteCreationConflictException.class,
        NoteImageReferenceConflictException.class,
        NoteVersionConflictException.class
    })
    @ResponseStatus(HttpStatus.CONFLICT)
    public ProblemDetail handleConflict(RuntimeException exception) {
        ProblemDetail detail = ProblemDetail.forStatus(HttpStatus.CONFLICT);
        detail.setTitle("Note Conflict");
        detail.setDetail("The Note request conflicts with the current state.");
        detail.setInstance(URI.create(NOTES_PATH));
        return detail;
    }

    @ExceptionHandler(FileOperationException.class)
    public ResponseEntity<ProblemDetail> handleFileOperation(FileOperationException exception) {
        HttpStatus status =
                switch (exception.reason()) {
                    case NOT_FOUND_OR_FORBIDDEN, CONTENT_UNAVAILABLE -> HttpStatus.NOT_FOUND;
                    case CONFLICT -> HttpStatus.CONFLICT;
                    case INVALID_METADATA, INVALID_CONTENT -> HttpStatus.BAD_REQUEST;
                    case SIZE_LIMIT_EXCEEDED -> HttpStatus.PAYLOAD_TOO_LARGE;
                    case UNSUPPORTED_FORMAT -> HttpStatus.UNSUPPORTED_MEDIA_TYPE;
                    case STORAGE_UNAVAILABLE -> HttpStatus.SERVICE_UNAVAILABLE;
                };
        ProblemDetail detail = ProblemDetail.forStatus(status);
        detail.setTitle("Attachment Request Failed");
        detail.setDetail(
                switch (status) {
                    case NOT_FOUND -> "The requested Note attachment was not found.";
                    case CONFLICT -> "The attachment request conflicts with its current state.";
                    case BAD_REQUEST ->
                            "The attachment request contains invalid metadata or content.";
                    case PAYLOAD_TOO_LARGE -> "The attachment exceeds the maximum allowed size.";
                    case UNSUPPORTED_MEDIA_TYPE -> "The attachment format is not supported.";
                    default -> "Attachment storage is temporarily unavailable.";
                });
        detail.setInstance(URI.create(NOTES_PATH));
        return ResponseEntity.status(status).body(detail);
    }

    @ExceptionHandler(NoteAttachmentPreviewException.class)
    public ResponseEntity<ProblemDetail> handleAttachmentPreview(
            NoteAttachmentPreviewException exception) {
        ProblemDetail detail = ProblemDetail.forStatus(HttpStatus.UNPROCESSABLE_ENTITY);
        detail.setTitle("Attachment Preview Unavailable");
        detail.setDetail("Attachment preview unavailable.");
        detail.setInstance(URI.create(NOTES_PATH));
        detail.setProperty("code", exception.reason().name());
        return ResponseEntity.unprocessableEntity().body(detail);
    }

    @ExceptionHandler(NoteImageThumbnailException.class)
    public ResponseEntity<ProblemDetail> handleImageThumbnail(
            NoteImageThumbnailException exception) {
        HttpStatus status =
                exception.reason() == NoteImageThumbnailException.Reason.SATURATED
                                || exception.reason()
                                        == NoteImageThumbnailException.Reason.TEMPORARY_STORAGE
                        ? HttpStatus.SERVICE_UNAVAILABLE
                        : HttpStatus.UNPROCESSABLE_ENTITY;
        ProblemDetail detail = ProblemDetail.forStatus(status);
        detail.setTitle("Image Thumbnail Unavailable");
        detail.setDetail(
                status == HttpStatus.SERVICE_UNAVAILABLE
                        ? "Image thumbnail processing is temporarily unavailable."
                        : "This image cannot be previewed.");
        detail.setInstance(URI.create(NOTES_PATH));
        return ResponseEntity.status(status).body(detail);
    }

    @ExceptionHandler(NoteRequestValidationException.class)
    @ResponseStatus(HttpStatus.BAD_REQUEST)
    public ProblemDetail handleInvalidRequest(NoteRequestValidationException exception) {
        return validationFailure(exception.getField(), exception.getMessage());
    }

    @ExceptionHandler({InvalidNoteTagReferenceException.class, InvalidTagNameException.class})
    @ResponseStatus(HttpStatus.BAD_REQUEST)
    public ProblemDetail handleInvalidTagReference(RuntimeException exception) {
        return validationFailure("tags", "One or more Tag references are invalid.");
    }

    @ExceptionHandler(InvalidNoteException.class)
    @ResponseStatus(HttpStatus.BAD_REQUEST)
    public ProblemDetail handleInvalidNote(InvalidNoteException exception) {
        return validationFailure(exception.getField(), exception.getMessage());
    }

    @ExceptionHandler(NoteRequestBodyLimitAdvice.NoteRequestBodyTooLargeException.class)
    public ProblemDetail handleOversizedBody(
            NoteRequestBodyLimitAdvice.NoteRequestBodyTooLargeException exception) {
        return oversizedBodyProblem();
    }

    @ExceptionHandler(HttpMessageNotReadableException.class)
    @ResponseStatus(HttpStatus.BAD_REQUEST)
    public ProblemDetail handleUnreadableBody(HttpMessageNotReadableException exception) {
        Throwable cause = exception;
        while (cause != null) {
            if (cause instanceof NoteRequestBodyLimitAdvice.NoteRequestBodyTooLargeException)
                return oversizedBodyProblem();
            cause = cause.getCause();
        }
        return validationFailure("body", "The Note request body is invalid.");
    }

    private ProblemDetail oversizedBodyProblem() {
        ProblemDetail detail = ProblemDetail.forStatus(HttpStatus.PAYLOAD_TOO_LARGE);
        detail.setTitle("Note Request Too Large");
        detail.setDetail("The Note request body exceeds the maximum allowed size.");
        detail.setInstance(URI.create(NOTES_PATH));
        return detail;
    }

    private ProblemDetail validationFailure(String field, String message) {
        ProblemDetail detail = ProblemDetail.forStatus(HttpStatus.BAD_REQUEST);
        detail.setTitle("Validation Failed");
        detail.setDetail("The Note request contains invalid fields.");
        detail.setInstance(URI.create(NOTES_PATH));
        detail.setProperty("errors", Map.of(field, message));
        return detail;
    }
}
