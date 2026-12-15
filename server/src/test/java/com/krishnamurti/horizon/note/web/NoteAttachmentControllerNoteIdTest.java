package com.krishnamurti.horizon.note.web;

import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.anyLong;
import static org.mockito.ArgumentMatchers.eq;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;

import com.krishnamurti.horizon.file.api.FileOperationException;
import com.krishnamurti.horizon.file.api.model.FileContent;
import com.krishnamurti.horizon.file.api.model.FileFormat;
import com.krishnamurti.horizon.file.api.model.FileMetadata;
import com.krishnamurti.horizon.note.application.NoteAttachmentService;
import java.io.ByteArrayInputStream;
import java.util.UUID;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.ValueSource;
import org.springframework.test.web.servlet.MockMvc;
import org.springframework.test.web.servlet.MvcResult;
import org.springframework.test.web.servlet.setup.MockMvcBuilders;

class NoteAttachmentControllerNoteIdTest {

    private static final UUID FILE_ID = UUID.fromString("488aee42-c020-43b5-8d04-a7514dd1027c");
    private static final byte[] ORIGINAL_BYTES = {1, 2, 3, 4, 5};
    private static final FileMetadata METADATA =
            new FileMetadata("stream.png", "image/png", FileFormat.PNG, 5, "sha256");

    private NoteAttachmentService attachmentService;
    private MockMvc mockMvc;

    @BeforeEach
    void setUp() {
        attachmentService = mock(NoteAttachmentService.class);
        when(attachmentService.openPreview(anyLong(), any(UUID.class)))
                .thenThrow(
                        new FileOperationException(
                                FileOperationException.Reason.NOT_FOUND_OR_FORBIDDEN, "not found"));
        when(attachmentService.openDownload(anyLong(), any(UUID.class)))
                .thenThrow(
                        new FileOperationException(
                                FileOperationException.Reason.NOT_FOUND_OR_FORBIDDEN, "not found"));
        NoteAttachmentController controller =
                new NoteAttachmentController(
                        attachmentService,
                        new NoteAttachmentRequestMapper(),
                        mock(NoteRequestMapper.class),
                        mock(NoteResponseMapper.class));
        mockMvc =
                MockMvcBuilders.standaloneSetup(controller)
                        .setControllerAdvice(new NoteExceptionHandler())
                        .build();
    }

    @ParameterizedTest
    @ValueSource(strings = {"0x10", "abc"})
    void previewAndDownloadReturnTheSameValidationProblemForNonDecimalIds(String noteId)
            throws Exception {
        MvcResult preview =
                mockMvc.perform(get("/api/v1/notes/{id}/files/{fileId}/preview", noteId, FILE_ID))
                        .andReturn();
        MvcResult download =
                mockMvc.perform(get("/api/v1/notes/{id}/files/{fileId}/download", noteId, FILE_ID))
                        .andReturn();

        assertThat(preview.getResponse().getStatus()).isEqualTo(400);
        assertThat(download.getResponse().getStatus()).isEqualTo(400);
        assertThat(download.getResponse().getContentAsString())
                .isEqualTo(preview.getResponse().getContentAsString());
        assertThat(preview.getResponse().getContentAsString())
                .contains("Validation Failed", "Must be a 64-bit integer.");
    }

    @Test
    void plainDecimalIdsIncludingLeadingZeroesUseDecimalValueOnBothEndpoints() throws Exception {
        when(attachmentService.openPreview(eq(10L), eq(FILE_ID)))
                .thenAnswer(ignored -> healthyContent());
        when(attachmentService.openDownload(eq(10L), eq(FILE_ID)))
                .thenAnswer(ignored -> healthyContent());

        for (String noteId : new String[] {"10", "010"}) {
            MvcResult preview =
                    mockMvc.perform(
                                    get(
                                            "/api/v1/notes/{id}/files/{fileId}/preview",
                                            noteId,
                                            FILE_ID))
                            .andReturn();
            MvcResult download =
                    mockMvc.perform(
                                    get(
                                            "/api/v1/notes/{id}/files/{fileId}/download",
                                            noteId,
                                            FILE_ID))
                            .andReturn();

            assertThat(preview.getResponse().getStatus()).isEqualTo(200);
            assertThat(download.getResponse().getStatus()).isEqualTo(200);
            assertThat(preview.getResponse().getContentAsByteArray())
                    .containsExactly(ORIGINAL_BYTES);
            assertThat(download.getResponse().getContentAsByteArray())
                    .containsExactly(ORIGINAL_BYTES);
        }

        verify(attachmentService, org.mockito.Mockito.times(2)).openPreview(10L, FILE_ID);
        verify(attachmentService, org.mockito.Mockito.times(2)).openDownload(10L, FILE_ID);
    }

    private static FileContent healthyContent() {
        return new FileContent(METADATA, new ByteArrayInputStream(ORIGINAL_BYTES));
    }
}
