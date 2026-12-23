package com.example.catalog

import org.springframework.jdbc.core.simple.JdbcClient
import org.springframework.stereotype.Repository

data class ProductSummary(val id: Long, val name: String, val priceCents: Long)

@Repository
class ProductRepository(private val jdbc: JdbcClient) {

    fun findPublished(id: Long): ProductSummary? =
        jdbc.sql("SELECT id, name, price_cents FROM products WHERE id = :id AND published")
            .param("id", id)
            .query(ProductSummary::class.java)
            .optional()
            .orElse(null)
}
