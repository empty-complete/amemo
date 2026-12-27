import { dayText } from "../ui/format";

/** A day as the page shows it, for getByText: a date of the samples has its year once that year is over. */
export const dayOf = (at: string) => dayText(at, "ru").replace(/\s/g, " ");
