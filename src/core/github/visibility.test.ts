import { describe, expect, it } from "vitest";

import { isPublicRepository } from "./visibility";

describe("isPublicRepository", () => {
  it.each([{ private: false }, { private: false, visibility: "public" }])("takes %j", (repository) => {
    expect(isPublicRepository(repository)).toBe(true);
  });

  it.each([
    null,
    undefined,
    {},
    { private: true },
    { private: true, visibility: "public" },
    { private: false, visibility: "private" },
    { private: false, visibility: "internal" },
    { private: false, visibility: null },
    { private: "false" },
    { private: 0, visibility: "public" },
    { visibility: "public" },
  ])("refuses %j", (repository) => {
    expect(isPublicRepository(repository)).toBe(false);
  });
});
