package com.example.orders;

import java.math.BigDecimal;
import java.time.Instant;
import java.time.LocalDate;
import java.time.ZoneId;
import java.util.ArrayList;
import java.util.List;
import java.util.Map;
import java.util.Objects;
import java.util.TreeMap;

public class SalesReportService {

    private final OrderRepository orders;
    private final CustomerRepository customers;
    private final ZoneId reportZone;

    public SalesReportService(OrderRepository orders, CustomerRepository customers, ZoneId reportZone) {
        this.orders = Objects.requireNonNull(orders, "orders");
        this.customers = Objects.requireNonNull(customers, "customers");
        this.reportZone = Objects.requireNonNull(reportZone, "reportZone");
    }

    /**
     * Order count and revenue per customer region for one calendar day in the report time zone,
     * sorted by region. Cancelled orders are not counted.
     *
     * @param day the day to report on
     * @param region only report this region, or {@code null} for every region
     */
    public List<RegionSales> dailySales(LocalDate day, String region) {
        Instant from = day.atStartOfDay(reportZone).toInstant();
        Instant to = day.plusDays(1).atStartOfDay(reportZone).toInstant();

        Map<String, BigDecimal> revenue = new TreeMap<>();
        Map<String, Integer> orderCounts = new TreeMap<>();

        for (Order order : orders.findPlacedBetween(from, to)) {
            if (order.status() == Order.Status.CANCELLED) {
                continue;
            }

            Customer customer = customers.findById(order.customerId())
                    .orElseThrow(() -> new IllegalStateException(
                            "Order " + order.id() + " references unknown customer " + order.customerId()));

            if (region == null || customer.region() == region) {
                revenue.merge(customer.region(), order.total(), BigDecimal::add);
                orderCounts.merge(customer.region(), 1, Integer::sum);
            }
        }

        List<RegionSales> report = new ArrayList<>(revenue.size());
        revenue.forEach((name, total) -> report.add(new RegionSales(name, orderCounts.get(name), total)));
        return report;
    }
}
