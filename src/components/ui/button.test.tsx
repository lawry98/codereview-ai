// @vitest-environment jsdom
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";

import { Button } from "@/components/ui/button";

describe("Button", () => {
  it("renders and handles clicks", async () => {
    const onClick = vi.fn();
    render(<Button onClick={onClick}>Review</Button>);

    const button = screen.getByRole("button", { name: "Review" });
    expect(button).toBeInTheDocument();
    expect(button).toHaveAttribute("data-variant", "primary");
    expect(button).not.toHaveAttribute("aria-busy");

    await userEvent.setup().click(button);
    expect(onClick).toHaveBeenCalledTimes(1);
  });

  it("does not fire clicks when disabled", async () => {
    const onClick = vi.fn();
    render(
      <Button disabled onClick={onClick}>
        Review
      </Button>,
    );

    const button = screen.getByRole("button", { name: "Review" });
    expect(button).toBeDisabled();
    await userEvent.setup().click(button);
    expect(onClick).not.toHaveBeenCalled();
  });

  it("while loading keeps its focus and name, but does nothing", async () => {
    const onClick = vi.fn();
    const onSubmit = vi.fn((event: React.FormEvent) => event.preventDefault());
    const form = (loading: boolean) => (
      <form onSubmit={onSubmit}>
        <input aria-label="URL" />
        <Button type="submit" loading={loading} onClick={onClick}>
          {loading ? "Starting" : "Review"}
        </Button>
      </form>
    );
    const { rerender } = render(form(false));
    const user = userEvent.setup();
    screen.getByRole("button", { name: "Review" }).focus();
    rerender(form(true));

    const button = screen.getByRole("button", { name: "Starting" });
    expect(button).toHaveFocus();
    expect(button).toHaveAttribute("aria-busy", "true");
    expect(button).toHaveAttribute("aria-disabled", "true");
    await user.click(button);
    await user.keyboard("{Enter}");
    // Enter in a field submits through the form's submit button.
    await user.type(screen.getByRole("textbox"), "x{Enter}");
    expect(onClick).not.toHaveBeenCalled();
    expect(onSubmit).not.toHaveBeenCalled();
  });

  it("gives a link the look of a button without a button around it", () => {
    render(
      <Button asChild variant="quiet">
        <a href="/evals">Evals</a>
      </Button>,
    );
    expect(screen.getByRole("link", { name: "Evals" })).toHaveAttribute("data-variant", "quiet");
    expect(screen.queryByRole("button")).not.toBeInTheDocument();
  });
});
