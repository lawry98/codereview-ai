package com.example.inventory;

/** Units of a SKU on hand in one warehouse, and the level at which purchasing reorders it. */
public record StockLevel(String sku, String warehouse, int onHand, int reorderPoint) {}
