CREATE TABLE note_file (
    file_id UUID NOT NULL,
    note_id BIGINT NOT NULL,
    role VARCHAR(16) NOT NULL,
    prepared_at TIMESTAMPTZ NOT NULL,
    attached_at TIMESTAMPTZ,
    removed_at TIMESTAMPTZ,
    CONSTRAINT pk_note_file PRIMARY KEY (file_id),
    CONSTRAINT fk_note_file_file FOREIGN KEY (file_id)
        REFERENCES file_metadata (id) ON DELETE RESTRICT,
    CONSTRAINT fk_note_file_note FOREIGN KEY (note_id)
        REFERENCES note (id) ON DELETE RESTRICT,
    CONSTRAINT ck_note_file_role CHECK (role IN ('ATTACHMENT', 'INLINE_IMAGE')),
    CONSTRAINT ck_note_file_attached_at
        CHECK (attached_at IS NULL OR attached_at >= prepared_at),
    CONSTRAINT ck_note_file_removed_at
        CHECK (removed_at IS NULL OR (attached_at IS NOT NULL AND removed_at >= attached_at))
);

CREATE INDEX idx_note_file_live
    ON note_file (note_id, role, attached_at, file_id)
    WHERE attached_at IS NOT NULL AND removed_at IS NULL;

CREATE INDEX idx_note_file_pending
    ON note_file (note_id, file_id)
    WHERE attached_at IS NULL AND removed_at IS NULL;
