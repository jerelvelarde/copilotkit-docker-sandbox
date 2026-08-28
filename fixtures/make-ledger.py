"""
Generate the Northwind March close fixture used by scripts/record-walkthrough.mjs.

    python3 fixtures/make-ledger.py ~/Projects/northwind-ledger

The destination must sit under SANDBOX_WORKSPACE_ROOT (default ~/Projects) or the
workspace allowlist will refuse to mount it. Seeded, so the figures below are stable:
842 statement lines against 838 ledger entries, 836 matched, and a $1,284.50 variance
explained by eight reconciling items.
"""

import csv, os, random, sys
from datetime import date, timedelta

random.seed(20260331)
OUT = os.path.expanduser(sys.argv[1] if len(sys.argv) > 1 else "~/Projects/northwind-ledger")
os.makedirs(OUT, exist_ok=True)

VENDORS = ["Exotic Liquids","Tokyo Traders","Pavlova Ltd","Specialty Biscuits","Gai paturage",
           "Formaggi Fortini","Karkki Oy","Ma Maison","Pasta Buttini","Escargots Nouveaux",
           "Refrescos Americanas","Heli Wurst","Plutzer Lebensmittel","Nord-Ost Fisch","Aux joyeux"]
CUSTOMERS = ["Alfreds Futterkiste","Around the Horn","Berglunds snabbkop","Blondel pere","Bottom-Dollar",
             "Chop-suey Chinese","Du monde entier","Eastern Connection","Folk och fa","Godos Cocina",
             "Hungry Coyote","Island Trading","Konigl. Essen","La corne d'abondance","Lehmanns Marktstand"]
CARDS = ["Card settlement batch","Card settlement batch","ACH deposit"]

bank, ledger = [], []
start = date(2026, 3, 1)

def money(lo, hi):
    return round(random.uniform(lo, hi), 2)

# Matched pairs: the overwhelming majority of the month.
for i in range(836):
    d = start + timedelta(days=random.randint(0, 30))
    if random.random() < 0.55:
        desc = f"{random.choice(CARDS)} {random.randint(1000,9999)}"
        who = random.choice(CUSTOMERS)
        amt = money(120, 4800)
        memo = f"Invoice {3000+i} - {who}"
    else:
        who = random.choice(VENDORS)
        amt = -money(80, 3900)
        desc = f"ACH debit {who}"
        memo = f"Bill {7000+i} - {who}"
    ref = f"TXN{100000+i}"
    bank.append({"date": d.isoformat(), "description": desc, "amount": f"{amt:.2f}", "reference": ref})
    ledger.append({"date": d.isoformat(), "memo": memo, "amount": f"{amt:.2f}", "account": "1010 Operating", "reference": ref})

# Exceptions -- these are the reconciliation's whole point.
exceptions_bank = [
    (date(2026,3,29), "ACH debit Karkki Oy",            -742.00, "TXN200001"),  # in bank, not booked
    (date(2026,3,30), "Wire fee - intl settlement",      -45.00, "TXN200002"),
    (date(2026,3,31), "Card settlement batch 8842",     1180.25, "TXN200003"),
    (date(2026,3,31), "ACH debit Pasta Buttini",       -389.75, "TXN200004"),
    (date(2026,3,27), "Bank service charge",            -28.00, "TXN200005"),
    (date(2026,3,31), "Card settlement batch 8851",     2089.00, "TXN200006"),
]
for d, desc, amt, ref in exceptions_bank:
    bank.append({"date": d.isoformat(), "description": desc, "amount": f"{amt:.2f}", "reference": ref})

exceptions_ledger = [
    (date(2026,3,31), "Invoice 3999 - Island Trading", 1450.00, "TXN300001"),  # booked, not cleared
    (date(2026,3,31), "Bill 7999 - Heli Wurst",        -670.00, "TXN300002"),
]
for d, memo, amt, ref in exceptions_ledger:
    ledger.append({"date": d.isoformat(), "memo": memo, "amount": f"{amt:.2f}", "account": "1010 Operating", "reference": ref})

bank.sort(key=lambda r: (r["date"], r["reference"]))
ledger.sort(key=lambda r: (r["date"], r["reference"]))

with open(f"{OUT}/bank_march.csv", "w", newline="") as f:
    w = csv.DictWriter(f, ["date","description","amount","reference"]); w.writeheader(); w.writerows(bank)
with open(f"{OUT}/ledger_march.csv", "w", newline="") as f:
    w = csv.DictWriter(f, ["date","memo","amount","account","reference"]); w.writeheader(); w.writerows(ledger)

bt = sum(float(r["amount"]) for r in bank)
lt = sum(float(r["amount"]) for r in ledger)
print(f"bank rows={len(bank)} total={bt:.2f}")
print(f"ledger rows={len(ledger)} total={lt:.2f}")
print(f"variance={bt-lt:.2f}")
