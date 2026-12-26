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
export const columnsOf = (rows: object[]): string[] => [...new Set(rows.flatMap((row) => Object.entries(row).flatMap(([name, value]) => (cell(value) ? [name] : []))))];
export const rowText = (columns: string[], row: object): string => columns.map((name) => cell((row as Fields)[name])).join("|").replace(/\|+$/, "");
const table = (rows: object[], columns = columnsOf(rows)) => [columns.join("|"), ...rows.map((row) => rowText(columns, row))];

/**
 * An answer as lines: `name: value`, and lists of things as tables that name their fields once.
 * A thing that has a list of its own gets a line with the rest of its fields, and the list below it.
 */
export function asText(answer: object): string {
  const lines: string[] = [];
  for (const [name, value] of Object.entries(answer)) {
    if (value === undefined) continue;
    if (!isRows(value)) {
      const list = Array.isArray(value) && value.every((v) => typeof v !== "object");
      lines.push(`${name}: ${list ? value.map((v) => cell(v).replaceAll(";", ",")).join("; ") || "none" : value === null ? "null" : cell(value)}`);
      continue;
    }
    const inner = Object.keys(value.find((row) => Object.values(row).some(isRows)) ?? {}).find((key) => value.some((row) => isRows(row[key])));
    if (!inner) {
      lines.push(`${name}:`, ...table(value));
      continue;
    }
    const columns = columnsOf(value.flatMap((row) => (isRows(row[inner]) ? row[inner] : [])));
    lines.push(`${name}, each with its ${inner} (${columns.join("|")}):`);
    for (const { [inner]: rows, ...rest } of value) {
      const about = Object.entries(rest).flatMap(([key, v]) => (cell(v) ? [`${key}: ${cell(v)}`] : [])).join(", ");
      lines.push(`- ${about}${isRows(rows) ? "" : Array.isArray(rows) ? `, ${inner}: none` : ""}`, ...(isRows(rows) ? rows.map((row) => rowText(columns, row)) : []));
    }
  }
  return lines.join("\n");
}

/** What a change of a cart did. Things that need only an id or share one reason are told in one line. */
export function updateText({ done, problems = [], ...rest }: { done: Done[]; problems?: Problem[] }): string {
  const waiting = problems.filter((p) => p.status === "not_attempted");
  const reasons = [...new Set(waiting.map((p) => p.reason))];
  const { store, ...totals } = rest as Fields;
  /** The agent may have never seen what was removed because it was not in the list. */
  const named = ({ id, name }: { id: string; name?: string }) => [id, name].filter(Boolean).join(" ");
  return asText({
    store,
    done: orNothing(done.filter((d) => d.quantity)),
    removed: orNothing(done.filter((d) => !d.quantity && d.was !== 0).map(named)),
    notInCart: orNothing(done.filter((d) => !d.quantity && d.was === 0).map(named)),
    problems: orNothing(problems.filter((p) => p.status !== "not_attempted")),
    not_attempted: orNothing(reasons.map((reason) => ({ reason, ids: waiting.filter((p) => p.reason === reason).map((p) => (p.requested ? p.id : named(p))).join(waiting.some((p) => !p.requested) ? ", " : " ") }))),
    ...totals,
  });
}

interface Basket { stores: Record<string, object>; compared?: object[]; split?: object; notSaved?: string }
/** A comparison. The items that were looked for and not found share one line. */
export function basketText({ stores, ...all }: Basket): string {
  const nothing = (n: NotPicked) => n.candidates?.length === 0;
  const short = Object.entries(stores).map(([name, store]) => {
    const { notPicked = [], ...rest } = store as { notPicked?: NotPicked[] };
    return [name, { ...rest, notPicked: orNothing(notPicked.filter((n) => !nothing(n))), nothingSimilar: orNothing(notPicked.filter(nothing).map((n) => n.item)) }];
  });
  return [storesText(Object.fromEntries(short)), ...(all.split || all.notSaved ? ["# all stores", asText(all)] : [])].join("\n");
}

/** The answers of several stores, each under its name. */
export const storesText = (stores: Record<string, object>): string => Object.entries(stores).map(([store, answer]) => `# ${store}\n${asText(answer)}`).join("\n");
