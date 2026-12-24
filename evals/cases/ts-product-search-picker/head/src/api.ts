export interface Customer {
  id: string;
  name: string;
}

export interface Product {
  id: string;
  sku: string;
  name: string;
  priceCents: number;
}

async function getJson<T>(path: string, signal?: AbortSignal): Promise<T> {
  const response = await fetch(path, { signal, headers: { Accept: "application/json" } });
  if (!response.ok) {
    throw new Error(`GET ${path} failed with status ${response.status}`);
  }
  return (await response.json()) as T;
}

export function fetchCustomer(id: string, signal?: AbortSignal): Promise<Customer> {
  return getJson<Customer>(`/api/customers/${encodeURIComponent(id)}`, signal);
}

export function searchProducts(query: string, signal?: AbortSignal): Promise<Product[]> {
  return getJson<Product[]>(`/api/products?search=${encodeURIComponent(query)}`, signal);
}
