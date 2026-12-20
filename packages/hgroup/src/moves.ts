// Ranking the moves open to a player under H-Group conventions: every legal move, judged from what
// the player knows. See docs/ARCHITECTURE.md ("Decision engine") and docs/conventions/level-1.md.
import {
  type Action,
  type Card,
  type CardId,
  type Clue,
  type PlayerView,
  RANKS,
  type Seat,
} from "@hanabi/engine";
import { applies, type ConventionId, type Level } from "./conventions.ts";
import {
  advance,
  asReceiver,
  chop,
  type ClueReading,
  type PastReading,
  type Connection,
  connectingCards,
  countsAsClued,
  fitting,
  type GivenClue,
  hasPlayed,
  type Interpretation,
  isClued,
  isPlayable,
  type Knowledge,
  pending,
  privateKnowledge,
  readGame,
  stackHeight,
  seenFitting,
  tableFacts,
  type Table,
  type TableFacts,
} from "./knowledge.ts";
import { clueMatches, cluePossibilities, sameCard, type Sight } from "./possibilities.ts";
import { couldBe, identity, narrowed, type Note } from "./notes.ts";
import { chopFoci, onesOrder, touchedByOne } from "./ones.ts";
import { seatsAfter, uniqBy } from "./util.ts";

/**
 * How a move stands under the conventions: one the player is obliged to make, one they may make,
 * or one that breaks a convention (or risks a strike). Moves rank by category first.
 */
export type Category = "mandated" | "permitted" | "violates";

/** Why a move got its category or score. */
export interface Reason {
  /** The convention or principle behind it, or null for a rules-level reason such as a misplay. */
  readonly convention: ConventionId | null;
  /** The cards it is about. */
  readonly cards: readonly CardId[];
  /** A default English sentence for it. */
  readonly text: string;
  /**
   * For a play not known to be playable, the identities the player couldn't rule out that would
   * misplay, in suit then rank order.
   */
  readonly misplays?: readonly Misplay[];
}

/** An identity a card could have that wouldn't play, and how a clue would make it that. */
export interface Misplay {
  readonly card: Card;
  /**
   * The interpretation of a clue on the card that makes it `card`, such as a finesse still waiting
   * on another player, or none where only the clues' rules-level information allows it.
   */
  readonly interpretation?: Interpretation;
}

/** A legal move, judged. */
export interface RankedMove {
  readonly action: Action;
  readonly category: Category;
  /**
   * A heuristic that orders moves within one category on this turn, higher first. It is not
   * comparable across turns. Among violations it puts the least harmful first: a clue that gets
   * nothing (a stall), then one that means nothing at the table's level, then discards and clues
   * that lose or mislead about cards, and last a play that may strike. A violating clue scores by the
   * harm it does too (`clueHarm`): one that leaves a player a wrong note scores at most -20, one
   * that gets a card misplayed at most -30, and one that does neither at least -10.
   */
  readonly score: number;
  readonly reasons: readonly Reason[];
  /** For a clue, how the table would read it. */
  readonly reading?: ClueReading;
}

const ORDER: Record<Category, number> = { mandated: 0, permitted: 1, violates: 2 };

/**
 * Every legal move for the viewer, judged at the table's `level` from what the viewer knows, best
 * first: by category, then by score, then in a fixed order (plays, discards, then clues by seat and
 * clue). Deterministic. Empty when the game is over.
 */
export function rankMoves(view: PlayerView, level: Level): RankedMove[] {
  if (view.status === "over") return [];
  const judge = judgeFor(view, readGame(view, level));
  const clues = view.clueTokens > 0 ? cluesFor(view).map((given) => judgeClue(judge, given)) : [];
  // Whether the viewer has a play or save clue to give. In the Early Game every such clue comes
  // before discarding chop (`early-game`), so this decides whether a chop discard violates it. A
  // 5 Stall is neither, so it doesn't hold off the end of the Early Game.
  const available = clues.filter((move) => move.category !== "violates");
  const stallAvailable = available.some(isStallMove);
  const playOrSaveClueAvailable = available.some((move) => !isStallMove(move));
  const hand = view.hands[view.seat]!;
  const plays = hand.map((id) => judgePlay(judge, id));
  const discards =
    view.clueTokens < view.config.maxClueTokens
      ? hand.map((id) => judgeDiscard(judge, id, playOrSaveClueAvailable, stallAvailable))
      : [];
  return [...plays, ...discards, ...clues]
    .map((move, i) => ({ move, i }))
    .toSorted((a, b) => {
      const byCategory = ORDER[a.move.category] - ORDER[b.move.category];
      return byCategory || b.move.score - a.move.score || a.i - b.i;
    })
    .map(({ move }) => move);
}

/** Every clue the viewer could give, with the cards it would touch: each seat, each color, each rank. */
function cluesFor(view: PlayerView): Given[] {
  const clues: Clue[] = [
    ...view.config.suits.map((value) => ({ kind: "color", value }) as const),
    ...RANKS.map((value) => ({ kind: "rank", value }) as const),
  ];
  const result = [];
  for (const target of seatsAfter(view.seat, view.config.numPlayers)) {
    for (const clue of clues) {
      const touched = view.hands[target]!.filter((id) => clueMatches(view.cards[id]!.card!, clue));
      if (touched.length > 0) result.push({ target, clue, touched });
    }
  }
  return result;
}

/** A clue the viewer could give: to whom, and the cards it would touch. */
type Given = Omit<GivenClue, "giver">;

const reason = (
  convention: ConventionId | null,
  cards: readonly CardId[],
  text: string,
): Reason => ({
  convention,
  cards,
  text,
});

const name = (card: Card) => `${card.suit} ${card.rank}`;
const clueName = (clue: Clue) => (clue.kind === "rank" ? `number ${clue.value}` : clue.value);

/** What the viewer knows on this turn, shared by every judgement. */
interface Judge {
  readonly view: PlayerView;
  readonly knowledge: Knowledge;
  readonly facts: TableFacts;
  /** What the viewer knows about each card (`privateKnowledge`). */
  readonly mine: readonly Note[];
  /** Whether a convention is in force at the table's level. */
  readonly uses: (convention: ConventionId) => boolean;
  /** A card's identity, or null if the viewer can't see it. */
  readonly seen: (id: CardId) => Card | null;
  /** Trash to the table, or a copy of a clued card the viewer sees, which Good Touch says will play. */
  readonly isTrash: (card: Card, self: CardId) => boolean;
  /** The card on the next player's chop that must be saved this turn, if any (`urgentSave`). */
  readonly urgent: CardId | null;
  /** What `seat` knows about each card now, as far as the viewer can tell (`seatKnows`). */
  readonly knowsNow: (seat: Seat) => readonly Note[];
  /** The clued card in another hand that one of the viewer's clued cards copies (`copyOf`). */
  readonly copyOf: (id: CardId) => CardId | undefined;
}

function judgeFor(view: PlayerView, knowledge: Knowledge): Judge {
  const facts = tableFacts(view, knowledge);
  const uses = (convention: ConventionId) => applies(convention, knowledge.level);
  const seen = (id: CardId) => view.cards[id]!.card;
  const isTrash = trashTest(view, knowledge);
  const mine = privateKnowledge(view, knowledge);
  const judge = { view, knowledge, facts, mine, uses, seen, isTrash };
  const known = new Map<Seat, readonly Note[]>();
  const knowsNow = (seat: Seat) => {
    if (!known.has(seat)) known.set(seat, seatKnows({ view, mine }, knowledge, seat));
    return known.get(seat)!;
  };
  const withKnows = { ...judge, knowsNow, copyOf: copyOf(view, knowledge, facts) };
  return { ...withKnows, urgent: urgentSave(withKnows) };
}

/**
 * For one of the viewer's clued cards, the clued card in another hand it is a copy of, if the viewer
 * can tell: setting aside Good Touch about the clued cards they see, they know exactly what their
 * card is, it is still needed, and they see it clued elsewhere (`sarcastic-discard`).
 */
function copyOf(
  view: PlayerView,
  knowledge: Knowledge,
  facts: TableFacts,
): (id: CardId) => CardId | undefined {
  if (!applies("sarcastic-discard", knowledge.level)) return () => undefined;
  const { moment, badTouched } = knowledge;
  const cluedElsewhere = moment.hands
    .filter((_, seat) => seat !== view.seat)
    .flat()
    .filter((id) => countsAsClued(knowledge, id) && !badTouched.includes(id));
  let unbiased: Note[] | undefined;
  return (id) => {
    if (!isClued(moment, id) || badTouched.includes(id) || cluedElsewhere.length === 0) {
      return undefined;
    }
    unbiased ??= privateKnowledge(view, knowledge, false);
    const card = identity(unbiased[id]!);
    if (card === undefined || !facts.isReachable(card)) return undefined;
    return cluedElsewhere.find((other) => sameCard(view.cards[other]!.card!, card));
  };
}

/** `Judge.isTrash` on `table`. Bad-touched cards are trash, so they make no other card a copy. */
function trashTest(view: PlayerView, table: Table): Judge["isTrash"] {
  const { moment } = table;
  const facts = tableFacts(view, table);
  const visibleClued = moment.hands
    .flat()
    .filter((id) => isClued(moment, id) && !table.badTouched.includes(id))
    .flatMap((id) => {
      const card = view.cards[id]!.card;
      return card ? [{ id, card }] : [];
    });
  return (card: Card, self: CardId) =>
    facts.isTrash(card, self) ||
    (applies("good-touch", table.level) &&
      visibleClued.some((other) => other.id !== self && sameCard(other.card, card)));
}

const move = (
  action: Action,
  category: Category,
  score: number,
  reasons: Reason[],
  reading?: ClueReading,
): RankedMove => ({ action, category, score, reasons, ...(reading && { reading }) });

function judgePlay(judge: Judge, id: CardId): RankedMove {
  const action = { type: "play", cardId: id } as const;
  const { moment } = judge.knowledge;
  const playable = (card: Card) => isPlayable(moment, card);
  // Checked first: a prompt with several candidates plays the leftmost before its note is pinned.
  // The clue promises the card is there, and its giver answers for the cards played on the way.
  if (owes(judge.view, judge.knowledge, judge.mine, judge.view.seat, id)) {
    const kind = isClued(moment, id) ? "prompt" : "finesse";
    return move(action, "mandated", 100, [
      reason(kind, [id], `A ${kind} is waiting on this card: play it now.`),
    ]);
  }
  const note = judge.mine[id]!;
  const unplayable = note.filter((card) => !playable(card));
  if (note.length === 0 || unplayable.length > 0) {
    const misplays = misplaysOf(judge, id, unplayable);
    return move(action, "violates", -40 - unplayable.length, [
      {
        ...reason(null, [id], "The card is not known to be playable, so it may misplay."),
        ...(misplays.length > 0 && { misplays }),
      },
    ]);
  }
  // A card only known playable because Good Touch says a save didn't touch trash plays after the
  // ones that are surely playable (`save-principle`).
  const { tentative, badTouched } = judge.knowledge;
  if (
    tentative.includes(id) &&
    !badTouched.includes(id) &&
    !cluePossibilities(judge.view.config, moment.clues[id]!).every(playable)
  ) {
    return move(action, "permitted", 90, [
      reason(
        "save-principle",
        [id],
        "The card is known to be playable, unless the save that touched it touched trash.",
      ),
    ]);
  }
  const before = onesBefore(judge, id);
  if (before > 0) {
    return move(action, "permitted", 100 - before, [
      reason(
        "play-order-1s",
        [id],
        `The card is a playable 1, but clued 1's play in order: ${before} of your other 1's ${before === 1 ? "plays" : "play"} first.`,
      ),
    ]);
  }
  return move(action, "permitted", 100, [
    reason("play-clue", [id], "The card is known to be playable."),
  ]);
}

/**
 * How many of the viewer's other clued 1's known to be playable play before `id`
 * (`play-order-1s`). 0 for a card no 1 clue touched.
 */
function onesBefore(judge: Judge, id: CardId): number {
  const { knowledge, mine, view } = judge;
  const { moment } = knowledge;
  if (!judge.uses("play-order-1s") || !touchedByOne(moment, id)) return 0;
  const playable = (each: CardId) =>
    mine[each]!.length > 0 && mine[each]!.every((card) => isPlayable(moment, card));
  const ones = moment.hands[view.seat]!.filter(
    (each) => touchedByOne(moment, each) && playable(each),
  );
  return onesOrder(view.opening, chopFoci(knowledge.readings), view.seat, ones).indexOf(id);
}

/**
 * Each of `cards` (what `id` could be that wouldn't play) with the interpretations, of clues
 * focused on `id`, that the viewer can't rule out and that make the card it: one entry per
 * interpretation, or a bare entry for a card no interpretation explains.
 */
function misplaysOf(judge: Judge, id: CardId, cards: readonly Card[]): Misplay[] {
  const { knowledge, mine, view } = judge;
  const live = knowledge.readings
    .filter((reading) => reading.focus === id)
    .flatMap((reading) => fitting(view, knowledge, reading, mine));
  return cards.flatMap((card) => {
    const ways = uniqBy(
      live.filter((interpretation) => sameCard(interpretation.focusIdentity, card)),
      (a, b) =>
        a.kind === b.kind && JSON.stringify(a.connections) === JSON.stringify(b.connections),
    );
    return ways.length > 0 ? ways.map((interpretation) => ({ card, interpretation })) : [{ card }];
  });
}

/**
 * Whether some clue's still-possible reading needs `seat` to play `id` now as a prompt or finesse,
 * as far as `seat` can tell from `known`, what they know. With `now` false, once the cards before it
 * have played.
 */
function owes(
  sight: Sight,
  knowledge: Knowledge,
  known: readonly Note[],
  seat: Seat,
  id: CardId,
  readings: readonly PastReading[] = knowledge.readings,
  now = true,
): boolean {
  return readings.some((reading) => {
    // Only where every reading the seat can't rule out needs the card: a self-prompt that may be
    // a direct play clue owes nothing yet.
    const live = fitting(sight, knowledge, reading, known);
    return (
      live.length > 0 &&
      live.every((interpretation) =>
        interpretation.connections.some(
          (connection) =>
            connection.seat === seat &&
            // A prompt can wait on a clued card the table knows will play first.
            (!now || isPlayable(knowledge.moment, connection.card)) &&
            connectingCards(knowledge, connection).find((each) =>
              couldBe(known[each]!, connection.card),
            ) === id,
        ),
      )
    );
  });
}

const isStallMove = (ranked: RankedMove) => ranked.reasons[0]!.convention === "5-stall";

function judgeDiscard(
  judge: Judge,
  id: CardId,
  playOrSaveClueAvailable: boolean,
  stallAvailable: boolean,
): RankedMove {
  const action = { type: "discard", cardId: id } as const;
  const { knowledge, view } = judge;
  // Before the trash check: a copy the viewer knows is a copy still goes back to its other holder.
  const copied = judge.copyOf(id);
  if (copied !== undefined) {
    const holder = knowledge.moment.hands.findIndex((hand) => hand.includes(copied));
    const text =
      `The card is the ${name(judge.seen(copied)!)}, which seat ${holder} has clued: ` +
      "discard it so they know theirs is.";
    return move(action, "mandated", 30, [reason("sarcastic-discard", [id, copied], text)]);
  }
  const note = judge.mine[id]!;
  if (note.length > 0 && note.every((card) => judge.isTrash(card, id))) {
    return move(action, "permitted", 15, [reason("trash", [id], "The card is known trash.")]);
  }
  if (countsAsClued(knowledge, id)) {
    return move(action, "violates", -25, [
      reason("good-touch", [id], "Clued cards will play one day: don't discard them."),
    ]);
  }
  if (id !== chop(knowledge, view.seat)) {
    return move(action, "violates", -12, [
      reason("chop", [id], "Only the chop card is discarded."),
    ]);
  }
  if (knowledge.earlyGame && playOrSaveClueAvailable && judge.uses("early-game")) {
    return move(action, "violates", -3, [
      reason(
        "early-game",
        [id],
        "In the Early Game, every play and save clue is given before anyone discards.",
      ),
    ]);
  }
  if (knowledge.earlyGame && stallAvailable) {
    // The 5 Stall is how the Early Game is stalled, so discarding chop comes after it.
    return move(action, "permitted", CHOP_AFTER_STALL_SCORE, [
      reason(
        "chop",
        [id],
        "Discarding chop, which ends the Early Game: a 5 Stall would keep it going.",
      ),
    ]);
  }
  return move(action, "permitted", 10, [reason("chop", [id], "Discarding chop.")]);
}

/** A clue that means what the viewer intends, as the viewer sees it. */
interface ClueCase extends Given {
  readonly focus: CardId;
  /** What the focus really is. */
  readonly focusCard: Card;
  /** The interpretations that are true, as the viewer sees the cards. Never empty. */
  readonly real: readonly Interpretation[];
  /** The interpretation the clue is mainly an example of: a save if it can be one. */
  readonly primary: Interpretation;
  readonly saving: boolean;
  /** Whether it saves a card the Save Principle protects, which outweighs Good Touch. */
  readonly savesProtected: boolean;
  /**
   * Newly touched cards that are trash, a copy of a card touched before them, or a copy of a card the
   * clue's connections play.
   */
  readonly bad: readonly CardId[];
  /** Newly touched cards the clue gets played or saved. */
  readonly gotten: readonly CardId[];
  /** What the table knows once the clue is given. */
  readonly after: Knowledge;
}

/** What a check finds: a convention the clue breaks, or a change to its score. */
type Finding =
  | { readonly violates: number; readonly reason: Reason }
  | { readonly score: number; readonly reason: Reason; readonly mandated?: true };

/**
 * The checks a clue that means what the viewer intends goes through, in order. The first violation
 * decides the clue; the other findings add up.
 */
const CLUE_CHECKS: readonly ((judge: Judge, clue: ClueCase) => Finding | undefined)[] = [
  stomping,
  minimumClueValue,
  copiesOwnClued,
  badTouch,
  finessesCopy,
  finesseSeen,
  savePrinciple,
  playOverSave,
  oneAwayKept,
];

function judgeClue(judge: Judge, given: Given): RankedMove {
  const { view, knowledge } = judge;
  const action = { type: "clue", target: given.target, clue: given.clue } as const;
  const after = advance(view, knowledge, { type: "clue", seat: view.seat, ...given });
  const reading = after.readings.at(-1)!;
  const said = `${clueName(given.clue)} to seat ${given.target}`;
  const verdict = (category: Category, score: number, reasons: Reason[]) => {
    if (category !== "violates") return move(action, category, score, reasons, reading);
    const harm = clueHarm(judge, after, score);
    return move(action, category, harm.score, [...reasons, ...harm.reasons], reading);
  };

  const live = pending(reading);
  if (live.length === 0) {
    return verdict("violates", -2, [
      reason(null, given.touched, `Cluing ${said} is neither a play clue nor a save clue.`),
    ]);
  }
  if (live.every((interpretation) => interpretation.kind === "fix")) {
    return judgeFix(judge, given, after, verdict, said);
  }
  const focusCard = judge.seen(reading.focus)!;
  // Connections are found among the cards as the clue leaves them: it can rule some out.
  const real = live.filter((interpretation) => isReal(judge, after, interpretation, focusCard));
  const kept = receiverKeeps(judge, after, given.target);
  if (real.length === 0 || !kept.some((interpretation) => real.includes(interpretation))) {
    const misread = kept.length > 0 ? kept : live;
    // Name what goes wrong in the reading of the true focus, prompts first as the receiver reads them.
    const wrong = misread
      .filter((interpretation) => sameCard(interpretation.focusIdentity, focusCard))
      .toSorted((a, b) => finesses(a) - finesses(b))
      .map((interpretation) => wrongConnection(judge, after, interpretation))
      .find((found) => found !== undefined);
    const text = `Cluing ${said} would be read as ${uniqueNames(misread)}, but ${
      wrong?.text ?? `the card is the ${name(focusCard)}`
    }.`;
    // The receiver reads the Visible Rule into a 2 Save (`twoSaveSeen` in privateKnowledge).
    const visible = real.some((interpretation) => interpretation.conventions.includes("2-save"));
    return verdict("violates", -30, [
      visible
        ? reason("2-save", [reading.focus], `${text} The other one is visible in another hand.`)
        : reason(null, [reading.focus, ...(wrong?.cards ?? [])], text),
    ]);
  }

  const clue = describeClue(judge, given, after, reading.focus, real);
  const reasons = [
    reason(
      mainConvention(clue.primary),
      [clue.focus],
      `Cluing ${said} is ${describeKind(clue.primary)} on the ${name(focusCard)}.`,
    ),
  ];
  let score = clueValue(judge, clue);
  let category: Category = "permitted";
  for (const check of CLUE_CHECKS) {
    const finding = check(judge, clue);
    if (finding === undefined) continue;
    if ("violates" in finding) {
      return verdict("violates", finding.violates, [...reasons, finding.reason]);
    }
    score += finding.score;
    reasons.push(finding.reason);
    if (finding.mandated) category = "mandated";
  }
  return verdict(category, score, reasons);
}

/**
 * A Fix Clue (`fix-clue`): it shows the receiver a clued card is trash. One clue to stop one misplay
 * is worth it (`misplay-cost`), so a fix of a card the receiver thinks is playable is mandated, unless
 * a save is urgent. A fix
 * of a card they would only play later is still worth a card. The other cards it newly touches are
 * worth what they would be on any clue, and cost as much when they are trash.
 */
function judgeFix(
  judge: Judge,
  given: Given,
  after: Knowledge,
  verdict: (category: Category, score: number, reasons: Reason[]) => RankedMove,
  said: string,
): RankedMove {
  const { knowledge, seen } = judge;
  const reading = after.readings.at(-1)!;
  const fixed = reading.focus;
  const card = seen(fixed)!;
  const convention = reading.conventions[0]!;
  // Trash the holder can tell: it can never play, or another hand holds it clued. Their own cards
  // noted as the same card don't count: each would make the other look like trash.
  const elsewhere = knowledge.moment.hands
    .filter((_, seat) => seat !== given.target)
    .flat()
    .filter((id) => isClued(knowledge.moment, id) && !knowledge.badTouched.includes(id))
    .flatMap((id) => seen(id) ?? []);
  const isTrash = (note: Note) =>
    note.length > 0 &&
    note.every(
      (each) => !judge.facts.isReachable(each) || elsewhere.some((other) => sameCard(other, each)),
    );
  if (!judge.isTrash(card, fixed)) {
    const text = `Cluing ${said} would be read as a Fix Clue, but the ${name(card)} is not trash.`;
    return verdict("violates", -30, [reason(convention, [fixed], text)]);
  }
  const before = seatKnows(judge, knowledge, given.target)[fixed]!;
  if (isTrash(before)) {
    const text = `Cluing ${said} would fix the ${name(card)}, but its holder already knows it is trash.`;
    return verdict("violates", -1, [reason("minimum-clue-value", given.touched, text)]);
  }
  if (!isTrash(seatKnows(judge, after, given.target)[fixed]!)) {
    const text = `Cluing ${said} would be read as a Fix Clue, but its holder can't tell the ${name(card)} is trash.`;
    return verdict("violates", -30, [reason(convention, [fixed], text)]);
  }
  const wouldPlay = before.every((each) => isPlayable(knowledge.moment, each));
  // The Save Principle comes first: a fix waits while a save is urgent.
  const mandated = wouldPlay && judge.urgent === null;
  const reasons = [
    reason(
      convention,
      [fixed],
      `Cluing ${said} is a ${convention === "fix-clue-no-info" ? "Stop" : "Fix"} Clue: it shows the ${name(card)} is trash.`,
    ),
  ];
  if (wouldPlay) {
    const text = "Its holder thinks it is playable: one clue to stop a misplay is worth it.";
    reasons.push(reason("misplay-cost", [fixed], text));
  }
  const newlyTouched = given.touched.filter((id) => !countsAsClued(knowledge, id));
  const bad = newlyTouched.filter((id) => judge.isTrash(seen(id)!, id));
  let score = (wouldPlay ? 40 : 20) + 10 * (newlyTouched.length - 2 * bad.length);
  if (judge.view.clueTokens === 1) score -= 5;
  // A Stop Clue only works while the card is about to play, so a clue that fills it in is clearer.
  if (convention === "fix-clue-no-info") score -= 1;
  if (bad.length > 0) {
    const cards = bad.map((id) => `the ${name(seen(id)!)}`).join(" and ");
    reasons.push(reason("good-touch", bad, `It also touches ${cards}, which is trash.`));
  }
  return verdict(mandated ? "mandated" : "permitted", score, reasons);
}

const isSave = (interpretation: Interpretation) => interpretation.kind === "save";

const isStall = (interpretation: Interpretation) => interpretation.conventions.includes("5-stall");

const describeKind = (interpretation: Interpretation) => {
  if (isStall(interpretation)) return "a 5 Stall";
  return `a ${isSave(interpretation) ? "save" : "play"} clue`;
};

function describeClue(
  judge: Judge,
  given: Given,
  after: Knowledge,
  focus: CardId,
  real: readonly Interpretation[],
): ClueCase {
  const { knowledge, seen } = judge;
  // A clue that is only real if a save touched a card as trash gets what that card was said to be.
  const trashed = real.every((interpretation) => interpretation.badTouch)
    ? uniqBy(real.flatMap((interpretation) => interpretation.badTouch!))
    : [];
  const isTrash =
    trashed.length === 0
      ? judge.isTrash
      : trashTest(judge.view, {
          ...knowledge,
          badTouched: [...knowledge.badTouched, ...trashed],
        });
  const primary = real.find(isSave) ?? real[0]!;
  // Cards that play before a touched copy could: the clue's own connections, and the ones earlier
  // clues are still waiting on. The touched copy is trash by then.
  const comingPlays = [...primary.connections.map(({ card }) => card), ...pendingPlays(judge)];
  const newlyTouched = given.touched.filter((id) => !countsAsClued(knowledge, id));
  const bad = newlyTouched.filter((id, i) => {
    const card = seen(id)!;
    return (
      isTrash(card, id) ||
      newlyTouched.slice(0, i).some((other) => sameCard(seen(other)!, card)) ||
      comingPlays.some((coming) => sameCard(coming, card))
    );
  });
  return {
    ...given,
    focus,
    focusCard: seen(focus)!,
    real,
    primary,
    saving: real.some(isSave),
    savesProtected: real.some(isSave) && isProtected(judge, focus),
    bad,
    gotten: newlyTouched.filter((id) => !bad.includes(id)),
    after,
  };
}

/**
 * The cards earlier clues are still waiting on to play, as the viewer sees them: a card every
 * pending interpretation of a clue plays, among those whose focus is the card the viewer sees there
 * (all of them if the viewer can't see it), and that hasn't played yet.
 */
function pendingPlays(judge: Judge): Card[] {
  const { knowledge, seen } = judge;
  return knowledge.readings.flatMap((reading) => {
    const focusCard = seen(reading.focus);
    const fits = pending(reading).filter(
      (interpretation) => focusCard === null || sameCard(interpretation.focusIdentity, focusCard),
    );
    const plays = (interpretation: Interpretation) =>
      interpretation.connections
        .map(({ card }) => card)
        .filter((card) => !hasPlayed(knowledge.moment, card));
    const [first, ...rest] = fits;
    if (first === undefined) return [];
    return plays(first).filter((card) =>
      rest.every((other) => plays(other).some((each) => sameCard(each, card))),
    );
  });
}

/**
 * A 5 Stall is the last resort for stalling the Early Game: below every play or save clue (a one-card
 * clue on the last clue token scores 5), but above discarding chop while the Early Game lasts.
 */
const STALL_SCORE = 4;
const CHOP_AFTER_STALL_SCORE = 3;

/**
 * What a clue is worth before the checks: each card it gets, by how much the receiver learns about
 * it, and each card it gets played on the way; less if it spends the last clue token.
 */
function clueValue(judge: Judge, clue: ClueCase): number {
  // A stall only gets 5's that are safe off chop anyway: worth less than any play or save clue.
  if (isStall(clue.primary)) return STALL_SCORE;
  const known = seatKnows(judge, clue.after, clue.target);
  let score = clue.gotten.reduce((sum, id) => sum + cardValue(judge, clue, id, known[id]!), 0);
  score += clue.primary.connections.reduce((sum, { kind }) => sum + CONNECTION_VALUE[kind], 0);
  if (judge.view.clueTokens === 1) score -= 5;
  return score;
}

/**
 * What a card the clue gets is worth, by what the receiver knows about it once the clue is given
 * (`note`): most if they know it's playable now or know exactly what it is, less for the focus of a
 * play clue they only know will play once its connections do, least for a card touched for later.
 */
function cardValue(judge: Judge, clue: ClueCase, id: CardId, note: Note): number {
  const { moment } = judge.knowledge;
  const definite =
    note.length > 0 &&
    (note.every((card) => isPlayable(moment, card)) || uniqBy(note, sameCard).length === 1);
  if (definite) return 20;
  if (id === clue.focus && !clue.saving) return 15;
  return 10;
}

/**
 * What each card a clue gets played on the way is worth: a finesse or a prompt gets a card played
 * now (a prompt also tells its holder what the card is), while a delayed card would play anyway.
 */
const CONNECTION_VALUE: Record<Connection["kind"], number> = {
  finesse: 10,
  prompt: 10,
  delayed: 0,
};

/**
 * Stomping on a Finesse: the clue touches a card the viewer sees is about to blind-play from a
 * finesse, so the clue is wasted (`stomping`).
 */
function stomping(judge: Judge, clue: ClueCase): Finding | undefined {
  if (!judge.uses("stomping")) return undefined;
  const { knowledge, mine, view, seen } = judge;
  const blindPlays = new Set(
    knowledge.readings.flatMap((reading) =>
      fitting(view, knowledge, reading, mine).flatMap(({ connections }) =>
        connections.flatMap(({ kind, card, candidateIds }) => {
          const id = candidateIds[0]!;
          const visible = seen(id);
          return kind === "finesse" &&
            !hasPlayed(knowledge.moment, card) &&
            visible !== null &&
            sameCard(visible, card)
            ? [id]
            : [];
        }),
      ),
    ),
  );
  const stomped = clue.touched.filter((id) => blindPlays.has(id));
  if (stomped.length === 0) return undefined;
  const cards = stomped.map((id) => `the ${name(seen(id)!)}`).join(" and ");
  const text = `It touches ${cards}, which a finesse is already getting played: that stomps on the finesse.`;
  return { violates: -3, reason: reason("stomping", stomped, text) };
}

/** Minimum Clue Value: every clue gets at least one new card played or saved. */
function minimumClueValue(judge: Judge, clue: ClueCase): Finding | undefined {
  if (clue.gotten.length > 0 || !judge.uses("minimum-clue-value")) return undefined;
  const text =
    "The clue gets no new card: every clue must get at least one new card played or saved.";
  return { violates: -1, reason: reason("minimum-clue-value", clue.touched, text) };
}

/**
 * Good Touch, for the cards the viewer can't see: a card the clue gets may be a copy of one of the
 * viewer's own clued cards.
 */
function copiesOwnClued(judge: Judge, clue: ClueCase): Finding | undefined {
  if (!judge.uses("good-touch")) return undefined;
  const { knowledge, mine, seen, view } = judge;
  const ownClued = knowledge.moment.hands[view.seat]!.filter((id) => countsAsClued(knowledge, id));
  const risky = clue.gotten.filter((id) => ownClued.some((own) => couldBe(mine[own]!, seen(id)!)));
  if (risky.length === 0) return undefined;
  const cards = risky.map((id) => `The ${name(seen(id)!)}`).join(" and ");
  const found = reason(
    "good-touch",
    risky,
    `${cards} may be a copy of one of your own clued cards.`,
  );
  // A play clue that may duplicate a clued card is a Good Touch mistake (the site's Sarcastic
  // Discard example), so it's a last resort. Saving a protected card still goes ahead: the Save
  // Principle wins.
  return clue.savesProtected
    ? { score: -5 * risky.length, reason: found }
    : { violates: -4 - risky.length, reason: found };
}

/**
 * A finesse only works if the finessed player can tell they must blind-play: every reading they
 * can't rule out from what they see needs their finesse position.
 */
function finesseSeen(judge: Judge, clue: ClueCase): Finding | undefined {
  const reading = clue.after.readings.at(-1)!;
  const finesses = clue.real.map((interpretation) =>
    interpretation.connections.filter(({ kind }) => kind === "finesse"),
  );
  // A clue that is also true without a blind-play (a save, say) works either way.
  if (finesses.some((each) => each.length === 0)) return undefined;
  const blind = finesses.flat();
  const lost = blind.find(({ seat, candidateIds }) => {
    const known = seatKnows(judge, clue.after, seat);
    const sight = seatSight(judge, clue.after, seat);
    return !owes(sight, clue.after, known, seat, candidateIds[0]!, [reading], false);
  });
  if (lost === undefined) return undefined;
  const text = `Seat ${lost.seat} can't tell they must blind-play the ${name(lost.card)}.`;
  return { violates: -30, reason: reason("finesse", [lost.candidateIds[0]!], text) };
}

/**
 * Good Touch: the clue touches no trash, unless it saves a card the Save Principle protects. A save
 * of a card with another copy in sight (a 2 whose twin is in a hand) can wait, so it gets no waiver.
 */
function badTouch(judge: Judge, clue: ClueCase): Finding | undefined {
  const { bad } = clue;
  if (bad.length === 0 || !judge.uses("good-touch")) return undefined;
  const cards = bad.map((id) => `the ${name(judge.seen(id)!)}`).join(" and ");
  const text = `It also touches ${cards}, which is trash.`;
  if (!clue.savesProtected)
    return { violates: -15 - 5 * bad.length, reason: reason("good-touch", bad, text) };
  // Saving a card that must not be lost outweighs Good Touch.
  return {
    score: -10 * bad.length,
    reason: reason("good-touch", bad, `${text} The save is worth it.`),
  };
}

/**
 * Good Touch for blind-plays: the clue's finesses don't play a card the viewer sees clued elsewhere,
 * which the finesse would make trash. Players who see the clued copy read a delayed play or prompt
 * through it instead (`finessesClued` in knowledge.ts), so this only catches a copy they can't see,
 * such as one in the receiver's own hand.
 */
function finessesCopy(judge: Judge, clue: ClueCase): Finding | undefined {
  if (!judge.uses("good-touch")) return undefined;
  const { moment } = clue.after;
  const finessed = clue.primary.connections.filter(({ kind }) => kind === "finesse");
  const own = new Set(clue.primary.connections.flatMap(({ candidateIds }) => candidateIds));
  const copies = moment.hands.flat().filter((id) => {
    const card = judge.seen(id);
    return (
      card !== null &&
      !own.has(id) &&
      countsAsClued(clue.after, id) &&
      finessed.some((connection) => sameCard(connection.card, card))
    );
  });
  if (copies.length === 0) return undefined;
  const cards = copies.map((id) => `the ${name(judge.seen(id)!)}`).join(" and ");
  const text = `Its finesse blind-plays a copy of ${cards}, already clued, which becomes trash.`;
  return { violates: -15 - 5 * copies.length, reason: reason("good-touch", copies, text) };
}

/** The Save Principle: a card about to be discarded from the next player's chop must be saved. */
function savePrinciple(judge: Judge, clue: ClueCase): Finding | undefined {
  if (clue.target !== nextSeat(judge.view) || clue.focus !== judge.urgent) return undefined;
  const text = `The next player would discard the ${name(clue.focusCard)} from chop: it must be saved.`;
  return { score: 30, mandated: true, reason: reason("save-principle", [clue.focus], text) };
}

/**
 * Give Play Clues Over Save Clues (beginner/other-general-strategy): a clue that leaves the next
 * player a card to play keeps them from discarding the card on their chop, so it does the save's job
 * this turn. It scores above the save itself.
 */
function playOverSave(judge: Judge, clue: ClueCase): Finding | undefined {
  const id = judge.urgent;
  if (id === null || clue.touched.includes(id)) return undefined;
  if (!isBusy(judge, clue.after, nextSeat(judge.view))) return undefined;
  const text = `The next player will play instead of discarding the ${name(judge.seen(id)!)}: no need to save it yet.`;
  return { score: 35, mandated: true, reason: reason("save-principle", [id], text) };
}

/**
 * Whether `interpretation` is the truth as the viewer sees it, once the clue is given (`after`): the
 * focus is the card it says, and every connecting card is where it says. A prompted player plays
 * their candidates left to right, so the card may be a later one when the ones before it play
 * (`promptedThrough`).
 */
function isReal(
  judge: Judge,
  after: Knowledge,
  interpretation: Interpretation,
  focusCard: Card,
): boolean {
  return (
    sameCard(interpretation.focusIdentity, focusCard) &&
    wrongConnection(judge, after, interpretation) === undefined
  );
}

/** The first of `interpretation`'s connections that isn't where it says, described for a reason. */
function wrongConnection(
  judge: Judge,
  after: Knowledge,
  interpretation: Interpretation,
): { text: string; cards: CardId[] } | undefined {
  for (const connection of interpretation.connections) {
    if (hasPlayed(after.moment, connection.card)) continue;
    const id = promptedThrough(judge, after, connection);
    const { seat } = connection;
    const kind = CONNECTION_NAMES[connection.kind];
    if (id === undefined) {
      return {
        text: `seat ${seat} has no card the ${kind} could play as the ${name(connection.card)}`,
        cards: [],
      };
    }
    const card = judge.seen(id);
    if (card === null) {
      return {
        text: `the ${kind} would get seat ${seat} to play a card that may not be the ${name(connection.card)}`,
        cards: [id],
      };
    }
    if (!sameCard(card, connection.card)) {
      return { text: `the ${kind} would get seat ${seat} to play the ${name(card)}`, cards: [id] };
    }
  }
  return wrongGotten(judge, after, interpretation);
}

/**
 * The candidate `connection` gets its holder to play as its card. That's the leftmost, but a
 * prompted player who plays a card that turns out to be another one moves on to the next
 * (beginner/prompt, fourth example): the giver answers for the cards played on the way. So the
 * viewer looks past a candidate they see is another card when it plays now and its holder, having
 * played it, still owes the prompt. Undefined if no candidate is left.
 */
function promptedThrough(
  judge: Judge,
  after: Knowledge,
  connection: Connection,
): CardId | undefined {
  const { seat } = connection;
  let knowledge = after;
  for (;;) {
    const id = connectingCards(knowledge, connection)[0];
    const card = id === undefined ? null : judge.seen(id);
    if (
      id === undefined ||
      card === null ||
      connection.kind !== "prompt" ||
      sameCard(card, connection.card) ||
      !isPlayable(knowledge.moment, card)
    ) {
      return id;
    }
    const event = { type: "play", seat, cardId: id, card, success: true, drawn: null } as const;
    const played = advance(judge.view, knowledge, event);
    const next = connectingCards(played, connection)[0];
    const sight = seatSight(judge, played, seat);
    const known = seatKnows(judge, played, seat, sight);
    const readings = [played.readings.at(-1)!];
    if (next === undefined || !owes(sight, played, known, seat, next, readings, false)) return id;
    knowledge = played;
  }
}

/**
 * For a play clue, the first card its focus waits on that the table thinks a clued card already is,
 * when the viewer knows no such card is: Good Touch guessed wrong after a save broke it, say. The
 * cards the connections supply are checked by `wrongConnection`.
 */
function wrongGotten(
  judge: Judge,
  after: Knowledge,
  interpretation: Interpretation,
): { text: string; cards: CardId[] } | undefined {
  if (interpretation.kind !== "play") return undefined;
  const { suit, rank } = interpretation.focusIdentity;
  const { moment, common, badTouched } = after;
  for (const below of RANKS) {
    if (below <= stackHeight(moment, suit) || below >= rank) continue;
    const card = { suit, rank: below };
    if (interpretation.connections.some((connection) => sameCard(connection.card, card))) continue;
    const holders = moment.hands
      .flat()
      .filter((id) => countsAsClued(after, id) && !badTouched.includes(id))
      .filter((id) => {
        const known = identity(common[id]!);
        return known !== undefined && sameCard(known, card);
      });
    const viewerAgrees = (id: CardId) => {
      const seen = judge.seen(id);
      return seen === null ? couldBe(judge.mine[id]!, card) : sameCard(seen, card);
    };
    if (holders.length === 0 || holders.some(viewerAgrees)) continue;
    const id = holders[0]!;
    const seat = moment.hands.findIndex((hand) => hand.includes(id));
    return {
      text: `the ${name(card)} it waits on isn't seat ${seat}'s clued card, as the table thinks`,
      cards: [id],
    };
  }
  return undefined;
}

const CONNECTION_NAMES: Record<Connection["kind"], string> = {
  delayed: "delayed play",
  prompt: "prompt",
  finesse: "finesse",
};

const finesses = (interpretation: Interpretation) =>
  interpretation.connections.filter((connection) => connection.kind === "finesse").length;

const uniqueNames = (interpretations: readonly Interpretation[]) =>
  uniqBy(
    interpretations.map((interpretation) => interpretation.focusIdentity),
    sameCard,
  )
    .map((card) => `the ${name(card)}`)
    .join(" or ");

const SAVES: readonly ConventionId[] = ["5-save", "2-save", "critical-save", "5-stall"];

/**
 * The convention a clue read as `interpretation` is an example of: its prompt(s) or finesse, its kind
 * of save, or a (delayed) play clue.
 */
function mainConvention(interpretation: Interpretation): ConventionId {
  const { conventions } = interpretation;
  const combined = (
    [
      "self-finesse",
      "reverse-finesse",
      "prompt-plus-finesse",
      "multi-finesse",
      "multi-prompt",
    ] as const
  ).find((id) => conventions.includes(id));
  if (combined !== undefined) return combined;
  // Cards that play anyway make it a delayed play clue, below, unless a prompt or finesse follows.
  const [played] = interpretation.connections.flatMap(({ kind }) =>
    kind === "delayed" ? [] : [kind],
  );
  if (played !== undefined) return played;
  if (interpretation.kind === "save") {
    return conventions.find((id) => SAVES.includes(id)) ?? "save-clue";
  }
  return conventions.includes("delayed-play-clue") ? "delayed-play-clue" : "play-clue";
}

/**
 * The interpretations the clue receiver would keep after the clue: they see every card the viewer
 * sees except their own hand. The viewer can't see their own hand either, so those cards count as
 * anything the viewer thinks they could be.
 */
function receiverKeeps(judge: Judge, after: Knowledge, receiver: Seat): Interpretation[] {
  const reading = after.readings.at(-1)!;
  const sight = seatSight(judge, after, receiver);
  return fitting(sight, after, reading, seatKnows(judge, after, receiver, sight));
}

/**
 * What `seat` knows about each card, as far as the viewer can tell: they see every card the viewer
 * sees except their own hand, and the viewer's cards count as anything the viewer thinks they
 * could be.
 */
function seatKnows(
  judge: Pick<Judge, "view" | "mine">,
  knowledge: Knowledge,
  seat: Seat,
  sight = seatSight(judge, knowledge, seat),
): Note[] {
  const { view, mine } = judge;
  const ours = new Set(knowledge.moment.hands[view.seat]);
  const common = knowledge.common.map((note, id) =>
    ours.has(id) ? narrowed(note, (card) => couldBe(mine[id]!, card)) : note,
  );
  return privateKnowledge(sight, { ...knowledge, common });
}

/** What `seat` sees, as far as the viewer can tell: every card the viewer sees but their own. */
function seatSight(judge: Pick<Judge, "view">, knowledge: Knowledge, seat: Seat): Sight {
  const { view } = judge;
  const theirs = new Set(knowledge.moment.hands[seat]);
  const cards = view.cards.map((card) => (theirs.has(card.id) ? { ...card, card: null } : card));
  return { config: view.config, cards, seat };
}

const nextSeat = (view: PlayerView): Seat => (view.seat + 1) % view.config.numPlayers;

/**
 * The card on the next player's chop that the Save Principle protects, if they have nothing else to
 * do first (see `isBusy`). Null if there is none.
 */
function urgentSave(judge: Omit<Judge, "urgent">): CardId | null {
  const { view, knowledge } = judge;
  if (!judge.uses("save-principle")) return null;
  const next = nextSeat(view);
  const id = chop(knowledge, next);
  if (id === null) return null;
  return isProtected(judge, id) && !isBusy(judge, knowledge, next) ? id : null;
}

/**
 * Whether the Save Principle protects the card `id` (as the viewer sees it): a 5, a critical card,
 * or a 2 or playable card with no other copy in sight. Wherever it is: `urgentSave` adds the chop.
 */
function isProtected(judge: Omit<Judge, "urgent">, id: CardId): boolean {
  const { view, knowledge, facts, mine } = judge;
  const { moment } = knowledge;
  const card = judge.seen(id);
  if (card === null) return false;
  const visible = (other: Card) =>
    moment.hands.some((hand, seat) =>
      hand.some((cardId) => {
        if (cardId === id) return false;
        const seen = judge.seen(cardId);
        if (seen !== null) return sameCard(seen, other);
        // The viewer's own cards count only where the viewer knows them.
        const known = identity(mine[cardId]!);
        return seat === view.seat && known !== undefined && sameCard(known, other);
      }),
    );
  return (
    !facts.isTrash(card, id) &&
    (card.rank === 5 ||
      facts.isCritical(card) ||
      (card.rank === 2 && !visible(card)) ||
      (isPlayable(moment, card) && !visible(card)))
  );
}

/**
 * Whether `seat` has something to do other than discard their chop: a clued card the table knows
 * is playable or trash, or a card they know they owe a prompt or finesse. What the table knows is
 * as of the next player's turn (see `openAtNext`).
 */
function isBusy(judge: Omit<Judge, "urgent">, knowledge: Knowledge, seat: Seat): boolean {
  const { moment } = knowledge;
  const sight = seatSight(judge, knowledge, seat);
  const knows = seatKnows(judge, knowledge, seat, sight);
  const known = (id: CardId) =>
    knowledge.readings
      .filter((reading) => reading.focus === id)
      .reduce((note, reading) => {
        const open = openAtNext(judge, knowledge, reading, sight, knows);
        return narrowed(note, (card) =>
          open.some((interpretation) => sameCard(interpretation.focusIdentity, card)),
        );
      }, knows[id]!);
  const knownPlay = moment.hands[seat]!.some((id) => {
    if (!countsAsClued(knowledge, id)) return false;
    const note = known(id);
    return (
      note.every((card) => isPlayable(moment, card)) ||
      note.every((card) => judge.facts.isTrash(card, id))
    );
  });
  return knownPlay || owesPlay(judge, knowledge, seat);
}

/**
 * A reading's interpretations that the next player (`sight`, who knows `known`) can't rule out when
 * they move. One that still needs the viewer to play is ruled out by then, since the viewer doesn't
 * play it this turn; one whose connection the viewer already played stays open. If they are the receiver, they only read a Self-Finesse when nothing else is open.
 */
function openAtNext(
  judge: Pick<Judge, "view">,
  knowledge: Knowledge,
  reading: PastReading,
  sight: Sight,
  known: readonly Note[],
) {
  const open = seenFitting(sight, knowledge, reading, known).filter(
    (interpretation) =>
      !interpretation.connections.some(
        (connection) =>
          connection.seat === judge.view.seat && !hasPlayed(knowledge.moment, connection.card),
      ),
  );
  return reading.target === sight.seat ? asReceiver(reading, open) : open;
}

/**
 * One-away-from-playable cards are worth keeping, though they can't be clued: a small tiebreak for a
 * clue that keeps one from being discarded. Either it gives the next player, who has one on chop,
 * something to do instead of discarding, or it gets the card that one needs played.
 */
function oneAwayKept(judge: Judge, clue: ClueCase): Finding | undefined {
  if (!judge.uses("one-away-from-playable")) return undefined;
  const { knowledge, seen, view } = judge;
  const { moment } = knowledge;
  // A visible clued card already counts toward its suit; the one card still missing must be the
  // only gap (`one-away-from-playable`).
  const clued = moment.hands
    .flat()
    .filter((id) => countsAsClued(knowledge, id))
    .flatMap((id) => seen(id) ?? []);
  const missingFor = (card: Card): Card[] =>
    RANKS.filter((rank) => rank > stackHeight(moment, card.suit) && rank < card.rank)
      .map((rank) => ({ suit: card.suit, rank }))
      .filter((each) => !clued.some((other) => sameCard(other, each)));
  const played = [clue.focusCard, ...clue.real[0]!.connections.map(({ card }) => card)];
  for (const seat of seatsAfter(view.seat, view.config.numPlayers)) {
    const id = chop(knowledge, seat);
    const card = id === null ? null : seen(id);
    if (id === null || card === null || judge.isTrash(card, id)) continue;
    const missing = missingFor(card);
    if (missing.length !== 1) continue;
    const needed = missing[0]!;
    const connects = played.some((each) => sameCard(each, needed));
    const busy = seat === nextSeat(view) && isBusy(judge, clue.after, seat);
    if (!connects && !busy) continue;
    const text = connects
      ? `It gets the ${name(needed)} played, so the ${name(card)} on chop becomes playable.`
      : `The next player won't discard the ${name(card)} on chop, one away from playable.`;
    return { score: 2, reason: reason("one-away-from-playable", [id], text) };
  }
  return undefined;
}

/**
 * Whether the next player, `seat`, will know some clue needs them to play now: every reading of it
 * still open on their turn that they can't rule out has them play a connecting card that is
 * playable.
 */
function owesPlay(judge: Omit<Judge, "urgent">, knowledge: Knowledge, seat: Seat): boolean {
  const open = knowledge.readings.map((reading) => ({ reading, live: pending(reading) }));
  const involved = ({ live }: (typeof open)[number]) =>
    live.some((interpretation) =>
      interpretation.connections.some((connection) => connection.seat === seat),
    );
  if (!open.some(involved)) return false;
  const sight = seatSight(judge, knowledge, seat);
  const known = seatKnows(judge, knowledge, seat, sight);
  return open.some(({ reading }) => {
    const kept = openAtNext(judge, knowledge, reading, sight, known);
    return (
      kept.length > 0 &&
      kept.every((interpretation) =>
        interpretation.connections.some(
          (connection) => connection.seat === seat && isPlayable(knowledge.moment, connection.card),
        ),
      )
    );
  });
}

/**
 * A violating clue's score by the harm the viewer can see it doing once given (`after`), from
 * `score`, what its violation alone is worth: below -30 if it gets a player to play a card that
 * won't play (a card they now think is playable, or one a prompt or finesse now asks for), -20 or
 * below if it leaves a player a note that rules out what their card really is, and otherwise no
 * worse than -10, since a misreading that changes nothing is only a wasted clue. When every clue
 * violates, such as at the maximum clue tokens, this picks the one that does the least damage.
 * Never below -39, so a play that may strike still ranks last.
 */
function clueHarm(
  judge: Judge,
  after: Knowledge,
  score: number,
): { score: number; reasons: Reason[] } {
  const { view, seen } = judge;
  const { moment } = after;
  const reading = after.readings.at(-1)!;
  const misplayed: CardId[] = [];
  const misled: CardId[] = [];
  for (const seat of seatsAfter(view.seat, view.config.numPlayers)) {
    const sight = seatSight(judge, after, seat);
    const knows = seatKnows(judge, after, seat, sight);
    const before = judge.knowsNow(seat);
    const playsNow = (note: Note) =>
      note.length > 0 && note.every((card) => isPlayable(moment, card));
    for (const id of moment.hands[seat]!) {
      const card = seen(id)!;
      if (couldBe(before[id]!, card) && !couldBe(knows[id]!, card)) misled.push(id);
      if (isPlayable(moment, card)) continue;
      const plays =
        (playsNow(knows[id]!) && !playsNow(before[id]!)) ||
        owes(sight, after, knows, seat, id, [reading]);
      if (plays) misplayed.push(id);
    }
  }
  const cards = (ids: CardId[]) => ids.map((id) => `the ${name(seen(id)!)}`).join(" and ");
  if (misplayed.length > 0) {
    const text = `It would get ${cards(misplayed)} played, which won't play.`;
    const worst = Math.min(score, -30) - 5 * misplayed.length - misled.length;
    return { score: Math.max(-39, worst), reasons: [reason(null, misplayed, text)] };
  }
  if (misled.length > 0) {
    const text = `It would leave ${cards(misled)} noted as something else.`;
    return { score: Math.min(score, -20) - misled.length, reasons: [reason(null, misled, text)] };
  }
  return { score: Math.max(score, -10), reasons: [] };
}
