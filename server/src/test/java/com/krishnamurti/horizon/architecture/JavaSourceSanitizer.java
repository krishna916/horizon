package com.krishnamurti.horizon.architecture;

/** Blanks out comments and string literals so architecture scans only see Java code. */
final class JavaSourceSanitizer {

    private JavaSourceSanitizer() {}

    static String stripCommentsAndStringLiterals(String source) {
        StringBuilder sanitized = new StringBuilder(source.length());
        SourceState state = SourceState.CODE;
        boolean escaped = false;
        int textBlockBackslashes = 0;

        for (int index = 0; index < source.length(); index++) {
            char current = source.charAt(index);
            char next = index + 1 < source.length() ? source.charAt(index + 1) : '\0';
            boolean startsTextBlock =
                    current == '"'
                            && index + 2 < source.length()
                            && next == '"'
                            && source.charAt(index + 2) == '"';

            switch (state) {
                case CODE -> {
                    if (current == '/' && next == '/') {
                        sanitized.append("  ");
                        index++;
                        state = SourceState.LINE_COMMENT;
                    } else if (current == '/' && next == '*') {
                        sanitized.append("  ");
                        index++;
                        state = SourceState.BLOCK_COMMENT;
                    } else if (startsTextBlock) {
                        sanitized.append("   ");
                        index += 2;
                        state = SourceState.TEXT_BLOCK;
                        textBlockBackslashes = 0;
                    } else if (current == '"') {
                        sanitized.append(' ');
                        state = SourceState.STRING;
                        escaped = false;
                    } else if (current == '\'') {
                        sanitized.append(' ');
                        state = SourceState.CHARACTER;
                        escaped = false;
                    } else {
                        sanitized.append(current);
                    }
                }
                case LINE_COMMENT -> {
                    appendSpaceOrLineBreak(sanitized, current);
                    if (isLineBreak(current)) {
                        state = SourceState.CODE;
                    }
                }
                case BLOCK_COMMENT -> {
                    if (current == '*' && next == '/') {
                        sanitized.append("  ");
                        index++;
                        state = SourceState.CODE;
                    } else {
                        appendSpaceOrLineBreak(sanitized, current);
                    }
                }
                case STRING, CHARACTER -> {
                    if (isLineBreak(current)) {
                        sanitized.append(current);
                        state = SourceState.CODE;
                        escaped = false;
                    } else {
                        sanitized.append(' ');
                        if (escaped) {
                            escaped = false;
                        } else if (current == '\\') {
                            escaped = true;
                        } else if ((state == SourceState.STRING && current == '"')
                                || (state == SourceState.CHARACTER && current == '\'')) {
                            state = SourceState.CODE;
                        }
                    }
                }
                case TEXT_BLOCK -> {
                    if (startsTextBlock && textBlockBackslashes % 2 == 0) {
                        sanitized.append("   ");
                        index += 2;
                        state = SourceState.CODE;
                        textBlockBackslashes = 0;
                    } else {
                        appendSpaceOrLineBreak(sanitized, current);
                        textBlockBackslashes = current == '\\' ? textBlockBackslashes + 1 : 0;
                    }
                }
            }
        }

        return sanitized.toString();
    }

    private static void appendSpaceOrLineBreak(StringBuilder destination, char value) {
        destination.append(isLineBreak(value) ? value : ' ');
    }

    private static boolean isLineBreak(char value) {
        return value == '\n' || value == '\r';
    }

    static int lineNumberAt(String source, int index) {
        int lineNumber = 1;
        for (int position = 0; position < index; position++) {
            if (source.charAt(position) == '\n') {
                lineNumber++;
            }
        }
        return lineNumber;
    }

    private enum SourceState {
        CODE,
        LINE_COMMENT,
        BLOCK_COMMENT,
        STRING,
        CHARACTER,
        TEXT_BLOCK
    }
}
