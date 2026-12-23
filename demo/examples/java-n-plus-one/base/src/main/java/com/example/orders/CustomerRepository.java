package com.example.orders;

import java.util.Collection;
import java.util.List;
import java.util.Optional;

public interface CustomerRepository {

    Optional<Customer> findById(long id);

    /**
     * Loads the customers with the given ids in a single query. Ids without a customer are skipped,
     * and the result is in no particular order.
     */
    List<Customer> findAllById(Collection<Long> ids);
}
