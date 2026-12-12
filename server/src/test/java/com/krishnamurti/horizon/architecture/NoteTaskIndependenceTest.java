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

class NoteTaskIndependenceTest {

    private static final Path MAIN_SOURCE_ROOT = Path.of("src", "main", "java");
    private static final Path NOTE_MODULE_PATH = Path.of("com", "krishnamurti", "horizon", "note");
    private static final Path TASK_MODULE_PATH = Path.of("com", "krishnamurti", "horizon", "task");

    /**
     * Matches any qualified reference to a module package (imports, static imports, and fully
     * qualified names used in code), tolerating whitespace around the dots.
     */
    private static Pattern moduleReference(String module) {
        return Pattern.compile(
                "\\bcom\\s*\\.\\s*krishnamurti\\s*\\.\\s*horizon\\s*\\.\\s*"
                        + module
                        + "\\s*\\.\\s*[\\w$*]+(?:\\s*\\.\\s*(?:[\\w$]+|\\*))*(?![\\w$])");
    }

    private static final Pattern NOTE_MODULE_REFERENCE = moduleReference("note");
    private static final Pattern TASK_MODULE_REFERENCE = moduleReference("task");

    // @covers AC-72.7
    @Test
    void noteAndTaskModulesDoNotReferenceEachOther() throws IOException {
        Path noteSourceRoot = MAIN_SOURCE_ROOT.resolve(NOTE_MODULE_PATH);
        Path taskSourceRoot = MAIN_SOURCE_ROOT.resolve(TASK_MODULE_PATH);
        assertTrue(Files.isDirectory(noteSourceRoot), "Expected the Note source package to exist.");
        assertTrue(Files.isDirectory(taskSourceRoot), "Expected the Task source package to exist.");

        List<Path> noteSources = javaSources(noteSourceRoot);
        List<Path> taskSources = javaSources(taskSourceRoot);
        assertFalse(noteSources.isEmpty(), "Self-check: the Note source scan found no Java files.");
        assertFalse(taskSources.isEmpty(), "Self-check: the Task source scan found no Java files.");

        List<String> crossModuleReferences = new ArrayList<>();
        collectReferences(noteSources, TASK_MODULE_REFERENCE, crossModuleReferences);
        collectReferences(taskSources, NOTE_MODULE_REFERENCE, crossModuleReferences);

        assertTrue(
                crossModuleReferences.isEmpty(),
                "Note and Task source files must not reference each other's modules:\n"
                        + String.join(System.lineSeparator(), crossModuleReferences));
    }

    @Test
    void scanDetectsFullyQualifiedReferencesButIgnoresCommentsAndStrings() {
        String source =
                """
                package com.krishnamurti.horizon.note.application;

                // com.krishnamurti.horizon.task.domain.Task in a comment
                class Sample {
                    String text = "com.krishnamurti.horizon.task.domain.Task";
                    com.krishnamurti.horizon.task.domain.Task task;
                    com . krishnamurti . horizon . task . api . TaskQueryApi api;
                }
                """;

        List<String> references = references(source, TASK_MODULE_REFERENCE);

        assertTrue(
                references.equals(
                        List.of(
                                "6: com.krishnamurti.horizon.task.domain.Task",
                                "7: com.krishnamurti.horizon.task.api.TaskQueryApi")),
                "Unexpected scan result: " + references);
    }

    private static List<Path> javaSources(Path sourceRoot) throws IOException {
        try (Stream<Path> paths = Files.walk(sourceRoot)) {
            return paths.filter(Files::isRegularFile)
                    .filter(path -> path.toString().endsWith(".java"))
                    .sorted()
                    .toList();
        }
    }

    private static void collectReferences(
            List<Path> sourceFiles, Pattern forbiddenReference, List<String> violations)
            throws IOException {
        for (Path sourceFile : sourceFiles) {
            for (String reference : references(Files.readString(sourceFile), forbiddenReference)) {
                violations.add(sourceFile + ":" + reference);
            }
        }
    }

    private static List<String> references(String source, Pattern forbiddenReference) {
        String code = JavaSourceSanitizer.stripCommentsAndStringLiterals(source);
        List<String> references = new ArrayList<>();
        Matcher matcher = forbiddenReference.matcher(code);
        while (matcher.find()) {
            references.add(
                    JavaSourceSanitizer.lineNumberAt(code, matcher.start())
                            + ": "
                            + matcher.group().replaceAll("\\s+", ""));
        }
        return references;
    }
}
