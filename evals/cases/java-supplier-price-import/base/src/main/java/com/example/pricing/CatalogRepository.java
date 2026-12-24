package com.example.pricing;

import java.math.BigDecimal;

public interface CatalogRepository {

    /** Sets a supplier's price for one of their items; {@code false} if they have no item with that SKU. */
    boolean updateSupplierPrice(String supplierId, String sku, BigDecimal unitPrice);
}
