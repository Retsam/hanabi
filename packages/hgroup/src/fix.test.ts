// Scenario tests for the Fix Clue (level 3), from the H-Group site's level 3 examples. See
// docs/conventions/level-3.md.
import { type Action, playerView, type Rank, type Suit } from "@hanabi/engine";
import { deal, type Scenario } from "@hanabi/engine/testing";
import { describe, expect, it } from "vitest";
import { rankMoves } from "./moves.ts";
import { focusCards, privateKnowledge } from "./knowledge.ts";
import { names, read } from "./testing/knowledge.ts";

const BOB = 1;
const CATHY = 2;

const key = (action: Action) => JSON.stringify(action);

/** The judged move for `action`, for whoever is to play, at `level`. */
const judged = (game: Scenario, action: Action, level = 3) =>
  rankMoves(playerView(game.state, game.state.currentPlayer), level).find(
    (move) => key(move.action) === key(action),
  )!;

/** The top-ranked move for whoever is to play, at `level`. */
const top = (game: Scenario, level = 3) =>
  rankMoves(playerView(game.state, game.state.currentPlayer), level)[0]!;

/** The latest clue's reading from `seat`'s view at `level`. */
const lastReading = (game: Scenario, seat: number, level = 3) =>
  read(game, seat, level).readings.at(-1)!;

/** What `seat` knows a card could be, at `level`, as card names. */
const knows = (game: Scenario, seat: number, id: number, level = 3) =>
  names(privateKnowledge(playerView(game.state, seat), read(game, seat, level))[id]!);

const clueTo = (target: number, value: Suit | Rank): Action => ({
  type: "clue",
  target,
  clue: typeof value === "number" ? { kind: "rank", value } : { kind: "color", value },
});

describe("the Fix Clue", () => {
  // level-3#the-fix-clue: Bob's purple card can only be the p5 by Good Touch, and purple is up to 4,
  // so he will play it. It's really the p3. Alice clues 3, filling it in.
  const purple = deal({
    hands: [
      ["g4", "y4", "b4", "r4", "g3"],
      ["r4", "y2", "p*3", "g2", "b4"],
      ["r3", "y3", "b3", "g4", "p4"],
    ],
    stacks: { purple: 4 },
  });
  const bobsPurple = purple.cardAt(2, BOB);
  const fixed = purple.clue(BOB, 3);

  it("is needed: Bob would play the purple card as the p5", () => {
    expect(knows(purple, BOB, bobsPurple)).toEqual(["p5"]);
  });

  it("is mandated: one clue to stop a misplay is worth it", () => {
    const move = top(purple);
    expect(move.action).toEqual(clueTo(BOB, 3));
    expect(move.category).toBe("mandated");
    expect(move.reasons.map((reason) => reason.convention)).toEqual(["fix-clue", "misplay-cost"]);
  });

  it("is read as a fix, and Bob discards the card", () => {
    const reading = lastReading(fixed, BOB);
    expect(reading.focus).toBe(bobsPurple);
    expect(reading.conventions).toEqual(["fix-clue"]);
    expect(knows(fixed, BOB, bobsPurple)).toEqual(["p3"]);
    const discard = judged(fixed, { type: "discard", cardId: bobsPurple });
    expect(discard.reasons[0]!.convention).toBe("trash");
  });

  it("is a level 3 convention: below it the clue is a misread play clue", () => {
    expect(judged(purple, clueTo(BOB, 3), 2).category).toBe("violates");
    expect(lastReading(fixed, BOB, 2).conventions).not.toContain("fix-clue");
  });
});

describe("the Fix Clue that touches other cards", () => {
  // level-3#the-fix-clue-that-touches-multiple-cards: Bob's 1 can only be the g1 by Good Touch. It's
  // really the b1. Alice's blue clue fixes it and touches a new blue card on slot 1 too.
  const blueOne = deal({
    hands: [
      ["g4", "y4", "p4", "r4", "g3"],
      ["b3", "r4", "g4", "b1*", "y4"],
      ["r3", "y3", "g3", "b4", "p3"],
    ],
    stacks: { red: 1, yellow: 1, blue: 1, purple: 1 },
  });
  const bobsOne = blueOne.cardAt(3, BOB);
  const bobsNewBlue = blueOne.cardAt(0, BOB);
  const fixed = blueOne.clue(BOB, "blue");

  it("is needed: Bob would play his 1 as the g1", () => {
    expect(knows(blueOne, BOB, bobsOne)).toEqual(["g1"]);
  });

  it("is mandated", () => {
    const move = judged(blueOne, clueTo(BOB, "blue"));
    expect(move.category).toBe("mandated");
    expect(move.reasons[0]!.convention).toBe("fix-clue");
  });

  it("is only a fix: the new blue card is not promised playable", () => {
    const reading = lastReading(fixed, BOB);
    expect(reading.focus).toBe(bobsOne);
    expect(reading.conventions).toEqual(["fix-clue", "fix-clue-multiple"]);
    expect(focusCards(reading, "play")).toEqual([]);
    expect(knows(fixed, BOB, bobsOne)).toEqual(["b1"]);
    expect(knows(fixed, BOB, bobsNewBlue)).toEqual(["b2", "b3", "b4", "b5"]);
  });

  it("is read as a play clue on the new card below level 3", () => {
    expect(lastReading(fixed, BOB, 2).focus).toBe(bobsNewBlue);
  });

  it("lets the other players read it the same way", () => {
    expect(lastReading(fixed, CATHY).focus).toBe(bobsOne);
  });
});
