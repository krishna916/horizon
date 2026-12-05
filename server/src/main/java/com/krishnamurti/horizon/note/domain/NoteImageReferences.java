package com.krishnamurti.horizon.note.domain;

import java.util.ArrayDeque;
import java.util.Collections;
import java.util.Deque;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.UUID;

/** Derives inline-image occurrence counts from a validated Note document. */
public final class NoteImageReferences {

    private NoteImageReferences() {}

    /** Returns the number of occurrences of each File ID in a validated document. */
    public static Map<UUID, Integer> count(Map<String, Object> validatedDocument) {
        if (validatedDocument == null) return Map.of();

        Map<UUID, Integer> counts = new LinkedHashMap<>();
        Deque<Object> pending = new ArrayDeque<>();
        pending.push(validatedDocument);
        while (!pending.isEmpty()) {
            Map<?, ?> node = (Map<?, ?>) pending.pop();
            if ("image".equals(node.get("type"))) {
                Map<?, ?> attrs = (Map<?, ?>) node.get("attrs");
                UUID fileId = UUID.fromString((String) attrs.get("fileId"));
                counts.merge(fileId, 1, Integer::sum);
            }
            Object value = node.get("content");
            if (value instanceof List<?> children) {
                for (int index = children.size() - 1; index >= 0; index--) {
                    pending.push(children.get(index));
                }
            }
        }
        return Collections.unmodifiableMap(counts);
    }

    /** Returns the total number of image node occurrences in a validated document. */
    public static int total(Map<String, Object> validatedDocument) {
        return count(validatedDocument).values().stream().mapToInt(Integer::intValue).sum();
    }
}
