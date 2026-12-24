// @vitest-environment jsdom
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";

import { SearchResults } from "./SearchResults";

const hit = {
  id: "a-102",
  slug: "change-billing-address",
  title: "Change the billing address on an invoice",
  excerpt: "Open Billing, pick the invoice and choose Edit address.",
};

afterEach(cleanup);

describe("SearchResults", () => {
  it("links each hit to its article", () => {
    render(<SearchResults query="billing" hits={[hit]} />);
    expect(screen.getByRole("link").getAttribute("href")).toBe("/articles/change-billing-address");
  });

  it("marks every word of the query in titles and excerpts, whatever its case", () => {
    const { container } = render(<SearchResults query="INVOICE billing" hits={[hit]} />);
    const marked = Array.from(container.querySelectorAll("mark"), (mark) => mark.textContent);
    expect(marked).toEqual(["billing", "invoice", "Billing", "invoice"]);
    expect(screen.getByRole("link").textContent).toBe(hit.title);
  });

  it("says so when nothing matches", () => {
    render(<SearchResults query="refund" hits={[]} />);
    expect(screen.getByText("No articles match “refund”.")).toBeTruthy();
  });
});
