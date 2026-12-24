package com.example.orders;

import java.time.Instant;
import java.util.List;
import java.util.Optional;

public interface OrderRepository {

    Optional<Order> findById(long id);

    /** All orders of one customer, newest first. */
    List<Order> findByCustomerId(long customerId);

    /** Orders placed at or after {@code from} and before {@code to}, oldest first. */
    List<Order> findPlacedBetween(Instant from, Instant to);

    /** Inserts the order, or updates it when an order with the same id exists. */
    void save(Order order);
}
