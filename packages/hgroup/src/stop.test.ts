// Scenario tests for the Fix Clue that gives no additional information, or Stop Clue (level 3), from
// the H-Group site's level 3 examples. See docs/conventions/level-3.md.
import { type Action, playerView } from "@hanabi/engine";
import { deal, type Scenario } from "@hanabi/engine/testing";
import { describe, expect, it } from "vitest";
import { privateKnowledge } from "./knowledge.ts";
import { rankMoves } from "./moves.ts";
import { names, read } from "./testing/knowledge.ts";

const BOB = 1;
const CATHY = 2;

const oneToBob: Action = { type: "clue", target: BOB, clue: { kind: "rank", value: 1 } };

/** Every move for whoever is to play, best first, at `level`. */
const ranked = (game: Scenario, level = 3) =>
  rankMoves(playerView(game.state, game.state.currentPlayer), level);

/** What `seat` knows a card could be, at `level`, as card names. */
const knows = (game: Scenario, seat: number, id: number, level = 3) =>
  names(privateKnowledge(playerView(game.state, seat), read(game, seat, level))[id]!);

/** The latest clue's reading from `seat`'s view at `level`. */
const lastReading = (game: Scenario, seat: number, level = 3) =>
  read(game, seat, level).readings.at(-1)!;

// Cathy holds the third r1, so the deck has none left for Bob to draw.
const cathy = ["r1", "y3", "b5", "g3", "p3"];

describe("the Fix Clue that gives no additional information", () => {
  // level-3#the-fix-clue-that-gives-no-additional-information: Alice's 1 clue touches three 1's.
  // Bob plays two of them. The last one is a second r1, but Bob thinks it's a g1, b1 or p1.
  const two = deal({
    hands: [["g4", "y4", "b4", "r4", "g2"], ["g4", "r1", "y1", "r1", "p4"], cathy],
  })
    .clue(BOB, 1)
    .play(3)
    .discard(4)
    .clue(CATHY, 5)
    .play(3)
    .discard(4);
  const bobsLastOne = two.cardAt(3, BOB);

  it("is needed: Bob would play his last 1", () => {
    expect(two.name(bobsLastOne)).toBe("r1");
    expect(knows(two, BOB, bobsLastOne)).toEqual(["g1", "b1", "p1"]);
  });

  it("is mandated", () => {
    const stop = ranked(two).find(
      (move) => JSON.stringify(move.action) === JSON.stringify(oneToBob),
    )!;
    expect(stop.category).toBe("mandated");
    expect(stop.reasons[0]!.convention).toBe("fix-clue-no-info");
  });

  it("tells Bob the card is bad", () => {
    const stopped = two.clue(BOB, 1);
    const reading = lastReading(stopped, BOB);
    expect(reading.conventions).toEqual(["fix-clue-no-info"]);
    expect(reading.focus).toBe(bobsLastOne);
    expect(knows(stopped, BOB, bobsLastOne)).toEqual(["r1", "y1"]);
    const plays = ranked(stopped).filter(
      ({ action, category }) => action.type === "play" && category !== "violates",
    );
    expect(plays.map(({ action }) => action)).not.toContainEqual({
      type: "play",
      cardId: bobsLastOne,
    });
  });

  it("is a level 3 convention", () => {
    expect(lastReading(two.clue(BOB, 1), BOB, 2).conventions).not.toContain("fix-clue-no-info");
  });

  // The site's second example: Bob plays one of three 1's, and Alice's 1 clue re-touches the other
  // two. Only the one Bob was about to play (the oldest) is bad; he plays the other.
  const one = deal({
    hands: [["g4", "y4", "b4", "r4", "g2"], ["g4", "y1", "r1", "r1", "p4"], cathy],
  })
    .clue(BOB, 1)
    .play(3)
    .discard(4)
    .clue(BOB, 1);

  it("fixes only the 1 that was about to play", () => {
    const oldest = one.cardAt(3, BOB);
    const other = one.cardAt(2, BOB);
    expect(lastReading(one, BOB).focus).toBe(oldest);
    expect(knows(one, BOB, oldest)).toEqual(["r1"]);
    expect(ranked(one)[0]!.action).toEqual({ type: "play", cardId: other });
  });

  it("overrides what an earlier clue focused on the card said", () => {
    // Alice's 1 clue is focused on Bob's r1. Cathy then plays the other r1, so Bob's is bad, but he
    // still thinks it's any other 1.
    const game = deal({
      hands: [
        ["g4", "y4", "r1", "r4", "g2"],
        ["g4", "y3", "r1", "b4", "p4"],
        ["r1", "y3", "b5", "g3", "p3"],
      ],
    })
      .clue(BOB, 1)
      .discard(4)
      .play(0)
      .clue(BOB, 1);
    const bobsOne = game.cardAt(3, BOB);
    expect(lastReading(game, BOB).conventions).toEqual(["fix-clue-no-info"]);
    expect(knows(game, BOB, bobsOne)).toEqual(["r1"]);
  });

  it("is not read when the re-touched card isn't about to play", () => {
    // Red is up to 1, so Bob's red 3 can't play yet: re-cluing it is not a Stop Clue.
    const game = deal({
      hands: [
        ["g4", "y4", "b4", "r4", "g2"],
        ["g4", "y3", "r*3", "b4", "p4"],
        ["r1", "y3", "b5", "g3", "p3"],
      ],
      stacks: { red: 1 },
    }).clue(BOB, "red");
    expect(lastReading(game, BOB).conventions).not.toContain("fix-clue-no-info");
  });

  it("is a violation to stop a card that is good", () => {
    // Red is up to 1 and Bob's 1 is the y1: re-cluing it would tell him it's the bad r1.
    const game = deal({
      hands: [
        ["g4", "y4", "b4", "r4", "g2"],
        ["g4", "y3", "y1*", "b4", "p4"],
        ["r3", "y3", "b5", "g3", "p3"],
      ],
      stacks: { red: 1 },
    });
    const stop = ranked(game).find(
      ({ action }) => JSON.stringify(action) === JSON.stringify(oneToBob),
    )!;
    expect(stop.category).toBe("violates");
    expect(stop.reasons[0]!.convention).toBe("fix-clue-no-info");
  });

  it("brings back what the wrong note ruled out", () => {
    // Alice's 5 Stall on Bob's p5 could be any 5. Bob's purple clue on Cathy's p1 makes it the p5 by
    // Good Touch (purple is up to 4), which rules the p5 out for Bob's 5. Alice's Stop Clue shows
    // Cathy's card was bad, so Bob's 5 can be the p5 again.
    const noted = deal({
      hands: [
        ["g2", "y2", "b4", "r2", "g3"],
        ["r4", "p5", "g4", "y4", "b3"],
        ["p1", "r3", "y3", "g3", "b2"],
      ],
      stacks: { purple: 4 },
    })
      .clue(BOB, 5)
      .clue(CATHY, "purple")
      .discard(4);
    const bobsFive = noted.cardAt(1, BOB);
    const common = (game: Scenario) => names(read(game, CATHY, 3).common[bobsFive]!);
    expect(common(noted)).not.toContain("p5");
    const stopped = noted.clue(CATHY, "purple");
    expect(lastReading(stopped, CATHY).conventions).toEqual(["fix-clue-no-info"]);
    expect(common(stopped)).toContain("p5");
  });
});
