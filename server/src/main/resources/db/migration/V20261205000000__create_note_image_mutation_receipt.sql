CREATE TABLE note_image_mutation_receipt (
    operation_id UUID NOT NULL,
    note_id BIGINT NOT NULL,
    kind VARCHAR(16) NOT NULL,
    request_fingerprint VARCHAR(64) NOT NULL,
    committed_version BIGINT NOT NULL,
    created_at TIMESTAMPTZ NOT NULL,
    CONSTRAINT pk_note_image_mutation_receipt PRIMARY KEY (operation_id),
    CONSTRAINT fk_note_image_mutation_receipt_note
        FOREIGN KEY (note_id) REFERENCES note (id) ON DELETE RESTRICT,
    CONSTRAINT ck_note_image_mutation_receipt_kind
        CHECK (kind IN ('FINALIZE', 'REMOVE')),
    CONSTRAINT ck_note_image_mutation_receipt_fingerprint
        CHECK (request_fingerprint ~ '^[0-9a-f]{64}$'),
    CONSTRAINT ck_note_image_mutation_receipt_committed_version
        CHECK (committed_version >= 0)
);

CREATE INDEX idx_note_image_mutation_receipt_note_id
    ON note_image_mutation_receipt (note_id);
