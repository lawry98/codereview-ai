package com.example.orders;

import java.util.List;
import java.util.NoSuchElementException;
import java.util.Objects;

public class OrderService {

    private final OrderRepository orders;
    private final CustomerRepository customers;

    public OrderService(OrderRepository orders, CustomerRepository customers) {
        this.orders = Objects.requireNonNull(orders, "orders");
        this.customers = Objects.requireNonNull(customers, "customers");
    }

    public List<Order> ordersForCustomer(long customerId) {
        if (customers.findById(customerId).isEmpty()) {
            throw new NoSuchElementException("Unknown customer " + customerId);
        }
        return orders.findByCustomerId(customerId);
    }

    /**
     * Cancels an order that has not shipped yet. Cancelling an already cancelled order is a no-op.
     *
     * @throws NoSuchElementException if there is no order with this id
     * @throws IllegalStateException if the order has already shipped
     */
    public Order cancel(long orderId) {
        Order order = orders.findById(orderId)
                .orElseThrow(() -> new NoSuchElementException("Unknown order " + orderId));

        if (order.status() == Order.Status.CANCELLED) {
            return order;
        }
        if (order.status() == Order.Status.SHIPPED) {
            throw new IllegalStateException("Order " + orderId + " has already shipped");
        }

        Order cancelled = order.withStatus(Order.Status.CANCELLED);
        orders.save(cancelled);
        return cancelled;
    }
}
