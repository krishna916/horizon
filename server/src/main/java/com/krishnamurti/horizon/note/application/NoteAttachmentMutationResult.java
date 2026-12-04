package com.krishnamurti.horizon.note.application;

import com.krishnamurti.horizon.note.domain.Note;
import com.krishnamurti.horizon.tag.api.TagReference;
import edu.umd.cs.findbugs.annotations.SuppressFBWarnings;
import java.util.List;

/** Current Note data captured with an attachment mutation's database commit. */
public record NoteAttachmentMutationResult(
        Note note, List<TagReference> tags, long attachmentCount) {

    @SuppressFBWarnings(
            value = "EI_EXPOSE_REP2",
            justification =
                    "The managed Note aggregate is intentionally carried to the HTTP adapter for"
                            + " response mapping.")
    public NoteAttachmentMutationResult {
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
