import { describe, expect, it } from "vitest";
import { selfPlay } from "./simulate.ts";
import { describeGame } from "./transcript.ts";

describe("describeGame", () => {
  it("shows every turn with the table, the engine's top moves and the move made", async () => {
    const { replay } = await selfPlay(3, 1, 1);
    const transcript = describeGame(replay, 1);
    expect(transcript).toMatch(/^3p game, level 1\. Final score \d+, strikes \d\./);
    const turns = transcript.match(/^=== Turn \d+: \w+ to act ===$/gm) ?? [];
    expect(turns).toHaveLength(replay.actions.length);
    expect(transcript).toContain("Alice (to act):");
    expect(transcript).toContain("Played (engine's #1): Alice");
  });

  it("lists a move ranked below the top ones and gives its rank", async () => {
    const { replay } = await selfPlay(3, 1, 1, {}, { rate: 0.5 });
    const transcript = describeGame(replay, 1, 1);
    expect(transcript).toMatch(/Played \(engine's #[2-9]\d*\)/);
  });
});
