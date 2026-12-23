package com.example.orders;

import java.math.BigDecimal;
import java.time.Instant;
import java.util.Objects;

public record Order(long id, long customerId, Order.Status status, BigDecimal total, Instant placedAt) {

    public enum Status {
        PLACED,
        PAID,
        SHIPPED,
        CANCELLED
    }

    public Order {
        Objects.requireNonNull(status, "status");
        Objects.requireNonNull(total, "total");
        Objects.requireNonNull(placedAt, "placedAt");
    }

    public Order withStatus(Status newStatus) {
        return new Order(id, customerId, newStatus, total, placedAt);
    }
}
