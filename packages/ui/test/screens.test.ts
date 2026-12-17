import { describe, expect, it } from "vitest";
import { createParser } from "@openuidev/react-lang";
import { library, screenSystemPrompt, EXAMPLES } from "../src";
import * as sample from "../../../apps/web/src/sample/screens";

const parser = createParser(library.toJSONSchema(), "Screen");

describe("hand-written screens", () => {
  const screens = { ...sample, ...Object.fromEntries(EXAMPLES.map((e, i) => [`example${i}`, e])) };
  for (const [name, text] of Object.entries(screens)) {
    it(`${name} parses with no errors`, () => {
      const result = parser.parse(text);
      expect(result.meta.errors).toEqual([]);
      expect(result.root).toBeTruthy();
    });
  }
});

describe("system prompt", () => {
  it("names every component and stays short", () => {
    const prompt = screenSystemPrompt();
    for (const name of Object.keys(library.components)) expect(prompt).toContain(name);
    expect(prompt.length).toBeLessThan(20000);
  });
});
