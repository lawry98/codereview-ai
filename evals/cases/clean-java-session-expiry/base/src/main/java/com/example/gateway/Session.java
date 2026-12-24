package com.example.gateway;

import java.time.Instant;

public record Session(String id, String userId, Instant openedAt, Instant lastSeenAt) {

    public Session(String id, String userId, Instant openedAt) {
        this(id, userId, openedAt, openedAt);
    }

    public Session seenAt(Instant time) {
        return new Session(id, userId, openedAt, time);
    }
}
