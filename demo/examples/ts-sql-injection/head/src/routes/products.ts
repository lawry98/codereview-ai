import { Router } from "express";

import { query } from "../db";

export interface Product {
  id: number;
  name: string;
  description: string;
  priceCents: number;
  category: string;
  createdAt: string;
}

const PRODUCT_COLUMNS = `id, name, description, price_cents AS "priceCents", category, created_at AS "createdAt"`;
const DEFAULT_PAGE_SIZE = 20;
const MAX_PAGE_SIZE = 100;

function parsePageSize(raw: unknown): number {
  if (raw === undefined) return DEFAULT_PAGE_SIZE;
  const value = Number(raw);
  if (!Number.isInteger(value) || value < 1) return DEFAULT_PAGE_SIZE;
  return Math.min(value, MAX_PAGE_SIZE);
}

function parsePage(raw: unknown): number {
  const value = Number(raw);
  return Number.isInteger(value) && value >= 1 ? value : 1;
}

export const productsRouter = Router();

productsRouter.get("/", async (req, res, next) => {
  try {
    const pageSize = parsePageSize(req.query.pageSize);
    const page = parsePage(req.query.page);
    const products = await query<Product>(
      `SELECT ${PRODUCT_COLUMNS} FROM products ORDER BY created_at DESC, id DESC LIMIT $1 OFFSET $2`,
      [pageSize, (page - 1) * pageSize],
    );
    res.json({ page, pageSize, products });
  } catch (err) {
    next(err);
  }
});

productsRouter.get("/search", async (req, res, next) => {
  try {
    const term = typeof req.query.q === "string" ? req.query.q.trim() : "";
    if (term.length === 0) {
      res.status(400).json({ error: "Query parameter q is required" });
      return;
    }
    const limit = Number(req.query.limit) || DEFAULT_PAGE_SIZE;
    const products = await query<Product>(
      `SELECT ${PRODUCT_COLUMNS} FROM products
       WHERE name ILIKE '%${term}%' OR description ILIKE '%${term}%'
       ORDER BY name ASC
       LIMIT $1`,
      [limit],
    );
    res.json({ query: term, count: products.length, products });
  } catch (err) {
    next(err);
  }
});

productsRouter.get("/:id", async (req, res, next) => {
  try {
    const id = Number(req.params.id);
    if (!Number.isInteger(id) || id < 1) {
      res.status(400).json({ error: "Invalid product id" });
      return;
    }
    const rows = await query<Product>(`SELECT ${PRODUCT_COLUMNS} FROM products WHERE id = $1`, [id]);
    if (rows.length === 0) {
      res.status(404).json({ error: "Product not found" });
      return;
    }
    res.json(rows[0]);
  } catch (err) {
    next(err);
  }
});
