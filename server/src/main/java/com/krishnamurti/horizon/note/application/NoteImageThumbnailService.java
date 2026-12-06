package com.krishnamurti.horizon.note.application;

import com.krishnamurti.horizon.file.api.model.FileContent;
import com.krishnamurti.horizon.file.api.model.FileFormat;
import com.krishnamurti.horizon.file.api.model.FileMetadata;
import java.awt.AlphaComposite;
import java.awt.Graphics2D;
import java.awt.RenderingHints;
import java.awt.geom.AffineTransform;
import java.awt.image.BufferedImage;
import java.io.DataInputStream;
import java.io.FilterInputStream;
import java.io.IOException;
import java.io.InputStream;
import java.nio.ByteBuffer;
import java.nio.ByteOrder;
import java.nio.file.Files;
import java.nio.file.Path;
import java.nio.file.attribute.PosixFilePermission;
import java.nio.file.attribute.PosixFilePermissions;
import java.util.Arrays;
import java.util.Iterator;
import java.util.Locale;
import java.util.Set;
import java.util.concurrent.Semaphore;
import java.util.function.Supplier;
import javax.imageio.IIOImage;
import javax.imageio.ImageIO;
import javax.imageio.ImageReadParam;
import javax.imageio.ImageReader;
import javax.imageio.ImageWriteParam;
import javax.imageio.ImageWriter;
import javax.imageio.metadata.IIOMetadata;
import javax.imageio.stream.ImageInputStream;
import javax.imageio.stream.ImageOutputStreamImpl;
import org.springframework.stereotype.Component;

/** Generates bounded, ephemeral PNG previews from authorized Note image content. */
@Component
public final class NoteImageThumbnailService {
    private static final String IMAGE_CONTENT_UNAVAILABLE = "Image content is unavailable";
    static final long MAX_SOURCE_BYTES = 100L * 1024 * 1024;
    private static final long MAX_SOURCE_PIXELS = 16_000_000;
    private static final int MAX_SOURCE_DIMENSION = 8_192;
    private static final int MAX_THUMBNAIL_WIDTH = 480;
    private static final int MAX_THUMBNAIL_HEIGHT = 360;
    private static final int MAX_OUTPUT_BYTES = 1_048_576;
    private static final int MAX_READ_CHUNK_BYTES = 32 * 1024;
    private static final Set<PosixFilePermission> PRIVATE_DIRECTORY_PERMISSIONS =
            Set.of(
                    PosixFilePermission.OWNER_READ,
                    PosixFilePermission.OWNER_WRITE,
                    PosixFilePermission.OWNER_EXECUTE);
    private static final Set<PosixFilePermission> PRIVATE_FILE_PERMISSIONS =
            Set.of(PosixFilePermission.OWNER_READ, PosixFilePermission.OWNER_WRITE);
    private final int maximumOutputBytes;
    private final Semaphore generationSlots;
    private final TempSpoolDirectoryFactory tempSpoolDirectoryFactory;

    public NoteImageThumbnailService() {
        this(
                MAX_OUTPUT_BYTES,
                new Semaphore(2),
                NoteImageThumbnailService::createPrivateTempDirectory);
    }

    NoteImageThumbnailService(int maximumOutputBytes, Semaphore generationSlots) {
        this(
                maximumOutputBytes,
                generationSlots,
                NoteImageThumbnailService::createPrivateTempDirectory);
    }

    NoteImageThumbnailService(
            int maximumOutputBytes,
            Semaphore generationSlots,
            TempSpoolDirectoryFactory tempSpoolDirectoryFactory) {
        if (maximumOutputBytes <= 0)
            throw new IllegalArgumentException("Output limit must be positive");
        this.maximumOutputBytes = maximumOutputBytes;
        this.generationSlots = generationSlots;
        this.tempSpoolDirectoryFactory = tempSpoolDirectoryFactory;
    }

    public byte[] generate(FileContent source) {
        return generate(() -> source, null);
    }

    /** Acquires a bounded generation slot before opening provider content. */
    public byte[] generate(Supplier<FileContent> sourceSupplier, FileMetadata expectedMetadata) {
        if (sourceSupplier == null) throw unavailable(IMAGE_CONTENT_UNAVAILABLE);
        if (!generationSlots.tryAcquire()) {
            throw new NoteImageThumbnailException(
                    NoteImageThumbnailException.Reason.SATURATED,
                    "Image thumbnail processing is temporarily unavailable");
        }
        try {
            FileContent source = sourceSupplier.get();
            if (source == null) throw unavailable(IMAGE_CONTENT_UNAVAILABLE);
            try (InputStream input = storageReadStream(source.stream())) {
                FileMetadata metadata = source.metadata();
                if ((expectedMetadata != null && !expectedMetadata.equals(metadata))
                        || !isSupported(metadata.validatedFormat())
                        || metadata.sizeBytes() <= 0
                        || metadata.sizeBytes() > MAX_SOURCE_BYTES) {
                    throw unavailable(IMAGE_CONTENT_UNAVAILABLE);
                }
                return generateBounded(input, metadata);
            }
        } catch (NoteImageThumbnailException failure) {
            NoteImageThumbnailException cleanupFailure = temporaryStorageFailureFrom(failure);
            if (cleanupFailure != null) throw cleanupFailure;
            throw failure;
        } catch (com.krishnamurti.horizon.file.api.FileOperationException failure) {
            NoteImageThumbnailException cleanupFailure = temporaryStorageFailureFrom(failure);
            if (cleanupFailure != null) throw cleanupFailure;
            throw failure;
        } catch (IOException | RuntimeException failure) {
            NoteImageThumbnailException cleanupFailure = temporaryStorageFailureFrom(failure);
            if (cleanupFailure != null) throw cleanupFailure;
            throw new NoteImageThumbnailException(
                    NoteImageThumbnailException.Reason.UNAVAILABLE,
                    "Image thumbnail is unavailable",
                    failure);
        } finally {
            generationSlots.release();
        }
    }

    private static InputStream storageReadStream(InputStream source) {
        return new FilterInputStream(source) {
            @Override
            public int read() throws IOException {
                try {
                    return super.read();
                } catch (IOException failure) {
                    throw storageUnavailable(failure);
                }
            }

            @Override
            public int read(byte[] bytes, int offset, int length) throws IOException {
                try {
                    return super.read(bytes, offset, length);
                } catch (IOException failure) {
                    throw storageUnavailable(failure);
                }
            }

            @Override
            public void close() throws IOException {
                try {
                    super.close();
                } catch (IOException failure) {
                    throw storageUnavailable(failure);
                }
            }
        };
    }

    private static com.krishnamurti.horizon.file.api.FileOperationException storageUnavailable(
            IOException cause) {
        return new com.krishnamurti.horizon.file.api.FileOperationException(
                com.krishnamurti.horizon.file.api.FileOperationException.Reason.STORAGE_UNAVAILABLE,
                "Image storage is temporarily unavailable",
                cause);
    }

    private byte[] generateBounded(InputStream input, FileMetadata metadata) throws IOException {
        Path spoolDirectory;
        try {
            spoolDirectory = tempSpoolDirectoryFactory.create();
        } catch (IOException | SecurityException | UnsupportedOperationException failure) {
            throw temporaryStorage(failure);
        }
        try (TemporarySpoolFiles spoolFiles = new TemporarySpoolFiles(spoolDirectory)) {
            Path spool;
            try {
                spool = createPrivateTempFile(spoolDirectory);
            } catch (IOException | SecurityException failure) {
                throw temporaryStorage(failure);
            }
            spoolFiles.trackSourceFile(spool);
            long sourceSize;
            try {
                sourceSize = spool(input, spool);
            } catch (IOException | SecurityException failure) {
                throw temporaryStorage(failure);
            }
            if (sourceSize != metadata.sizeBytes()) {
                throw unavailable(IMAGE_CONTENT_UNAVAILABLE);
            }
            try (ImageInputStream imageInput = ImageIO.createImageInputStream(spool.toFile())) {
                if (imageInput == null) throw unavailable(IMAGE_CONTENT_UNAVAILABLE);
                Iterator<ImageReader> readers = ImageIO.getImageReaders(imageInput);
                if (!readers.hasNext()) throw unavailable(IMAGE_CONTENT_UNAVAILABLE);
                ImageReader reader = readers.next();
                try {
                    reader.setInput(imageInput, false, false);
                    if (toFormat(reader.getFormatName()) != metadata.validatedFormat()) {
                        throw unavailable(IMAGE_CONTENT_UNAVAILABLE);
                    }
                    int orientation =
                            metadata.validatedFormat() == FileFormat.JPEG
                                    ? exifOrientation(spool)
                                    : 1;
                    DecodedImage decoded = readFirstFrame(reader, metadata.validatedFormat());
                    checkDimensions(decoded.width(), decoded.height());
                    BufferedImage oriented = orient(decoded.image(), orientation);
                    return encodeThumbnail(oriented);
                } finally {
                    reader.dispose();
                }
            }
        }
    }

    private static NoteImageThumbnailException temporaryStorage(Throwable cause) {
        return new NoteImageThumbnailException(
                NoteImageThumbnailException.Reason.TEMPORARY_STORAGE,
                "Image thumbnail processing is temporarily unavailable",
                cause);
    }

    private static NoteImageThumbnailException temporaryStorageFailureFrom(
            Throwable primaryFailure) {
        for (Throwable suppressedFailure : primaryFailure.getSuppressed()) {
            if (suppressedFailure instanceof NoteImageThumbnailException thumbnailFailure
                    && thumbnailFailure.reason()
                            == NoteImageThumbnailException.Reason.TEMPORARY_STORAGE) {
                return temporaryStorage(primaryFailure);
            }
            if (suppressedFailure
                            instanceof
                            com.krishnamurti.horizon.file.api.FileOperationException storageFailure
                    && storageFailure.reason()
                            == com.krishnamurti.horizon.file.api.FileOperationException.Reason
                                    .STORAGE_UNAVAILABLE) {
                return temporaryStorage(primaryFailure);
            }
        }
        return null;
    }

    private static Path createPrivateTempDirectory() throws IOException {
        return Files.createTempDirectory(
                "horizon-note-thumbnail-",
                PosixFilePermissions.asFileAttribute(PRIVATE_DIRECTORY_PERMISSIONS));
    }

    private static Path createPrivateTempFile(Path directory) throws IOException {
        try {
            return Files.createTempFile(
                    directory,
                    "source-",
                    ".source",
                    PosixFilePermissions.asFileAttribute(PRIVATE_FILE_PERMISSIONS));
        } catch (UnsupportedOperationException unsupported) {
            // The parent is private, and platform temp-file defaults are used without POSIX views.
            return Files.createTempFile(directory, "source-", ".source");
        }
    }

    private long spool(InputStream input, Path destination) throws IOException {
        long total = 0;
        byte[] buffer = new byte[MAX_READ_CHUNK_BYTES];
        try (var output = Files.newOutputStream(destination)) {
            int read;
            while ((read = input.read(buffer)) != -1) {
                total = Math.addExact(total, read);
                if (total > MAX_SOURCE_BYTES) throw unavailable(IMAGE_CONTENT_UNAVAILABLE);
                output.write(buffer, 0, read);
            }
        } catch (ArithmeticException failure) {
            throw unavailable(IMAGE_CONTENT_UNAVAILABLE);
        }
        return total;
    }

    private DecodedImage readFirstFrame(ImageReader reader, FileFormat format) throws IOException {
        int width;
        int height;
        int offsetX = 0;
        int offsetY = 0;
        if (format == FileFormat.GIF) {
            IIOMetadata streamMetadata = reader.getStreamMetadata();
            org.w3c.dom.Node logicalScreen =
                    streamMetadata == null
                            ? null
                            : findNode(
                                    streamMetadata.getAsTree("javax_imageio_gif_stream_1.0"),
                                    "LogicalScreenDescriptor");
            width = integerAttribute(logicalScreen, "logicalScreenWidth", reader.getWidth(0));
            height = integerAttribute(logicalScreen, "logicalScreenHeight", reader.getHeight(0));
            IIOMetadata frameMetadata = reader.getImageMetadata(0);
            org.w3c.dom.Node descriptor =
                    frameMetadata == null
                            ? null
                            : findNode(
                                    frameMetadata.getAsTree("javax_imageio_gif_image_1.0"),
                                    "ImageDescriptor");
            int frameWidth = integerAttribute(descriptor, "imageWidth", reader.getWidth(0));
            int frameHeight = integerAttribute(descriptor, "imageHeight", reader.getHeight(0));
            offsetX = integerAttribute(descriptor, "imageLeftPosition", 0);
            offsetY = integerAttribute(descriptor, "imageTopPosition", 0);
            checkDimensions(width, height);
            checkDimensions(frameWidth, frameHeight);
            if ((long) offsetX + frameWidth > width || (long) offsetY + frameHeight > height) {
                throw unavailable(IMAGE_CONTENT_UNAVAILABLE);
            }
            int sample = samplingFactor(width, height);
            BufferedImage frame = readSubsampled(reader, sample);
            int canvasWidth = sampledSize(width, sample);
            int canvasHeight = sampledSize(height, sample);
            BufferedImage canvas =
                    new BufferedImage(canvasWidth, canvasHeight, BufferedImage.TYPE_INT_ARGB);
            Graphics2D graphics = canvas.createGraphics();
            try {
                graphics.setComposite(AlphaComposite.SrcOver);
                graphics.drawImage(frame, offsetX / sample, offsetY / sample, null);
            } finally {
                graphics.dispose();
                frame.flush();
            }
            return new DecodedImage(canvas, canvasWidth, canvasHeight);
        }

        width = reader.getWidth(0);
        height = reader.getHeight(0);
        checkDimensions(width, height);
        BufferedImage image = readSubsampled(reader, width, height);
        return new DecodedImage(image, width, height);
    }

    private static BufferedImage readSubsampled(ImageReader reader, int width, int height)
            throws IOException {
        return readSubsampled(reader, samplingFactor(width, height));
    }

    private static BufferedImage readSubsampled(ImageReader reader, int sample) throws IOException {
        ImageReadParam parameters = reader.getDefaultReadParam();
        if (sample > 1) {
            try {
                parameters.setSourceSubsampling(sample, sample, 0, 0);
            } catch (IllegalStateException | UnsupportedOperationException ignored) {
                parameters = reader.getDefaultReadParam();
            }
        }
        BufferedImage image = reader.read(0, parameters);
        if (image == null
                || image.getWidth() <= 0
                || image.getHeight() <= 0
                || image.getWidth() > MAX_SOURCE_DIMENSION
                || image.getHeight() > MAX_SOURCE_DIMENSION
                || (long) image.getWidth() * image.getHeight() > MAX_SOURCE_PIXELS) {
            if (image != null) image.flush();
            throw unavailable(IMAGE_CONTENT_UNAVAILABLE);
        }
        return image;
    }

    private byte[] encodeThumbnail(BufferedImage source) throws IOException {
        int width = source.getWidth();
        int height = source.getHeight();
        double ratio =
                Math.min(
                        1d,
                        Math.min(
                                (double) MAX_THUMBNAIL_WIDTH / width,
                                (double) MAX_THUMBNAIL_HEIGHT / height));
        int outputWidth = Math.max(1, (int) Math.round(width * ratio));
        int outputHeight = Math.max(1, (int) Math.round(height * ratio));
        int imageType =
                source.getColorModel().hasAlpha()
                        ? BufferedImage.TYPE_INT_ARGB
                        : BufferedImage.TYPE_INT_RGB;
        BufferedImage thumbnail = new BufferedImage(outputWidth, outputHeight, imageType);
        Graphics2D graphics = thumbnail.createGraphics();
        try {
            graphics.setComposite(AlphaComposite.Src);
            graphics.setRenderingHint(
                    RenderingHints.KEY_INTERPOLATION, RenderingHints.VALUE_INTERPOLATION_BICUBIC);
            graphics.setRenderingHint(
                    RenderingHints.KEY_RENDERING, RenderingHints.VALUE_RENDER_QUALITY);
            graphics.setRenderingHint(
                    RenderingHints.KEY_ANTIALIASING, RenderingHints.VALUE_ANTIALIAS_ON);
            graphics.drawImage(source, 0, 0, outputWidth, outputHeight, null);
        } finally {
            graphics.dispose();
            source.flush();
        }

        Iterator<ImageWriter> writers = ImageIO.getImageWritersByFormatName("png");
        if (!writers.hasNext()) {
            thumbnail.flush();
            throw unavailable("Image thumbnail is unavailable");
        }
        ImageWriter writer = writers.next();
        BoundedImageOutputStream output = new BoundedImageOutputStream(maximumOutputBytes);
        try (output) {
            writer.setOutput(output);
            ImageWriteParam parameters = writer.getDefaultWriteParam();
            writer.write(null, new IIOImage(thumbnail, null, null), parameters);
            output.flush();
            return output.bytes();
        } catch (OutputLimitExceeded failure) {
            throw unavailable("Image thumbnail exceeds the output limit");
        } finally {
            writer.dispose();
            thumbnail.flush();
        }
    }

    private static BufferedImage orient(BufferedImage source, int orientation) {
        int sourceWidth = source.getWidth();
        int sourceHeight = source.getHeight();
        boolean swap = orientation >= 5 && orientation <= 8;
        int width = swap ? sourceHeight : sourceWidth;
        int height = swap ? sourceWidth : sourceHeight;
        BufferedImage target =
                new BufferedImage(
                        width,
                        height,
                        source.getColorModel().hasAlpha()
                                ? BufferedImage.TYPE_INT_ARGB
                                : BufferedImage.TYPE_INT_RGB);
        AffineTransform transform = new AffineTransform();
        switch (orientation) {
            case 2 -> {
                transform.translate(sourceWidth, 0);
                transform.scale(-1, 1);
            }
            case 3 -> {
                transform.translate(sourceWidth, sourceHeight);
                transform.scale(-1, -1);
            }
            case 4 -> {
                transform.translate(0, sourceHeight);
                transform.scale(1, -1);
            }
            case 5 -> transform.setTransform(0, 1, 1, 0, 0, 0);
            case 6 -> transform.setTransform(0, 1, -1, 0, sourceHeight, 0);
            case 7 -> transform.setTransform(0, -1, -1, 0, sourceHeight, sourceWidth);
            case 8 -> transform.setTransform(0, -1, 1, 0, 0, sourceWidth);
            default -> {}
        }
        Graphics2D graphics = target.createGraphics();
        try {
            graphics.setComposite(AlphaComposite.Src);
            graphics.drawImage(source, transform, null);
        } finally {
            graphics.dispose();
            source.flush();
        }
        return target;
    }

    private static int exifOrientation(Path file) throws IOException {
        try (DataInputStream input = new DataInputStream(Files.newInputStream(file))) {
            return readJpegExifOrientation(input);
        } catch (java.io.EOFException truncated) {
            return 1;
        }
    }

    private static int readJpegExifOrientation(DataInputStream input) throws IOException {
        if (input.readUnsignedShort() != 0xffd8) return 1;
        return readJpegExifSegments(input);
    }

    private static int readJpegExifSegments(DataInputStream input) throws IOException {
        while (true) {
            int marker = readJpegMarker(input);
            if (marker == 0xda || marker == 0xd9) return 1;
            int length = input.readUnsignedShort();
            if (length < 2) return 1;
            int payloadLength = length - 2;
            int orientation = readJpegExifSegmentOrientation(input, marker, payloadLength);
            if (orientation != 1) return orientation;
        }
    }

    private static int readJpegExifSegmentOrientation(
            DataInputStream input, int marker, int payloadLength) throws IOException {
        if (marker != 0xe1 || payloadLength > 65_533) {
            input.skipNBytes(payloadLength);
            return 1;
        }
        byte[] payload = input.readNBytes(payloadLength);
        if (payload.length != payloadLength) return 1;
        return parseExifOrientation(payload);
    }

    private static int readJpegMarker(DataInputStream input) throws IOException {
        int prefix;
        do {
            prefix = input.readUnsignedByte();
        } while (prefix != 0xff);
        int marker;
        do {
            marker = input.readUnsignedByte();
        } while (marker == 0xff);
        return marker;
    }

    private static int parseExifOrientation(byte[] payload) {
        if (!hasExifHeader(payload)) return 1;
        ByteOrder order = exifByteOrder(payload);
        if (order == null) return 1;
        ByteBuffer tiff = ByteBuffer.wrap(payload).order(order);
        int directory = exifDirectory(tiff, payload.length);
        if (directory < 0) return 1;
        return orientationInExifDirectory(tiff, directory, payload.length);
    }

    private static boolean hasExifHeader(byte[] payload) {
        return payload.length >= 14
                && payload[0] == 'E'
                && payload[1] == 'x'
                && payload[2] == 'i'
                && payload[3] == 'f'
                && payload[4] == 0
                && payload[5] == 0;
    }

    private static ByteOrder exifByteOrder(byte[] payload) {
        if (payload[6] == 'I' && payload[7] == 'I') return ByteOrder.LITTLE_ENDIAN;
        if (payload[6] == 'M' && payload[7] == 'M') return ByteOrder.BIG_ENDIAN;
        return null;
    }

    private static int exifDirectory(ByteBuffer tiff, int payloadLength) {
        if (Short.toUnsignedInt(tiff.getShort(8)) != 42) return -1;
        long directoryOffset = Integer.toUnsignedLong(tiff.getInt(10));
        if (directoryOffset > payloadLength - 8) return -1;
        int directory = 6 + (int) directoryOffset;
        if (directory < 14 || directory + 2 > payloadLength) return -1;
        return directory;
    }

    private static int orientationInExifDirectory(
            ByteBuffer tiff, int directory, int payloadLength) {
        int entries = Short.toUnsignedInt(tiff.getShort(directory));
        for (int index = 0; index < entries; index++) {
            int entry = directory + 2 + index * 12;
            if (entry < 0 || entry + 12 > payloadLength) return 1;
            if (Short.toUnsignedInt(tiff.getShort(entry)) == 0x0112
                    && Short.toUnsignedInt(tiff.getShort(entry + 2)) == 3
                    && Integer.toUnsignedLong(tiff.getInt(entry + 4)) == 1) {
                int orientation = Short.toUnsignedInt(tiff.getShort(entry + 8));
                return orientation >= 1 && orientation <= 8 ? orientation : 1;
            }
        }
        return 1;
    }

    private static org.w3c.dom.Node findNode(org.w3c.dom.Node root, String name) {
        if (root == null) return null;
        if (name.equals(root.getNodeName())) return root;
        for (org.w3c.dom.Node child = root.getFirstChild();
                child != null;
                child = child.getNextSibling()) {
            org.w3c.dom.Node found = findNode(child, name);
            if (found != null) return found;
        }
        return null;
    }

    private static int integerAttribute(org.w3c.dom.Node node, String key, int fallback) {
        if (node == null
                || node.getAttributes() == null
                || node.getAttributes().getNamedItem(key) == null) {
            return fallback;
        }
        try {
            return Integer.parseInt(node.getAttributes().getNamedItem(key).getNodeValue());
        } catch (NumberFormatException invalid) {
            return fallback;
        }
    }

    private static int samplingFactor(int width, int height) {
        double reduction =
                Math.max(
                        (double) width / MAX_THUMBNAIL_WIDTH,
                        (double) height / MAX_THUMBNAIL_HEIGHT);
        return Math.max(1, (int) Math.ceil(reduction));
    }

    private static int sampledSize(int size, int sample) {
        return (size + sample - 1) / sample;
    }

    private static void checkDimensions(int width, int height) {
        if (width <= 0
                || height <= 0
                || width > MAX_SOURCE_DIMENSION
                || height > MAX_SOURCE_DIMENSION
                || (long) width * height > MAX_SOURCE_PIXELS) {
            throw unavailable("Image dimensions exceed the thumbnail limit");
        }
    }

    private static FileFormat toFormat(String name) {
        return switch (name.toLowerCase(Locale.ROOT)) {
            case "jpeg", "jpg" -> FileFormat.JPEG;
            case "png" -> FileFormat.PNG;
            case "webp" -> FileFormat.WEBP;
            case "gif" -> FileFormat.GIF;
            default -> throw unavailable("Image format is unavailable");
        };
    }

    private static boolean isSupported(FileFormat format) {
        return format == FileFormat.JPEG
                || format == FileFormat.PNG
                || format == FileFormat.WEBP
                || format == FileFormat.GIF;
    }

    private static NoteImageThumbnailException unavailable(String message) {
        return new NoteImageThumbnailException(
                NoteImageThumbnailException.Reason.UNAVAILABLE, message);
    }

    private record DecodedImage(BufferedImage image, int width, int height) {}

    private static final class TemporarySpoolFiles implements AutoCloseable {
        private final Path directory;
        private Path sourceFile;

        private TemporarySpoolFiles(Path directory) {
            this.directory = directory;
        }

        private void trackSourceFile(Path sourceFile) {
            this.sourceFile = sourceFile;
        }

        @Override
        public void close() {
            Throwable failure = null;
            if (sourceFile != null) {
                try {
                    Files.deleteIfExists(sourceFile);
                } catch (IOException | SecurityException deleteFailure) {
                    failure = deleteFailure;
                }
            }
            try {
                Files.deleteIfExists(directory);
            } catch (IOException | SecurityException deleteFailure) {
                if (failure == null) {
                    failure = deleteFailure;
                } else {
                    failure.addSuppressed(deleteFailure);
                }
            }
            if (failure != null) throw temporaryStorage(failure);
        }
    }

    @FunctionalInterface
    interface TempSpoolDirectoryFactory {
        Path create() throws IOException;
    }

    private static final class OutputLimitExceeded extends IOException {}

    private static final class BoundedImageOutputStream extends ImageOutputStreamImpl {
        private final byte[] output;
        private int outputLength;

        private BoundedImageOutputStream(int maximumBytes) {
            output = new byte[maximumBytes];
        }

        @Override
        public void write(int value) throws IOException {
            checkCapacity(1);
            output[(int) streamPos++] = (byte) value;
            outputLength = Math.max(outputLength, (int) streamPos);
            bitOffset = 0;
        }

        @Override
        public int read() throws IOException {
            checkClosed();
            bitOffset = 0;
            if (streamPos >= outputLength) return -1;
            return output[(int) streamPos++] & 0xff;
        }

        @Override
        public int read(byte[] bytes, int offset, int length) throws IOException {
            checkClosed();
            if (offset < 0 || length < 0 || (long) offset + length > bytes.length) {
                throw new IndexOutOfBoundsException();
            }
            if (length == 0) return 0;
            bitOffset = 0;
            if (streamPos >= outputLength) return -1;
            int count = (int) Math.min(length, outputLength - streamPos);
            System.arraycopy(output, (int) streamPos, bytes, offset, count);
            streamPos += count;
            return count;
        }

        @Override
        public void write(byte[] bytes, int offset, int length) throws IOException {
            if (offset < 0 || length < 0 || (long) offset + length > bytes.length) {
                throw new IndexOutOfBoundsException();
            }
            checkCapacity(length);
            System.arraycopy(bytes, offset, output, (int) streamPos, length);
            streamPos += length;
            outputLength = Math.max(outputLength, (int) streamPos);
            bitOffset = 0;
        }

        byte[] bytes() {
            return Arrays.copyOf(output, outputLength);
        }

        private void checkCapacity(int amount) throws OutputLimitExceeded {
            if (streamPos + amount > output.length) throw new OutputLimitExceeded();
        }

        @Override
        public void flushBefore(long position) throws IOException {
            super.flushBefore(position);
        }

        @Override
        public void close() throws IOException {
            super.close();
            Arrays.fill(output, (byte) 0);
            outputLength = 0;
        }
    }
}
