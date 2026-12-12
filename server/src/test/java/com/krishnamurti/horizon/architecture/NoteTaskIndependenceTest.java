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
    private static final String NOTE_PACKAGE_PREFIX = "com.krishnamurti.horizon.note.";
    private static final String TASK_PACKAGE_PREFIX = "com.krishnamurti.horizon.task.";
    private static final Pattern IMPORT_STATEMENT =
            Pattern.compile(
                    "^\\s*import\\s+(?:static\\s+)?([\\w$]+(?:\\s*\\.\\s*[\\w$]+)*"
                            + "(?:\\s*\\.\\s*\\*)?)\\s*;\\s*$");

    // @covers AC-72.7
    @Test
    void noteAndTaskModulesDoNotImportEachOther() throws IOException {
        Path noteSourceRoot = MAIN_SOURCE_ROOT.resolve(NOTE_MODULE_PATH);
        Path taskSourceRoot = MAIN_SOURCE_ROOT.resolve(TASK_MODULE_PATH);
        assertTrue(Files.isDirectory(noteSourceRoot), "Expected the Note source package to exist.");
        assertTrue(Files.isDirectory(taskSourceRoot), "Expected the Task source package to exist.");

        List<Path> noteSources = javaSources(noteSourceRoot);
        List<Path> taskSources = javaSources(taskSourceRoot);
        assertFalse(noteSources.isEmpty(), "Self-check: the Note source scan found no Java files.");
        assertFalse(taskSources.isEmpty(), "Self-check: the Task source scan found no Java files.");

        List<String> crossModuleImports = new ArrayList<>();
        collectCrossModuleImports(noteSources, TASK_PACKAGE_PREFIX, crossModuleImports);
        collectCrossModuleImports(taskSources, NOTE_PACKAGE_PREFIX, crossModuleImports);

        assertTrue(
                crossModuleImports.isEmpty(),
                "Note and Task source files must not import each other's modules:\n"
                        + String.join(System.lineSeparator(), crossModuleImports));
    }

    private static List<Path> javaSources(Path sourceRoot) throws IOException {
        try (Stream<Path> paths = Files.walk(sourceRoot)) {
            return paths.filter(Files::isRegularFile)
                    .filter(path -> path.toString().endsWith(".java"))
                    .sorted()
                    .toList();
        }
    }

    private static void collectCrossModuleImports(
            List<Path> sourceFiles, String forbiddenPackagePrefix, List<String> violations)
            throws IOException {
        for (Path sourceFile : sourceFiles) {
            List<String> lines = Files.readAllLines(sourceFile);
            for (int index = 0; index < lines.size(); index++) {
                Matcher matcher = IMPORT_STATEMENT.matcher(lines.get(index));
                if (matcher.matches()) {
                    String importedType = matcher.group(1).replaceAll("\\s+", "");
                    if (importedType.startsWith(forbiddenPackagePrefix)) {
                        violations.add(sourceFile + ":" + (index + 1) + " imports " + importedType);
                    }
                }
            }
        }
    }
}
