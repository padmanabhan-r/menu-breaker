import { describe, expect, it } from "vitest";
import { nanpDigits, pickFromResults, writtenIn, type SearchResult } from "../src/lookup";

// Two results as a real search for an airline's support line returned them.
const RESULTS: SearchResult[] = [
  {
    title: "Help Center Overview | Delta Air Lines",
    link: "https://www.delta.com/us/en/need-help/overview",
    snippet: "To speak with a representative about a new or existing reservation, call 800-221-1212 (toll-free within the U.S.)",
  },
  {
    title: "Delta Air Lines Contact",
    link: "https://www.gtra.com/delta-contact/",
    snippet: "Other Delta contact numbers: Current Flight Information: 800.325.1999",
  },
];

describe("company lookup", () => {
  it("reads North American numbers however they are written", () => {
    expect(nanpDigits("1-800-221-1212")).toBe("8002211212");
    expect(nanpDigits("(800) 221 1212")).toBe("8002211212");
    expect(nanpDigits("221-1212")).toBeNull();
    expect(writtenIn("8003251999", "call 800.325.1999 now")).toBe(true);
  });

  it("keeps a number that is in the result it came from", () => {
    const raw = JSON.stringify({
      company: "Delta Air Lines",
      number: "800-221-1212",
      label: "Reservations",
      hours: null,
      source: 0,
      others: [{ label: "Flight information", number: "800.325.1999" }],
    });
    const f = pickFromResults(raw, RESULTS, 0.002);
    expect(f).toMatchObject({ number: "+18002211212", display: "800-221-1212", source: { url: RESULTS[0]!.link } });
    expect(f?.others).toEqual([{ label: "Flight information", display: "800-325-1999" }]);
  });

  it("credits the right result when the model names the wrong one", () => {
    const f = pickFromResults(JSON.stringify({ number: "800-325-1999", source: 0 }), RESULTS, 0);
    expect(f?.source.url).toBe(RESULTS[1]!.link);
  });

  it("refuses a number that no result contains", () => {
    expect(pickFromResults(JSON.stringify({ number: "800-555-0100", source: 0 }), RESULTS, 0)).toBeNull();
    expect(pickFromResults(JSON.stringify({ number: null }), RESULTS, 0)).toBeNull();
    expect(pickFromResults("not json", RESULTS, 0)).toBeNull();
  });

  it("offers only toll-free lines as alternatives", () => {
    const results = [{ ...RESULTS[0]!, snippet: RESULTS[0]!.snippet + " Atlanta office 404-209-3434" }];
    const raw = JSON.stringify({ number: "800-221-1212", source: 0, others: [{ label: "Office", number: "404-209-3434" }] });
    expect(pickFromResults(raw, results, 0)?.others).toEqual([]);
  });

  it("drops other lines that were made up", () => {
    const raw = JSON.stringify({ number: "800-221-1212", source: 0, others: [{ label: "Made up", number: "888-000-1111" }] });
    expect(pickFromResults(raw, RESULTS, 0)?.others).toEqual([]);
  });
});

describe("numbers written with letters", () => {
  it("reads the digits given beside a vanity number", () => {
    expect(nanpDigits("1-800-XFINITY (1-800-934-6489)")).toBe("8009346489");
    expect(nanpDigits("+1 (800) 221-1212")).toBe("8002211212");
    expect(nanpDigits("001-800-507-2884")).toBe("8005072884");
  });
});
