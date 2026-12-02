import { expect, it } from "vite-plus/test";

import { buttonVariants } from "./button";

it("gives every default-size button its height and padding, and tints only the primary variant", () => {
  const classes = (variant?: "default" | "ghost" | "outline") =>
    buttonVariants({ variant }).split(" ");
  for (const variant of [undefined, "ghost", "outline"] as const) {
    expect(classes(variant)).toContain("h-9");
    expect(classes(variant).some((name) => name.startsWith("px-"))).toBe(true);
  }
  expect(classes()).toContain("glass-tint");
  // The tint belongs to the primary variant, not to a size every variant shares.
  expect(classes("ghost")).not.toContain("glass-tint");
  expect(classes("outline")).not.toContain("glass-tint");
  expect(buttonVariants({ size: "sm" }).split(" ")).toContain("glass-tint");
});
