package com.krishnamurti.horizon.note.web;

import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.ArgumentMatchers.eq;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.when;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.content;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

import ch.qos.logback.classic.Level;
import ch.qos.logback.classic.Logger;
import ch.qos.logback.classic.spi.ILoggingEvent;
import ch.qos.logback.core.read.ListAppender;
import com.krishnamurti.horizon.file.api.model.FileContent;
import com.krishnamurti.horizon.file.api.model.FileFormat;
import com.krishnamurti.horizon.file.api.model.FileMetadata;
import com.krishnamurti.horizon.note.application.NoteAttachmentService;
import jakarta.servlet.ServletOutputStream;
import jakarta.servlet.WriteListener;
import jakarta.servlet.http.HttpServletResponse;
import jakarta.servlet.http.HttpServletResponseWrapper;
import java.io.ByteArrayInputStream;
import java.io.IOException;
import java.io.InputStream;
import java.util.UUID;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.slf4j.LoggerFactory;
import org.springframework.http.MediaType;
import org.springframework.mock.web.MockHttpServletResponse;
import org.springframework.test.web.servlet.MockMvc;
import org.springframework.test.web.servlet.setup.MockMvcBuilders;

class NoteAttachmentControllerStreamingTest {

    private static final UUID FILE_ID = UUID.fromString("488aee42-c020-43b5-8d04-a7514dd1027c");
    private static final FileMetadata METADATA =
            new FileMetadata("stream.png", "image/png", FileFormat.PNG, 5, "sha256");

    private NoteAttachmentService attachmentService;
    private NoteAttachmentController controller;
    private MockMvc mockMvc;
    private final Logger controllerLogger =
            (Logger) LoggerFactory.getLogger(NoteAttachmentController.class);
    private Level previousLogLevel;
    private final ListAppender<ILoggingEvent> logAppender = new ListAppender<>();

    @BeforeEach
    void setUp() {
        previousLogLevel = controllerLogger.getLevel();
        controllerLogger.setLevel(Level.DEBUG);
        logAppender.start();
        controllerLogger.addAppender(logAppender);
        attachmentService = mock(NoteAttachmentService.class);
        controller =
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

    @AfterEach
    void removeLogAppender() {
        controllerLogger.detachAppender(logAppender);
        logAppender.stop();
        controllerLogger.setLevel(previousLogLevel);
    }

    @Test
    void providerReadFailureBeforeCommitReturnsExistingStorageUnavailableProblem()
            throws Exception {
        when(attachmentService.openPreview(eq(10L), eq(FILE_ID)))
                .thenReturn(new FileContent(METADATA, failingStream("provider read secret")));

        mockMvc.perform(get("/api/v1/notes/10/files/{fileId}/preview", FILE_ID))
                .andExpect(status().isServiceUnavailable())
                .andExpect(content().contentTypeCompatibleWith(MediaType.APPLICATION_PROBLEM_JSON))
                .andExpect(jsonPath("$.title").value("Attachment Request Failed"))
                .andExpect(
                        jsonPath("$.detail")
                                .value("Attachment storage is temporarily unavailable."))
                .andExpect(jsonPath("$.status").value(503))
                .andExpect(jsonPath("$.code").doesNotExist())
                .andExpect(
                        content()
                                .string(
                                        org.hamcrest.Matchers.not(
                                                org.hamcrest.Matchers.containsString(
                                                        "provider read secret"))));

        assertThat(logAppender.list)
                .anySatisfy(
                        event -> {
                            assertThat(event.getLevel()).isEqualTo(Level.WARN);
                            assertThat(event.getFormattedMessage())
                                    .contains("noteId=10", "fileId=" + FILE_ID, "IOException")
                                    .doesNotContain("provider read secret");
                        });
    }

    @Test
    void providerReadFailureAfterCommitLeavesOnlyTruncatedBytesAndNoProblemBody() throws Exception {
        when(attachmentService.openDownload(eq(10L), eq(FILE_ID)))
                .thenReturn(new FileContent(METADATA, failingAfterBytes(new byte[] {1, 2, 3})));
        MockHttpServletResponse delegate = new MockHttpServletResponse();
        CommitOnFirstWriteResponse response = new CommitOnFirstWriteResponse(delegate);

        controller.download("10", FILE_ID.toString(), response);

        assertThat(response.isCommitted()).isTrue();
        assertThat(delegate.getStatus()).isEqualTo(200);
        assertThat(delegate.getContentAsByteArray()).containsExactly(1, 2, 3);
        assertThat(delegate.getContentAsString()).doesNotContain("temporarily unavailable");
        assertThat(logAppender.list)
                .anySatisfy(
                        event -> {
                            assertThat(event.getLevel()).isEqualTo(Level.WARN);
                            assertThat(event.getFormattedMessage())
                                    .contains("noteId=10", "fileId=" + FILE_ID, "IOException")
                                    .doesNotContain("provider stream secret");
                        });
    }

    @Test
    void responseWriteFailureFromClientDisconnectDoesNotWriteAStorageProblem() throws Exception {
        when(attachmentService.openDownload(eq(10L), eq(FILE_ID)))
                .thenReturn(
                        new FileContent(
                                METADATA, new ByteArrayInputStream(new byte[] {1, 2, 3, 4, 5})));
        MockHttpServletResponse delegate = new MockHttpServletResponse();
        HttpServletResponse response = new ClientDisconnectResponse(delegate);

        controller.download("10", FILE_ID.toString(), response);

        assertThat(delegate.getStatus()).isEqualTo(200);
        assertThat(delegate.getContentAsByteArray()).isEmpty();
        assertThat(logAppender.list)
                .anySatisfy(
                        event -> {
                            assertThat(event.getLevel()).isEqualTo(Level.DEBUG);
                            assertThat(event.getFormattedMessage())
                                    .contains("noteId=10", "fileId=" + FILE_ID)
                                    .doesNotContain("Broken pipe");
                        });
    }

    private static InputStream failingStream(String message) {
        return new InputStream() {
            @Override
            public int read() throws IOException {
                throw new IOException(message);
            }

            @Override
            public int read(byte[] bytes, int offset, int length) throws IOException {
                throw new IOException(message);
            }
        };
    }

    private static InputStream failingAfterBytes(byte[] prefix) {
        return new InputStream() {
            private boolean returnedPrefix;

            @Override
            public int read() throws IOException {
                throw new IOException("provider stream secret");
            }

            @Override
            public int read(byte[] bytes, int offset, int length) throws IOException {
                if (returnedPrefix) throw new IOException("provider stream secret");
                System.arraycopy(prefix, 0, bytes, offset, prefix.length);
                returnedPrefix = true;
                return prefix.length;
            }
        };
    }

    private static final class CommitOnFirstWriteResponse extends HttpServletResponseWrapper {

        private boolean committed;

        private CommitOnFirstWriteResponse(HttpServletResponse response) {
            super(response);
        }

        @Override
        public boolean isCommitted() {
            return committed || super.isCommitted();
        }

        @Override
        public ServletOutputStream getOutputStream() throws IOException {
            ServletOutputStream delegate = super.getOutputStream();
            return new ServletOutputStream() {
                @Override
                public boolean isReady() {
                    return true;
                }

                @Override
                public void setWriteListener(WriteListener writeListener) {
                    throw new UnsupportedOperationException();
                }

                @Override
                public void write(int value) throws IOException {
                    delegate.write(value);
                    committed = true;
                }

                @Override
                public void write(byte[] bytes, int offset, int length) throws IOException {
                    delegate.write(bytes, offset, length);
                    if (length > 0) committed = true;
                }
            };
        }
    }

    private static final class ClientDisconnectResponse extends HttpServletResponseWrapper {

        private ClientDisconnectResponse(HttpServletResponse response) {
            super(response);
        }

        @Override
        public ServletOutputStream getOutputStream() {
            return new ServletOutputStream() {
                @Override
                public boolean isReady() {
                    return true;
                }

                @Override
                public void setWriteListener(WriteListener writeListener) {
                    throw new UnsupportedOperationException();
                }

                @Override
                public void write(int value) throws IOException {
                    throw new IOException("Broken pipe");
                }

                @Override
                public void write(byte[] bytes, int offset, int length) throws IOException {
                    throw new IOException("Broken pipe");
                }
            };
        }
    }
}
