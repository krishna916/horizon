package com.krishnamurti.horizon.shared.domain;

import java.time.OffsetDateTime;
import java.time.ZoneOffset;
import java.time.temporal.ChronoUnit;

/**
 * Current-time source for persisted timestamps.
 *
 * <p>PostgreSQL {@code TIMESTAMPTZ} keeps microseconds, so values are truncated before they are
 * stored. That keeps a command response identical to every later read of the same column.
 */
public final class UtcTimestamps {

    private UtcTimestamps() {}

    public static OffsetDateTime now() {
        return OffsetDateTime.now(ZoneOffset.UTC).truncatedTo(ChronoUnit.MICROS);
    }
}
