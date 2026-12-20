// Playing multiple 1's (`play-order-1s`, level 3): the order a player's clued 1's play in, and so
// which one a 1 clue is about.
import type { CardId, Clue, Moment, Seat } from "@hanabi/engine";
import type { PastReading } from "./knowledge.ts";
import { uniqBy } from "./util.ts";

/** Whether a clue is a number 1 clue. */
export const isOneClue = (clue: Clue) => clue.kind === "rank" && clue.value === 1;

/** Whether a card has been touched by a number 1 clue. */
export const touchedByOne = (moment: Moment, id: CardId) =>
  moment.clues[id]!.touchedBy.some(isOneClue);

/**
 * `ids` (cards in `seat`'s hand, leftmost first) in the order 1's play without a clue's focus
 * deciding: Fresh 1's (cards drawn after the deal) first, newest first, then the 1's from the
 * starting hand, oldest first. `opening` is the table as dealt.
 */
export function freshFirst(opening: Moment, seat: Seat, ids: readonly CardId[]): CardId[] {
  const starting = opening.hands[seat]!;
  return [
    ...ids.filter((id) => !starting.includes(id)),
    ...ids.filter((id) => starting.includes(id)).toReversed(),
  ];
}

/**
 * `ids` (clued 1's in `seat`'s hand, leftmost first) in the order they play: the focus of a 1 clue
 * first (newest clue first), since a 1 clue is about the 1 that plays first and Chop Focus beats the
 * Fresh 1's Rule; then the rest by `freshFirst`.
 */
export function onesOrder(
  opening: Moment,
  readings: readonly PastReading[],
  seat: Seat,
  ids: readonly CardId[],
): CardId[] {
  const foci = readings
    .filter((reading) => reading.target === seat && isOneClue(reading.clue))
    .map((reading) => reading.focus)
    .toReversed()
    .filter((id) => ids.includes(id));
  const rest = ids.filter((id) => !foci.includes(id));
  return uniqBy([...foci, ...freshFirst(opening, seat, rest)]);
}
