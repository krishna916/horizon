package com.krishnamurti.horizon.note.application;

import com.krishnamurti.horizon.file.api.model.FileScope;
import com.krishnamurti.horizon.note.domain.NoteFileRole;
import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.security.NoSuchAlgorithmException;
import java.util.HexFormat;
import java.util.Objects;

/** Builds the trusted File API scope for one owner, Note and role. */
public final class NoteFileBinding {

    private NoteFileBinding() {}

    public static FileScope scope(Long userId, Long noteId, NoteFileRole role) {
        if (userId == null || userId <= 0) {
            throw new IllegalArgumentException("userId must be positive");
        }
        if (noteId == null || noteId <= 0) {
            throw new IllegalArgumentException("noteId must be positive");
        }
        Objects.requireNonNull(role, "role must not be null");
        String canonical = "horizon:note-file:v1:" + noteId + ":" + role.name();
        try {
            String fingerprint =
                    HexFormat.of()
                            .formatHex(
                                    MessageDigest.getInstance("SHA-256")
                                            .digest(canonical.getBytes(StandardCharsets.UTF_8)));
            return new FileScope(userId, "note", fingerprint);
        } catch (NoSuchAlgorithmException exception) {
            throw new IllegalStateException("SHA-256 is unavailable", exception);
        }
    }
}
