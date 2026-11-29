package com.krishnamurti.horizon.note.application;

import static org.assertj.core.api.Assertions.assertThat;

import com.krishnamurti.horizon.note.domain.NoteCreationIntent;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import org.junit.jupiter.api.Test;

class NoteCreationFingerprintTest {

    @Test
    void normalizedTitleAndReorderedObjectKeysHaveTheSameFingerprint() {
        Map<String, Object> first =
                Map.of(
                        "type",
                        "doc",
                        "content",
                        List.of(Map.of("text", "body", "type", "paragraph")));
        Map<String, Object> reordered = new LinkedHashMap<>();
        reordered.put("content", List.of(Map.of("type", "paragraph", "text", "body")));
        reordered.put("type", "doc");

        assertThat(NoteCreationFingerprint.compute("  title  ", first))
                .isEqualTo(NoteCreationFingerprint.compute("title", reordered));
    }

    @Test
    void contentDifferencesChangeFingerprintAndArraysRemainOrdered() {
        Map<String, Object> first = Map.of("type", "doc", "content", List.of("one", "two"));
        Map<String, Object> reordered = Map.of("type", "doc", "content", List.of("two", "one"));

        assertThat(NoteCreationFingerprint.compute("title", first))
                .isNotEqualTo(NoteCreationFingerprint.compute("title", reordered));
        assertThat(NoteCreationFingerprint.compute("title", first))
                .isNotEqualTo(NoteCreationFingerprint.compute("other", first));
    }

    @Test
    void tagOrderDuplicatesAndNameCaseDoNotChangeFingerprint() {
        Map<String, Object> content = Map.of("type", "doc", "content", List.of());

        assertThat(
                        NoteCreationFingerprint.compute(
                                "title",
                                content,
                                List.of(
                                        new NoteTagSelection(null, "Work"),
                                        new NoteTagSelection(7L, null),
                                        new NoteTagSelection(null, "work"))))
                .isEqualTo(
                        NoteCreationFingerprint.compute(
                                "title",
                                content,
                                List.of(
                                        new NoteTagSelection(null, "WORK"),
                                        new NoteTagSelection(7L, null))));
        assertThat(NoteCreationFingerprint.compute("title", content, List.of()))
                .isEqualTo(NoteCreationFingerprint.compute("title", content, List.of()));
    }

    @Test
    void tagIdAndNameRepresentationsHaveDifferentFingerprints() {
        Map<String, Object> content = Map.of("type", "doc", "content", List.of());

        assertThat(
                        NoteCreationFingerprint.compute(
                                "title", content, List.of(new NoteTagSelection(7L, null))))
                .isNotEqualTo(
                        NoteCreationFingerprint.compute(
                                "title", content, List.of(new NoteTagSelection(null, "Work"))));
    }

    @Test
    void legacyTagFreeFingerprintMatchesPreTagSerialization() {
        assertThat(NoteCreationFingerprint.computeLegacyTagFree("Legacy", null))
                .isEqualTo("f55b01a3a649ab640d2e0fc71df17a141870eadda720e1b6b1e0f66b4186a82e");
        assertThat(NoteCreationFingerprint.compute("Legacy", null, List.of()))
                .isNotEqualTo(NoteCreationFingerprint.computeLegacyTagFree("Legacy", null));
    }

    @Test
    void fileFirstIntentIsFingerprintedWithoutChangingNormalFingerprints() {
        Map<String, Object> content = Map.of("type", "doc", "content", List.of("body"));
        List<NoteTagSelection> tags = List.of(new NoteTagSelection(null, "Work"));
        String normal = NoteCreationFingerprint.compute("Title", content, tags);
        String fileFirst =
                NoteCreationFingerprint.compute(
                        "Title", content, tags, NoteCreationIntent.FILE_FIRST);

        assertThat(NoteCreationFingerprint.compute("Title", content, tags)).isEqualTo(normal);
        assertThat(fileFirst).isNotEqualTo(normal);
        assertThat(
                        NoteCreationFingerprint.compute(
                                "Title", content, tags, NoteCreationIntent.FILE_FIRST))
                .isEqualTo(fileFirst);
    }
}
