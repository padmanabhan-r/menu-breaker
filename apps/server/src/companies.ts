/**
 * Customer-service lines the assistant has been tried on: each one's public toll-free number, from the company's own
 * site. A call to one of these needs no number typed in.
 */
export interface ListedCompany {
  id: string;
  name: string;
  /** For the picker's buttons. */
  short: string;
  number: string;
  kind: string;
}

export const COMPANIES: ListedCompany[] = [
  { id: "air-india", name: "Air India", short: "Air India", number: "+18886341407", kind: "Airline" },
  { id: "westjet", name: "WestJet", short: "WestJet", number: "+18889378538", kind: "Airline" },
  { id: "marriott", name: "Marriott Reservations", short: "Marriott", number: "+18882362427", kind: "Hotels" },
  { id: "apple", name: "Apple Support", short: "Apple", number: "+18002752273", kind: "Electronics" },
  { id: "costco", name: "Costco Member Services", short: "Costco", number: "+18007742678", kind: "Retail" },
];

export const listedCompany = (id: unknown) => COMPANIES.find((c) => c.id === id);

/** +18005551234 as 1-800-555-1234. */
export const display = (n: string) => n.replace(/^\+1(\d{3})(\d{3})(\d{4})$/, "1-$1-$2-$3");
