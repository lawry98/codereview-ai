package com.example.catalog

import org.springframework.jdbc.core.simple.JdbcClient
import org.springframework.stereotype.Repository

data class ProductSummary(val id: Long, val name: String, val priceCents: Long)

data class ProductMargins(
    val id: Long,
    val name: String,
    val published: Boolean,
    val priceCents: Long,
    val supplierCostCents: Long,
    val shippingCostCents: Long,
) {
    val marginCents: Long
        get() = priceCents - supplierCostCents - shippingCostCents
}

@Repository
class ProductRepository(private val jdbc: JdbcClient) {

    fun findPublished(id: Long): ProductSummary? =
        jdbc.sql("SELECT id, name, price_cents FROM products WHERE id = :id AND published")
            .param("id", id)
            .query(ProductSummary::class.java)
            .optional()
            .orElse(null)

    fun findMargins(id: Long): ProductMargins? =
        jdbc.sql(
            """
            SELECT p.id, p.name, p.published, p.price_cents, c.supplier_cost_cents, c.shipping_cost_cents
            FROM products p
            JOIN product_costs c ON c.product_id = p.id
            WHERE p.id = :id
            """.trimIndent(),
        )
            .param("id", id)
            .query(ProductMargins::class.java)
            .optional()
            .orElse(null)
}
