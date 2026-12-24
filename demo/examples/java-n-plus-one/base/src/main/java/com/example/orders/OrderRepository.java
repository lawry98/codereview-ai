package com.example.orders;

import java.util.List;
import java.util.Optional;

public interface OrderRepository {

    Optional<Order> findById(long id);

    /** All orders of one customer, newest first. */
    List<Order> findByCustomerId(long customerId);

    /** Inserts the order, or updates it when an order with the same id exists. */
    void save(Order order);
}
