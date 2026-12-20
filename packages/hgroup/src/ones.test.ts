// Scenario tests for Playing Multiple 1's (level 3), from the H-Group site's level 3 examples. See
// docs/conventions/level-3.md.
import { playerView } from "@hanabi/engine";
import { deal, type Scenario } from "@hanabi/engine/testing";
import { describe, expect, it } from "vitest";
import { rankMoves } from "./moves.ts";
import { read } from "./testing/knowledge.ts";

const ALICE = 0;
const BOB = 1;
const CATHY = 2;

/** The cards whoever is to play would play, best first, at `level`, as slots in their hand. */
const playOrder = (game: Scenario, level = 3) => {
  const seat = game.state.currentPlayer;
  const hand = game.state.hands[seat]!;
  return rankMoves(playerView(game.state, seat), level).flatMap(({ action, category }) =>
    action.type === "play" && category !== "violates" ? [hand.indexOf(action.cardId)] : [],
  );
};

/** The slot that the focus of the latest clue to `target` is in, read at `level`. */
const focusSlot = (game: Scenario, target: number, level = 3) => {
  const reading = read(game, target, level).readings.findLast((each) => each.target === target);
  return game.state.hands[target]!.indexOf(reading!.focus);
};

// level-3#part-1---play-order-inversion-in-the-starting-hand: on the first turn Alice clues 1 to
// Bob, touching three 1's on slots 2, 3 and 4 (here 1 to 3, counting from 0).
const opening = deal({
  hands: [
    ["g4", "y4", "b4", "r4", "p5"],
    ["g3", "y1", "b1", "p1", "p3"],
    ["r3", "y3", "b3", "g2", "y5"],
  ],
}).clue(BOB, 1);

describe("playing multiple 1's", () => {
  it("plays 1's from the starting hand oldest first", () => {
    expect(playOrder(opening)).toEqual([3, 2, 1]);
  });

  it("is a level 3 convention: below it, clued cards play leftmost first", () => {
    expect(playOrder(opening, 2)).toEqual([1, 2, 3]);
  });

  it("reads a 1 clue as focused on the 1 that plays first", () => {
    expect(focusSlot(opening, BOB)).toBe(3);
    expect(focusSlot(opening, BOB, 2)).toBe(1);
  });

  it("is read the same way by the other players", () => {
    const bobsFocus = read(opening, ALICE, 3).readings.at(-1)!.focus;
    expect(opening.state.hands[BOB]!.indexOf(bobsFocus)).toBe(3);
  });

  it("keeps the order when a 1 clue touches no new card", () => {
    // Bob and Cathy give 5 Saves, then Alice clues 1 to Bob again.
    const again = opening.clue(CATHY, 5).clue(ALICE, 5).clue(BOB, 1);
    expect(playOrder(again)).toEqual([3, 2, 1]);
  });

  // level-3#part-2---the-fresh-1s-rule: Bob plays his oldest 1 and draws an r1. Alice clues 1 again,
  // touching the new card and re-touching the other two.
  const fresh = opening.play(3).clue(ALICE, 4).clue(BOB, 1);

  it("plays Fresh 1's before the ones from the starting hand", () => {
    expect(fresh.hands[BOB]).toEqual(["r1", "g3", "y1", "b1", "p3"]);
    expect(playOrder(fresh)).toEqual([0, 3, 2]);
    expect(focusSlot(fresh, BOB)).toBe(0);
  });

  // level-3#part-3---the-chop-focus-exception: Alice discards from slot 5 and draws a 1, then Bob's
  // 1 clue touches her slots 1, 2, 3 and 5, including her chop. The site has r2 and b2 on the
  // stacks; here nothing has played, so the four 1's can all be good.
  const chopFocus = deal({
    hands: [
      ["g1", "b1", "g4", "p1", "r4"],
      ["r3", "y3", "b3", "g3", "p3"],
      ["r4", "y4", "b4", "g3", "p4"],
    ],
    clueTokens: 7,
  })
    .discard(4)
    .clue(ALICE, 1)
    .discard(4);

  it("plays the chop focus first, then Fresh 1's, then the rest oldest first", () => {
    expect(chopFocus.hands[ALICE]).toEqual(["r1", "g1", "b1", "g4", "p1"]);
    expect(focusSlot(chopFocus, ALICE)).toBe(4);
    expect(playOrder(chopFocus)).toEqual([4, 0, 2, 1]);
  });

  it("plays leftmost first below level 3, even with a chop focus", () => {
    expect(playOrder(chopFocus, 2)).toEqual([0, 1, 2, 4]);
  });
});
