// What the table knows about each card once H-Group conventions are applied: clue readings, common
// knowledge and private knowledge. See docs/ARCHITECTURE.md ("Knowledge model") and the specs in
// docs/conventions/.
import {
  type Card,
  type CardId,
  type Clue,
  applyEvent,
  type GameEvent,
  type Moment,
  type PlayerView,
  RANKS,
  type Seat,
} from "@hanabi/engine";
import { applies, type ConventionId, type Level } from "./conventions.ts";
import {
  clueMatches,
  cluePossibilities,
  copies,
  identities,
  possibilities,
  sameCard,
  type Sight,
} from "./possibilities.ts";
import { couldBe, identity, narrowed, type Note, sameSizes } from "./notes.ts";
import { chopFoci, freshFirst, isOneClue, onesOrder, touchedByOne } from "./ones.ts";
import { assert, fixpoint, seatsAfter, uniqBy } from "./util.ts";

/** The table at one moment and what every player agreed each card could be by then. */
export interface Table {
  readonly level: Level;
  readonly moment: Moment;
  /** Common knowledge: what every player agrees each card could be, indexed by `CardId`. */
  readonly common: readonly Note[];
  /**
   * Unclued cards every player agrees are finessed: they will blind-play, so they count as clued.
   * See `finessed-cards-count-as-clued`.
   */
  readonly finessed: readonly CardId[];
  /** Whether nobody has discarded yet: the Early Game (`early-game`). */
  readonly earlyGame: boolean;
  /**
   * Clued cards Good Touch says will play only because a save touched them beside its focus. The
   * Save Principle lets a save touch trash, so a later clue may show the note was wrong (`badTouch`).
   */
  readonly tentative: readonly CardId[];
  /** Tentative cards every player agrees a save touched as trash: Good Touch no longer applies. */
  readonly badTouched: readonly CardId[];
}

/** A clue as given (or as it would be given): who to whom, and the cards it touched, leftmost first. */
export interface GivenClue {
  readonly giver: Seat;
  readonly target: Seat;
  readonly clue: Clue;
  readonly touched: readonly CardId[];
}

/**
 * A card that has to play before a play clue's focus can: a clued card that could be it and was
 * going to play anyway (delayed, `delayed-play-clue`), a clued card that could be it and plays
 * because of the clue (a prompt), or an unclued card that blind-plays (a finesse).
 */
export interface Connection {
  readonly kind: "delayed" | "prompt" | "finesse";
  /** Who holds the connecting card. */
  readonly seat: Seat;
  /** The card that has to play. */
  readonly card: Card;
  /**
   * The cards in `seat`'s hand it could be when the clue was given, leftmost first: the clued cards
   * that could be `card` for a delayed card or a prompt (the leftmost is the one to play), the
   * finesse position for a finesse.
   */
  readonly candidateIds: readonly CardId[];
  /**
   * For a prompt (level 2): `seat`'s finesse position when the clue was given. If the prompted card
   * misplays, the giver probably meant a finesse on it (`wrong-prompt`).
   */
  readonly finesseId?: CardId;
}

/** One way a clue can be read: what its focus is, and what has to happen for it to be true. */
export interface Interpretation {
  readonly kind: "play" | "save" | "fix";
  /** What the focus card (`ClueReading.focus`) is under this interpretation. */
  readonly focusIdentity: Card;
  /** The cards that must play first, beyond the clued cards the table already knows. */
  readonly connections: readonly Connection[];
  readonly conventions: readonly ConventionId[];
  /** The turn whose event showed this interpretation is wrong, or null while it is still possible. */
  readonly ruledOutOn: number | null;
  /** The turn a later event added this interpretation on (`wrong-prompt`), if not the clue's. */
  readonly since?: number;
  /**
   * Tentative cards (`Table.tentative`) this interpretation needs to be trash, though Good Touch
   * said they would play. Only the readings that need no such card are used while one of them fits
   * what a player knows, unless the player can see the card was trash. See `save-principle`.
   */
  readonly badTouch?: readonly CardId[];
}

/** How the table reads a clue. */
export interface ClueReading extends GivenClue {
  /**
   * The cards in the giver's hand that counted as clued when the clue was given. The giver couldn't
   * see them, so a save may copy one (`mayCopy`).
   */
  readonly giverClued: readonly CardId[];
  /**
   * The cards the giver saw off their holder's chop, in hands other than the target's, when the clue
   * was given. By the Visible Rule a 2 Save is never on a copy of one (`twoSaveSeen`).
   */
  readonly giverSawOffChop: readonly CardId[];
  /** The card the clue is about. See `clue-focus`. */
  readonly focus: CardId;
  /** Whether the focus is the chop the clue newly touched: Chop Focus. */
  readonly onChop: boolean;
  /**
   * Every way the table could read the clue when it was given. Later moves rule some out (see
   * `readGame`); the rest stay pending.
   */
  readonly interpretations: readonly Interpretation[];
  /**
   * The conventions the reading used. When there are no interpretations the clue means nothing at
   * the table's level: it is off-convention and carries only its rules-level information.
   */
  readonly conventions: readonly ConventionId[];
}

/** A clue's reading, with the turn it was given on. */
export interface PastReading extends ClueReading {
  readonly turn: number;
}

/** The table now, plus how every clue so far was read. */
export interface Knowledge extends Table {
  /**
   * One reading per clue in the log, oldest first. Interpretations ruled out since are marked with
   * the turn that ruled them out.
   */
  readonly readings: readonly PastReading[];
  /** The turn the next event happens on: how many events have been read. */
  readonly turn: number;
  /**
   * What the clues' touches, Good Touch and revealed cards alone say about each card, indexed by
   * `CardId`: common knowledge before any interpretation narrows it. When an event rules out an
   * interpretation, common knowledge is rebuilt from these, so what a wrong reading narrowed (a
   * failed finesse's blind plays, say) doesn't linger.
   */
  readonly clued: readonly Note[];
}

/** Whether a clue was read as a Fix Clue (`fix-clue`, `fix-clue-no-info`). */
const isFix = (reading: ClueReading) =>
  reading.interpretations.length > 0 &&
  reading.interpretations.every((interpretation) => interpretation.kind === "fix");

/**
 * `reading` after a Fix Clue on `fixed`, which the table had wrongly noted as one of `wrong`: if it
 * was about `fixed`, its pending play and save interpretations are ruled out on `turn`. Otherwise
 * its interpretations that a `wrong` identity ruled out are possible again: whatever still rules
 * them out does so again when the event is resolved.
 */
function fixedBy(reading: PastReading, fixed: CardId, wrong: Note, turn: number): PastReading {
  if (isFix(reading)) return reading;
  const interpretations = reading.interpretations.map((interpretation) => {
    if (reading.focus === fixed) {
      return interpretation.ruledOutOn === null
        ? { ...interpretation, ruledOutOn: turn }
        : interpretation;
    }
    return interpretation.ruledOutOn !== null && couldBe(wrong, interpretation.focusIdentity)
      ? { ...interpretation, ruledOutOn: null }
      : interpretation;
  });
  return interpretations.every((each, i) => each === reading.interpretations[i])
    ? reading
    : { ...reading, interpretations };
}

/** A reading's interpretations that have not been ruled out. */
export const pending = (reading: ClueReading) =>
  reading.interpretations.filter((interpretation) => interpretation.ruledOutOn === null);

/**
 * What the focus could be under `reading`'s interpretations that have not been ruled out, each card
 * once: under any of them, or only the play or save ones.
 */
export function focusCards(reading: ClueReading, kind?: Interpretation["kind"]): Card[] {
  const cards = pending(reading)
    .filter((interpretation) => kind === undefined || interpretation.kind === kind)
    .map((interpretation) => interpretation.focusIdentity);
  return uniqBy(cards, sameCard);
}

/**
 * Whether Good Touch can't rule out two clued cards being the same card. The Save Principle comes
 * first, so a clue that may be a save can touch a copy of a clued card its giver couldn't see: one
 * in their own hand. See `save-principle`.
 */
export function mayCopy(readings: readonly ClueReading[]) {
  const saves = readings.filter((reading) => focusCards(reading, "save").length > 0);
  const saved = (focus: CardId, other: CardId) =>
    saves.some((reading) => reading.focus === focus && reading.giverClued.includes(other));
  // A reading that needs a tentative card to be trash lets its focus be the card Good Touch said.
  const badTouched = (focus: CardId, other: CardId) =>
    readings.some(
      (reading) =>
        reading.focus === focus &&
        pending(reading).some((interpretation) => interpretation.badTouch?.includes(other)),
    );
  return (a: CardId, b: CardId) =>
    saved(a, b) || saved(b, a) || badTouched(a, b) || badTouched(b, a);
}

/**
 * Which of the interpretations that fit what a player knows they go by: the ones that need a
 * tentative card to be trash (`badTouch`) only if the player sees it is, or if nothing else fits.
 */
function preferred(
  interpretations: readonly Interpretation[],
  seesBadTouch: (id: CardId) => boolean = () => false,
): Interpretation[] {
  const ordinary = interpretations.filter(
    (interpretation) => interpretation.badTouch?.every(seesBadTouch) ?? true,
  );
  return ordinary.length > 0 ? ordinary : [...interpretations];
}

/**
 * A seat's chop: their oldest unclued card, which they discard next if they have nothing better to
 * do. Finessed cards count as clued. Null if every card in their hand is clued.
 */
export function chop(table: Pick<Table, "moment" | "finessed">, seat: Seat): CardId | null {
  const hand = table.moment.hands[seat]!;
  return hand.findLast((id) => !countsAsClued(table, id)) ?? null;
}

const key = (card: Card) => `${card.suit} ${card.rank}`;

export const isClued = (moment: Moment, id: CardId) => moment.clues[id]!.touchedBy.length > 0;

/**
 * Whether a card is clued or finessed: a finessed card will blind-play, so it counts as clued. See
 * `finessed-cards-count-as-clued`.
 */
export const countsAsClued = (table: Pick<Table, "moment" | "finessed">, id: CardId) =>
  isClued(table.moment, id) || table.finessed.includes(id);

/**
 * A seat's finesse position: their leftmost unclued card, with finessed cards counting as clued.
 * Undefined if there is none. See `finesse-position`.
 */
export function finessePosition(
  table: Pick<Table, "moment" | "finessed">,
  seat: Seat,
): CardId | undefined {
  return table.moment.hands[seat]!.find((id) => !countsAsClued(table, id));
}

/** How many cards of `suit` have been played. Every suit in the config has a stack. */
export function stackHeight(moment: Moment, suit: string): number {
  const height = moment.stacks[suit];
  assert(height !== undefined, `No stack for suit ${suit}`);
  return height;
}

/** Whether `card` is on its stack already. */
export const hasPlayed = (moment: Moment, card: Card) =>
  stackHeight(moment, card.suit) >= card.rank;

/** Whether `card` is the next card its stack needs. */
export const isPlayable = (moment: Moment, card: Card) =>
  card.rank === stackHeight(moment, card.suit) + 1;

/**
 * Replays the view's log, reading every clue at the table's `level` to build common knowledge.
 * Deterministic, and the same from every seat's view: only public information is used.
 */
export function readGame(view: PlayerView, level: Level): Knowledge {
  // Cards can start the game already clued (in test scenarios), with no logged clue to read.
  // A test scenario can start with cards already discarded: past the Early Game.
  const earlyGame = view.opening.discardPile.length === 0;
  const opening = {
    level,
    moment: view.opening,
    finessed: [],
    earlyGame,
    tentative: [],
    badTouched: [],
  };
  const clued = startingNotes(view, opening.moment);
  const start: Knowledge = {
    ...opening,
    common: settle(view, { ...opening, common: clued }),
    readings: [],
    turn: 0,
    clued,
  };
  return view.log.reduce((knowledge, event) => advance(view, knowledge, event), start);
}

/**
 * Knowledge after `event`, which happens on `knowledge`'s table: a clue is read, then the
 * interpretations the event rules out are marked and common knowledge narrows to what the rest
 * allow. Used by `readGame` for each logged event, and to see what an event being considered would
 * change.
 */
export function advance(view: PlayerView, knowledge: Knowledge, event: GameEvent): Knowledge {
  const { level, moment, finessed, earlyGame, tentative, badTouched, turn } = knowledge;
  const table: Table = {
    level,
    moment,
    finessed,
    earlyGame,
    tentative,
    badTouched,
    common: knowledge.common,
  };
  let { readings } = knowledge;
  let common: Note[];
  let clued: Note[];
  let added: CardId[] = [];
  let fixed: CardId[] = [];
  if (event.type === "clue") {
    const { seat: giver, target, clue, touched } = event;
    const reading = readClue(view, table, { giver, target, clue, touched }, turn, readings);
    // A Fix Clue says the card was never what earlier clues focused on it said, nor what Good Touch
    // said, so the readings that note ruled out come back.
    if (isFix(reading)) {
      const wrong = table.common[reading.focus]!;
      readings = readings.map((each) => fixedBy(each, reading.focus, wrong, turn));
    }
    readings = [...readings, { ...reading, turn }];
    common = applyReading(view, table, reading, table.common);
    clued = applyReading(view, table, reading, knowledge.clued);
    added = tentativelyTouched(table, reading);
    // A Fix Clue's card leaves Good Touch at once, so nothing narrows it back to a good card.
    if (isFix(reading)) fixed = [reading.focus];
  } else {
    common = table.common.with(event.cardId, [event.card]);
    clued = knowledge.clued.with(event.cardId, [event.card]);
    const other = event.type === "discard" ? sarcasticTarget(view, table, event) : undefined;
    if (other !== undefined) {
      common[other] = [event.card];
      clued[other] = [event.card];
    }
  }
  if (event.type === "play" && !event.success) {
    let reset: CardId[];
    ({ readings, reset } = afterStrike(view, table, readings, event, turn));
    for (const id of reset) {
      const notes = cluePossibilities(view.config, table.moment.clues[id]!);
      common[id] = notes;
      clued[id] = notes;
    }
  }
  const after = {
    ...table,
    moment: applyEvent(view.config, moment, event),
    common,
    tentative: [...tentative, ...added],
    badTouched: [...badTouched, ...fixed],
    earlyGame: earlyGame && event.type !== "discard",
  };
  const next = resolve(view, after, readings, clued, { turn, event, before: moment });
  return { ...next.table, readings: next.readings, turn: turn + 1, clued };
}

/**
 * The card a Sarcastic Discard passes back (`sarcastic-discard`): a player discarded a clued card the
 * table didn't know was trash, and it is still needed, so another player holds a clued copy. If one
 * clued card in another hand could be it, that card is it. If several could, the site only promises
 * one of them is, so nothing is pinned. Finessed cards count as clued. A discard from a hand with no
 * chop was forced, so it passes nothing back.
 */
function sarcasticTarget(
  view: PlayerView,
  table: Table,
  event: Extract<GameEvent, { readonly type: "discard" }>,
): CardId | undefined {
  const { moment, common, level, badTouched } = table;
  const { cardId, card, seat } = event;
  if (!applies("sarcastic-discard", level) || !isClued(moment, cardId)) return undefined;
  // A player with no chop had to discard a clued card, and a card out of Good Touch says nothing.
  if (chop(table, seat) === null || badTouched.includes(cardId)) return undefined;
  const facts = tableFacts(view, table);
  if (facts.isTrash(card, cardId) || common[cardId]!.every((each) => facts.isTrash(each, cardId))) {
    return undefined;
  }
  // Counting this discard, if it was the last copy, nobody else can hold one.
  const discarded = moment.discardPile.filter((id) => sameCard(view.cards[id]!.card!, card));
  if (discarded.length + 1 >= copies(view.config, card)) return undefined;
  const candidates = moment.hands
    .filter((_, other) => other !== seat)
    .flat()
    .filter(
      (id) => countsAsClued(table, id) && !badTouched.includes(id) && couldBe(common[id]!, card),
    );
  return candidates.length === 1 ? candidates[0] : undefined;
}

/**
 * After a misplay, the clues that asked for the misplayed card (as their focus or a connecting card)
 * stop meaning anything: their pending interpretations are ruled out and the cards they touched
 * fall back to what the clues say outright (`after-a-strike`). The exception is a prompted card
 * that misplays: the giver probably meant a finesse, so the prompt turns into a finesse on the
 * finesse position the player had when the clue was given (`wrong-prompt`).
 */
function afterStrike(
  view: PlayerView,
  table: Table,
  readings: readonly PastReading[],
  event: Extract<GameEvent, { type: "play" }>,
  turn: number,
): { readings: readonly PastReading[]; reset: CardId[] } {
  const hand = table.moment.hands[event.seat]!;
  const reset: CardId[] = [];
  const out = (interpretation: Interpretation) =>
    interpretation.ruledOutOn === null ? { ...interpretation, ruledOutOn: turn } : interpretation;
  const after = readings.map((reading) => {
    if (!applies("after-a-strike", table.level)) return reading;
    const live = pending(reading);
    const asked = live.some(
      ({ connections }) =>
        reading.focus === event.cardId ||
        connections.some(({ candidateIds }) => candidateIds.includes(event.cardId)),
    );
    if (!asked) return reading;
    const isWrongPrompt = (connection: Connection) =>
      connection.kind === "prompt" &&
      connection.seat === event.seat &&
      connectingCards(table, connection)[0] === event.cardId &&
      connection.finesseId !== undefined &&
      hand.includes(connection.finesseId) &&
      applies("wrong-prompt", table.level);
    const meant = live.flatMap((interpretation): Interpretation[] => {
      const connections = interpretation.connections.map((connection) =>
        isWrongPrompt(connection)
          ? {
              kind: "finesse" as const,
              seat: connection.seat,
              card: connection.card,
              candidateIds: [connection.finesseId!],
            }
          : connection,
      );
      if (connections.every((connection, i) => connection === interpretation.connections[i])) {
        return [];
      }
      const conventions = uniqBy([...interpretation.conventions, "wrong-prompt" as const]);
      return [{ ...interpretation, connections, conventions, ruledOutOn: null, since: turn }];
    });
    if (meant.length > 0) {
      // The wrong prompt's other readings stay, unless they asked for the misplayed card too.
      const involved = (interpretation: Interpretation) =>
        interpretation.connections.some(({ candidateIds }) => candidateIds.includes(event.cardId));
      const interpretations = reading.interpretations.map((interpretation) =>
        involved(interpretation) ? out(interpretation) : interpretation,
      );
      return { ...reading, interpretations: [...interpretations, ...meant] };
    }
    for (const id of reading.touched) {
      if (id !== event.cardId) reset.push(id);
    }
    return { ...reading, interpretations: reading.interpretations.map(out) };
  });
  return { readings: after, reset };
}

/** Each card's clue possibilities at `moment`, shared between cards with no clues. */
function startingNotes(view: PlayerView, moment: Moment): Note[] {
  const all = identities(view.config);
  return moment.clues.map((clues) =>
    clues.touchedBy.length + clues.notTouchedBy.length === 0
      ? all
      : cluePossibilities(view.config, clues),
  );
}

/**
 * Reads a clue on `table`, the moment before it is given on `turn`, after the clues in `readings`.
 * Used both for clues in the log
 * and to predict how a clue the viewer is considering would be read.
 *
 * The reading is common knowledge: it lists every interpretation the table can't rule out from
 * public information. A player narrows it further with the cards they see (`privateKnowledge`).
 */
export function readClue(
  view: PlayerView,
  table: Table,
  given: GivenClue,
  turn: number,
  readings: readonly PastReading[],
): ClueReading {
  const uses = (convention: ConventionId) => applies(convention, table.level);
  const focus = clueFocus(view, table, given);
  const giverClued = table.moment.hands[given.giver]!.filter((id) => countsAsClued(table, id));
  const giverSawOffChop = table.moment.hands.flatMap((hand, seat) =>
    seat === given.giver || seat === given.target
      ? []
      : hand.filter((id) => id !== chop(table, seat)),
  );
  const onChop = focus === chop(table, given.target);
  const offConvention = {
    ...given,
    giverClued,
    giverSawOffChop,
    focus,
    onChop,
    interpretations: [],
    conventions: [],
  };
  if (!uses("clue-focus") || !uses("play-clue")) return offConvention;

  const facts = tableFacts(view, table, { ...given, focus });
  if (uses("fix-clue")) {
    const fix = fixReading(view, table, given, facts);
    if (fix !== undefined) return { ...offConvention, ...fix, onChop: false };
  }
  if (uses("fix-clue-no-info")) {
    const stop = stopReading(view, table, given, facts, chopFoci(readings));
    if (stop !== undefined) return { ...offConvention, ...stop, onChop: false };
  }
  const read: ClueOnTable = {
    view,
    table,
    given,
    focus,
    facts,
    candidates: table.common[focus]!.filter((card) => clueMatches(card, given.clue)),
    uses,
  };
  const ordinary = interpretationsOf(read, onChop);
  const stalled = isStallingClue(view, table, turn);
  const interpretations = [...ordinary, ...badTouchReadings(read, onChop, ordinary)].filter(
    (interpretation) => !stalled || !interpretation.connections.some(isFinesse),
  );
  if (interpretations.length === 0) return offConvention;

  const conventions = uniqBy<ConventionId>([
    "clue-focus",
    ...interpretations.flatMap((interpretation) => interpretation.conventions),
  ]);
  const othersTouched = given.touched.some((id) => id !== focus && !countsAsClued(table, id));
  if (othersTouched && uses("good-touch")) conventions.push("good-touch");
  return { ...given, giverClued, giverSawOffChop, focus, onChop, interpretations, conventions };
}

/**
 * Whether a clue on `turn` is given at the maximum clue tokens, past the game's first move: the giver
 * couldn't discard, so may have had nothing worth cluing. Such a clue is never read as a finesse
 * (see `finesse` in docs/conventions/level-1.md).
 */
function isStallingClue(view: PlayerView, table: Table, turn: number): boolean {
  return turn > 0 && table.moment.clueTokens >= view.config.maxClueTokens;
}

const isFinesse = (connection: Connection) => connection.kind === "finesse";

/**
 * A Fix Clue (`fix-clue`): the clue shows that a card it touches again, which the table thought
 * would play one day, is trash. The fixed card becomes the focus, read as each trash card it could
 * be, and is no longer held to Good Touch (`Interpretation.badTouch`). That is all the clue says
 * (`fix-clue-multiple`): the other cards it touches only get Good Touch. Undefined if the clue
 * fixes nothing. If several cards are fixed, the leftmost is the focus.
 */
function fixReading(
  view: PlayerView,
  table: Table,
  given: GivenClue,
  facts: TableFacts,
): Pick<ClueReading, "focus" | "interpretations" | "conventions"> | undefined {
  const { moment, common } = table;
  const fits = (card: Card) => clueMatches(card, given.clue);
  const fixed = given.touched.flatMap((id) => {
    if (!isClued(moment, id) || table.badTouched.includes(id)) return [];
    const before = common[id]!;
    // If what the table thought contradicts the clue, the clue says what the card is.
    const after = before.some(fits)
      ? before.filter(fits)
      : cluePossibilities(view.config, moment.clues[id]!).filter(fits);
    const trash = (card: Card) => facts.isTrash(card, id);
    // The table thought it could play: only cards that can never play count against that, since
    // two cards noted as the same identity would each make the other look like trash.
    if (after.length === 0 || !before.some(facts.isReachable) || !after.every(trash)) return [];
    return [{ id, after }];
  });
  const [first] = fixed;
  if (first === undefined) return undefined;
  const othersTouched = given.touched.some((id) => !isClued(moment, id));
  const conventions: ConventionId[] = othersTouched
    ? ["fix-clue", "fix-clue-multiple"]
    : ["fix-clue"];
  return {
    focus: first.id,
    interpretations: first.after.map((card) => ({
      ...readAs("fix", card, conventions),
      badTouch: [first.id],
    })),
    conventions,
  };
}

/**
 * A Fix Clue that gives no additional information, or Stop Clue (`fix-clue-no-info`): the clue
 * touches no new card and tells the table nothing new about its holder's clued cards, but re-touches
 * a card its holder was about to play. It must mean something, so that card is bad: the focus is read
 * as each trash card its clues allow, and it leaves Good Touch. It fixes only the card that would
 * play first: the leftmost, or for 1's the first in play order (`play-order-1s`). `chopFocused` are
 * the earlier 1 clues' Chop Foci (`chopFoci`).
 * Undefined if the clue isn't one.
 */
function stopReading(
  view: PlayerView,
  table: Table,
  given: GivenClue,
  facts: TableFacts,
  chopFocused: readonly CardId[],
): Pick<ClueReading, "focus" | "interpretations" | "conventions"> | undefined {
  const { moment, common } = table;
  if (given.touched.some((id) => !isClued(moment, id))) return undefined;
  // Negative information on unclued cards doesn't count: freshly drawn cards always get some.
  const tellsNothing = (id: CardId) =>
    !isClued(moment, id) ||
    common[id]!.every((card) => clueMatches(card, given.clue) === given.touched.includes(id));
  if (!moment.hands[given.target]!.every(tellsNothing)) return undefined;
  const aboutToPlay = given.touched.filter((id) => {
    const note = common[id]!;
    return (
      !table.badTouched.includes(id) &&
      note.length > 0 &&
      note.every((card) => isPlayable(moment, card))
    );
  });
  const ordered = aboutToPlay.every((id) => touchedByOne(moment, id))
    ? onesOrder(view.opening, chopFocused, given.target, aboutToPlay)
    : aboutToPlay;
  const stopped = ordered[0];
  if (stopped === undefined) return undefined;
  const bad = cluePossibilities(view.config, moment.clues[stopped]!).filter((card) =>
    facts.isTrash(card, stopped),
  );
  if (bad.length === 0) return undefined;
  const conventions: ConventionId[] = ["fix-clue-no-info"];
  return {
    focus: stopped,
    interpretations: bad.map((card) => ({
      ...readAs("fix", card, conventions),
      badTouch: [stopped],
    })),
    conventions,
  };
}

/** Every way a clue could be read on `read`'s table, saves first. */
function interpretationsOf(read: ClueOnTable, onChop: boolean): Interpretation[] {
  if (isFiveStall(read, onChop)) return stallReadings(read);
  const saves = onChop && read.uses("save-clue");
  const rankSave = saves ? rankSaveFor(read) : undefined;
  return [
    ...(saves ? saveReadings(read, rankSave) : []),
    // A 5 or 2 clue on chop is a save, never a play clue.
    ...(rankSave === undefined ? playReadings(read) : []),
  ];
}

/**
 * The extra ways a clue could be read if a save touched a tentative card as trash: the readings the
 * clue gets on a table where that card has only its clues' possibilities, and not the ones it gets
 * anyway. Only a card the table has identified matters, and only in a suit the focus could be: Good
 * Touch changes what a clue can mean by making that card count as gotten.
 */
function badTouchReadings(
  read: ClueOnTable,
  onChop: boolean,
  ordinary: readonly Interpretation[],
): Interpretation[] {
  const { view, table, given, focus, facts } = read;
  const inHand = new Set(table.moment.hands.flat());
  const result: Interpretation[] = [];
  for (const id of table.tentative) {
    if (!inHand.has(id) || table.badTouched.includes(id) || given.touched.includes(id)) continue;
    const known = identity(table.common[id]!);
    if (known === undefined || facts.isTrash(known, id)) continue;
    if (!read.candidates.some((card) => card.suit === known.suit)) continue;
    const common = table.common.with(id, cluePossibilities(view.config, table.moment.clues[id]!));
    const untouched = { ...table, common };
    const alternatives = interpretationsOf(
      { ...read, table: untouched, facts: tableFacts(view, untouched, { ...given, focus }) },
      onChop,
    );
    for (const interpretation of alternatives) {
      if (interpretation.connections.some(({ candidateIds }) => candidateIds.includes(id))) {
        continue;
      }
      if ([...ordinary, ...result].some((other) => sameReading(other, interpretation))) continue;
      result.push({
        ...interpretation,
        conventions: uniqBy<ConventionId>([...interpretation.conventions, "save-principle"]),
        badTouch: [id],
      });
    }
  }
  return result;
}

const sameReading = (a: Interpretation, b: Interpretation) =>
  a.kind === b.kind &&
  sameCard(a.focusIdentity, b.focusIdentity) &&
  JSON.stringify(a.connections) === JSON.stringify(b.connections);

/** A clue being read: the table it is given on, its focus, and what the focus could be. */
interface ClueOnTable {
  readonly view: PlayerView;
  readonly table: Table;
  readonly given: GivenClue;
  readonly focus: CardId;
  readonly facts: TableFacts;
  /** What the table thought the focus could be, narrowed to what the clue touches. */
  readonly candidates: Note;
  /** Whether a convention is in force at the table's level. */
  readonly uses: (convention: ConventionId) => boolean;
}

const readAs = (
  kind: Interpretation["kind"],
  focusIdentity: Card,
  conventions: ConventionId[],
  connections: Connection[] = [],
): Interpretation => ({ kind, focusIdentity, connections, conventions, ruledOutOn: null });

/**
 * The card a clue is about (`clue-focus`): the chop if the clue newly touched it, else the leftmost
 * newly touched card, else (a clue that touches nothing new) the leftmost card it touches. A 1 clue
 * is about the newly touched 1 that plays first (`play-order-1s`).
 */
function clueFocus(view: PlayerView, table: Table, { target, touched, clue }: GivenClue): CardId {
  const newlyTouched = touched.filter((id) => !countsAsClued(table, id));
  const chopId = chop(table, target);
  if (chopId !== null && newlyTouched.includes(chopId)) return chopId;
  const order = (ids: readonly CardId[]) =>
    isOneClue(clue) && applies("play-order-1s", table.level)
      ? freshFirst(view.opening, target, ids)
      : ids;
  return order(newlyTouched)[0] ?? order(touched)[0]!;
}

/** The save a rank clue on chop always is: a 5 Save or a 2 Save. */
function rankSaveFor({ given: { clue }, uses }: ClueOnTable): "5-save" | "2-save" | undefined {
  if (clue.kind !== "rank") return undefined;
  if (clue.value === 5 && uses("5-save")) return "5-save";
  if (clue.value === 2 && uses("2-save")) return "2-save";
  return undefined;
}

/**
 * The saves a clue on chop can be: a 5 or 2 Save on any of those that isn't trash, or a Critical
 * Save on a critical card.
 */
function saveReadings(read: ClueOnTable, rankSave: "5-save" | "2-save" | undefined) {
  const { candidates, facts, focus } = read;
  if (rankSave !== undefined) {
    return candidates
      .filter((card) => !facts.isTrash(card, focus))
      .map((card) => readAs("save", card, ["save-clue", rankSave]));
  }
  if (!read.uses("critical-save")) return [];
  // A 5 is only saved with a 5 clue; any other clue on it is a play clue.
  return candidates
    .filter((card) => card.rank !== 5 && facts.isCritical(card))
    .map((card) => readAs("save", card, ["save-clue", "critical-save"]));
}

/** Whether a clue is a 5 Stall: a number 5 clue off chop in the Early Game (`5-stall`). */
function isFiveStall({ given: { clue }, table, uses }: ClueOnTable, onChop: boolean): boolean {
  return clue.kind === "rank" && clue.value === 5 && !onChop && table.earlyGame && uses("5-stall");
}

/**
 * The 5 Stall saves its focus like a 5 Save off chop: it is any 5 that isn't trash, and nothing has
 * to play.
 */
function stallReadings({ candidates, facts, focus }: ClueOnTable): Interpretation[] {
  return candidates
    .filter((card) => !facts.isTrash(card, focus))
    .map((card) => readAs("save", card, ["save-clue", "5-stall"]));
}

/** The play clues a clue can be, suit by suit: on the card its suit needs next, or one beyond. */
function playReadings(read: ClueOnTable): Interpretation[] {
  return read.view.config.suits.flatMap((suit) => {
    const next = read.facts.next(suit);
    if (next === undefined) return [];
    return [...directPlay(read, next), ...connectedPlay(read, next)];
  });
}

/** A play clue on `next`, the card its suit needs: playable now, or once the clued cards before it play. */
function directPlay(read: ClueOnTable, next: Card): Interpretation[] {
  if (!couldBe(read.candidates, next) || read.facts.isTrash(next, read.focus)) return [];
  if (isPlayable(read.table.moment, next)) return [readAs("play", next, ["play-clue"])];
  if (!read.uses("delayed-play-clue")) return [];
  return [readAs("play", next, ["play-clue", "delayed-play-clue"])];
}

/** The connections that supply a suit's cards from the one it needs next, in rank order. */
interface Chain {
  readonly connections: readonly Connection[];
  readonly conventions: readonly ConventionId[];
}

/**
 * Play clues on the cards past `next`, each with a chain of connections supplying every card from
 * `next` up to it. A chain grows one card at a time, while the clue may still ask for it (`allows`).
 */
function connectedPlay(
  read: ClueOnTable,
  next: Card,
  chain: Chain = { connections: [], conventions: [] },
): Interpretation[] {
  const rank = RANKS.find((each) => each === next.rank + 1);
  if (rank === undefined) return [];
  const card = { suit: next.suit, rank };
  return connectionsFor(read, next, chain).flatMap(({ connection, conventions }) => {
    const longer: Chain = {
      connections: [...chain.connections, connection],
      conventions: uniqBy([...chain.conventions, ...conventions]),
    };
    if (!allows(read, longer)) return [];
    // Trash can't be the focus, but a chain can pass through it: a clued card the table already
    // knows is the card plays anyway.
    const here =
      couldBe(read.candidates, card) && !read.facts.isTrash(card, read.focus)
        ? [
            readAs(
              "play",
              card,
              ["play-clue", ...longer.conventions, ...combined(longer)],
              [...longer.connections],
            ),
          ]
        : [];
    return [...here, ...connectedPlay(read, card, longer)];
  });
}

const countOf = ({ connections }: Chain, kind: Connection["kind"]) =>
  connections.filter((connection) => connection.kind === kind).length;

/**
 * The level 2 conventions that let a clue ask for `chain`'s mix of prompts and finesses. A finesse
 * that waits for a card that plays anyway (a delayed one) is a Prompt + Finesse too: at level 1 a
 * finessed card must be playable now.
 */
function combined(chain: Chain): ConventionId[] {
  const prompts = countOf(chain, "prompt");
  const finesses = countOf(chain, "finesse");
  const firstFinesse = chain.connections.findIndex(({ kind }) => kind === "finesse");
  const delayedFirst =
    firstFinesse > 0 &&
    chain.connections.slice(0, firstFinesse).some(({ kind }) => kind === "delayed");
  const result: ConventionId[] = [];
  if (prompts > 1) result.push("multi-prompt");
  if (finesses > 1) result.push("multi-finesse");
  if ((prompts > 0 && finesses > 0) || delayedFirst) result.push("prompt-plus-finesse");
  return result;
}

/**
 * Whether a clue can ask for `chain`: any number of cards that play anyway (`delayed-play-clue`),
 * plus one prompt or one finesse. Level 2 allows more: several prompts (`multi-prompt`), several
 * finesses (`multi-finesse`), and prompts and finesses together (`prompt-plus-finesse`).
 */
function allows({ uses }: ClueOnTable, chain: Chain): boolean {
  return combined(chain).every(uses);
}

/**
 * The ways `card` could be supplied, once `chain` has supplied the cards before it, so that a play
 * clue past it makes sense. In turn order from the clue giver:
 *
 * - A prompt: any seat but the giver's (the receiver's included) has clued cards that could be
 *   `card`, other than the ones `chain` already prompts. If those cards were going to play anyway
 *   it is a delayed play clue, not a prompt.
 * - A finesse: a seat that plays after the giver and before the receiver has no such clued card
 *   (`prompts-before-finesses`), so their finesse position blind-plays. At level 2 the seat can
 *   also play after the receiver (`reverse-finesse`): the receiver waits for it, or be the receiver
 *   (`self-finesse`), who only reads it when nothing else fits (see `fitting`), and never when
 *   another seat has a clued card that could be `card`. Either `card` is playable
 *   now, or (level 2) it will be once the chain's prompts and finesses have played, and the seat
 *   plays no earlier than the seats holding them. A seat finessed twice blind-plays its finesse
 *   positions left to right.
 */
function connectionsFor(
  read: ClueOnTable,
  card: Card,
  chain: Chain,
): { connection: Connection; conventions: ConventionId[] }[] {
  const { table, given, focus, facts, uses } = read;
  const { moment, common } = table;
  const seats = seatsAfter(given.giver, read.view.config.numPlayers);
  // The clued cards the chain already plays, and the finesse positions it already uses.
  const prompted = new Set(
    chain.connections.flatMap(({ kind, candidateIds }) =>
      kind === "finesse" ? [] : [candidateIds[0]!],
    ),
  );
  const finessed = chain.connections.flatMap(({ kind, candidateIds }) =>
    kind === "finesse" ? candidateIds : [],
  );
  // Once the chain has played, `card` is the card its suit needs next.
  const isNext = (other: Card) =>
    other.suit === card.suit ? other.rank === card.rank : facts.isNext(other);
  const result: { connection: Connection; conventions: ConventionId[] }[] = [];
  const finesseAt = (seat: Seat) =>
    finessePosition({ ...table, finessed: [...table.finessed, ...finessed] }, seat);

  for (const seat of seats) {
    const beforeReceiver = seats.indexOf(seat) < seats.indexOf(given.target);
    const afterReceiver = seats.indexOf(seat) > seats.indexOf(given.target);
    const isReceiver = seat === given.target;
    const ids = moment.hands[seat]!.filter(
      (id) =>
        id !== focus && !prompted.has(id) && isClued(moment, id) && couldBe(common[id]!, card),
    );
    if (ids.length > 0) {
      const anyway = ids.every((id) => common[id]!.every(isNext));
      const kind = anyway ? "delayed-play-clue" : "prompt";
      if (!uses(kind)) continue;
      const conventions: ConventionId[] = [kind];
      if (!anyway && beforeReceiver && uses("prompts-before-finesses")) {
        conventions.push("prompts-before-finesses");
      }
      const position = anyway || !uses("wrong-prompt") ? undefined : finesseAt(seat);
      const connection: Connection = {
        kind: anyway ? "delayed" : "prompt",
        seat,
        card,
        candidateIds: ids,
        ...(position === undefined ? {} : { finesseId: position }),
      };
      result.push({ connection, conventions });
    } else if (
      (beforeReceiver ||
        (afterReceiver && uses("reverse-finesse")) ||
        (isReceiver && uses("self-finesse"))) &&
      uses("finesse") &&
      finesseFits(read, chain, seat, card)
    ) {
      const id = finesseAt(seat);
      if (id === undefined) continue;
      const conventions: ConventionId[] = ["finesse", "finesse-position"];
      if (afterReceiver) conventions.push("reverse-finesse");
      if (isReceiver) conventions.push("self-finesse");
      result.push({ connection: { kind: "finesse", seat, card, candidateIds: [id] }, conventions });
    }
  }
  // The receiver waits for a clued card elsewhere that could be `card` before finessing
  // themselves for it, and that card may well play first: the giver doesn't ask for that.
  const clued = result.some(({ connection }) => connection.kind !== "finesse");
  return clued ? result.filter(({ conventions }) => !conventions.includes("self-finesse")) : result;
}

/**
 * Whether `seat` can be finessed for `card` once `chain` has supplied the cards before it: `card`
 * is playable now, or (level 2) the chain's cards make it playable, held by seats that play no later
 * than `seat`, so `seat` blind-plays once those cards have played. A chain of cards that play anyway
 * only makes a finesse fit as a Prompt + Finesse.
 */
function finesseFits(read: ClueOnTable, chain: Chain, seat: Seat, card: Card): boolean {
  const { table, given, view, uses } = read;
  if (isPlayable(table.moment, card)) return true;
  if (!uses("multi-finesse") && !uses("prompt-plus-finesse")) return false;
  if (chain.connections.length === 0) return false;
  if (chain.connections.every(({ kind }) => kind === "delayed") && !uses("prompt-plus-finesse")) {
    return false;
  }
  const seats = seatsAfter(given.giver, view.config.numPlayers);
  return chain.connections.every(
    (connection) => seats.indexOf(connection.seat) <= seats.indexOf(seat),
  );
}

/**
 * `notes` (common knowledge, or what the clues alone say) after `reading`'s clue, on the table it
 * was given on.
 */
function applyReading(
  view: PlayerView,
  table: Table,
  reading: ClueReading,
  notes: readonly Note[],
): Note[] {
  const { moment, level } = table;
  const common = [...notes];
  const facts = tableFacts(view, table);
  const focusIdentities = focusCards(reading);
  const means = focusIdentities.length > 0;
  // The card the focus is under every interpretation, if they agree.
  const focusIdentity = identity(focusIdentities);

  for (const id of moment.hands[reading.target]!) {
    const before = common[id]!;
    const isTouched = reading.touched.includes(id);
    const fits = (card: Card) => clueMatches(card, reading.clue) === isTouched;
    // If an earlier misread ruled out what the clue now says, fall back to the rules.
    const rules = () => cluePossibilities(view.config, moment.clues[id]!).filter(fits);
    // A fixed card was never what Good Touch said, so it goes back to what its clues allow.
    const fixed = id === reading.focus && isFix(reading);
    const touched = before.some(fits) && !fixed ? before.filter(fits) : rules();
    if (!isTouched) {
      common[id] = touched;
      continue;
    }
    // The focus narrows to its interpretations, and no two clued cards are the same card, when the
    // reading settles (`resolve`).
    const goodTouch =
      id !== reading.focus && !isClued(moment, id) && means && applies("good-touch", level);
    // Good Touch: a newly touched card will play one day, so it is not trash, and not the focus's
    // card. The focus's reading comes first: if that leaves nothing, the card is bad touched.
    const willPlay = (card: Card) =>
      !facts.isTrash(card, id) && !(focusIdentity && sameCard(focusIdentity, card));
    common[id] = goodTouch ? narrowed(touched, willPlay) : touched;
  }
  return common;
}

/**
 * The cards `reading`'s clue newly touched beside a focus that may be saved: Good Touch says they
 * will play, but a save may break Good Touch to touch them (`save-principle`).
 */
function tentativelyTouched(table: Table, reading: ClueReading): CardId[] {
  const maySave = focusCards(reading, "save").length > 0;
  if (!maySave || !applies("good-touch", table.level)) return [];
  return reading.touched.filter((id) => id !== reading.focus && !isClued(table.moment, id));
}

/** The latest event, the turn it happened on, and the table just before it. */
interface LastEvent {
  readonly turn: number;
  readonly event: GameEvent;
  readonly before: Moment;
}

/**
 * Brings knowledge up to date after an event: settles common knowledge, rules out the
 * interpretations the table now contradicts, narrows each pending clue to what its remaining
 * interpretations allow, and works out which cards are finessed. Repeats until nothing changes.
 *
 * Once an interpretation is ruled out, common knowledge starts again from `clued` (what the clues
 * alone say) and narrows only by the interpretations still pending.
 */
function resolve(
  view: PlayerView,
  table: Table,
  readings: readonly PastReading[],
  clued: readonly Note[],
  last: LastEvent,
): { table: Table; readings: readonly PastReading[] } {
  type State = { table: Table; readings: readonly PastReading[] };
  const rebuilt = (from: Table, ruled: readonly PastReading[]): Table => {
    // A bad-touched card keeps only what its clues say, without Good Touch.
    const start = clued.map((note, id) =>
      from.badTouched.includes(id) ? cluePossibilities(view.config, from.moment.clues[id]!) : note,
    );
    const settled = { ...from, common: settle(view, { ...from, common: start }, ruled) };
    return { ...settled, ...narrow(view, settled, ruled) };
  };
  const deduce = (state: State): State => {
    const settled = { ...state.table, common: settle(view, state.table, state.readings) };
    const ruled = ruleOut(settled, state.readings, last);
    if (ruled !== state.readings) return { table: rebuilt(settled, ruled), readings: ruled };
    return { table: { ...settled, ...narrow(view, settled, ruled) }, readings: ruled };
  };
  // The event itself may have ruled interpretations out already (`after-a-strike`).
  const ruledNow = readings.some((reading) =>
    reading.interpretations.some(({ ruledOutOn }) => ruledOutOn === last.turn),
  );
  const start = ruledNow ? rebuilt(table, readings) : table;
  // Settling and narrowing only remove cards (a card found bad-touched is reset once, and stays
  // bad-touched), so equal sizes mean nothing changed.
  const unchanged = (a: State, b: State) =>
    a.readings === b.readings &&
    a.table.finessed.length === b.table.finessed.length &&
    a.table.badTouched.length === b.table.badTouched.length &&
    sameSizes(a.table.common, b.table.common);
  return fixpoint({ table: start, readings }, deduce, unchanged);
}

/**
 * Marks the interpretations `last` (the latest event) leaves impossible: the focus can no longer be
 * the card the interpretation says, a connecting card can no longer be anywhere it was promised or
 * was played from somewhere else, a finessed player took their turn without blind-playing the
 * card while it was playable (finesses are urgent), or a player blind-played a card that only some
 * of one clue's interpretations call for (the others gave them no reason to). Returns `readings`
 * itself if nothing changed.
 */
function ruleOut(
  table: Table,
  readings: readonly PastReading[],
  last: LastEvent,
): readonly PastReading[] {
  const explaining = blindPlayReading(readings, last);
  const possible = (reading: PastReading, interpretation: Interpretation) =>
    interpretation.ruledOutOn !== null ||
    (!(reading === explaining && !callsFor(interpretation, last.event)) &&
      couldBe(table.common[reading.focus]!, interpretation.focusIdentity) &&
      interpretation.connections.every((connection) => {
        // The card played from somewhere it wasn't promised: someone else held it.
        if (playedElsewhere(last.event, connection)) return false;
        if (hasPlayed(table.moment, connection.card)) return true;
        const acted =
          last.turn > (interpretation.since ?? reading.turn) && last.event.seat === connection.seat;
        // A later finesse in a chain waits for the cards before it.
        if (connection.kind === "finesse" && acted && isPlayable(last.before, connection.card)) {
          return false;
        }
        return connectingCards(table, connection).length > 0;
      }) &&
      // A card that plays was not trash.
      !(
        last.event.type === "play" &&
        last.event.success &&
        interpretation.badTouch?.includes(last.event.cardId)
      ));
  const result = readings.map((reading) => {
    if (reading.interpretations.every((interpretation) => possible(reading, interpretation))) {
      return reading;
    }
    const interpretations = reading.interpretations.map((interpretation) =>
      possible(reading, interpretation)
        ? interpretation
        : { ...interpretation, ruledOutOn: last.turn },
    );
    return { ...reading, interpretations };
  });
  return result.every((reading, i) => reading === readings[i]) ? readings : result;
}

/**
 * Whether `interpretation` has a connection on the card `event` played, promising the card that
 * turned up. A blind play of some other card doesn't confirm that connection, it breaks it.
 */
const callsFor = (interpretation: Interpretation, event: GameEvent) =>
  event.type === "play" &&
  interpretation.connections.some(
    (connection) =>
      connection.candidateIds.includes(event.cardId) && sameCard(event.card, connection.card),
  );

/**
 * If `last` blind-played an unclued card that the pending interpretations of exactly one clue call
 * for, that clue's reading: the blind play tells the table that one of those interpretations is the
 * one meant. When several clues could explain the play, it settles none of them.
 */
function blindPlayReading(
  readings: readonly PastReading[],
  { event, before }: LastEvent,
): PastReading | undefined {
  if (event.type !== "play" || !event.success || isClued(before, event.cardId)) return undefined;
  const explaining = readings.filter((reading) =>
    reading.interpretations.some(
      (interpretation) => interpretation.ruledOutOn === null && callsFor(interpretation, event),
    ),
  );
  return explaining.length === 1 ? explaining[0] : undefined;
}

/** Whether `event` played `connection`'s card from a card the connection didn't promise it on. */
const playedElsewhere = (event: GameEvent, connection: Connection) =>
  event.type === "play" &&
  event.success &&
  sameCard(event.card, connection.card) &&
  !connection.candidateIds.includes(event.cardId);

/** The cards in `connection`'s hand that could still be its card, leftmost first. */
export function connectingCards(
  table: Pick<Table, "moment" | "common">,
  connection: Connection,
): CardId[] {
  const hand = table.moment.hands[connection.seat]!;
  return connection.candidateIds.filter(
    (id) => hand.includes(id) && couldBe(table.common[id]!, connection.card),
  );
}

/**
 * Common knowledge narrowed to what each clue's remaining interpretations allow, the cards they
 * all agree are finessed, and the tentative cards they all need to be trash. Such a card loses what
 * Good Touch said and goes back to what its clues allow.
 */
function narrow(
  view: PlayerView,
  table: Table,
  readings: readonly PastReading[],
): Pick<Table, "common" | "finessed" | "badTouched"> {
  const common = [...table.common];
  const finessed: CardId[] = [];
  const badTouched = [...table.badTouched];
  for (const reading of readings) {
    const live = pending(reading);
    if (live.length === 0) continue;
    // A card every reading says is trash falls back to its clues: Good Touch said it would play.
    for (const id of live[0]!.badTouch ?? []) {
      if (badTouched.includes(id) || !live.every((each) => each.badTouch?.includes(id))) continue;
      badTouched.push(id);
      common[id] = cluePossibilities(view.config, table.moment.clues[id]!);
    }
    narrowNote(
      common,
      reading.focus,
      live.map((interpretation) => interpretation.focusIdentity),
    );
    for (const [id, cards] of pinned(table, live, () => true)) narrowNote(common, id, cards);
    finessed.push(...finessedBy(table, live));
  }
  return { common, finessed, badTouched };
}

/** Narrows `notes[id]` to `cards`, unless that would leave nothing. */
function narrowNote(notes: Note[], id: CardId, cards: Note) {
  notes[id] = narrowed(notes[id]!, (card) => couldBe(cards, card));
}

/**
 * The connecting cards that every one of `live` pins down, with what each interpretation says they
 * are. A connection pins a card when exactly one card could still be it; `could` says which cards
 * can.
 */
function pinned(
  table: Table,
  live: readonly Interpretation[],
  could: (id: CardId, card: Card) => boolean,
): Map<CardId, Card[]> {
  const pins = live.map((interpretation) => {
    const pinsHere = new Map<CardId, Card>();
    for (const connection of interpretation.connections) {
      if (hasPlayed(table.moment, connection.card)) continue;
      const ids = connectingCards(table, connection).filter((id) => could(id, connection.card));
      if (ids.length === 1) pinsHere.set(ids[0]!, connection.card);
    }
    return pinsHere;
  });
  const result = new Map<CardId, Card[]>();
  for (const id of pins[0]!.keys()) {
    if (pins.every((pin) => pin.has(id)))
      result.set(
        id,
        pins.map((pin) => pin.get(id)!),
      );
  }
  return result;
}

/** The cards that every one of `live` finesses, while they are still waiting to blind-play. */
function finessedBy(table: Table, live: readonly Interpretation[]): CardId[] {
  const inHand = new Set(table.moment.hands.flat());
  const finesses = live.map((interpretation) =>
    interpretation.connections
      .filter(({ kind, card }) => kind === "finesse" && !hasPlayed(table.moment, card))
      .map(({ candidateIds }) => candidateIds[0]!),
  );
  return finesses[0]!.filter((id) => inHand.has(id) && finesses.every((ids) => ids.includes(id)));
}

/**
 * Narrows common knowledge with what follows from it, repeating until nothing changes: an identity
 * is ruled out once every copy is accounted for in public (played, discarded or known to be another
 * card in a hand), and under Good Touch no two clued cards are the same identity, unless a save
 * may have copied one (`mayCopy`). A note is never narrowed to nothing, so a misread clue leaves
 * it as it was.
 */
function settle(view: PlayerView, table: Table, readings: readonly ClueReading[] = []): Note[] {
  const { moment, level, config } = { ...table, config: view.config };
  const copy = mayCopy(readings);
  const common = [...table.common];
  const inHand = new Set(moment.hands.flat());
  // Discarded cards are public. (Played cards are filled in from their play events. A card in the
  // draw pile then may be visible to the viewer now, but it was hidden from the table.)
  for (const id of moment.discardPile) common[id] = [view.cards[id]!.card!];

  const known = (id: CardId) => identity(common[id]!);
  let changed = true;
  while (changed) {
    changed = false;
    const accounted = new Map<string, number>();
    const count = (card: Card) => accounted.set(key(card), (accounted.get(key(card)) ?? 0) + 1);
    for (const id of moment.discardPile) count(view.cards[id]!.card!);
    for (const suit of config.suits) {
      for (const rank of RANKS) if (rank <= stackHeight(moment, suit)) count({ suit, rank });
    }
    for (const id of inHand) {
      const card = known(id);
      if (card) count(card);
    }
    const cluedKnown = [...inHand].filter(
      (id) => isClued(moment, id) && known(id) && !table.badTouched.includes(id),
    );

    for (const id of inHand) {
      const own = known(id);
      const note = common[id]!.filter((card) => {
        const elsewhere = (accounted.get(key(card)) ?? 0) - (own && sameCard(own, card) ? 1 : 0);
        if (elsewhere >= copies(config, card)) return false;
        if (!isClued(moment, id) || !applies("good-touch", level)) return true;
        if (table.badTouched.includes(id)) return true;
        // Good Touch: a clued card will play one day, so it is no card that has already played.
        if (hasPlayed(moment, card)) return false;
        return !cluedKnown.some(
          (other) => other !== id && !copy(id, other) && sameCard(known(other)!, card),
        );
      });
      if (note.length > 0 && note.length < common[id]!.length) {
        common[id] = note;
        changed = true;
      }
    }
  }
  return common;
}

/**
 * What the viewer knows about each card, indexed by `CardId`: common knowledge, narrowed by the
 * cards the viewer can see. The viewer is a `Sight`, so a seat can also work out what a teammate
 * would know. Visible cards are known exactly. Under Good Touch the viewer's clued
 * cards are also not any clued card they can see in another hand, unless a save may have copied it
 * (`mayCopy`). Each pending clue keeps only the
 * interpretations that fit what the viewer knows, which can pin down the focus or a connecting card:
 * a player who sees the focus of a clue knows whether they were prompted or finessed. With
 * `goodTouchSeen` false, the clued cards the viewer sees rule nothing out: what the viewer would know
 * if a clue may have copied one, used to spot a duplicate (`sarcastic-discard`).
 */
export function privateKnowledge(view: Sight, knowledge: Knowledge, goodTouchSeen = true): Note[] {
  const { moment, common, level, readings, badTouched } = knowledge;
  const copy = mayCopy(readings);
  const visibleClued = moment.hands
    .flat()
    .filter((id) => goodTouchSeen && isClued(moment, id))
    .flatMap((id) => {
      const card = view.cards[id]!.card;
      return card ? [{ id, card }] : [];
    });
  const goodTouched = possibilities(view, (id) => {
    const note = common[id]!;
    if (!isClued(moment, id) || !applies("good-touch", level) || badTouched.includes(id)) {
      return note;
    }
    return narrowed(
      note,
      (card) => !visibleClued.some((seen) => !copy(id, seen.id) && sameCard(seen.card, card)),
    );
  });

  // If the table misread a clue, what the viewer sees can rule out every card the table allows.
  // Such a card falls back to what the rules allow. The clues are the table's, which may include
  // one the viewer is only considering.
  const byClues = new Map<string, Note>();
  const rules = possibilities(view, (id) => {
    // Shared lists, so `possibilities` converts each one once.
    const clues = moment.clues[id]!;
    const key = JSON.stringify(clues);
    if (!byClues.has(key)) byClues.set(key, cluePossibilities(view.config, clues));
    return byClues.get(key)!;
  });
  const fallBack = (notes: Note[]) =>
    notes.map((note, id) => (note.length > 0 ? note : rules[id]!));
  // A tentative card the viewer sees was trash, though Good Touch said otherwise.
  const seesBadTouch = (id: CardId) => {
    const card = view.cards[id]!.card;
    return badTouched.includes(id) || (card !== null && !couldBe(common[id]!, card));
  };
  /**
   * Each pending clue narrowed to the interpretations that fit what the viewer knows (`preferred`).
   * If they all need a tentative card to be trash, it loses what Good Touch said.
   */
  const applyReadings = (known: Note[]): Note[] => {
    const could = (id: CardId, card: Card) => couldBe(known[id]!, card);
    const notes = [...known];
    const read = new Set<CardId>();
    for (const reading of readings) {
      const fits = fitting(view, knowledge, reading, known);
      if (fits.length === 0) continue;
      const live = preferred(fits, seesBadTouch);
      // A card every reading says is trash falls back to its clues first (as in `narrow`).
      for (const id of live[0]!.badTouch ?? []) {
        if (!live.every((each) => each.badTouch?.includes(id))) continue;
        notes[id] = narrowed(
          rules[id]!,
          (card) => !visibleClued.some((seen) => seen.id !== id && sameCard(seen.card, card)),
        );
      }
      narrowNote(
        notes,
        reading.focus,
        live.map((interpretation) => interpretation.focusIdentity),
      );
      read.add(reading.focus);
      for (const [id, cards] of pinned(knowledge, live, could)) {
        narrowNote(notes, id, cards);
        read.add(id);
      }
    }
    // A card a clue's reading pins down counts as seen, so a Good Touch guess about another card
    // can't take the last copy of its identity: that other card is bad touched instead.
    const settled: Sight = {
      config: view.config,
      seat: view.seat,
      cards: view.cards.map((cardView) => {
        const note = notes[cardView.id]!;
        return cardView.card === null && read.has(cardView.id) && note.length === 1
          ? { ...cardView, card: note[0]! }
          : cardView;
      }),
    };
    return fallBack(possibilities(settled, (id) => notes[id]!));
  };
  return fixpoint(fallBack(goodTouched), applyReadings, sameSizes);
}

/**
 * Whether the viewer can tell `interpretation` is a 2 Save the giver wouldn't give: by the Visible
 * Rule, they saw the other copy off its holder's chop (`2-save`). The table can't see every hand, so
 * only a player who sees that copy rules it out.
 */
function twoSaveSeen(view: Sight, reading: ClueReading, interpretation: Interpretation): boolean {
  if (!interpretation.conventions.includes("2-save")) return false;
  return reading.giverSawOffChop.some((id) => {
    const card = view.cards[id]!.card;
    return card !== null && sameCard(card, interpretation.focusIdentity);
  });
}

/**
 * Whether the viewer can tell `interpretation` finesses a card that is already clued: they see (or
 * know) a clued copy of it outside the giver's hand, clued no later than `reading`'s clue. Under
 * Good Touch nobody is finessed for a card that is already clued: the clued copy plays instead (a
 * delayed play or a prompt, which `connectionsFor` reads too), so only a player who can tell which
 * card it is rules the finesse out. The giver can't see their own hand, so their clued cards don't
 * count (see `mayCopy`).
 */
function finessesClued(
  view: Sight,
  table: Pick<Knowledge, "moment" | "readings">,
  reading: PastReading,
  interpretation: Interpretation,
  known: readonly Note[],
): boolean {
  const { moment, readings } = table;
  const finessed = interpretation.connections.filter(
    ({ kind, card }) => kind === "finesse" && !hasPlayed(moment, card),
  );
  if (finessed.length === 0) return false;
  const own = new Set(interpretation.connections.flatMap(({ candidateIds }) => candidateIds));
  const touchedBy = (keep: (other: PastReading) => boolean) =>
    new Set(readings.filter(keep).flatMap(({ touched }) => touched));
  const before = touchedBy((other) => other.turn <= reading.turn);
  const after = touchedBy((other) => other.turn > reading.turn);
  const clued = moment.hands.flatMap((hand, seat) =>
    seat === reading.giver
      ? []
      : hand.filter(
          (id) => !own.has(id) && isClued(moment, id) && (before.has(id) || !after.has(id)),
        ),
  );
  return finessed.some(({ card }) =>
    clued.some((id) => {
      const seen = view.cards[id]!.card ?? identity(known[id]!);
      return seen !== undefined && sameCard(seen, card);
    }),
  );
}

/**
 * What `reading`'s receiver makes of `interpretations`: they only read a Self-Finesse (one that
 * finesses them) when nothing else is left (`self-finesse`).
 */
export function asReceiver(
  reading: ClueReading,
  interpretations: readonly Interpretation[],
): Interpretation[] {
  const isSelfFinesse = (interpretation: Interpretation) =>
    interpretation.connections.some(
      ({ kind, seat }) => kind === "finesse" && seat === reading.target,
    );
  const others = interpretations.filter((interpretation) => !isSelfFinesse(interpretation));
  return others.length > 0 ? others : [...interpretations];
}

/**
 * A reading's pending interpretations that fit `known` (what one player knows about each card):
 * the focus can be the card the interpretation says, it isn't a 2 Save the viewer can tell the giver
 * wouldn't give, and every connecting card can still be where it was promised. The receiver only
 * reads a Self-Finesse when nothing else fits (`self-finesse`).
 */
export function fitting(
  view: Sight,
  table: Pick<Knowledge, "moment" | "common" | "readings">,
  reading: PastReading,
  known: readonly Note[],
): Interpretation[] {
  const fits = seenFitting(view, table, reading, known);
  return view.seat === reading.target ? asReceiver(reading, fits) : fits;
}

/** `fitting` without the receiver's Self-Finesse fallback. */
export function seenFitting(
  view: Sight,
  table: Pick<Knowledge, "moment" | "common" | "readings">,
  reading: PastReading,
  known: readonly Note[],
): Interpretation[] {
  const could = (id: CardId, card: Card) => couldBe(known[id]!, card);
  return pending(reading).filter(
    (interpretation) =>
      could(reading.focus, interpretation.focusIdentity) &&
      !twoSaveSeen(view, reading, interpretation) &&
      !finessesClued(view, table, reading, interpretation, known) &&
      interpretation.connections.every(
        (connection) =>
          hasPlayed(table.moment, connection.card) ||
          connectingCards(table, connection).some((id) => could(id, connection.card)),
      ),
  );
}

export type TableFacts = ReturnType<typeof tableFacts>;

/**
 * Facts about the table that every player agrees on. With `clue`, the facts its focus is read with:
 * the clue already narrows the receiver's other cards, so the focus can't duplicate a clued card
 * the clue pins down (a blue card that was b1 or b3, touched again by a 1 clue). That counts for
 * trash only: a pinned card still connects to the focus as a prompt, not as a card the suit has.
 */
export function tableFacts(
  view: PlayerView,
  table: Table,
  clue?: GivenClue & { readonly focus: CardId },
) {
  const { moment, common } = table;
  const { config } = view;

  /** What the table knows a card is after `clue`, if any, has narrowed it. */
  const narrowedByClue = (id: CardId): Note => {
    const note = common[id]!;
    if (clue === undefined || id === clue.focus || !moment.hands[clue.target]!.includes(id)) {
      return note;
    }
    const fits = (card: Card) => clueMatches(card, clue.clue) === clue.touched.includes(id);
    // If an earlier misread ruled out what the clue now says, the note stays as it was.
    return note.some(fits) ? note.filter(fits) : note;
  };
  /** Clued (or finessed) cards whose identity the whole table knows, from `note`. */
  const gottenBy = (note: (id: CardId) => Note) =>
    moment.hands
      .flat()
      .filter((id) => countsAsClued(table, id) && !table.badTouched.includes(id))
      .flatMap((id) => {
        const card = identity(note(id));
        return card ? [{ id, card }] : [];
      });
  const gotten = gottenBy((id) => common[id]!);
  const gottenAfterClue = clue === undefined ? gotten : gottenBy(narrowedByClue);
  const discarded = (card: Card) =>
    moment.discardPile.filter((id) => sameCard(view.cards[id]!.card!, card)).length;
  const stack = (card: Card) => stackHeight(moment, card.suit);

  /** Whether `card` can still be played: it isn't on its stack and no card below it is lost. */
  const reachable = (card: Card) => {
    if (card.rank <= stack(card)) return false;
    return RANKS.filter((rank) => rank > stack(card) && rank < card.rank).every((rank) => {
      const below = { suit: card.suit, rank };
      return discarded(below) < copies(config, below);
    });
  };

  /**
   * The card `suit` needs next once every gotten card has played: what a play clue in that suit can
   * be on without a prompt or finesse. Undefined if the suit can't go further.
   */
  const next = (suit: string): Card | undefined => {
    for (const rank of RANKS) {
      const card = { suit, rank };
      if (rank <= stack(card) || gotten.some((got) => sameCard(got.card, card))) continue;
      return reachable(card) ? card : undefined;
    }
    return undefined;
  };

  return {
    next,
    /** Whether `card` can still be played: it isn't on its stack and no card below it is lost. */
    isReachable: reachable,
    /** Whether `card` is the next card its suit needs. */
    isNext: (card: Card) => {
      const needed = next(card.suit);
      return needed !== undefined && sameCard(needed, card);
    },
    /**
     * Trash: can never play, or another gotten card (not `self`) is already this card, counting the
     * cards `clue` pins down.
     */
    isTrash: (card: Card, self: CardId) =>
      !reachable(card) ||
      gottenAfterClue.some(({ id, card: other }) => id !== self && sameCard(other, card)),
    /** Critical: still needed, and every other copy has been discarded. */
    isCritical: (card: Card) => reachable(card) && discarded(card) === copies(config, card) - 1,
  };
}
