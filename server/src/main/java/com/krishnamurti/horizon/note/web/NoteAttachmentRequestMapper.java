package com.krishnamurti.horizon.note.web;

import com.krishnamurti.horizon.file.api.FileOperationException;
import com.krishnamurti.horizon.file.api.model.FileDescriptor;
import java.util.Map;
import java.util.Set;
import java.util.UUID;
import org.springframework.stereotype.Component;
import tools.jackson.databind.JsonNode;

@Component
public class NoteAttachmentRequestMapper {

    private static final String FILENAME = "originalFilename";
    private static final String CONTENT_TYPE = "declaredContentType";
    private static final String SIZE = "expectedSize";
    private static final String SHA256 = "expectedSha256";
    private static final Set<String> DESCRIPTOR_FIELDS =
            Set.of(FILENAME, CONTENT_TYPE, SIZE, SHA256);
    private static final long MAXIMUM_FILE_SIZE_BYTES = 104_857_600L;

    public UUID parseCanonicalUuid(String value, String field) {
        if (value == null) fail(field, "A canonical UUID is required.");
        try {
            UUID key = UUID.fromString(value);
            if (!key.toString().equals(value)) fail(field, "Must be a canonical UUID.");
            return key;
        } catch (IllegalArgumentException exception) {
            throw new NoteRequestValidationException(field, "Must be a canonical UUID.");
        }
    }

    public FileDescriptor toDescriptor(PrepareNoteFileRequest request) {
        Map<String, JsonNode> fields = request.fields();
        fields.keySet().stream()
                .filter(field -> !DESCRIPTOR_FIELDS.contains(field))
                .findFirst()
                .ifPresent(field -> fail(field, "Field is not supported."));

        String filename = string(fields, FILENAME);
        String contentType = string(fields, CONTENT_TYPE);
        long size = positiveSize(fields.get(SIZE));
        String sha256 = string(fields, SHA256);
        validateFilename(filename);
        validateContentType(contentType);
        if (!sha256.matches("[0-9a-f]{64}")) {
            fail(SHA256, "Must be a lowercase 64-character SHA-256 digest.");
        }
        return new FileDescriptor(filename, contentType, size, sha256);
    }

    private long positiveSize(JsonNode value) {
        if (value == null
                || value.isNull()
                || !value.isIntegralNumber()
                || !value.canConvertToLong()) {
            fail(SIZE, "Must be a positive integer byte length.");
        }
        long size = value.longValue();
        if (size <= 0) fail(SIZE, "Must be a positive integer byte length.");
        if (size > MAXIMUM_FILE_SIZE_BYTES) {
            throw new FileOperationException(
                    FileOperationException.Reason.SIZE_LIMIT_EXCEEDED,
                    "File exceeds the maximum allowed size");
        }
        return size;
    }

    private String string(Map<String, JsonNode> fields, String name) {
        JsonNode value = fields.get(name);
        if (value == null || value.isNull() || !value.isString()) {
            fail(name, "Must be a non-empty string.");
        }
        return value.stringValue();
    }

    private void validateFilename(String value) {
        if (value.isBlank()
                || value.length() > 255
                || value.contains("/")
                || value.contains("\\")
                || value.chars().anyMatch(Character::isISOControl)) {
            fail(FILENAME, "Filename is invalid.");
        }
    }

    private void validateContentType(String value) {
        if (value.isBlank()
                || value.length() > 255
                || value.chars().anyMatch(Character::isISOControl)) {
            fail(CONTENT_TYPE, "Content type is invalid.");
        }
    }

    private void fail(String field, String message) {
        throw new NoteRequestValidationException(field, message);
    }
}
