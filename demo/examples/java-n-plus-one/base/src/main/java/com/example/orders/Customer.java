package com.example.orders;

import java.util.Objects;

/**
 * A customer account. {@code region} is the sales region the account is assigned to, for example
 * {@code "EMEA"} or {@code "NA-WEST"}.
 */
public record Customer(long id, String name, String email, String region) {

    public Customer {
        Objects.requireNonNull(name, "name");
        Objects.requireNonNull(email, "email");
        Objects.requireNonNull(region, "region");
    }
}
