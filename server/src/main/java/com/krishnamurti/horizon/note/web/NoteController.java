package com.krishnamurti.horizon.note.web;

import com.krishnamurti.horizon.note.application.IdempotentNoteCreationService;
import com.krishnamurti.horizon.note.application.NoteCommandService;
import com.krishnamurti.horizon.note.application.NoteQueryService;
import com.krishnamurti.horizon.note.domain.Note;
import com.krishnamurti.horizon.shared.domain.BaseEntity;
import com.krishnamurti.horizon.tag.api.TagReference;
import java.net.URI;
import java.util.List;
import org.springframework.http.ResponseEntity;
import org.springframework.web.bind.annotation.DeleteMapping;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PatchMapping;
import org.springframework.web.bind.annotation.PathVariable;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RequestHeader;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RequestParam;
import org.springframework.web.bind.annotation.RestController;

/** Thin HTTP adapter for authenticated Notes core operations. */
@RestController
@RequestMapping("/api/v1/notes")
public class NoteController {

    private final IdempotentNoteCreationService creationService;
    private final NoteQueryService queryService;
    private final NoteCommandService commandService;
    private final NoteRequestMapper requestMapper;
    private final NoteResponseMapper responseMapper;

    public NoteController(
            IdempotentNoteCreationService creationService,
            NoteQueryService queryService,
            NoteCommandService commandService,
            NoteRequestMapper requestMapper,
            NoteResponseMapper responseMapper) {
        this.creationService = creationService;
        this.queryService = queryService;
        this.commandService = commandService;
        this.requestMapper = requestMapper;
        this.responseMapper = responseMapper;
    }

    @PostMapping
    public ResponseEntity<NoteDetailResponse> create(
            @RequestHeader(name = "Idempotency-Key", required = false) String idempotencyKey,
            @RequestBody CreateNoteRequest request) {
        var key = requestMapper.parseIdempotencyKey(idempotencyKey);
        var fields = requestMapper.toCreate(request);
        var result =
                creationService.createWithTags(
                        key, fields.title(), fields.content(), fields.tags(), fields.intent());
        return ResponseEntity.created(URI.create("/api/v1/notes/" + result.note().getId()))
                .body(toDetail(result.note(), result.tags()));
    }

    @GetMapping("/{id}")
    public NoteDetailResponse get(@PathVariable Long id) {
        var note = queryService.get(id);
        var tags =
                queryService
                        .tagsForNotes(java.util.List.of(id))
                        .getOrDefault(id, java.util.List.of());
        return toDetail(note, tags);
    }

    @PatchMapping("/{id}")
    public NoteDetailResponse update(
            @PathVariable Long id, @RequestBody UpdateNoteRequest request) {
        var note = commandService.update(id, requestMapper.toPatch(request));
        var tags =
                queryService
                        .tagsForNotes(java.util.List.of(id))
                        .getOrDefault(id, java.util.List.of());
        return toDetail(note, tags);
    }

    @PostMapping("/{id}/archive")
    public NoteDetailResponse archive(
            @PathVariable Long id,
            @RequestHeader(name = "X-Expected-Version", required = false) String rawVersion) {
        long expectedVersion = requestMapper.parseExpectedVersionHeader(rawVersion);
        return toDetail(commandService.archive(id, expectedVersion));
    }

    @PostMapping("/{id}/restore")
    public NoteDetailResponse restoreArchived(
            @PathVariable Long id,
            @RequestHeader(name = "X-Expected-Version", required = false) String rawVersion) {
        long expectedVersion = requestMapper.parseExpectedVersionHeader(rawVersion);
        return toDetail(commandService.restoreArchived(id, expectedVersion));
    }

    @DeleteMapping("/{id}")
    public ResponseEntity<NoteDeletionReceipt> softDelete(
            @PathVariable Long id,
            @RequestHeader(name = "X-Expected-Version", required = false) String rawVersion) {
        long expectedVersion = requestMapper.parseExpectedVersionHeader(rawVersion);
        Note deleted = commandService.softDelete(id, expectedVersion);
        return ResponseEntity.ok(new NoteDeletionReceipt(deleted.getId(), deleted.getVersion()));
    }

    @PostMapping("/{id}/restore-deleted")
    public NoteDetailResponse restoreDeleted(
            @PathVariable Long id,
            @RequestHeader(name = "X-Expected-Version", required = false) String rawVersion) {
        long expectedVersion = requestMapper.parseExpectedVersionHeader(rawVersion);
        return toDetail(commandService.restoreDeleted(id, expectedVersion));
    }

    private NoteDetailResponse toDetail(Note note) {
        var tags =
                queryService
                        .tagsForNotes(java.util.List.of(note.getId()))
                        .getOrDefault(note.getId(), java.util.List.of());
        return toDetail(note, tags);
    }

    private NoteDetailResponse toDetail(Note note, List<TagReference> tags) {
        return responseMapper.toDetail(note, tags, queryService.attachmentCount(note.getId()));
    }

    @GetMapping
    public NoteListResponse list(
            @RequestParam(required = false) String collection,
            @RequestParam(required = false) String page,
            @RequestParam(required = false) String size,
            @RequestParam(required = false) String sort) {
        var parsedCollection = requestMapper.parseCollection(collection);
        var parsedSort = requestMapper.parseSort(sort);
        int parsedPage = requestMapper.parsePage(page, 0, "page", 0, Integer.MAX_VALUE);
        int parsedSize = requestMapper.parsePage(size, 30, "size", 1, 100);
        requestMapper.validateOffset(parsedPage, parsedSize);
        var pageData = queryService.list(parsedCollection, parsedSort, parsedPage, parsedSize);
        var noteIds = pageData.items().stream().map(BaseEntity::getId).toList();
        return responseMapper.toList(
                pageData,
                queryService.tagsForNotes(noteIds),
                queryService.attachmentCounts(noteIds));
    }
}
