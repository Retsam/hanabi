// A game as a turn-by-turn transcript for an LLM playtester (`pnpm playtest`): the whole table, what
// the engine thinks each clued card is, the clue readings still waiting on plays, and the engine's
// top-ranked moves with their reasons. Omniscient: every card is shown.
import { type Card, type GameState, playerView, type Replay, replay, score } from "@hanabi/engine";
import {
  chop,
  type Knowledge,
  type Level,
  privateKnowledge,
  rankMoves,
  type RankedMove,
  readGame,
  sameAction,
} from "@hanabi/hgroup";
import { cardName, describeAction, describeEvent, seatName } from "./report.ts";

/** A note as short text: the identities, or a summary when there are many. */
function describeNote(cards: readonly Card[]): string {
  if (cards.length === 0) return "?";
  if (cards.length <= 5) return cards.map(cardName).join("/");
  const suits = new Set(cards.map((card) => card.suit[0]));
  const ranks = [...new Set(cards.map((card) => card.rank))].toSorted((a, b) => a - b);
  return `${cards.length} options (suits ${[...suits].join("")}, ranks ${ranks.join("")})`;
}

/** The clues behind a card, the clues that missed it, and what the table (and actor) think it is. */
function describeCard(
  state: GameState,
  knowledge: Knowledge,
  mine: readonly (readonly Card[])[],
  seat: number,
  id: number,
): string {
  const { card, clues } = state.cards[id]!;
  const touched = clues.touchedBy.map((clue) => clue.value);
  const missed = [...new Set(clues.notTouchedBy.map((clue) => String(clue.value)))];
  const finessed = knowledge.finessed.includes(id);
  const tags: string[] = [];
  if (touched.length > 0) tags.push(`clued ${touched.join("+")}`);
  if (missed.length > 0) tags.push(`not ${missed.join("/")}`);
  if (finessed) tags.push("finessed");
  if (id === chop(knowledge, seat)) tags.push("CHOP");
  if (touched.length > 0 || finessed) {
    tags.push(`table thinks ${describeNote(knowledge.common[id]!)}`);
    if (seat === state.currentPlayer) {
      tags.push(`${seatName(seat)} thinks ${describeNote(mine[id]!)}`);
    }
  }
  return tags.length > 0 ? `${cardName(card)} [${tags.join("; ")}]` : cardName(card);
}

/** Clues whose focus hasn't played and whose open readings still wait on a connecting card. */
function describePending(state: GameState, knowledge: Knowledge): string[] {
  const unplayed = (card: Card) => state.stacks[card.suit]! < card.rank;
  return knowledge.readings.flatMap((reading) => {
    const open = reading.interpretations.filter((each) => each.ruledOutOn === null);
    const waiting = open.some(
      (each) =>
        unplayed(each.focusIdentity) &&
        each.connections.some((connection) => unplayed(connection.card)),
    );
    if (!waiting) return [];
    const readings = open.map((each) => {
      const via = each.connections
        .map((c) => `${c.kind} ${seatName(c.seat)} ${cardName(c.card)}`)
        .join(", ");
      return `${each.kind} ${cardName(each.focusIdentity)}${via ? ` via ${via}` : ""}`;
    });
    const clue = `${seatName(reading.giver)}->${seatName(reading.target)} ${reading.clue.value}`;
    return [`  turn ${reading.turn + 1} ${clue}: ${readings.join(" | ")}`];
  });
}

function describeTable(state: GameState, level: Level): string[] {
  const view = playerView(state, state.currentPlayer);
  const knowledge = readGame(view, level);
  const mine = privateKnowledge(view, knowledge);
  const stacks = state.config.suits.map((suit) => `${suit[0]}${state.stacks[suit]}`).join(" ");
  const discards =
    state.discardPile.map((id) => cardName(state.cards[id]!.card)).join(" ") || "none";
  const lines = [
    `Stacks ${stacks} | clues ${state.clueTokens} | strikes ${state.strikes} | ` +
      `deck ${state.drawPile.length} | discards: ${discards}`,
    "Hands (left = newest, right = oldest; the actor can't see their own cards):",
    ...state.hands.map((hand, seat) => {
      const cards = hand.map((id) => describeCard(state, knowledge, mine, seat, id));
      const actor = seat === state.currentPlayer ? " (to act)" : "";
      return `  ${seatName(seat)}${actor}: ${cards.join(", ")}`;
    }),
  ];
  const pending = describePending(state, knowledge);
  if (pending.length > 0) lines.push("Clue readings still waiting on connections:", ...pending);
  return lines;
}

const describeRanked = (move: RankedMove, place: number, state: GameState) =>
  `  ${place}. ${describeAction(move.action, state)} [${move.category}, ${move.score}] ` +
  move.reasons.map((reason) => reason.text).join(" ");

/**
 * `record` as a transcript read at `level`: a header line, then for every turn the table, the
 * engine's `top` best moves (and the move made, if it ranked lower) and the move made with its rank.
 */
export function describeGame(record: Replay, level: Level, top = 4): string {
  const { states, events } = replay(record);
  const final = states.at(-1)!;
  const lines = [
    `${record.config.numPlayers}p game, level ${level}. ` +
      `Final score ${score(final)}, strikes ${final.strikes}.`,
  ];
  for (const [i, action] of record.actions.entries()) {
    const state = states[i]!;
    const ranked = rankMoves(playerView(state, state.currentPlayer), level);
    const made = ranked.findIndex((move) => sameAction(move.action, action));
    lines.push("", `=== Turn ${i + 1}: ${seatName(state.currentPlayer)} to act ===`);
    lines.push(...describeTable(state, level), "Engine's top moves:");
    for (const [place, move] of ranked.slice(0, top).entries()) {
      lines.push(describeRanked(move, place + 1, state));
    }
    if (made >= top) lines.push(describeRanked(ranked[made]!, made + 1, state));
    lines.push(`Played (engine's #${made + 1}): ${describeEvent(events[i]!, state)}`);
  }
  return lines.join("\n");
}
