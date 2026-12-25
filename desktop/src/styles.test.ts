import { describe, expect, it } from "vitest";
import css from "./styles.css?raw";

describe("the style sheet", () => {
  it("sets the font and colour of buttons and fields only inside a layer, where a utility can override them", () => {
    // Whatever stands outside a cascade layer beats everything inside one: a
    // bare `button { color: inherit }` made every button ignore its text-* classes.
    expect(css).toMatch(/@layer base \{\s*button,/);
    const bare = css
      .replace(/\/\*[\s\S]*?\*\//g, "")
      .match(/^(?:button|select|input|textarea)\b[^{]*\{[^}]*\}/gm) ?? [];
    expect(bare.length).toBeGreaterThan(0); // the pattern still finds rules
    expect(bare.filter((rule) => /[{;\s](?:font|color)[a-z-]*\s*:/.test(rule))).toEqual([]);
  });
});
