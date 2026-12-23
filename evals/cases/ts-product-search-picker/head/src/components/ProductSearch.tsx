import { useEffect, useId, useState } from "react";
import { searchProducts, type Product } from "../api";

const MIN_QUERY_LENGTH = 2;
const DEBOUNCE_MS = 250;

interface ProductSearchProps {
  onSelect: (product: Product) => void;
}

function formatPrice(cents: number): string {
  return (cents / 100).toLocaleString("en-US", { style: "currency", currency: "USD" });
}

export default function ProductSearch({ onSelect }: ProductSearchProps) {
  const inputId = useId();
  const [query, setQuery] = useState("");
  const [results, setResults] = useState<Product[]>([]);
  const [error, setError] = useState<string | null>(null);

  const term = query.trim();
  const active = term.length >= MIN_QUERY_LENGTH;

  useEffect(() => {
    if (!active) return;
    const timer = setTimeout(() => {
      searchProducts(term)
        .then((products) => {
          setResults(products);
          setError(null);
        })
        .catch(() => setError("Product search is unavailable. Try again in a moment."));
    }, DEBOUNCE_MS);
    return () => clearTimeout(timer);
  }, [active, term]);

  function choose(product: Product) {
    onSelect(product);
    setQuery("");
    setResults([]);
  }

  return (
    <section className="product-search">
      <label htmlFor={inputId}>Add a product</label>
      <input
        id={inputId}
        type="search"
        value={query}
        onChange={(event) => setQuery(event.target.value)}
        placeholder="Name or SKU"
        autoComplete="off"
      />
      {active && error && <p role="alert">{error}</p>}
      {active && (
        <ul className="search-results">
          {results.map((product) => (
            <li key={product.id} className="search-result" onClick={() => choose(product)}>
              <span className="name">{product.name}</span>
              <span className="sku">{product.sku}</span>
              <span className="price">{formatPrice(product.priceCents)}</span>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
