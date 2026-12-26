import type { NotPicked } from "./basket.js";
import type { Done, Problem } from "./cart.js";
import { orNothing } from "./stores/shared.js";

type Fields = Record<string, unknown>;
const isFields = (value: unknown): value is Fields => typeof value === "object" && value !== null && !Array.isArray(value);
const isRows = (value: unknown): value is Fields[] => Array.isArray(value) && value.length > 0 && value.every(isFields);

/** One value on one line, so that a name from a site cannot look like another row or column. */
export function cell(value: unknown): string {
  if (value === undefined || value === null) return "";
  return (typeof value === "object" ? JSON.stringify(value) : String(value)).replace(/\s+/g, " ").replaceAll("|", "/");
}

/** The fields that at least one row has, in the order of the rows. */
export const columnsOf = (rows: object[]): string[] => [...new Set(rows.flatMap((row) => filled(row).map(([name]) => name)))];
const filled = (row: object) => Object.entries(row).filter(([, value]) => cell(value));
export const rowText = (columns: string[], row: object): string =>
  columns.map((name) => cell((row as Fields)[name])).join("|").replace(/\|+$/, "");
const table = (rows: object[], columns = columnsOf(rows)) => [columns.join("|"), ...rows.map((row) => rowText(columns, row))];

/**
 * An answer as lines: `name: value`, and lists of things as tables that name their fields once.
 * A thing that has a list of its own gets a line with the rest of its fields, and the list below it.
 */
export function asText(answer: object): string {
  const lines: string[] = [];
  for (const [name, value] of Object.entries(answer)) {
    if (value === undefined) continue;
    if (isRows(value)) lines.push(...listText(name, value));
    else lines.push(`${name}: ${valueText(value)}`);
  }
  return lines.join("\n");
}

function valueText(value: unknown): string {
  if (value === null) return "null";
  const isList = Array.isArray(value) && value.every((v) => typeof v !== "object");
  return isList ? value.map((v) => cell(v).replaceAll(";", ",")).join("; ") || "none" : cell(value);
}

function innerList(things: Fields[]): string | undefined {
  const first = things.find((thing) => Object.values(thing).some(isRows)) ?? {};
  return Object.keys(first).find((key) => things.some((thing) => isRows(thing[key])));
}

function listText(name: string, things: Fields[]): string[] {
  const inner = innerList(things);
  if (!inner) return [`${name}:`, ...table(things)];
  const columns = columnsOf(things.flatMap(({ [inner]: rows }) => (isRows(rows) ? rows : [])));
  const lines = [`${name}, each with its ${inner} (${columns.join("|")}):`];
  for (const { [inner]: rows, ...rest } of things) {
    const about = filled(rest).map(([key, value]) => `${key}: ${cell(value)}`).join(", ");
    if (isRows(rows)) lines.push(`- ${about}`, ...rows.map((row) => rowText(columns, row)));
    else lines.push(Array.isArray(rows) ? `- ${about}, ${inner}: none` : `- ${about}`);
  }
  return lines;
}

/** What a change of a cart did. Things that need only an id or share one reason are told in one line. */
export function updateText({ done, problems = [], ...rest }: { done: Done[]; problems?: Problem[] }): string {
  const waiting = problems.filter((p) => p.status === "not_attempted");
  const reasons = [...new Set(waiting.map((p) => p.reason))];
  const { store, ...totals } = rest as Fields;
  /** The agent may have never seen what was removed because it was not in the list. */
  const named = ({ id, name }: { id: string; name?: string }) => [id, name].filter(Boolean).join(" ");
  const separator = waiting.some((p) => !p.requested) ? ", " : " ";
  const notAttempted = reasons.map((reason) => {
    const ids = waiting.filter((p) => p.reason === reason).map((p) => (p.requested ? p.id : named(p)));
    return { reason, ids: ids.join(separator) };
  });
  return asText({
    store,
    done: orNothing(done.filter((d) => d.quantity)),
    removed: orNothing(done.filter((d) => !d.quantity && d.was !== 0).map(named)),
    notInCart: orNothing(done.filter((d) => !d.quantity && d.was === 0).map(named)),
    problems: orNothing(problems.filter((p) => p.status !== "not_attempted")),
    not_attempted: orNothing(notAttempted),
    ...totals,
  });
}

interface Basket { stores: Record<string, object>; compared?: object[]; split?: object; notSaved?: string }
/** A comparison. The items that were looked for and not found share one line. */
export function basketText({ stores, ...all }: Basket): string {
  const foundNothing = (n: NotPicked) => n.candidates?.length === 0;
  const short = Object.entries(stores).map(([name, store]) => {
    const { notPicked = [], ...rest } = store as { notPicked?: NotPicked[] };
    const others = notPicked.filter((n) => !foundNothing(n));
    return [name, { ...rest, notPicked: orNothing(others), nothingSimilar: orNothing(notPicked.filter(foundNothing).map((n) => n.item)) }];
  });
  const lines = [storesText(Object.fromEntries(short))];
  if (all.split || all.notSaved) lines.push("# all stores", asText(all));
  return lines.join("\n");
}

export const storesText = (stores: Record<string, object>): string =>
  Object.entries(stores).map(([store, answer]) => `# ${store}\n${asText(answer)}`).join("\n");
