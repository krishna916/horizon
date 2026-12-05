package com.krishnamurti.horizon.note.domain;

import static org.assertj.core.api.Assertions.assertThat;

import java.util.List;
import java.util.Map;
import java.util.UUID;
import org.junit.jupiter.api.Test;

class NoteImageReferencesTest {

    private static final UUID FIRST = UUID.fromString("550e8400-e29b-41d4-a716-446655440000");
    private static final UUID SECOND = UUID.fromString("6ba7b810-9dad-41d1-80b4-00c04fd430c8");

    @Test
    void countsRepeatedNestedReferencesAndTotalsEveryOccurrence() {
        Map<String, Object> table =
                node(
                        "table",
                        List.of(
                                node(
                                        "tableRow",
                                        List.of(node("tableCell", List.of(image(SECOND)))))));
        Map<String, Object> quote = node("blockquote", List.of(paragraph(), image(FIRST), table));
        Map<String, Object> document = NoteContentPolicy.validateAndCopy(doc(image(FIRST), quote));

        assertThat(NoteImageReferences.count(document))
                .containsExactlyInAnyOrderEntriesOf(Map.of(FIRST, 2, SECOND, 1));
        assertThat(NoteImageReferences.total(document)).isEqualTo(3);
    }

    @Test
    void nullAndImageFreeDocumentsHaveNoReferences() {
        Map<String, Object> emptyDocument = NoteContentPolicy.validateAndCopy(doc(paragraph()));

        assertThat(NoteImageReferences.count(null)).isEmpty();
        assertThat(NoteImageReferences.count(emptyDocument)).isEmpty();
        assertThat(NoteImageReferences.total(null)).isZero();
        assertThat(NoteImageReferences.total(emptyDocument)).isZero();
    }

    private static Map<String, Object> doc(Map<String, Object>... content) {
        return Map.of("type", "doc", "content", List.of(content));
    }

    private static Map<String, Object> paragraph(Map<String, Object>... content) {
        return node("paragraph", List.of(content));
    }

    private static Map<String, Object> image(UUID fileId) {
        return Map.of("type", "image", "attrs", Map.of("fileId", fileId.toString()));
    }

    private static Map<String, Object> node(String type, List<Map<String, Object>> content) {
        return Map.of("type", type, "content", content);
    }
}
