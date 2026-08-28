"use client";

/**
 * Renders a command's JSON output as a report instead of a wall of braces.
 *
 * Deliberately generic: it keys off the *shape* of the value, not off any particular
 * tool. Scalars become a labelled grid, arrays of objects become tables, and anything it
 * cannot place falls back to raw JSON — so an unfamiliar payload degrades to exactly what
 * the old code block showed rather than rendering nothing.
 */

import { type Json, parseJsonReport } from "@/lib/json-report";
import { Money, formatMoney } from "@/components/ui";

export { parseJsonReport };

type JsonObject = Record<string, Json>;

const isObject = (v: Json): v is JsonObject =>
  typeof v === "object" && v !== null && !Array.isArray(v);

const isScalar = (v: Json) =>
  v === null || ["string", "number", "boolean"].includes(typeof v);

const isRowArray = (v: Json): v is JsonObject[] =>
  Array.isArray(v) && v.length > 0 && v.every(isObject);

/** Keys whose numbers are money rather than counts. */
const MONEY_KEY = /amount|balance|total|variance|effect|debit|credit|value|price|fee|items/i;

/**
 * Keys where any non-zero figure is the thing the reader is looking for. A reconciliation
 * that is out by a dollar is as wrong as one out by a thousand, so this is emphasised on
 * its own row rather than sorted in with the counts.
 */
const HEADLINE_KEY = /variance|difference|discrepanc/i;

function titleize(key: string): string {
  return key.replace(/[_-]+/g, " ").replace(/([a-z])([A-Z])/g, "$1 $2");
}

function Scalar({ name, value }: { name: string; value: Json }) {
  if (typeof value === "number" && MONEY_KEY.test(name)) {
    return <span className="tnum text-ink">{formatMoney(value)}</span>;
  }
  if (typeof value === "number") {
    return <span className="tnum text-ink">{value.toLocaleString("en-US")}</span>;
  }
  if (typeof value === "boolean") return <span className="text-ink">{value ? "yes" : "no"}</span>;
  if (value === null) return <span className="text-ink-subtle">—</span>;
  return <span className="text-ink">{String(value)}</span>;
}

function Headline({ name, value }: { name: string; value: number }) {
  const settled = value === 0;
  return (
    <div
      className={`flex items-baseline justify-between gap-3 rounded-md px-3 py-2 ${
        settled ? "bg-positive-soft" : "bg-caution-soft"
      }`}
    >
      <span
        className={`text-[11px] font-semibold tracking-wide uppercase ${
          settled ? "text-positive" : "text-caution"
        }`}
      >
        {titleize(name)}
      </span>
      <span
        className={`tnum text-base font-semibold ${settled ? "text-positive" : "text-caution"}`}
      >
        {formatMoney(value)}
      </span>
    </div>
  );
}

function Table({ rows }: { rows: JsonObject[] }) {
  // Union of keys in first-seen order, so a row missing a field still lines up.
  const columns: string[] = [];
  for (const row of rows) {
    for (const key of Object.keys(row)) if (!columns.includes(key)) columns.push(key);
  }

  const numeric = (key: string) => rows.every((r) => typeof r[key] === "number" || r[key] == null);

  return (
    <div className="overflow-x-auto rounded-md border border-border-hair">
      <table className="w-full border-collapse text-left text-[11px]">
        <thead>
          <tr className="border-b border-border-hair bg-surface-inset">
            {columns.map((col) => (
              <th
                key={col}
                className={`px-2 py-1.5 font-semibold tracking-wide text-ink-subtle uppercase ${
                  numeric(col) ? "text-right" : ""
                }`}
              >
                {titleize(col)}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.map((row, i) => (
            <tr key={i} className="border-b border-border-hair last:border-0">
              {columns.map((col) => {
                const cell = row[col];
                return (
                  <td
                    key={col}
                    className={`px-2 py-1.5 align-top text-ink ${numeric(col) ? "text-right" : ""}`}
                  >
                    {typeof cell === "number" && MONEY_KEY.test(col) ? (
                      <Money value={cell} />
                    ) : isScalar(cell) ? (
                      <Scalar name={col} value={cell} />
                    ) : (
                      <span className="text-ink-subtle">—</span>
                    )}
                  </td>
                );
              })}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

export function JsonReport({ value }: { value: Json }) {
  if (isRowArray(value)) return <Table rows={value} />;

  if (!isObject(value)) {
    return <pre className="font-mono text-xs whitespace-pre-wrap text-ink-muted">{String(value)}</pre>;
  }

  const scalars: [string, Json][] = [];
  const headlines: [string, number][] = [];
  const tables: [string, JsonObject[]][] = [];
  const nested: [string, JsonObject][] = [];
  const leftovers: [string, Json][] = [];

  for (const [key, val] of Object.entries(value)) {
    if (typeof val === "number" && HEADLINE_KEY.test(key)) headlines.push([key, val]);
    else if (isScalar(val)) scalars.push([key, val]);
    else if (isRowArray(val)) tables.push([key, val]);
    else if (isObject(val)) nested.push([key, val]);
    else leftovers.push([key, val]);
  }

  return (
    <div className="space-y-3">
      {nested.map(([key, val]) => (
        <div key={key} className="space-y-2">
          {Object.keys(value).length > 1 && (
            <p className="text-[11px] font-semibold tracking-wide text-ink-subtle uppercase">
              {titleize(key)}
            </p>
          )}
          <JsonReport value={val} />
        </div>
      ))}

      {scalars.length > 0 && (
        <dl className="grid grid-cols-2 gap-x-4 gap-y-2">
          {scalars.map(([key, val]) => (
            <div key={key} className="min-w-0">
              <dt className="text-[11px] tracking-wide text-ink-subtle uppercase">
                {titleize(key)}
              </dt>
              <dd className="mt-0.5 truncate text-sm">
                <Scalar name={key} value={val} />
              </dd>
            </div>
          ))}
        </dl>
      )}

      {headlines.map(([key, val]) => (
        <Headline key={key} name={key} value={val} />
      ))}

      {tables.map(([key, rows]) => (
        <div key={key} className="space-y-1.5">
          <p className="text-[11px] font-semibold tracking-wide text-ink-subtle uppercase">
            {titleize(key)} <span className="text-ink-subtle/70">({rows.length})</span>
          </p>
          <Table rows={rows} />
        </div>
      ))}

      {leftovers.length > 0 && (
        <pre className="overflow-auto rounded-md border border-border-hair bg-surface-inset p-2 font-mono text-[11px] text-ink-muted">
          {JSON.stringify(Object.fromEntries(leftovers), null, 2)}
        </pre>
      )}
    </div>
  );
}
