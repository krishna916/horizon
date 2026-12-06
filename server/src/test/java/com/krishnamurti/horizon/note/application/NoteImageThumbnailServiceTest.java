package com.krishnamurti.horizon.note.application;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertNotNull;
import static org.junit.jupiter.api.Assertions.assertThrows;
import static org.junit.jupiter.api.Assertions.assertTrue;

import com.krishnamurti.horizon.file.api.model.FileContent;
import com.krishnamurti.horizon.file.api.model.FileFormat;
import com.krishnamurti.horizon.file.api.model.FileMetadata;
import java.awt.Color;
import java.awt.image.BufferedImage;
import java.io.ByteArrayInputStream;
import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.nio.ByteBuffer;
import java.nio.ByteOrder;
import java.nio.file.FileSystems;
import java.nio.file.Files;
import java.nio.file.Path;
import java.nio.file.attribute.PosixFilePermission;
import java.util.LinkedHashMap;
import java.util.Map;
import java.util.Random;
import java.util.Set;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.Future;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicBoolean;
import java.util.stream.Stream;
import javax.imageio.ImageIO;
import javax.imageio.stream.ImageInputStream;
import org.junit.jupiter.api.Test;

class NoteImageThumbnailServiceTest {
    private static final long MAX_SOURCE_BYTES = 100L * 1024 * 1024;

    private final NoteImageThumbnailService service = new NoteImageThumbnailService();

    @Test
    void generatesPngForAllApprovedFormatsWithinBoundsWithoutUpscaling() throws Exception {
        Map<FileFormat, byte[]> sources = new LinkedHashMap<>();
        sources.put(FileFormat.JPEG, jpeg(960, 540));
        sources.put(FileFormat.PNG, png(40, 20, true));
        sources.put(FileFormat.WEBP, fixture("/file/fixtures/static.webp"));
        sources.put(FileFormat.GIF, fixture("/file/fixtures/animated.gif"));

        sources.forEach(
                (format, bytes) -> {
                    try {
                        BufferedImage source = decode(bytes);
                        byte[] thumbnail = service.generate(fileContent(format, bytes));
                        BufferedImage result = decode(thumbnail);

                        assertNotNull(result, format + " thumbnail must be a decodable PNG");
                        assertEquals("png", imageFormat(thumbnail), format + " output format");
                        assertTrue(result.getWidth() <= 480, format + " width");
                        assertTrue(result.getHeight() <= 360, format + " height");
                        assertTrue(
                                result.getWidth() <= source.getWidth(),
                                format + " no upscale width");
                        assertTrue(
                                result.getHeight() <= source.getHeight(),
                                format + " no upscale height");
                        assertTrue(thumbnail.length <= 1_048_576, format + " output byte limit");
                        assertEquals(
                                (double) source.getWidth() / source.getHeight(),
                                (double) result.getWidth() / result.getHeight(),
                                0.02,
                                format + " aspect ratio");
                    } catch (IOException exception) {
                        throw new AssertionError("Could not exercise " + format, exception);
                    }
                });
    }

    @Test
    void preservesAlphaAndUsesTheFirstGifFrame() throws Exception {
        byte[] transparentPng = png(20, 10, true);
        BufferedImage pngResult =
                decode(service.generate(fileContent(FileFormat.PNG, transparentPng)));
        assertTrue(pngResult.getColorModel().hasAlpha());
        assertEquals(0, pngResult.getRGB(0, 0) >>> 24);
        assertEquals(255, pngResult.getRGB(1, 0) >>> 24);

        byte[] animatedGif = fixture("/file/fixtures/animated.gif");
        BufferedImage firstFrame;
        try (ImageInputStream input =
                ImageIO.createImageInputStream(new ByteArrayInputStream(animatedGif))) {
            var reader = ImageIO.getImageReaders(input).next();
            try {
                reader.setInput(input, false, false);
                firstFrame = reader.read(0);
            } finally {
                reader.dispose();
            }
        }
        BufferedImage gifResult =
                decode(service.generate(fileContent(FileFormat.GIF, animatedGif)));
        assertEquals(firstFrame.getRGB(0, 0), gifResult.getRGB(0, 0));
    }

    @Test
    void appliesAllExifOrientationsBeforeSizingTheThumbnail() throws Exception {
        byte[] source = jpeg(2, 3);
        for (int orientation = 2; orientation <= 8; orientation++) {
            BufferedImage thumbnail =
                    decode(
                            service.generate(
                                    fileContent(
                                            FileFormat.JPEG,
                                            withExifOrientation(source, orientation))));
            boolean swapsDimensions = orientation >= 5;
            assertEquals(
                    swapsDimensions ? 3 : 2, thumbnail.getWidth(), "orientation " + orientation);
            assertEquals(
                    swapsDimensions ? 2 : 3, thumbnail.getHeight(), "orientation " + orientation);
        }

        BufferedImage bigEndianThumbnail =
                decode(
                        service.generate(
                                fileContent(
                                        FileFormat.JPEG,
                                        withExifOrientation(source, 6, ByteOrder.BIG_ENDIAN))));
        assertEquals(3, bigEndianThumbnail.getWidth());
        assertEquals(2, bigEndianThumbnail.getHeight());
    }

    @Test
    void rejectsOversizedHeadersAndDeclaredSourceBeforeImageDecode() {
        assertThrows(
                NoteImageThumbnailException.class,
                () -> service.generate(fileContent(FileFormat.PNG, pngHeader(8_193, 1))));
        assertThrows(
                NoteImageThumbnailException.class,
                () -> service.generate(fileContent(FileFormat.PNG, pngHeader(8_192, 2_049))));

        FileMetadata oversized = metadata(FileFormat.PNG, MAX_SOURCE_BYTES + 1, "image.png");
        assertThrows(
                NoteImageThumbnailException.class,
                () ->
                        service.generate(
                                new FileContent(oversized, new ByteArrayInputStream(new byte[0]))));
    }

    @Test
    void rejectsUnsupportedFileFormatsBeforeReadingProviderContent() {
        byte[] bytes = new byte[] {1, 2, 3};
        FileMetadata pdfMetadata =
                new FileMetadata(
                        "source.pdf",
                        "application/pdf",
                        FileFormat.PDF,
                        bytes.length,
                        "0".repeat(64));
        TrackingInputStream input = new TrackingInputStream(bytes);
        FileContent source = new FileContent(pdfMetadata, input);

        NoteImageThumbnailException failure =
                assertThrows(
                        NoteImageThumbnailException.class,
                        () -> service.generate(() -> source, pdfMetadata));

        assertEquals("UNAVAILABLE", failure.reason().name());
        assertEquals(bytes.length, input.available(), "unsupported content must not be read");
        assertTrue(input.closed.get());
    }

    @Test
    void rejectsMetadataChangesBeforeReadingProviderContent() throws Exception {
        byte[] bytes = png(8, 4, false);
        TrackingInputStream input = new TrackingInputStream(bytes);
        FileContent source = content(FileFormat.PNG, "source.png", bytes.length, input);
        FileMetadata expected = metadata(FileFormat.PNG, bytes.length + 1L, "source.png");

        NoteImageThumbnailException failure =
                assertThrows(
                        NoteImageThumbnailException.class,
                        () -> service.generate(() -> source, expected));

        assertEquals("UNAVAILABLE", failure.reason().name());
        assertEquals(
                bytes.length,
                input.available(),
                "changed metadata must be rejected before reading");
        assertTrue(input.closed.get());
    }

    @Test
    void rejectsEmptySourceMetadataBeforeReadingProviderContent() {
        TrackingInputStream input = new TrackingInputStream(new byte[0]);
        FileMetadata empty = metadata(FileFormat.PNG, 0, "empty.png");
        FileContent source = new FileContent(empty, input);

        NoteImageThumbnailException failure =
                assertThrows(
                        NoteImageThumbnailException.class,
                        () -> service.generate(() -> source, empty));

        assertEquals("UNAVAILABLE", failure.reason().name());
        assertTrue(input.closed.get());
    }

    @Test
    void rejectsSourceWhenSpooledByteCountDiffersFromMetadata() throws Exception {
        byte[] bytes = png(8, 4, false);
        TrackingInputStream input = new TrackingInputStream(bytes);
        FileContent source = content(FileFormat.PNG, "short-source.png", bytes.length + 1L, input);

        NoteImageThumbnailException failure =
                assertThrows(NoteImageThumbnailException.class, () -> service.generate(source));

        assertEquals("UNAVAILABLE", failure.reason().name());
        assertEquals(0, input.available());
        assertTrue(input.closed.get());
    }

    @Test
    void closesSourceStreamsAfterMalformedInputAndOutputLimitFailures() throws Exception {
        TrackingInputStream malformed = new TrackingInputStream(new byte[] {1, 2, 3, 4});
        assertThrows(
                NoteImageThumbnailException.class,
                () -> service.generate(content(FileFormat.PNG, "bad.png", 4, malformed)));
        assertTrue(malformed.closed.get());

        byte[] noisyPng = noisyPng(1_024, 1_024);
        TrackingInputStream overLimit = new TrackingInputStream(noisyPng);
        NoteImageThumbnailService smallOutputLimit =
                new NoteImageThumbnailService(64, new java.util.concurrent.Semaphore(2));
        assertThrows(
                NoteImageThumbnailException.class,
                () ->
                        smallOutputLimit.generate(
                                content(FileFormat.PNG, "noisy.png", noisyPng.length, overLimit)));
        assertTrue(overLimit.closed.get());
    }

    @Test
    void failsFastWhenBothGenerationSlotsAreOccupiedAndReleasesThem() throws Exception {
        byte[] png = png(32, 16, false);
        CountDownLatch readersStarted = new CountDownLatch(2);
        CountDownLatch releaseReaders = new CountDownLatch(1);
        ExecutorService executor = Executors.newFixedThreadPool(2);
        try {
            Future<byte[]> first =
                    executor.submit(
                            () ->
                                    service.generate(
                                            blockingContent(png, readersStarted, releaseReaders)));
            Future<byte[]> second =
                    executor.submit(
                            () ->
                                    service.generate(
                                            blockingContent(png, readersStarted, releaseReaders)));

            assertTrue(readersStarted.await(5, TimeUnit.SECONDS));
            NoteImageThumbnailException saturated =
                    assertThrows(
                            NoteImageThumbnailException.class,
                            () -> service.generate(fileContent(FileFormat.PNG, png)));
            assertEquals(NoteImageThumbnailException.Reason.SATURATED, saturated.reason());

            releaseReaders.countDown();
            assertTrue(decode(first.get(5, TimeUnit.SECONDS)) != null);
            assertTrue(decode(second.get(5, TimeUnit.SECONDS)) != null);

            assertNotNull(decode(service.generate(fileContent(FileFormat.PNG, png))));
        } finally {
            releaseReaders.countDown();
            executor.shutdownNow();
        }
    }

    @Test
    void rejectsSaturationBeforeOpeningProviderContent() throws Exception {
        byte[] png = png(32, 16, false);
        NoteImageThumbnailService saturated =
                new NoteImageThumbnailService(1_048_576, new java.util.concurrent.Semaphore(0));
        java.util.concurrent.atomic.AtomicBoolean opened =
                new java.util.concurrent.atomic.AtomicBoolean();

        NoteImageThumbnailException failure =
                assertThrows(
                        NoteImageThumbnailException.class,
                        () ->
                                saturated.generate(
                                        () -> {
                                            opened.set(true);
                                            return fileContent(FileFormat.PNG, png);
                                        },
                                        fileContent(FileFormat.PNG, png).metadata()));

        assertEquals(NoteImageThumbnailException.Reason.SATURATED, failure.reason());
        assertFalse(opened.get());
    }

    @Test
    void usesPrivateTemporaryDirectoryAndCleansItAfterThumbnailGeneration() throws Exception {
        byte[] source = png(32, 16, false);
        Path temporaryRoot = Path.of(System.getProperty("java.io.tmpdir"));
        Set<Path> existingDirectories;
        try (Stream<Path> children = Files.list(temporaryRoot)) {
            existingDirectories =
                    children.filter(Files::isDirectory)
                            .filter(
                                    path ->
                                            path.getFileName()
                                                    .toString()
                                                    .startsWith("horizon-note-thumbnail-"))
                            .collect(java.util.stream.Collectors.toSet());
        }

        CountDownLatch sourceReadStarted = new CountDownLatch(1);
        CountDownLatch releaseSource = new CountDownLatch(1);
        ExecutorService executor = Executors.newSingleThreadExecutor();
        try {
            Future<byte[]> generated =
                    executor.submit(
                            () ->
                                    service.generate(
                                            blockingContent(
                                                    source, sourceReadStarted, releaseSource)));

            assertTrue(sourceReadStarted.await(5, TimeUnit.SECONDS));
            Path spoolDirectory;
            try (Stream<Path> children = Files.list(temporaryRoot)) {
                spoolDirectory =
                        children.filter(Files::isDirectory)
                                .filter(
                                        path ->
                                                path.getFileName()
                                                        .toString()
                                                        .startsWith("horizon-note-thumbnail-"))
                                .filter(path -> !existingDirectories.contains(path))
                                .findFirst()
                                .orElse(null);
            }

            assertNotNull(spoolDirectory, "thumbnail source should use a private temp directory");
            if (FileSystems.getDefault().supportedFileAttributeViews().contains("posix")) {
                assertEquals(
                        Set.of(
                                PosixFilePermission.OWNER_READ,
                                PosixFilePermission.OWNER_WRITE,
                                PosixFilePermission.OWNER_EXECUTE),
                        Files.getPosixFilePermissions(spoolDirectory));
            }
            try (Stream<Path> contents = Files.list(spoolDirectory)) {
                Path spool = contents.findFirst().orElseThrow();
                assertTrue(spool.getFileName().toString().endsWith(".source"));
                if (FileSystems.getDefault().supportedFileAttributeViews().contains("posix")) {
                    assertEquals(
                            Set.of(PosixFilePermission.OWNER_READ, PosixFilePermission.OWNER_WRITE),
                            Files.getPosixFilePermissions(spool));
                }
            }

            releaseSource.countDown();
            assertNotNull(generated.get(5, TimeUnit.SECONDS));
            assertFalse(Files.exists(spoolDirectory), "private temp directory should be removed");
        } finally {
            releaseSource.countDown();
            executor.shutdownNow();
        }
    }

    @Test
    void malformedOrUnsupportedImageNeverFallsBackToOriginalBytes() {
        byte[] unsupported = "not an image".getBytes(java.nio.charset.StandardCharsets.UTF_8);

        NoteImageThumbnailException failure =
                assertThrows(
                        NoteImageThumbnailException.class,
                        () -> service.generate(fileContent(FileFormat.PNG, unsupported)));

        assertEquals(NoteImageThumbnailException.Reason.UNAVAILABLE, failure.reason());
    }

    @Test
    void providerStreamCloseFailureMapsToStorageUnavailable() throws Exception {
        byte[] bytes = png(2, 2, true);
        FileContent source =
                new FileContent(
                        metadata(FileFormat.PNG, bytes.length, "source.png"),
                        streamThatFailsOnClose(bytes));

        var failure =
                assertThrows(
                        com.krishnamurti.horizon.file.api.FileOperationException.class,
                        () -> service.generate(source));

        assertEquals("STORAGE_UNAVAILABLE", failure.reason().name());
    }

    @Test
    void providerStreamReadFailureMapsToStorageUnavailable() {
        InputStream brokenStream =
                new InputStream() {
                    @Override
                    public int read() throws IOException {
                        throw new IOException("provider read failed");
                    }

                    @Override
                    public int read(byte[] target, int offset, int length) throws IOException {
                        throw new IOException("provider read failed");
                    }
                };
        FileContent source = content(FileFormat.PNG, "source.png", 1, brokenStream);

        var failure =
                assertThrows(
                        com.krishnamurti.horizon.file.api.FileOperationException.class,
                        () -> service.generate(source));

        assertEquals("STORAGE_UNAVAILABLE", failure.reason().name());
    }

    @Test
    void providerStreamCloseFailureOverridesInvalidImageFailure() {
        FileContent source =
                new FileContent(
                        metadata(FileFormat.PNG, 1, "invalid.png"),
                        streamThatFailsOnClose(new byte[] {1}));

        NoteImageThumbnailException failure =
                assertThrows(NoteImageThumbnailException.class, () -> service.generate(source));

        assertEquals("TEMPORARY_STORAGE", failure.reason().name());
        assertEquals(
                "UNAVAILABLE", ((NoteImageThumbnailException) failure.getCause()).reason().name());
    }

    @Test
    void temporarySpoolCreationFailureMapsToServiceUnavailable() {
        NoteImageThumbnailService serviceWithUnavailableTemporaryStorage =
                new NoteImageThumbnailService(
                        1_048_576,
                        new java.util.concurrent.Semaphore(1),
                        () -> {
                            throw new java.io.IOException("private filesystem detail");
                        });

        NoteImageThumbnailException failure =
                assertThrows(
                        NoteImageThumbnailException.class,
                        () ->
                                serviceWithUnavailableTemporaryStorage.generate(
                                        fileContent(FileFormat.PNG, new byte[] {1})));

        assertEquals("TEMPORARY_STORAGE", failure.reason().name());
    }

    @Test
    void unsupportedPrivateTemporaryStorageMapsToServiceUnavailableBeforeReading()
            throws Exception {
        byte[] bytes = png(8, 4, false);
        TrackingInputStream input = new TrackingInputStream(bytes);
        FileContent source = content(FileFormat.PNG, "source.png", bytes.length, input);
        NoteImageThumbnailService unsupportedStorage =
                new NoteImageThumbnailService(
                        1_048_576,
                        new java.util.concurrent.Semaphore(1),
                        () -> {
                            throw new UnsupportedOperationException(
                                    "private permissions unavailable");
                        });

        NoteImageThumbnailException failure =
                assertThrows(
                        NoteImageThumbnailException.class,
                        () -> unsupportedStorage.generate(source));

        assertEquals("TEMPORARY_STORAGE", failure.reason().name());
        assertEquals(
                bytes.length,
                input.available(),
                "source bytes are untouched without private storage");
        assertTrue(input.closed.get());
    }

    @Test
    void privateSpoolFileCreationFailureMapsToServiceUnavailable() throws Exception {
        Path[] spoolDirectory = new Path[1];
        NoteImageThumbnailService serviceWithMissingSpoolDirectory =
                new NoteImageThumbnailService(
                        1_048_576,
                        new java.util.concurrent.Semaphore(1),
                        () -> {
                            spoolDirectory[0] =
                                    Files.createTempDirectory("horizon-thumbnail-missing-");
                            Files.delete(spoolDirectory[0]);
                            return spoolDirectory[0];
                        });

        NoteImageThumbnailException failure =
                assertThrows(
                        NoteImageThumbnailException.class,
                        () ->
                                serviceWithMissingSpoolDirectory.generate(
                                        fileContent(FileFormat.PNG, png(8, 4, false))));

        assertEquals("TEMPORARY_STORAGE", failure.reason().name());
        assertFalse(Files.exists(spoolDirectory[0]));
    }

    @Test
    void temporarySpoolCleanupFailureOverridesInvalidImageFailure() throws Exception {
        java.nio.file.Path[] spoolDirectory = new java.nio.file.Path[1];
        NoteImageThumbnailService serviceWithTemporaryDirectory =
                new NoteImageThumbnailService(
                        1_048_576,
                        new java.util.concurrent.Semaphore(1),
                        () -> {
                            spoolDirectory[0] =
                                    java.nio.file.Files.createTempDirectory(
                                            "horizon-thumbnail-cleanup-test-");
                            return spoolDirectory[0];
                        });
        java.io.InputStream input =
                new java.io.InputStream() {
                    private boolean obstructionCreated;
                    private boolean byteReturned;

                    @Override
                    public int read() throws java.io.IOException {
                        createCleanupObstruction();
                        if (byteReturned) return -1;
                        byteReturned = true;
                        return 1;
                    }

                    @Override
                    public int read(byte[] bytes, int offset, int length)
                            throws java.io.IOException {
                        if (length == 0) return 0;
                        createCleanupObstruction();
                        if (byteReturned) return -1;
                        bytes[offset] = 1;
                        byteReturned = true;
                        return 1;
                    }

                    private void createCleanupObstruction() throws java.io.IOException {
                        if (obstructionCreated) return;
                        java.nio.file.Files.createFile(spoolDirectory[0].resolve("obstruction"));
                        obstructionCreated = true;
                    }
                };

        try (input) {
            NoteImageThumbnailException failure =
                    assertThrows(
                            NoteImageThumbnailException.class,
                            () ->
                                    serviceWithTemporaryDirectory.generate(
                                            new FileContent(
                                                    metadata(FileFormat.PNG, 1, "invalid.png"),
                                                    input)));

            assertEquals("TEMPORARY_STORAGE", failure.reason().name());
            assertEquals(
                    "UNAVAILABLE",
                    ((NoteImageThumbnailException) failure.getCause()).reason().name());
        } finally {
            java.nio.file.Files.deleteIfExists(spoolDirectory[0].resolve("obstruction"));
            java.nio.file.Files.deleteIfExists(spoolDirectory[0]);
        }
    }

    private static ByteArrayInputStream streamThatFailsOnClose(byte[] bytes) {
        return new ByteArrayInputStream(bytes) {
            @Override
            public void close() throws java.io.IOException {
                throw new java.io.IOException("provider stream close failed");
            }
        };
    }

    private static FileContent blockingContent(
            byte[] bytes, CountDownLatch started, CountDownLatch release) {
        return content(
                FileFormat.PNG,
                "blocked.png",
                bytes.length,
                new BlockingInputStream(bytes, started, release));
    }

    private static FileContent fileContent(FileFormat format, byte[] bytes) {
        return content(
                format,
                "source." + extension(format),
                bytes.length,
                new ByteArrayInputStream(bytes));
    }

    private static FileContent content(
            FileFormat format, String filename, long size, InputStream input) {
        return new FileContent(metadata(format, size, filename), input);
    }

    private static FileMetadata metadata(FileFormat format, long size, String filename) {
        return new FileMetadata(filename, mediaType(format), format, size, "0".repeat(64));
    }

    private static String extension(FileFormat format) {
        return switch (format) {
            case JPEG -> "jpg";
            case PNG -> "png";
            case WEBP -> "webp";
            case GIF -> "gif";
            default -> throw new IllegalArgumentException("Unsupported test image format");
        };
    }

    private static String mediaType(FileFormat format) {
        return switch (format) {
            case JPEG -> "image/jpeg";
            case PNG -> "image/png";
            case WEBP -> "image/webp";
            case GIF -> "image/gif";
            default -> throw new IllegalArgumentException("Unsupported test image format");
        };
    }

    private static byte[] fixture(String name) throws IOException {
        try (InputStream input = NoteImageThumbnailServiceTest.class.getResourceAsStream(name)) {
            assertNotNull(input, "Missing fixture " + name);
            return input.readAllBytes();
        }
    }

    private static byte[] jpeg(int width, int height) throws IOException {
        BufferedImage image = new BufferedImage(width, height, BufferedImage.TYPE_INT_RGB);
        for (int y = 0; y < height; y++) {
            for (int x = 0; x < width; x++) {
                image.setRGB(x, y, new Color(x % 255, y % 255, (x + y) % 255).getRGB());
            }
        }
        ByteArrayOutputStream output = new ByteArrayOutputStream();
        assertTrue(ImageIO.write(image, "jpeg", output));
        return output.toByteArray();
    }

    private static byte[] png(int width, int height, boolean transparent) throws IOException {
        BufferedImage image =
                new BufferedImage(
                        width,
                        height,
                        transparent ? BufferedImage.TYPE_INT_ARGB : BufferedImage.TYPE_INT_RGB);
        for (int y = 0; y < height; y++) {
            for (int x = 0; x < width; x++) {
                image.setRGB(x, y, x == 0 && y == 0 && transparent ? 0 : Color.RED.getRGB());
            }
        }
        ByteArrayOutputStream output = new ByteArrayOutputStream();
        assertTrue(ImageIO.write(image, "png", output));
        return output.toByteArray();
    }

    private static byte[] noisyPng(int width, int height) throws IOException {
        BufferedImage image = new BufferedImage(width, height, BufferedImage.TYPE_INT_RGB);
        Random random = new Random(79);
        for (int y = 0; y < height; y++) {
            for (int x = 0; x < width; x++) {
                image.setRGB(x, y, random.nextInt(1 << 24));
            }
        }
        ByteArrayOutputStream output = new ByteArrayOutputStream();
        assertTrue(ImageIO.write(image, "png", output));
        assertTrue(output.size() > 1_048_576, "fixture must exceed the output cap");
        return output.toByteArray();
    }

    private static byte[] pngHeader(int width, int height) {
        ByteBuffer header = ByteBuffer.allocate(24).order(ByteOrder.BIG_ENDIAN);
        header.put(new byte[] {(byte) 0x89, 'P', 'N', 'G', 13, 10, 26, 10});
        header.putInt(13).put(new byte[] {'I', 'H', 'D', 'R'});
        header.putInt(width).putInt(height);
        return header.array();
    }

    private static byte[] withExifOrientation(byte[] jpeg, int orientation) {
        return withExifOrientation(jpeg, orientation, ByteOrder.LITTLE_ENDIAN);
    }

    private static byte[] withExifOrientation(byte[] jpeg, int orientation, ByteOrder order) {
        ByteBuffer exif = ByteBuffer.allocate(32).order(order);
        exif.put(new byte[] {'E', 'x', 'i', 'f', 0, 0});
        exif.put(order == ByteOrder.LITTLE_ENDIAN ? new byte[] {'I', 'I'} : new byte[] {'M', 'M'});
        exif.putShort((short) 42);
        exif.putInt(8);
        exif.putShort((short) 1);
        exif.putShort((short) 0x0112);
        exif.putShort((short) 3);
        exif.putInt(1);
        exif.putShort((short) orientation);
        exif.putShort((short) 0);
        exif.putInt(0);
        byte[] payload = exif.array();
        int segmentLength = payload.length + 2;
        ByteArrayOutputStream output = new ByteArrayOutputStream();
        output.write(jpeg, 0, 2);
        output.write(0xff);
        output.write(0xe1);
        output.write((segmentLength >>> 8) & 0xff);
        output.write(segmentLength & 0xff);
        output.writeBytes(payload);
        output.write(jpeg, 2, jpeg.length - 2);
        return output.toByteArray();
    }

    private static BufferedImage decode(byte[] bytes) throws IOException {
        return ImageIO.read(new ByteArrayInputStream(bytes));
    }

    private static String imageFormat(byte[] bytes) throws IOException {
        try (ImageInputStream input =
                ImageIO.createImageInputStream(new ByteArrayInputStream(bytes))) {
            var reader = ImageIO.getImageReaders(input).next();
            try {
                return reader.getFormatName().toLowerCase(java.util.Locale.ROOT);
            } finally {
                reader.dispose();
            }
        }
    }

    private static final class TrackingInputStream extends ByteArrayInputStream {
        private final AtomicBoolean closed = new AtomicBoolean();

        private TrackingInputStream(byte[] bytes) {
            super(bytes);
        }

        @Override
        public void close() throws IOException {
            closed.set(true);
            super.close();
        }
    }

    private static final class BlockingInputStream extends ByteArrayInputStream {
        private final CountDownLatch started;
        private final CountDownLatch release;
        private final AtomicBoolean blocked = new AtomicBoolean();

        private BlockingInputStream(byte[] bytes, CountDownLatch started, CountDownLatch release) {
            super(bytes);
            this.started = started;
            this.release = release;
        }

        @Override
        public synchronized int read(byte[] bytes, int offset, int length) {
            blockOnce();
            return super.read(bytes, offset, length);
        }

        @Override
        public synchronized int read() {
            blockOnce();
            return super.read();
        }

        private void blockOnce() {
            if (!blocked.compareAndSet(false, true)) return;
            started.countDown();
            try {
                if (!release.await(5, TimeUnit.SECONDS)) {
                    throw new IllegalStateException("test did not release the blocked source");
                }
            } catch (InterruptedException exception) {
                Thread.currentThread().interrupt();
                throw new IllegalStateException("blocked source interrupted", exception);
            }
        }
    }
}
