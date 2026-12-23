package com.example.gateway;

import java.time.Duration;
import java.time.Instant;
import java.time.InstantSource;
import java.util.Map;
import java.util.Objects;
import java.util.Optional;
import java.util.UUID;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.ConcurrentMap;

/** The gateway's open client sessions. Safe to use from any thread. */
public final class SessionRegistry {

    private final ConcurrentMap<String, Session> sessions = new ConcurrentHashMap<>();
    private final InstantSource clock;

    public SessionRegistry(InstantSource clock) {
        this.clock = Objects.requireNonNull(clock, "clock");
    }

    public Session open(String userId) {
        Session session = new Session(UUID.randomUUID().toString(), userId, clock.instant());
        sessions.put(session.id(), session);
        return session;
    }

    /** Records activity on a session. Empty if the session is not open. */
    public Optional<Session> touch(String sessionId) {
        return Optional.ofNullable(sessions.computeIfPresent(sessionId, (id, session) -> session.seenAt(clock.instant())));
    }

    public void close(String sessionId) {
        sessions.remove(sessionId);
    }

    /** Closes every session with no activity for longer than {@code idleTimeout} and returns how many it closed. */
    public int closeIdle(Duration idleTimeout) {
        Instant cutoff = clock.instant().minus(idleTimeout);
        int closed = 0;
        for (Map.Entry<String, Session> entry : sessions.entrySet()) {
            Session session = entry.getValue();
            if (session.lastSeenAt().isBefore(cutoff) && sessions.remove(entry.getKey(), session)) {
                closed++;
            }
        }
        return closed;
    }

    public int size() {
        return sessions.size();
    }
}
