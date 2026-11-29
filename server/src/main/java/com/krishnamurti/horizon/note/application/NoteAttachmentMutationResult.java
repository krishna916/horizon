package com.krishnamurti.horizon.note.application;

import com.krishnamurti.horizon.note.domain.Note;
import com.krishnamurti.horizon.tag.api.TagReference;
import java.util.List;

/** Current Note data captured with an attachment mutation's database commit. */
public record NoteAttachmentMutationResult(
        Note note, List<TagReference> tags, long attachmentCount) {

    public NoteAttachmentMutationResult {
        tags = List.copyOf(tags);
    }
}
