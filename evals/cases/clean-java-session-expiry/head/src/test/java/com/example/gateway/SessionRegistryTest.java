package com.example.gateway;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertTrue;

import java.time.Duration;
import java.time.Instant;
import org.junit.jupiter.api.Test;

class SessionRegistryTest {

    private static final Duration IDLE_TIMEOUT = Duration.ofMinutes(30);

    private Instant now = Instant.parse("2026-03-02T09:00:00Z");
    private final SessionRegistry registry = new SessionRegistry(() -> now);

    @Test
    void closesIdleSessionsAndKeepsActiveOnes() {
        Session idle = registry.open("ana");
        Session active = registry.open("ben");
        now = now.plus(Duration.ofMinutes(20));
        registry.touch(active.id());
        now = now.plus(Duration.ofMinutes(15));

        assertEquals(1, registry.closeIdle(IDLE_TIMEOUT));
        assertTrue(registry.touch(idle.id()).isEmpty());
        assertTrue(registry.touch(active.id()).isPresent());
    }

    @Test
    void keepsASessionIdleForExactlyTheTimeout() {
        registry.open("ana");
        now = now.plus(IDLE_TIMEOUT);

        assertEquals(0, registry.closeIdle(IDLE_TIMEOUT));
        assertEquals(1, registry.size());
    }

    @Test
    void closesEverySessionWhenAllAreIdle() {
        for (int i = 0; i < 100; i++) {
            registry.open("user-" + i);
        }
        now = now.plus(Duration.ofHours(1));

        assertEquals(100, registry.closeIdle(IDLE_TIMEOUT));
        assertEquals(0, registry.size());
    }
}
