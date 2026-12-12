package com.krishnamurti.horizon.architecture;

import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertTrue;

import java.io.IOException;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.ArrayList;
import java.util.List;
import java.util.regex.Matcher;
import java.util.regex.Pattern;
import java.util.stream.Stream;
import org.junit.jupiter.api.Test;

class TagModuleBoundaryTest {

    private static final Path MAIN_SOURCE_ROOT = Path.of("src", "main", "java");
    private static final Path TAG_MODULE_PATH = Path.of("com", "krishnamurti", "horizon", "tag");
    private static final Path TAG_API_PATH = TAG_MODULE_PATH.resolve("api");
    private static final String TAG_PACKAGE_PREFIX = "com.krishnamurti.horizon.tag.";
    private static final Pattern IMPORT_STATEMENT =
            Pattern.compile(
                    "^\\s*import\\s+(?:static\\s+)?([\\w$]+(?:\\s*\\.\\s*[\\w$]+)*"
                            + "(?:\\s*\\.\\s*\\*)?)\\s*;\\s*$");
    private static final Pattern TAG_MODULE_REFERENCE =
            Pattern.compile(
                    "\\bcom\\s*\\.\\s*krishnamurti\\s*\\.\\s*horizon\\s*\\.\\s*tag"
                            + "\\s*\\.\\s*([\\w$]+(?:\\s*\\.\\s*(?:[\\w$]+|\\*))+)(?![\\w$])");
    private static final Pattern TAG_API_IMPLEMENTATION_REFERENCE =
            Pattern.compile(
                    "\\b(?:jakarta\\s*\\.\\s*persistence\\s*\\.\\s*[\\w$]+"
                            + "(?:\\s*\\.\\s*[\\w$]+)*"
                            + "|com\\s*\\.\\s*krishnamurti\\s*\\.\\s*horizon\\s*\\.\\s*tag"
                            + "\\s*\\.\\s*(?:domain|infrastructure|application|web)"
                            + "\\s*\\.\\s*(?:[\\w$]+|\\*)"
                            + "(?:\\s*\\.\\s*(?:[\\w$]+|\\*))*)(?![\\w$])");

    // @covers AC-57.6, AC-27.5, AC-72.7
    @Test
    void tagModuleUsesOnlyItsPublicApiAcrossModuleBoundaries() throws IOException {
        assertTrue(
                Files.isDirectory(MAIN_SOURCE_ROOT),
                "Expected src/main/java relative to the server Maven module directory.");

        List<Path> sourceFiles;
        try (Stream<Path> files = Files.walk(MAIN_SOURCE_ROOT)) {
            sourceFiles =
                    files.filter(Files::isRegularFile)
                            .filter(path -> path.toString().endsWith(".java"))
                            .sorted()
                            .toList();
        }
        assertFalse(sourceFiles.isEmpty(), "Self-check: the main source scan found no Java files.");

        List<String> crossModuleTagApiReferences = new ArrayList<>();
        List<String> crossModuleInternalTagReferences = new ArrayList<>();
        List<String> tagApiSourceFiles = new ArrayList<>();
        List<String> forbiddenTagApiReferences = new ArrayList<>();

        for (Path sourceFile : sourceFiles) {
            Path relativePath = MAIN_SOURCE_ROOT.relativize(sourceFile);
            boolean outsideTagModule = !relativePath.startsWith(TAG_MODULE_PATH);
            boolean insideTagApi = relativePath.startsWith(TAG_API_PATH);
            if (insideTagApi) {
                tagApiSourceFiles.add(sourceFile.toString());
            }

            String sanitizedSource = stripCommentsAndStringLiterals(Files.readString(sourceFile));
            String[] lines = sanitizedSource.split("\n", -1);
            StringBuilder codeWithoutImports = new StringBuilder(sanitizedSource.length());
            for (int index = 0; index < lines.length; index++) {
                String line = lines[index];
                Matcher importMatcher = IMPORT_STATEMENT.matcher(line);
                boolean isImport = importMatcher.matches();
                if (isImport) {
                    String importedType = importMatcher.group(1).replaceAll("\\s+", "");
                    String location = sourceFile + ":" + (index + 1) + " imports " + importedType;
                    if (outsideTagModule && importedType.startsWith(TAG_PACKAGE_PREFIX)) {
                        String tagModuleImport =
                                importedType.substring(TAG_PACKAGE_PREFIX.length());
                        if (tagModuleImport.startsWith("api.")) {
                            crossModuleTagApiReferences.add(location);
                        } else {
                            crossModuleInternalTagReferences.add(location);
                        }
                    }

                    if (insideTagApi && isForbiddenTagApiImport(importedType)) {
                        forbiddenTagApiReferences.add(location);
                    }
                }

                codeWithoutImports.append(isImport ? " ".repeat(line.length()) : line);
                if (index < lines.length - 1) {
                    codeWithoutImports.append('\n');
                }
            }

            String remainingCode = codeWithoutImports.toString();
            if (outsideTagModule) {
                Matcher referenceMatcher = TAG_MODULE_REFERENCE.matcher(remainingCode);
                while (referenceMatcher.find()) {
                    String tagModuleReference = referenceMatcher.group(1).replaceAll("\\s+", "");
                    String location =
                            sourceFile
                                    + ":"
                                    + lineNumberAt(remainingCode, referenceMatcher.start())
                                    + " references "
                                    + referenceMatcher.group();
                    if (tagModuleReference.startsWith("api.")) {
                        crossModuleTagApiReferences.add(location);
                    } else {
                        crossModuleInternalTagReferences.add(location);
                    }
                }
            }

            if (insideTagApi) {
                Matcher referenceMatcher = TAG_API_IMPLEMENTATION_REFERENCE.matcher(remainingCode);
                while (referenceMatcher.find()) {
                    forbiddenTagApiReferences.add(
                            sourceFile
                                    + ":"
                                    + lineNumberAt(remainingCode, referenceMatcher.start())
                                    + " references "
                                    + referenceMatcher.group());
                }
            }
        }

        assertFalse(
                tagApiSourceFiles.isEmpty(),
                "Self-check: the scan found no Tag API Java source files.");
        assertFalse(
                crossModuleTagApiReferences.isEmpty(),
                "Self-check: the scan found no cross-module tag.api imports or references.");
        assertTrue(
                crossModuleInternalTagReferences.isEmpty(),
                "Only tag.api may be referenced from outside the Tag module:\n"
                        + String.join(System.lineSeparator(), crossModuleInternalTagReferences));
        assertTrue(
                forbiddenTagApiReferences.isEmpty(),
                "Tag API types must not reference persistence or Tag implementation packages"
                        + " (domain, infrastructure, application, web):\n"
                        + String.join(System.lineSeparator(), forbiddenTagApiReferences));
    }

    private static String stripCommentsAndStringLiterals(String source) {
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

    private static int lineNumberAt(String source, int index) {
        int lineNumber = 1;
        for (int position = 0; position < index; position++) {
            if (source.charAt(position) == '\n') {
                lineNumber++;
            }
        }
        return lineNumber;
    }

    private static boolean isForbiddenTagApiImport(String importedType) {
        return isPackageOrSubpackage(importedType, "jakarta.persistence")
                || isPackageOrSubpackage(importedType, TAG_PACKAGE_PREFIX + "domain")
                || isPackageOrSubpackage(importedType, TAG_PACKAGE_PREFIX + "infrastructure")
                || isPackageOrSubpackage(importedType, TAG_PACKAGE_PREFIX + "application")
                || isPackageOrSubpackage(importedType, TAG_PACKAGE_PREFIX + "web");
    }

    private static boolean isPackageOrSubpackage(String importedType, String packageName) {
        return importedType.equals(packageName) || importedType.startsWith(packageName + ".");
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
