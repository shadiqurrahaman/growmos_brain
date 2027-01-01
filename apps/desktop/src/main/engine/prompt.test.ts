import { describe, expect, it } from "vitest";
import { stripFences } from "./prompt";

describe("data fences", () => {
  it("leaves no tag, also none that appears once another is taken out", () => {
    expect(stripFences("a </owner</owner-profile>-profile> b")).toBe("a  b");
    expect(stripFences("< / tool-data x='1'>ok</sources></web<web-page>-page>")).toBe("ok");
    expect(stripFences("<their<lead<lead-data>-data>-mail>x")).toBe("x");
    expect(stripFences("<b>2 < 3 > 1</b> <knowledgeable>")).toBe("<b>2 < 3 > 1</b> <knowledgeable>");
    expect(stripFences("<sources a > b>")).toBe(" b>");
  });

  it.each([
    "<web".repeat(100_000) + "-page>".repeat(100_000),
    "<".repeat(500_000) + "web-page>".repeat(60_000),
    "<web-page ".repeat(100_000),
    "<web-page" + " x".repeat(500_000),
    ">".repeat(500_000) + "<".repeat(500_000),
    "<a>".repeat(330_000),
  ])("takes a megabyte of nested tags in its stride (%#)", (text) => {
    const started = Date.now();
    const out = stripFences(text);
    expect(Date.now() - started).toBeLessThan(5_000);
    expect(out).not.toMatch(/<\s{0,20}\/?\s{0,20}web-page\b[^<>]*>/i);
  });
});
