package com.example.audit;

import java.util.List;

public interface AuditEventRepository {

    void append(AuditEvent event);

    /** The newest events for a target, newest first, at most {@code limit} of them. */
    List<AuditEvent> findByTarget(String target, int limit);

    /**
     * Deletes the oldest events created before {@code epochMillis}, at most {@code limit} of them.
     *
     * @return how many events were deleted
     */
    int deleteCreatedBefore(long epochMillis, int limit);
}
