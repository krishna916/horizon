package com.krishnamurti.horizon.note.application;

import static org.assertj.core.api.Assertions.assertThat;

import com.krishnamurti.horizon.note.web.NoteExceptionHandler;
import java.net.URI;
import org.junit.jupiter.api.Test;
import org.springframework.http.HttpStatus;

class NoteImageThumbnailExceptionHandlerTest {

    private final NoteExceptionHandler handler = new NoteExceptionHandler();

    @Test
    void unavailableThumbnailReturnsUnprocessableEntity() {
        var response =
                handler.handleImageThumbnail(
                        new NoteImageThumbnailException(
                                NoteImageThumbnailException.Reason.UNAVAILABLE, "internal reason"));

        assertThat(response.getStatusCode()).isEqualTo(HttpStatus.UNPROCESSABLE_ENTITY);
        assertThat(response.getBody()).isNotNull();
        assertThat(response.getBody().getTitle()).isEqualTo("Image Thumbnail Unavailable");
        assertThat(response.getBody().getDetail()).isEqualTo("This image cannot be previewed.");
        assertThat(response.getBody().getInstance()).isEqualTo(URI.create("/api/v1/notes"));
    }

    @Test
    void saturatedThumbnailReturnsServiceUnavailable() {
        var response =
                handler.handleImageThumbnail(
                        new NoteImageThumbnailException(
                                NoteImageThumbnailException.Reason.SATURATED, "internal reason"));

        assertThat(response.getStatusCode()).isEqualTo(HttpStatus.SERVICE_UNAVAILABLE);
        assertThat(response.getBody()).isNotNull();
        assertThat(response.getBody().getDetail())
                .isEqualTo("Image thumbnail processing is temporarily unavailable.");
    }

    @Test
    void temporaryStorageFailureReturnsServiceUnavailable() {
        var response =
                handler.handleImageThumbnail(
                        new NoteImageThumbnailException(
                                NoteImageThumbnailException.Reason.TEMPORARY_STORAGE,
                                "internal reason"));

        assertThat(response.getStatusCode()).isEqualTo(HttpStatus.SERVICE_UNAVAILABLE);
        assertThat(response.getBody()).isNotNull();
        assertThat(response.getBody().getDetail())
                .isEqualTo("Image thumbnail processing is temporarily unavailable.");
    }
}
