package com.krishnamurti.horizon.note.application;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.UUID;
import org.junit.jupiter.api.Test;

class NoteImageMutationFingerprintTest {

    private static final UUID FILE_ID = UUID.fromString("550e8400-e29b-41d4-a716-446655440000");
    private static final UUID OTHER_FILE_ID =
            UUID.fromString("6ba7b810-9dad-41d1-80b4-00c04fd430c8");

    @Test
    void fingerprintIsStableForObjectKeyOrderAndProducesSha256Hex() {
        String first =
                NoteImageMutationFingerprint.compute(
                        "FINALIZE", 41L, FILE_ID, 2L, imageDocument(false));
        String reordered =
                NoteImageMutationFingerprint.compute(
                        "FINALIZE", 41L, FILE_ID, 2L, imageDocument(true));

        assertThat(first).isEqualTo(reordered).matches("[0-9a-f]{64}");
    }

    @Test
    void fingerprintChangesForEveryBoundInputAndPreservesArrayOrder() {
        String original =
                NoteImageMutationFingerprint.compute(
                        "FINALIZE", 41L, FILE_ID, 2L, imageDocument(false));

        assertThat(
                        NoteImageMutationFingerprint.compute(
                                "REMOVE", 41L, null, 2L, imageDocument(false)))
                .isNotEqualTo(original);
        assertThat(
                        NoteImageMutationFingerprint.compute(
                                "FINALIZE", 42L, FILE_ID, 2L, imageDocument(false)))
                .isNotEqualTo(original);
        assertThat(
                        NoteImageMutationFingerprint.compute(
                                "FINALIZE", 41L, OTHER_FILE_ID, 2L, imageDocument(false)))
                .isNotEqualTo(original);
        assertThat(
                        NoteImageMutationFingerprint.compute(
                                "FINALIZE", 41L, FILE_ID, 3L, imageDocument(false)))
                .isNotEqualTo(original);
        assertThat(
                        NoteImageMutationFingerprint.compute(
                                "FINALIZE", 41L, FILE_ID, 2L, imageDocumentWithAlt("changed")))
                .isNotEqualTo(original);
        assertThat(
                        NoteImageMutationFingerprint.compute(
                                "FINALIZE", 41L, FILE_ID, 2L, orderedDocument(false)))
                .isNotEqualTo(
                        NoteImageMutationFingerprint.compute(
                                "FINALIZE", 41L, FILE_ID, 2L, orderedDocument(true)));
    }

    @Test
    void fingerprintRequiresOperationSpecificTargetShapeAndNonnegativeVersion() {
        assertThatThrownBy(
                        () ->
                                NoteImageMutationFingerprint.compute(
                                        "OTHER", 41L, FILE_ID, 2L, imageDocument(false)))
                .isInstanceOf(IllegalArgumentException.class);
        assertThatThrownBy(
                        () ->
                                NoteImageMutationFingerprint.compute(
                                        "FINALIZE", 41L, null, 2L, imageDocument(false)))
                .isInstanceOf(IllegalArgumentException.class);
        assertThatThrownBy(
                        () ->
                                NoteImageMutationFingerprint.compute(
                                        "REMOVE", 41L, FILE_ID, 2L, imageDocument(false)))
                .isInstanceOf(IllegalArgumentException.class);
        assertThatThrownBy(
                        () ->
                                NoteImageMutationFingerprint.compute(
                                        "REMOVE", 41L, null, -1L, imageDocument(false)))
                .isInstanceOf(IllegalArgumentException.class);
    }

    private static Map<String, Object> imageDocument(boolean reverseKeys) {
        Map<String, Object> attrs = new LinkedHashMap<>();
        if (reverseKeys) {
            attrs.put("alt", "Garden");
            attrs.put("fileId", FILE_ID.toString());
        } else {
            attrs.put("fileId", FILE_ID.toString());
            attrs.put("alt", "Garden");
        }
        Map<String, Object> image = new LinkedHashMap<>();
        if (reverseKeys) {
            image.put("attrs", attrs);
            image.put("type", "image");
        } else {
            image.put("type", "image");
            image.put("attrs", attrs);
        }
        return Map.of("type", "doc", "content", List.of(image));
    }

    private static Map<String, Object> imageDocumentWithAlt(String alt) {
        return Map.of(
                "type",
                "doc",
                "content",
                List.of(
                        Map.of(
                                "type",
                                "image",
                                "attrs",
                                Map.of("fileId", FILE_ID.toString(), "alt", alt))));
    }

    private static Map<String, Object> orderedDocument(boolean reverse) {
        List<Map<String, Object>> blocks =
                new ArrayList<>(
                        List.of(
                                Map.of(
                                        "type",
                                        "image",
                                        "attrs",
                                        Map.of("fileId", FILE_ID.toString())),
                                Map.of(
                                        "type",
                                        "image",
                                        "attrs",
                                        Map.of("fileId", OTHER_FILE_ID.toString()))));
        if (reverse) java.util.Collections.reverse(blocks);
        return Map.of("type", "doc", "content", blocks);
    }
}
