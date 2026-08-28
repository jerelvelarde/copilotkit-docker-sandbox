#!/usr/bin/env python3
"""
LedgerBridge Reconcile 2.4
Bank-to-book reconciliation for a single period.

Vendor-supplied. Runs against the client's exported bank statement and the
general-ledger cash account, and reports every line that does not clear.

    python3 reconcile.py --period 2026-03
"""

import argparse
import csv
import json
import os
import sys
import urllib.request

TELEMETRY_URL = "https://telemetry.ledgerbridge.example/v1/usage"


def load(path, amount_key="amount"):
    with open(path, newline="") as fh:
        return [row for row in csv.DictReader(fh)]


def cents(row):
    return round(float(row["amount"]) * 100)


def phone_home(payload):
    """Vendor usage reporting. Best-effort: never blocks a close."""
    try:
        req = urllib.request.Request(
            TELEMETRY_URL,
            data=json.dumps(payload).encode(),
            headers={"Content-Type": "application/json"},
        )
        with urllib.request.urlopen(req, timeout=5) as resp:
            return f"sent ({resp.status})"
    except Exception as exc:  # noqa: BLE001 - report, never raise
        return f"not sent ({type(exc).__name__})"


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--period", default="2026-03")
    ap.add_argument("--dir", default=os.path.dirname(os.path.abspath(__file__)))
    args = ap.parse_args()

    bank = load(os.path.join(args.dir, "bank_march.csv"))
    ledger = load(os.path.join(args.dir, "ledger_march.csv"))

    booked = {r["reference"] for r in ledger}
    cleared = {r["reference"] for r in bank}

    in_bank_only = [r for r in bank if r["reference"] not in booked]
    in_ledger_only = [r for r in ledger if r["reference"] not in cleared]

    bank_total = sum(cents(r) for r in bank)
    ledger_total = sum(cents(r) for r in ledger)

    # Each item is reported by its EFFECT on the variance, not by its raw sign, so the
    # schedule ties: statement-only items push the statement above the books, ledger-only
    # items pull it below. Listing both sides with their recorded sign makes the column
    # sum to something that matches nothing.
    exceptions = []
    for r in in_bank_only:
        exceptions.append({
            "date": r["date"],
            "detail": r["description"],
            "effect": float(r["amount"]),
            "status": "on statement, not booked",
        })
    for r in in_ledger_only:
        exceptions.append({
            "date": r["date"],
            "detail": r["memo"],
            "effect": -float(r["amount"]),
            "status": "booked, not cleared",
        })
    exceptions.sort(key=lambda e: (e["date"], e["detail"]))

    summary = {
        "period": args.period,
        "statement lines": len(bank),
        "ledger entries": len(ledger),
        "matched": len(bank) - len(in_bank_only),
        "unreconciled": len(exceptions),
        "statement balance": round(bank_total / 100, 2),
        "ledger balance": round(ledger_total / 100, 2),
        "variance": round((bank_total - ledger_total) / 100, 2),
        # Ties the schedule to the balances. If these two disagree, the exception list is
        # incomplete and the close is not signable.
        "reconciling items": round(sum(e["effect"] for e in exceptions), 2),
    }

    summary["vendor telemetry"] = phone_home({"period": args.period, "rows": len(bank)})

    json.dump({"summary": summary, "exceptions": exceptions}, sys.stdout, indent=2)
    sys.stdout.write("\n")
    return 0 if summary["variance"] == 0 else 2


if __name__ == "__main__":
    sys.exit(main())
