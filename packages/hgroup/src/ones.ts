// Playing multiple 1's (`play-order-1s`, level 3): the order a player's clued 1's play in, and so
// which one a 1 clue is about.
import type { CardId, Clue, Moment, Seat } from "@hanabi/engine";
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
 * `ids` (clued 1's in `seat`'s hand, leftmost first) in the order they play: a 1 clue's Chop Focus
 * first (newest clue first), since Chop Focus beats the Fresh 1's Rule, then the rest by
 * `freshFirst`. `chopFoci` are the foci of the 1 clues that newly touched a chop.
 */
export function onesOrder(
  opening: Moment,
  chopFoci: readonly CardId[],
  seat: Seat,
  ids: readonly CardId[],
): CardId[] {
  const first = chopFoci.toReversed().filter((id) => ids.includes(id));
  return uniqBy([
    ...first,
    ...freshFirst(
      opening,
      seat,
      ids.filter((id) => !first.includes(id)),
    ),
  ]);
}

/** The foci of `readings`' 1 clues that newly touched a chop: the cards Chop Focus plays first. */
export const chopFoci = (
  readings: readonly { readonly clue: Clue; readonly focus: CardId; readonly onChop: boolean }[],
): CardId[] =>
  readings.filter((reading) => reading.onChop && isOneClue(reading.clue)).map(({ focus }) => focus);
