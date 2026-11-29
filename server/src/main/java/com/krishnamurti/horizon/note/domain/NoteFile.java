package com.krishnamurti.horizon.note.domain;

import jakarta.persistence.Column;
import jakarta.persistence.Entity;
import jakarta.persistence.EnumType;
import jakarta.persistence.Enumerated;
import jakarta.persistence.Id;
import jakarta.persistence.Table;
import java.time.Instant;
import java.util.Objects;
import java.util.UUID;

/** Note-owned facts for a File; byte lifecycle remains owned by the File module. */
@Entity
@Table(name = "note_file")
public class NoteFile {

    @Id
    @Column(name = "file_id", nullable = false, updatable = false)
    private UUID fileId;

    @Column(name = "note_id", nullable = false, updatable = false)
    private Long noteId;

    @Enumerated(EnumType.STRING)
    @Column(name = "role", nullable = false, updatable = false, length = 16)
    private NoteFileRole role;

    @Column(
            name = "prepared_at",
            nullable = false,
            updatable = false,
            columnDefinition = "timestamptz")
    private Instant preparedAt;

    @Column(name = "attached_at", columnDefinition = "timestamptz")
    private Instant attachedAt;

    @Column(name = "removed_at", columnDefinition = "timestamptz")
    private Instant removedAt;

    protected NoteFile() {}

    public static NoteFile prepare(
            UUID fileId, Long noteId, NoteFileRole role, Instant preparedAt) {
        NoteFile association = new NoteFile();
        association.fileId = Objects.requireNonNull(fileId, "fileId must not be null");
        if (noteId == null || noteId <= 0) {
            throw new IllegalArgumentException("noteId must be positive");
        }
        association.noteId = noteId;
        association.role = Objects.requireNonNull(role, "role must not be null");
        association.preparedAt = Objects.requireNonNull(preparedAt, "preparedAt must not be null");
        return association;
    }

    public void attach(Instant when) {
        Objects.requireNonNull(when, "when must not be null");
        if (attachedAt != null || removedAt != null) {
            throw new IllegalStateException("Note File association is no longer pending");
        }
        if (when.isBefore(preparedAt)) {
            throw new IllegalArgumentException("attachedAt must not precede preparedAt");
        }
        attachedAt = when;
    }

    public void remove(Instant when) {
        Objects.requireNonNull(when, "when must not be null");
        if (attachedAt == null || removedAt != null) {
            throw new IllegalStateException("only a live Note File association can be removed");
        }
        if (when.isBefore(attachedAt)) {
            throw new IllegalArgumentException("removedAt must not precede attachedAt");
        }
        removedAt = when;
    }

    public boolean isPending() {
        return attachedAt == null && removedAt == null;
    }

    public boolean isLive() {
        return attachedAt != null && removedAt == null;
    }

    public UUID getFileId() {
        return fileId;
    }

    public Long getNoteId() {
        return noteId;
    }

    public NoteFileRole getRole() {
        return role;
    }

    public Instant getPreparedAt() {
        return preparedAt;
    }

    public Instant getAttachedAt() {
        return attachedAt;
    }

    public Instant getRemovedAt() {
        return removedAt;
    }
}
