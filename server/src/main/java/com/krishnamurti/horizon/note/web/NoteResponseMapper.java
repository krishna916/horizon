package com.krishnamurti.horizon.note.web;

import com.krishnamurti.horizon.note.application.NotePage;
import com.krishnamurti.horizon.note.domain.Note;
import com.krishnamurti.horizon.note.domain.NoteImageReferences;
import com.krishnamurti.horizon.note.domain.NotePreviewBuilder;
import com.krishnamurti.horizon.tag.api.TagReference;
import java.util.List;
import java.util.Map;
import org.springframework.stereotype.Component;

/** Maps Note application results into explicit public response DTOs. */
@Component
public class NoteResponseMapper {

    private final NotePreviewBuilder previewBuilder = new NotePreviewBuilder();

    public NoteDetailResponse toDetail(Note note) {
        return toDetail(note, List.of(), 0);
    }

    public NoteDetailResponse toDetail(Note note, List<TagReference> tags) {
        return toDetail(note, tags, 0);
    }

    public NoteDetailResponse toDetail(Note note, List<TagReference> tags, long attachmentCount) {
        Map<String, Object> content = note.getContent();
        return new NoteDetailResponse(
                note.getId(),
                note.getTitle(),
                content,
                note.getVersion(),
                attachmentCount,
                NoteImageReferences.total(content),
                note.isInbox(),
                note.getArchivedAt(),
                note.getCreatedAt(),
                note.getUpdatedAt(),
                tags.stream().map(NoteTagResponse::from).toList());
    }

    public NoteListResponse toList(NotePage page) {
        return toList(page, Map.of(), Map.of());
    }

    public NoteListResponse toList(NotePage page, Map<Long, List<TagReference>> tagsByNoteId) {
        return toList(page, tagsByNoteId, Map.of());
    }

    public NoteListResponse toList(
            NotePage page,
            Map<Long, List<TagReference>> tagsByNoteId,
            Map<Long, Long> attachmentCounts) {
        List<NoteSummaryResponse> items =
                page.items().stream()
                        .map(
                                note ->
                                        toSummary(
                                                note,
                                                tagsByNoteId.getOrDefault(note.getId(), List.of()),
                                                attachmentCounts.getOrDefault(note.getId(), 0L)))
                        .toList();
        return new NoteListResponse(
                items,
                page.page(),
                page.size(),
                page.hasNext(),
                new NoteCountsResponse(page.counts().active(), page.counts().archived()));
    }

    private NoteSummaryResponse toSummary(
            Note note, List<TagReference> tags, long attachmentCount) {
        Map<String, Object> content = note.getContent();
        return new NoteSummaryResponse(
                note.getId(),
                note.getTitle(),
                previewBuilder.build(content),
                note.getVersion(),
                attachmentCount,
                NoteImageReferences.total(content),
                note.isInbox(),
                note.getArchivedAt(),
                note.getCreatedAt(),
                note.getUpdatedAt(),
                tags.stream().map(NoteTagResponse::from).toList());
    }
}
