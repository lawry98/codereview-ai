// @vitest-environment jsdom
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";

import { Button } from "@/components/ui/button";

// Smoke test for the jsdom + Testing Library + jest-dom setup.
describe("Button (jsdom smoke test)", () => {
  it("renders and handles clicks", async () => {
    const onClick = vi.fn();
    render(<Button onClick={onClick}>Analyze</Button>);

    const button = screen.getByRole("button", { name: "Analyze" });
    expect(button).toBeInTheDocument();
    expect(button).toHaveAttribute("data-variant", "default");

    await userEvent.setup().click(button);
    expect(onClick).toHaveBeenCalledTimes(1);
  });

  it("does not fire clicks when disabled", async () => {
    const onClick = vi.fn();
    render(
      <Button disabled onClick={onClick}>
        Analyze
      </Button>,
    );

    const button = screen.getByRole("button", { name: "Analyze" });
    expect(button).toBeDisabled();
    await userEvent.setup().click(button);
    expect(onClick).not.toHaveBeenCalled();
  });
});
