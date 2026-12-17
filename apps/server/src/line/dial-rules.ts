import { isTollFreeNanp } from "@mb/protocol";

/** A real call may dial US and Canadian toll-free numbers and listed test numbers, never a blocked one. */
export function dialable(number: string, never: ReadonlySet<string>, test: ReadonlySet<string>): boolean {
  return !never.has(number) && (isTollFreeNanp(number) || test.has(number));
}
