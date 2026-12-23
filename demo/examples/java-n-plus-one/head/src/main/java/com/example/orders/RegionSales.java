package com.example.orders;

import java.math.BigDecimal;

/** Sales of one region in a report period: the number of orders and their combined total. */
public record RegionSales(String region, int orderCount, BigDecimal revenue) {
}
