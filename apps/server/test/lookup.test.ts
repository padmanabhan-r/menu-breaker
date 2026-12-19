import { describe, expect, it } from "vitest";
import { firstTollFree, nanpDigits, ownSite, pickFromResults, rankResults, vanityDigits, writtenIn, type SearchResult } from "../src/lookup";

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

describe("whose site a number is on", () => {
  const r = (link: string, snippet: string, title = "Contact us"): SearchResult => ({ title, link, snippet });

  it("knows a company's own address", () => {
    expect(ownSite("https://www.att.com/support/contact-us/", "AT&T")).toBe(true);
    expect(ownSite("https://www.aa.com/contact", "American Airlines")).toBe(true);
    expect(ownSite("https://help.united.com/", "United Airlines")).toBe(true);
    expect(ownSite("https://investors.fedex.com/shareowner-services", "FedEx")).toBe(true);
    expect(ownSite("https://callahuman.example.com/phone-number/ATT", "AT&T")).toBe(false);
    expect(ownSite("https://www.seattletimes.com/business/att-outage/", "AT&T")).toBe(false);
    expect(ownSite("https://www.consumer-advocate.example.org/company-contacts/expedia/", "Expedia")).toBe(false);
  });

  it("puts the company's own contact page first and leaves directories out", () => {
    const results = [
      r("https://callahuman.example.com/phone-number/ATT", "Call AT&T at 800-288-2020", "AT&T phone number | Call a Human"),
      r("https://www.att.com/support/contact-us/", "Wireless support: 800-331-0500", "Contact AT&T"),
    ];
    const pool = rankResults(results, "AT&T");
    expect(pool.map((p) => p.link)).toEqual(["https://www.att.com/support/contact-us/"]);
  });

  it("skips investor pages when a customer page has a number", () => {
    const results = [
      r("https://investors.fedex.com/shareowner-services", "Shareowner services 800-446-2617", "Shareowner Services"),
      r("https://www.fedex.com/en-us/customer-support.html", "Call 1.800.463.3339", "Customer Support | FedEx"),
    ];
    expect(rankResults(results, "FedEx").map((p) => p.tier)).toEqual([0]);
  });

  it("uses another site only when nothing better has a number, and says so", () => {
    const results = [
      r("https://www.consumer-advocate.example.org/company-contacts/expedia/", "Expedia customer service: 866-310-5768", "Expedia contacts"),
      r("https://www.expedia.com/service/", "Get help with your trip", "Customer Service | Expedia"),
    ];
    const pool = rankResults(results, "Expedia");
    expect(pool[0]!.link).toContain("expedia.com");
    const f = pickFromResults(JSON.stringify({ number: "866-310-5768", label: "Customer service", source: 1 }), pool, 0, "Expedia");
    expect(f).toMatchObject({ ownSite: false, label: "Customer service, from a third-party page" });
  });

  it("says when the number is from the company's investor pages", () => {
    const results = [r("https://investors.fedex.com/shareowner-services", "Shareowner services 800-446-2617", "Shareowner Services")];
    const f = pickFromResults(JSON.stringify({ number: "800-446-2617", label: "Shareowner services", source: 0 }), rankResults(results, "FedEx"), 0, "FedEx");
    expect(f?.label).toBe("Shareowner services, not from a support page");
    expect(f?.ownSite).toBe(true);
  });

  it("reads a number spelled with letters, only when it is written in the result", () => {
    expect(vanityDigits("1-800-HILTONS")).toBe("8004458667");
    expect(vanityDigits("1-800-UNITED-1")).toBe("8008648331");
    const results = [r("https://www.hilton.com/en/help/", "Reservations: 1-800-HILTONS", "Hilton Help")];
    expect(pickFromResults(JSON.stringify({ number: "1-800-HILTONS", source: 0 }), results, 0, "Hilton")?.display).toBe("800-445-8667");
    expect(pickFromResults(JSON.stringify({ number: "1-800-HILTONZ", source: 0 }), results, 0, "Hilton")).toBeNull();
  });

  it("takes the JSON out of a reply with words around it, and falls back to a number on the best page", () => {
    const results = [r("https://www.homedepot.com/c/customer_service", "Call 1-800-466-3337 for help", "Customer Service | The Home Depot")];
    expect(pickFromResults('Here you go: {"number":"1-800-466-3337","source":0}', results, 0, "The Home Depot")?.display).toBe("800-466-3337");
    expect(firstTollFree(results, 0, "The Home Depot")).toMatchObject({ display: "800-466-3337", ownSite: true, label: "Number on this page" });
  });
});
