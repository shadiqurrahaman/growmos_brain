import { createElement } from "react";
import { renderToString } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { ErrorBoundary, ErrorFallback } from "./ErrorBoundary";

describe("ErrorBoundary", () => {
  it("switches to the failed state when a child throws", () => {
    expect(ErrorBoundary.getDerivedStateFromError()).toEqual({ failed: true });
  });

  it("fallback is a short card with a Reload button and no technical text", () => {
    const html = renderToString(createElement(ErrorFallback, { onReload: () => {} }));
    expect(html).toContain("Something went wrong");
    expect(html).toContain("Reload");
    expect(html).not.toMatch(/stack|at .*\(/i);
  });

  it("renders its children when nothing fails", () => {
    const html = renderToString(createElement(ErrorBoundary, null, createElement("p", null, "fine")));
    expect(html).toContain("fine");
  });
});
