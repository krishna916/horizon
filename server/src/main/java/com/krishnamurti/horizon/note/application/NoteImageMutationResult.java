package com.krishnamurti.horizon.note.application;

import com.krishnamurti.horizon.note.domain.Note;
import com.krishnamurti.horizon.tag.api.TagReference;
import edu.umd.cs.findbugs.annotations.SuppressFBWarnings;
import java.util.List;

/** Current Note data captured with a durable inline image mutation receipt. */
public record NoteImageMutationResult(
        long committedVersion, Note note, List<TagReference> tags, long attachmentCount) {

    @SuppressFBWarnings(
            value = "EI_EXPOSE_REP2",
            justification =
                    "The managed Note aggregate is intentionally carried to the HTTP adapter for"
                            + " response mapping.")
    public NoteImageMutationResult {
        tags = List.copyOf(tags);
    }

    @SuppressFBWarnings(
            value = "EI_EXPOSE_REP",
            justification =
                    "The managed Note aggregate is intentionally carried to the HTTP adapter for"
                            + " response mapping.")
    @Override
    public Note note() {
        return note;
    }
}
