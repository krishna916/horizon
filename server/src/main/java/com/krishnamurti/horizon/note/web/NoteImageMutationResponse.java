package com.krishnamurti.horizon.note.web;

/** Durable receipt version paired with the Note's current public representation. */
public record NoteImageMutationResponse(long committedVersion, NoteDetailResponse note) {}
