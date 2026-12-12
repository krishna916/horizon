package com.krishnamurti.horizon.note.application;

import static org.assertj.core.api.Assertions.assertThatCode;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;

import com.krishnamurti.horizon.note.infrastructure.NoteFileRepository;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.UUID;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;

class NoteImageReferencePolicyTest {

    private static final Long USER_ID = 12L;
    private static final Long NOTE_ID = 40L;
    private static final UUID FIRST = UUID.fromString("550e8400-e29b-41d4-a716-446655440000");
    private static final UUID SECOND = UUID.fromString("6ba7b810-9dad-41d1-80b4-00c04fd430c8");

    private final NoteFileRepository noteFileRepository = mock(NoteFileRepository.class);
    private NoteImageReferencePolicy policy;

    @BeforeEach
    void setUp() {
        policy = new NoteImageReferencePolicy(noteFileRepository);
    }

    @Test
    void createRejectsImagesButKeepsOrdinaryAndFileFirstEmptyDocuments() {
        assertThatCode(() -> policy.validateCreate(doc(paragraph()))).doesNotThrowAnyException();
        assertThatCode(() -> policy.validateCreate(null)).doesNotThrowAnyException();
        assertThatThrownBy(() -> policy.validateCreate(doc(image(FIRST))))
                .isInstanceOf(NoteImageReferenceConflictException.class);
    }

    @Test
    void patchAllowsReorderAndDuplicateIncreaseOnlyForLiveSameNoteImages() {
        when(noteFileRepository.findLiveInlineImageIds(USER_ID, NOTE_ID, Set.of(FIRST)))
                .thenReturn(Set.of(FIRST));

        assertThatCode(
                        () ->
                                policy.validatePatch(
                                        USER_ID,
                                        NOTE_ID,
                                        doc(image(FIRST), paragraph()),
                                        doc(paragraph(), image(FIRST), image(FIRST))))
                .doesNotThrowAnyException();
        verify(noteFileRepository).findLiveInlineImageIds(USER_ID, NOTE_ID, Set.of(FIRST));
    }

    @Test
    void patchRejectsEveryOccurrenceDecreaseEvenWhenTheFileIsStillLive() {
        when(noteFileRepository.findLiveInlineImageIds(USER_ID, NOTE_ID, Set.of(FIRST)))
                .thenReturn(Set.of(FIRST));

        assertThatThrownBy(
                        () ->
                                policy.validatePatch(
                                        USER_ID,
                                        NOTE_ID,
                                        doc(image(FIRST), image(FIRST)),
                                        doc(image(FIRST))))
                .isInstanceOf(NoteImageReferenceConflictException.class);
        assertThatThrownBy(
                        () ->
                                policy.validatePatch(
                                        USER_ID, NOTE_ID, doc(image(FIRST)), doc(paragraph())))
                .isInstanceOf(NoteImageReferenceConflictException.class);
    }

    // @covers AC-79.2
    @Test
    void patchRejectsPendingForeignWrongRoleAndDetachedReferences() {
        when(noteFileRepository.findLiveInlineImageIds(USER_ID, NOTE_ID, Set.of(FIRST)))
                .thenReturn(Set.of());

        assertThatThrownBy(
                        () ->
                                policy.validatePatch(
                                        USER_ID, NOTE_ID, doc(image(FIRST)), doc(image(FIRST))))
                .isInstanceOf(NoteImageReferenceConflictException.class);
        assertThatThrownBy(() -> policy.validatePatch(USER_ID, NOTE_ID, null, doc(image(FIRST))))
                .isInstanceOf(NoteImageReferenceConflictException.class);
    }

    @Test
    void finalizeRequiresExactlyOneTargetOccurrenceAndPreservesEveryOtherCount() {
        assertThatCode(
                        () ->
                                policy.validateFinalize(
                                        doc(image(FIRST)),
                                        doc(image(FIRST), image(SECOND)),
                                        SECOND))
                .doesNotThrowAnyException();

        assertThatThrownBy(
                        () ->
                                policy.validateFinalize(
                                        doc(image(FIRST)),
                                        doc(image(FIRST), image(SECOND), image(SECOND)),
                                        SECOND))
                .isInstanceOf(NoteImageReferenceConflictException.class);
        assertThatThrownBy(
                        () ->
                                policy.validateFinalize(
                                        doc(image(FIRST), image(SECOND)),
                                        doc(image(SECOND)),
                                        FIRST))
                .isInstanceOf(NoteImageReferenceConflictException.class);
    }

    @Test
    void removeAllowsOnlyARealBatchDecreaseAndNeverAddsReferences() {
        assertThatCode(
                        () ->
                                policy.validateRemove(
                                        doc(image(FIRST), image(FIRST), image(SECOND)),
                                        doc(image(FIRST), image(SECOND))))
                .doesNotThrowAnyException();

        assertThatThrownBy(
                        () ->
                                policy.validateRemove(
                                        doc(image(FIRST)), doc(image(FIRST), image(SECOND))))
                .isInstanceOf(NoteImageReferenceConflictException.class);
        assertThatThrownBy(() -> policy.validateRemove(doc(image(FIRST)), doc(image(FIRST))))
                .isInstanceOf(NoteImageReferenceConflictException.class);
    }

    private static Map<String, Object> doc(Map<String, Object>... blocks) {
        return Map.of("type", "doc", "content", List.of(blocks));
    }

    private static Map<String, Object> paragraph() {
        return Map.of("type", "paragraph");
    }

    private static Map<String, Object> image(UUID fileId) {
        return Map.of("type", "image", "attrs", Map.of("fileId", fileId.toString()));
    }
}
