package com.krishnamurti.horizon.note.domain;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

import java.time.Instant;
import java.util.UUID;
import org.junit.jupiter.api.Test;

class NoteFileTest {

    @Test
    void preservesPreparedAttachedAndRemovedFacts() {
        UUID fileId = UUID.randomUUID();
        Instant preparedAt = Instant.parse("2026-11-29T10:00:00Z");
        Instant attachedAt = preparedAt.plusSeconds(1);
        Instant removedAt = attachedAt.plusSeconds(1);

        NoteFile association = NoteFile.prepare(fileId, 42L, NoteFileRole.ATTACHMENT, preparedAt);
        association.attach(attachedAt);
        association.remove(removedAt);

        assertThat(association.getFileId()).isEqualTo(fileId);
        assertThat(association.getNoteId()).isEqualTo(42L);
        assertThat(association.getRole()).isEqualTo(NoteFileRole.ATTACHMENT);
        assertThat(association.getPreparedAt()).isEqualTo(preparedAt);
        assertThat(association.getAttachedAt()).isEqualTo(attachedAt);
        assertThat(association.getRemovedAt()).isEqualTo(removedAt);
        assertThat(association.isLive()).isFalse();
        assertThat(association.isPending()).isFalse();
    }

    @Test
    void onlyValidMonotonicLifecycleTransitionsAreAccepted() {
        Instant preparedAt = Instant.parse("2026-11-29T10:00:00Z");
        NoteFile association =
                NoteFile.prepare(UUID.randomUUID(), 42L, NoteFileRole.ATTACHMENT, preparedAt);

        assertThat(association.isPending()).isTrue();
        assertThatThrownBy(() -> association.attach(preparedAt.minusNanos(1)))
                .isInstanceOf(IllegalArgumentException.class);
        assertThatThrownBy(() -> association.remove(preparedAt))
                .isInstanceOf(IllegalStateException.class);

        association.attach(preparedAt);
        assertThat(association.isLive()).isTrue();
        assertThatThrownBy(() -> association.attach(preparedAt.plusSeconds(1)))
                .isInstanceOf(IllegalStateException.class);
        assertThatThrownBy(() -> association.remove(preparedAt.minusNanos(1)))
                .isInstanceOf(IllegalArgumentException.class);

        association.remove(preparedAt.plusSeconds(1));
        assertThatThrownBy(() -> association.remove(preparedAt.plusSeconds(2)))
                .isInstanceOf(IllegalStateException.class);
    }

    @Test
    void prepareRequiresCanonicalIdentityAndTimestamp() {
        assertThatThrownBy(
                        () -> NoteFile.prepare(null, 42L, NoteFileRole.ATTACHMENT, Instant.now()))
                .isInstanceOf(NullPointerException.class);
        assertThatThrownBy(
                        () ->
                                NoteFile.prepare(
                                        UUID.randomUUID(),
                                        0L,
                                        NoteFileRole.ATTACHMENT,
                                        Instant.now()))
                .isInstanceOf(IllegalArgumentException.class);
        assertThatThrownBy(() -> NoteFile.prepare(UUID.randomUUID(), 42L, null, Instant.now()))
                .isInstanceOf(NullPointerException.class);
        assertThatThrownBy(
                        () ->
                                NoteFile.prepare(
                                        UUID.randomUUID(), 42L, NoteFileRole.ATTACHMENT, null))
                .isInstanceOf(NullPointerException.class);
    }
}
