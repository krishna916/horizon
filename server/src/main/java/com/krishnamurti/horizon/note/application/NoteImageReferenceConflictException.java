package com.krishnamurti.horizon.note.application;

/** Signals that an image reference conflicts with its Note and File association state. */
public class NoteImageReferenceConflictException extends RuntimeException {

    public NoteImageReferenceConflictException() {
        super("Note image references conflict with the current Note state");
    }
}
