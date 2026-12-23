package com.example.catalog

import org.springframework.http.HttpStatus
import org.springframework.web.bind.annotation.GetMapping
import org.springframework.web.bind.annotation.PathVariable
import org.springframework.web.bind.annotation.RequestMapping
import org.springframework.web.bind.annotation.RestController
import org.springframework.web.server.ResponseStatusException

@RestController
@RequestMapping("/api/products")
class ProductController(private val products: ProductRepository) {

    @GetMapping("/{id}")
    fun get(@PathVariable id: Long): ProductSummary =
        products.findPublished(id) ?: throw ResponseStatusException(HttpStatus.NOT_FOUND)

    @GetMapping("/{id}/margins")
    fun margins(@PathVariable id: Long): ProductMargins =
        products.findMargins(id) ?: throw ResponseStatusException(HttpStatus.NOT_FOUND)
}
