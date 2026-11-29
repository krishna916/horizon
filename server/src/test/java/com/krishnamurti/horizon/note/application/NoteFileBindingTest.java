package com.krishnamurti.horizon.note.application;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

import com.krishnamurti.horizon.note.domain.NoteFileRole;
import org.junit.jupiter.api.Test;

class NoteFileBindingTest {

    @Test
    void usesTheApprovedUtf8BindingFingerprintVector() {
        var scope = NoteFileBinding.scope(7L, 42L, NoteFileRole.ATTACHMENT);

        assertThat(scope.userId()).isEqualTo(7L);
        assertThat(scope.workspace()).isEqualTo("note");
        assertThat(scope.bindingFingerprint())
                .isEqualTo("67d46057ad1502a2fb0b0bac2fc782264512b8885b033a81a27b83e05a0d0f44");
    }

    @Test
    void fingerprintIsIsolatedByOwnerNoteAndRole() {
        var base = NoteFileBinding.scope(7L, 42L, NoteFileRole.ATTACHMENT);

        assertThat(NoteFileBinding.scope(8L, 42L, NoteFileRole.ATTACHMENT)).isNotEqualTo(base);
        assertThat(NoteFileBinding.scope(7L, 43L, NoteFileRole.ATTACHMENT)).isNotEqualTo(base);
        assertThat(NoteFileBinding.scope(7L, 42L, NoteFileRole.INLINE_IMAGE)).isNotEqualTo(base);
    }

    @Test
    void rejectsInvalidTrustedScopeInputs() {
        assertThatThrownBy(() -> NoteFileBinding.scope(0L, 42L, NoteFileRole.ATTACHMENT))
                .isInstanceOf(IllegalArgumentException.class);
        assertThatThrownBy(() -> NoteFileBinding.scope(7L, 0L, NoteFileRole.ATTACHMENT))
                .isInstanceOf(IllegalArgumentException.class);
        assertThatThrownBy(() -> NoteFileBinding.scope(7L, 42L, null))
                .isInstanceOf(NullPointerException.class);
    }
}
