import { useState } from "react";
import type { Product } from "./api";
import ProductSearch from "./components/ProductSearch";

interface OrderLine {
  product: Product;
  quantity: number;
}

export default function App() {
  const [lines, setLines] = useState<OrderLine[]>([]);

  function addProduct(product: Product) {
    setLines((current) =>
      current.some((line) => line.product.id === product.id)
        ? current.map((line) => (line.product.id === product.id ? { ...line, quantity: line.quantity + 1 } : line))
        : [...current, { product, quantity: 1 }],
    );
  }

  return (
    <div className="app">
      <h1>Order desk</h1>
      <ProductSearch onSelect={addProduct} />
      <h2>Order</h2>
      <ul className="order-lines">
        {lines.map((line) => (
          <li key={line.product.id}>
            {line.quantity} &times; {line.product.name}
          </li>
        ))}
      </ul>
    </div>
  );
}
