package com.example.audit;

import java.time.Clock;
import java.time.Instant;
import java.util.Objects;
import java.util.logging.Logger;

/** Deletes audit events older than the retention period. The maintenance scheduler runs it nightly. */
public final class AuditRetentionJob implements Runnable {

    private static final Logger LOG = Logger.getLogger(AuditRetentionJob.class.getName());
    private static final int BATCH_SIZE = 5_000;

    private final AuditEventRepository events;
    private final AuditSettings settings;
    private final Clock clock;

    public AuditRetentionJob(AuditEventRepository events, AuditSettings settings, Clock clock) {
        this.events = Objects.requireNonNull(events, "events");
        this.settings = Objects.requireNonNull(settings, "settings");
        this.clock = Objects.requireNonNull(clock, "clock");
    }

    @Override
    public void run() {
        long cutoff = clock.millis() - settings.retentionDays() * 24 * 60 * 60 * 1000;
        int total = 0;
        int deleted;
        do {
            deleted = events.deleteCreatedBefore(cutoff, BATCH_SIZE);
            total += deleted;
        } while (deleted == BATCH_SIZE);
        LOG.info("Deleted " + total + " audit events created before " + Instant.ofEpochMilli(cutoff));
    }
}
