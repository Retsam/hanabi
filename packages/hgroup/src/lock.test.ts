// Scenario tests for the level 3 principles: Information Lock, from the H-Group site's level 3
// examples, and Efficiency. See docs/conventions/level-3.md.
import { playerView } from "@hanabi/engine";
import { deal, type Scenario } from "@hanabi/engine/testing";
import { describe, expect, it } from "vitest";
import { privateKnowledge } from "./knowledge.ts";
import { rankMoves } from "./moves.ts";
import { names, read } from "./testing/knowledge.ts";

const ALICE = 0;
const BOB = 1;
const CATHY = 2;
const DONALD = 3;

/** What `seat` knows a card could be, at `level`, as card names. */
const knows = (game: Scenario, seat: number, id: number, level = 3) =>
  names(privateKnowledge(playerView(game.state, seat), read(game, seat, level))[id]!);

describe("Information Lock", () => {
  // level-3#information-lock-with-the-full-identity: Alice's red clue to Bob is a play clue on the
  // r1 (Cathy's finesse position isn't the r1), and it stays the r1.
  const full = deal({
    hands: [
      ["g4", "y4", "b4", "r4", "p4"],
      ["r1", "y3", "b3", "g3", "p3"],
      ["g2", "y2", "b2", "r5", "y5"],
    ],
    clueTokens: 6,
  }).clue(BOB, "red");
  const bobsRed = full.cardAt(0, BOB);

  it("locks in a full identity", () => {
    expect(knows(full, BOB, bobsRed)).toEqual(["r1"]);
    // Bob discards, and Cathy's 3 clue to his other cards doesn't change it.
    const later = full.discard(4).clue(BOB, 3);
    expect(knows(later, BOB, later.cardAt(1, BOB))).toEqual(["r1"]);
  });

  // level-3#information-lock-with-a-superposition: r1 and b1 are played, and Alice's 2 clue to Bob
  // is a play clue on the r2 or b2. Cathy's finesse position isn't a 1, so it's no Reverse Finesse.
  const superposition = deal({
    hands: [
      ["y1", "y4", "b4", "r4", "p4"],
      ["r2", "y3", "b3", "g3", "p3"],
      ["g4", "y5", "b5", "r5", "g5"],
    ],
    stacks: { red: 1, blue: 1 },
    clueTokens: 7,
  }).clue(BOB, 2);
  const bobsTwo = superposition.cardAt(0, BOB);

  it("locks in a superposition", () => {
    expect(knows(superposition, BOB, bobsTwo)).toEqual(["r2", "b2"]);
  });

  it("adds nothing to a superposition later", () => {
    // Bob and Cathy discard, and Alice plays her y1. The y2 is playable now, but Bob's 2 is still
    // the r2 or b2.
    const later = superposition.discard(4).discard(4).play(0);
    expect(knows(later, BOB, later.cardAt(1, BOB))).toEqual(["r2", "b2"]);
  });

  // level-3#information-lock-on-in-between-cards: r1 is played. Bob has an unknown 2 clued and
  // Cathy an unknown 3. Alice's red clue to Donald is a play clue on the r4: Bob's 2 is the r2 and
  // Cathy's 3 the r3.
  const between = deal({
    hands: [
      ["g4", "y4", "b4", "p4"],
      ["y3", "r2*", "b3", "g3"],
      ["y2", "b2", "r3*", "g2"],
      ["r4", "y1", "b1", "g1"],
    ],
    stacks: { red: 1 },
  }).clue(DONALD, "red");

  it("locks in the in-between cards", () => {
    expect(knows(between, BOB, between.cardAt(1, BOB))).toEqual(["r2"]);
    expect(knows(between, CATHY, between.cardAt(2, CATHY))).toEqual(["r3"]);
    expect(knows(between, DONALD, between.cardAt(0, DONALD))).toEqual(["r4"]);
  });

  // level-3#breaking-information-lock: as above, but Bob's 2 is really the b2 (Alice's clue was a
  // mistake). Bob locks it in as the r2 until Cathy's blue clue shows it's the b2 (on the site Alice
  // gives it), and the note follows.
  it("is broken only by a direct conflict", () => {
    const wrong = deal({
      hands: [
        ["g4", "y4", "b4", "p4"],
        ["y3", "b2*", "y4", "g3"],
        ["y2", "b3", "r3*", "g2"],
        ["r4", "y1", "b1", "g1"],
      ],
      stacks: { red: 1, blue: 1 },
      clueTokens: 6,
    })
      .clue(DONALD, "red")
      .discard(3);
    const bobsTwo = wrong.cardAt(2, BOB);
    expect(knows(wrong, BOB, bobsTwo)).toEqual(["r2"]);
    const filledIn = wrong.clue(BOB, "blue");
    expect(knows(filledIn, BOB, bobsTwo)).toEqual(["b2"]);
  });
});

describe("Efficiency", () => {
  // level-3#efficiency: a clue that gets two cards beats one that gets one. Bob's r1 and y1 can
  // both be clued with 1 (a 2-for-1), or one at a time with red or yellow.
  const game = deal({
    hands: [
      ["g4", "y4", "b4", "r4", "p4"],
      ["r1", "g3", "y1", "b3", "p3"],
      ["g2", "y2", "b2", "r5", "y5"],
    ],
  });

  it("ranks a 2-for-1 above a 1-for-1", () => {
    const clues = rankMoves(playerView(game.state, ALICE), 3).filter(
      ({ action }) => action.type === "clue" && action.target === BOB,
    );
    expect(clues[0]!.action).toEqual({
      type: "clue",
      target: BOB,
      clue: { kind: "rank", value: 1 },
    });
  });

  it("counts a touched card that only plays later", () => {
    // Bob's red card on slot 2 is the r5: red gets the r1 now and the r5 later, a 2-for-1.
    const later = deal({
      hands: [
        ["g4", "y4", "b4", "r4", "p4"],
        ["r1", "r5", "g3", "b3", "p3"],
        ["g2", "y2", "b2", "r3", "y5"],
      ],
    });
    const clues = rankMoves(playerView(later.state, ALICE), 3).filter(
      ({ action }) => action.type === "clue" && action.target === BOB,
    );
    expect(clues[0]!.action).toEqual({
      type: "clue",
      target: BOB,
      clue: { kind: "color", value: "red" },
    });
  });
});
