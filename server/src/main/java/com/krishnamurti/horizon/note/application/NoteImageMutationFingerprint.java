package com.krishnamurti.horizon.note.application;

import com.fasterxml.jackson.core.JsonProcessingException;
import com.fasterxml.jackson.databind.ObjectMapper;
import com.krishnamurti.horizon.note.domain.NoteContentPolicy;
import java.security.MessageDigest;
import java.security.NoSuchAlgorithmException;
import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.TreeMap;
import java.util.UUID;

/** Computes stable request digests for exactly-once inline image mutations. */
public final class NoteImageMutationFingerprint {

    private static final ObjectMapper OBJECT_MAPPER = new ObjectMapper();

    private NoteImageMutationFingerprint() {}

    public static String compute(
            String kind,
            Long noteId,
            UUID targetFileId,
            long expectedVersion,
            Map<String, Object> validatedCanonicalContent) {
        validateInputs(kind, noteId, targetFileId, expectedVersion);

        Map<String, Object> request = new LinkedHashMap<>();
        request.put("kind", kind);
        request.put("noteId", noteId);
        request.put("fileId", targetFileId == null ? null : targetFileId.toString());
        request.put("expectedVersion", expectedVersion);
        request.put(
                "content",
                canonicalize(NoteContentPolicy.validateAndCopy(validatedCanonicalContent)));
        return hash(request);
    }

    private static void validateInputs(
            String kind, Long noteId, UUID targetFileId, long expectedVersion) {
        if (!"FINALIZE".equals(kind) && !"REMOVE".equals(kind)) {
            throw new IllegalArgumentException("unsupported image mutation kind");
        }
        if (noteId == null || noteId <= 0) {
            throw new IllegalArgumentException("noteId must be positive");
        }
        if ("FINALIZE".equals(kind) != (targetFileId != null)) {
            throw new IllegalArgumentException("image mutation target does not match its kind");
        }
        if (expectedVersion < 0) {
            throw new IllegalArgumentException("expectedVersion must not be negative");
        }
    }

    private static String hash(Map<String, Object> request) {
        try {
            byte[] digest =
                    MessageDigest.getInstance("SHA-256")
                            .digest(OBJECT_MAPPER.writeValueAsBytes(request));
            return java.util.HexFormat.of().formatHex(digest);
        } catch (JsonProcessingException exception) {
            throw new IllegalArgumentException(
                    "Note image mutation content must be JSON serializable", exception);
        } catch (NoSuchAlgorithmException exception) {
            throw new IllegalStateException("SHA-256 is unavailable", exception);
        }
    }

    private static Object canonicalize(Object value) {
        if (value instanceof Map<?, ?> map) {
            Map<String, Object> sorted = new TreeMap<>();
            map.forEach(
                    (key, nested) -> {
                        if (!(key instanceof String stringKey)) {
                            throw new IllegalArgumentException(
                                    "Note image mutation object keys must be strings");
                        }
                        sorted.put(stringKey, canonicalize(nested));
                    });
            return sorted;
        }
        if (value instanceof List<?> list) {
            List<Object> canonical = new ArrayList<>(list.size());
            list.forEach(item -> canonical.add(canonicalize(item)));
            return canonical;
        }
        return value;
    }
}
