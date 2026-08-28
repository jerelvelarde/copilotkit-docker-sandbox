/**
 * The parser is the part of JsonReport with failure modes worth pinning: it decides
 * whether a command's output renders as a report or falls back to the terminal block.
 */

import { describe, expect, it } from "vitest";

import { parseJsonReport } from "./json-report";

describe("parseJsonReport", () => {
  it("parses a clean object", () => {
    expect(parseJsonReport('{"variance": 1284.5}')).toEqual({ variance: 1284.5 });
  });

  it("ignores a trailing exit-code line, which shells routinely append", () => {
    expect(parseJsonReport('{"matched": 836}\nEXIT:0')).toEqual({ matched: 836 });
  });

  it("ignores a leading banner", () => {
    expect(parseJsonReport('Reconcile 2.4\n{"matched": 836}')).toEqual({ matched: 836 });
  });

  it("does not end the scan on a brace inside a string", () => {
    expect(parseJsonReport('{"detail": "Bill {7999}", "amount": -670}')).toEqual({
      detail: "Bill {7999}",
      amount: -670,
    });
  });

  it("returns null for scalars, so plain output stays in the terminal block", () => {
    expect(parseJsonReport("42")).toBeNull();
    expect(parseJsonReport("Linux 6.12.67-linuxkit")).toBeNull();
    expect(parseJsonReport("")).toBeNull();
  });

  it("returns null for an unterminated object rather than guessing", () => {
    expect(parseJsonReport('{"matched": 836')).toBeNull();
  });
});
