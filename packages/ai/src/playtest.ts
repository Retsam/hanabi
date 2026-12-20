// The LLM playtester: plays seeded self-play games (with some deliberate mistakes), turns each into a
// transcript and has Claude Code (`claude -p`) review it for engine bugs. Run with
// `pnpm playtest --help`. Needs the `claude` CLI installed and signed in; see docs/ARCHITECTURE.md
// ("LLM playtester").
import { spawn } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { basename, join } from "node:path";
import { parseArgs } from "node:util";
import type { Replay } from "@hanabi/engine";
import { type PlayerCount, selfPlay } from "./simulate.ts";
import { describeGame } from "./transcript.ts";

const USAGE = `Usage: pnpm playtest [options]

Plays seeded self-play games in which seats sometimes make mistakes, writes each game as a transcript
and asks Claude (through the claude CLI, which must be installed and signed in) to review it for
engine bugs and convention violations. Writes transcripts, reviews and findings.json to --out.

Options:
  --players <list>  Player counts, comma-separated (default 3,4)
  --games <n>       Games per player count (default 2)
  --seed <n>        Seed of the first game; game i uses seed + i (default 1)
  --level <n>       H-Group level of the table (default 1)
  --mistakes <p>    Chance per turn that a seat plays one of its next 3 best moves (default 0.1)
  --replay <file>   Review a saved replay JSON instead of self-play (repeatable)
  --model <name>    Model for claude -p (default haiku)
  --jobs <n>        Reviews to run at once (default 2)
  --out <dir>       Output folder (default playtest-out)
  --dry-run         Write the prompt and transcripts, but don't call claude
  --help            Show this help`;

const { values } = parseArgs({
  options: {
    players: { type: "string", default: "3,4" },
    games: { type: "string", default: "2" },
    seed: { type: "string", default: "1" },
    level: { type: "string", default: "1" },
    mistakes: { type: "string", default: "0.1" },
    replay: { type: "string", multiple: true, default: [] },
    model: { type: "string", default: "haiku" },
    jobs: { type: "string", default: "2" },
    out: { type: "string", default: "playtest-out" },
    "dry-run": { type: "boolean", default: false },
    help: { type: "boolean", default: false },
  },
});

if (values.help) {
  console.log(USAGE);
  process.exit(0);
}

const fail = (message: string): never => {
  console.error(`${message}\n\n${USAGE}`);
  process.exit(1);
};

const integer = (name: string, text: string, min: number): number => {
  const value = Number(text);
  if (!Number.isInteger(value) || value < min) {
    fail(`--${name} must be an integer of at least ${min}, not "${text}"`);
  }
  return value;
};

const isPlayerCount = (value: number): value is PlayerCount => [2, 3, 4, 5].includes(value);
const players = values.players.split(",").map((text) => {
  const value = Number(text);
  return isPlayerCount(value) ? value : fail(`--players takes counts from 2 to 5, not "${text}"`);
});
const games = integer("games", values.games, 1);
const seed = integer("seed", values.seed, 0);
const level = integer("level", values.level, 1);
const jobs = integer("jobs", values.jobs, 1);
const rate = Number(values.mistakes);
if (!(rate >= 0 && rate <= 1)) fail(`--mistakes must be from 0 to 1, not "${values.mistakes}"`);

const root = join(import.meta.dirname, "../../..");
const read = (path: string) => readFileSync(join(root, path), "utf8");

/** The H-GROUP-LEVELS.md section for level `n`: its summary table of conventions. */
function levelSummary(n: number): string {
  const doc = read("docs/H-GROUP-LEVELS.md");
  const start = doc.indexOf(`## Level ${n}:`);
  if (start < 0) return "";
  const end = doc.indexOf("\n## ", start + 1);
  return doc.slice(start, end < 0 ? undefined : end).trim();
}

/** The reviewer's instructions: the playtest prompt, the levels' summaries and the engine's specs. */
function reviewerPrompt(): string {
  const levels = Array.from({ length: level }, (_, i) => i + 1);
  const specs = levels
    .map((n) => `docs/conventions/level-${n}.md`)
    .filter((path) => existsSync(join(root, path)))
    .map(read);
  return [
    read("packages/ai/playtest/prompt.md").trim(),
    "# The conventions at this level",
    ...levels.map(levelSummary),
    "# The engine's spec for these conventions",
    ...specs,
  ].join("\n\n");
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const isReplay = (value: unknown): value is Replay =>
  isRecord(value) &&
  isRecord(value.config) &&
  Array.isArray(value.deck) &&
  Array.isArray(value.actions);

interface Game {
  readonly name: string;
  readonly record: Replay;
}

async function collectGames(): Promise<Game[]> {
  if (values.replay.length > 0) {
    return values.replay.map((path) => {
      const record: unknown = JSON.parse(readFileSync(path, "utf8"));
      if (!isReplay(record))
        return fail(`${path} is not a replay: it needs config, deck and actions`);
      return { name: basename(path, ".json"), record };
    });
  }
  const result: Game[] = [];
  for (const count of players) {
    for (let i = 0; i < games; i++) {
      const game = await selfPlay(count, seed + i, level, {}, { rate });
      result.push({ name: `${count}p-seed${seed + i}-L${level}-m${rate}`, record: game.replay });
    }
  }
  return result;
}

/** What `claude -p --output-format json` prints, as far as this script reads it. */
interface ClaudeResult {
  readonly text: string;
  readonly isError: boolean;
  readonly cost: number;
  readonly seconds: number;
}

function claudeResult(output: unknown): ClaudeResult {
  if (!isRecord(output)) throw new Error("claude printed no result object");
  const { result, is_error, total_cost_usd, duration_ms } = output;
  return {
    text: typeof result === "string" ? result : "",
    isError: is_error === true,
    cost: typeof total_cost_usd === "number" ? total_cost_usd : 0,
    seconds: typeof duration_ms === "number" ? duration_ms / 1000 : 0,
  };
}

/** Runs `claude -p` with `system` as the whole system prompt, `input` on stdin and no tools. */
function runClaude(system: string, input: string): Promise<ClaudeResult> {
  const args = ["-p", "--model", values.model, "--output-format", "json", "--tools", ""];
  args.push("--no-session-persistence", "--system-prompt", system);
  return new Promise((resolve, reject) => {
    const child = spawn("claude", args, { stdio: ["pipe", "pipe", "inherit"] });
    let stdout = "";
    child.stdout.on("data", (chunk: Buffer) => (stdout += chunk.toString()));
    child.on("error", reject);
    child.on("close", (code) => {
      try {
        const output: unknown = JSON.parse(stdout);
        resolve(claudeResult(output));
      } catch {
        reject(new Error(`claude exited with ${code} and no JSON result: ${stdout.slice(0, 500)}`));
      }
    });
    child.stdin.end(input);
  });
}

/** The findings array from the review's last ```json block, or null if there is none to parse. */
function findingsOf(review: string): Record<string, unknown>[] | null {
  const last = [...review.matchAll(/```json\s*([\s\S]*?)```/g)].at(-1)?.[1];
  if (last === undefined) return null;
  try {
    const parsed: unknown = JSON.parse(last);
    return Array.isArray(parsed) ? parsed.filter(isRecord) : null;
  } catch {
    return null;
  }
}

/** Runs `task` over `items`, at most `limit` at a time, keeping their order. */
async function pool<T, R>(
  items: readonly T[],
  limit: number,
  task: (item: T) => Promise<R>,
): Promise<R[]> {
  const results: R[] = [];
  let next = 0;
  const worker = async () => {
    while (next < items.length) {
      const i = next++;
      results[i] = await task(items[i]!);
    }
  };
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker));
  return results;
}

const out = values.out;
mkdirSync(out, { recursive: true });
const system = reviewerPrompt();
writeFileSync(join(out, "prompt.md"), system);
const gameList = await collectGames();
for (const { name, record } of gameList) {
  writeFileSync(join(out, `${name}.json`), JSON.stringify(record));
  writeFileSync(join(out, `${name}.txt`), describeGame(record, level));
}
if (values["dry-run"]) {
  console.log(`Wrote the prompt and ${gameList.length} transcripts to ${out}/`);
  process.exit(0);
}

let total = 0;
const allFindings = await pool(gameList, jobs, async ({ name }) => {
  const transcript = readFileSync(join(out, `${name}.txt`), "utf8");
  const result = await runClaude(system, `# The game\n\n${transcript}`);
  writeFileSync(join(out, `${name}.review.md`), result.text);
  total += result.cost;
  const findings = result.isError ? null : findingsOf(result.text);
  const status = result.isError
    ? `error: ${result.text.slice(0, 200)}`
    : findings === null
      ? "no findings block (see the review)"
      : `${findings.length} findings`;
  console.log(`${name}: ${status}, $${result.cost.toFixed(3)}, ${result.seconds.toFixed(0)}s`);
  return (findings ?? []).map((finding) => ({ game: name, ...finding }));
});
writeFileSync(join(out, "findings.json"), JSON.stringify(allFindings.flat(), null, 2));
console.log(`Total $${total.toFixed(3)}. Findings in ${join(out, "findings.json")}`);
