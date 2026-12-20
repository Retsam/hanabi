// Scenario tests for the Sarcastic Discard (level 3), from the H-Group site's level 3 examples. See
// docs/conventions/level-3.md.
import { playerView } from "@hanabi/engine";
import { deal, type Scenario } from "@hanabi/engine/testing";
import { describe, expect, it } from "vitest";
import { privateKnowledge } from "./knowledge.ts";
import { rankMoves } from "./moves.ts";
import { names, read } from "./testing/knowledge.ts";

const ALICE = 0;
const BOB = 1;
const CATHY = 2;

/** The top-ranked move for whoever is to play, at `level`. */
const top = (game: Scenario, level = 3) =>
  rankMoves(playerView(game.state, game.state.currentPlayer), level)[0]!;

/** What the table agrees a card could be, read from `seat`'s view at `level`, as card names. */
const common = (game: Scenario, seat: number, id: number, level = 3) =>
  names(read(game, seat, level).common[id]!);

/** What `seat` knows a card could be, at `level`, as card names. */
const knows = (game: Scenario, seat: number, id: number, level = 3) =>
  names(privateKnowledge(playerView(game.state, seat), read(game, seat, level))[id]!);

describe("the Sarcastic Discard", () => {
  // level-3#the-sarcastic-discard-sd: red is up to 2 and Alice has a 3 that is the r3. Her 3 clue
  // to Bob touches his r3 too, which Bob can tell: the only playable 3 is the r3, and he sees
  // Alice's.
  const duplicated = deal({
    hands: [
      ["y4", "y4", "r3*", "g4", "b4"],
      ["p4", "r3", "b2", "g2", "y2"],
      ["r5", "y5", "g5", "b5", "g3"],
    ],
    stacks: { red: 2 },
    clueTokens: 4,
  }).clue(BOB, 3);
  const alicesThree = duplicated.cardAt(2, ALICE);
  const bobsThree = duplicated.cardAt(1, BOB);

  it("is what Bob does", () => {
    const move = top(duplicated);
    expect(move.action).toEqual({ type: "discard", cardId: bobsThree });
    expect(move.category).toBe("mandated");
    expect(move.reasons[0]!.convention).toBe("sarcastic-discard");
  });

  it("is a level 3 convention", () => {
    expect(top(duplicated, 2).action).not.toEqual({ type: "discard", cardId: bobsThree });
  });

  it("tells Alice her 3 is the r3", () => {
    expect(knows(duplicated, ALICE, alicesThree)).not.toEqual(["r3"]);
    const discarded = duplicated.discard(1);
    expect(knows(discarded, ALICE, alicesThree)).toEqual(["r3"]);
    expect(knows(discarded, CATHY, alicesThree)).toEqual(["r3"]);
    expect(knows(discarded, ALICE, alicesThree, 2)).not.toEqual(["r3"]);
  });

  // The site's second example: Bob has two 3's that could be the r3. Alice's Sarcastic Discard
  // promises one of them is, but not which.
  it("doesn't say which card when several could be it", () => {
    const game = deal({
      hands: [
        ["y4", "y4", "r3*", "g4", "b4"],
        ["p4", "r3*", "b2", "y3*", "g2"],
        ["r5", "y5", "g5", "b5", "g3"],
      ],
      stacks: { red: 2 },
      clueTokens: 4,
    }).discard(2);
    expect(knows(game, BOB, game.cardAt(1, BOB))).toContain("r3");
    expect(knows(game, BOB, game.cardAt(1, BOB))).not.toEqual(["r3"]);
    expect(knows(game, BOB, game.cardAt(3, BOB))).toContain("r3");
    expect(common(game, CATHY, game.cardAt(1, BOB))).not.toEqual(["r3"]);
  });

  it("is given even when Bob's card is fully known", () => {
    // Bob's red 3 is clued red already, so the 3 clue pins it: still, he passes it back.
    const game = deal({
      hands: [
        ["y4", "y4", "r3*", "g4", "b4"],
        ["p4", "r*3", "b2", "g2", "y2"],
        ["r5", "y5", "g5", "b5", "g3"],
      ],
      stacks: { red: 2 },
      clueTokens: 4,
    }).clue(BOB, 3);
    const move = top(game);
    expect(move.action).toEqual({ type: "discard", cardId: game.cardAt(1, BOB) });
    expect(move.reasons[0]!.convention).toBe("sarcastic-discard");
  });

  it("is not read from a forced discard out of a fully clued hand", () => {
    // Bob has no chop, so discarding his clued y4 says nothing about Cathy's 4.
    const game = deal({
      hands: [
        ["y3", "g3", "b3", "p3", "r3"],
        ["y4*", "b4*", "g4*", "p4*", "g3*"],
        ["r4*", "y5", "g5", "b5", "p5"],
      ],
      clueTokens: 4,
    })
      .discard(4)
      .discard(0);
    expect(common(game, CATHY, game.cardAt(0, CATHY))).not.toEqual(["y4"]);
  });
});
