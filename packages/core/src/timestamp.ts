import * as DateTime from "effect/DateTime";

/** Epoch millis as the ISO string tools and webhook bodies show. */
export const isoAt = (millis: number) => DateTime.formatIso(DateTime.makeUnsafe(millis));
