package com.example.audit;

import java.util.Objects;

/** One recorded administrative action. Times are epoch milliseconds, as stored in audit_events. */
public record AuditEvent(long id, String actor, String action, String target, long createdAtMillis) {

    public AuditEvent {
        Objects.requireNonNull(actor, "actor");
        Objects.requireNonNull(action, "action");
        Objects.requireNonNull(target, "target");
    }
}
