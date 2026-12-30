"""Build Quarry's two tables from the World Bank API, which needs no key.

countries: one row per economy the Bank tracks, with region, income group and capital.
indicators: population and GDP per capita, one row per country per indicator, using the
newest year that has a value for that country. The year is a column, so a query can
always see which year a number belongs to.
"""
from __future__ import annotations

import json
import os

HERE = os.path.dirname(os.path.abspath(__file__))
RAW = os.path.join(HERE, "raw")
OUT = os.path.join(HERE, "..", "data")

INDICATORS = {"SP.POP.TOTL": "population", "NY.GDP.PCAP.CD": "gdp_per_capita"}


def latest_values(path):
    """country code -> (year, value), taking the newest year that has a value."""
    payload = json.load(open(path, encoding="utf-8"))
    rows = payload[1] if len(payload) > 1 else []
    best = {}
    for row in rows:
        value = row.get("value")
        country = (row.get("countryiso3code") or "").strip()
        if value is None or not country:
            continue
        year = int(row["date"])
        if country not in best or year > best[country][0]:
            best[country] = (year, float(value))
    return best


def main():
    meta = json.load(open(os.path.join(RAW, "wb.json"), encoding="utf-8"))
    raw_countries = meta[1] if len(meta) > 1 else []

    countries = []
    for row in raw_countries:
        region = (row.get("region") or {}).get("value", "").strip()
        income = (row.get("incomeLevel") or {}).get("value", "").strip()
        # the Bank's list also carries its own aggregates ("World", "Arab World",
        # "IBRD-only countries"). They have a region called Aggregates; summing them
        # with real countries would count the same people several times.
        if not region or region.lower() == "aggregates":
            continue
        countries.append({
            "code": row["id"],
            "name": row["name"].strip(),
            "region": region,
            "income": income,
            "capital": (row.get("capitalCity") or "").strip(),
            "lat": round(float(row["latitude"]), 4) if row.get("latitude") else None,
            "lon": round(float(row["longitude"]), 4) if row.get("longitude") else None,
        })

    values = {}
    for code, label in INDICATORS.items():
        values[label] = latest_values(os.path.join(RAW, f"{code}.json"))

    known = {row["code"] for row in countries}
    indicators = []
    for label in INDICATORS.values():
        for country, (year, value) in values[label].items():
            if country not in known:
                continue
            indicators.append({
                "country_code": country,
                "indicator": label,
                "year": year,
                "value": round(value, 2),
            })

    tables = {
        "countries": {
            "columns": ["code", "name", "region", "income", "capital", "lat", "lon"],
            "types": {"code": "text", "name": "text", "region": "text", "income": "text",
                      "capital": "text", "lat": "number", "lon": "number"},
            "rows": countries,
        },
        "indicators": {
            "columns": ["country_code", "indicator", "year", "value"],
            "types": {"country_code": "text", "indicator": "text", "year": "number", "value": "number"},
            "rows": indicators,
        },
    }

    years = {}
    for label, series in values.items():
        counts = {}
        for _, (year, _value) in series.items():
            counts[year] = counts.get(year, 0) + 1
        years[label] = counts

    payload = {
        "tables": tables,
        "source": {
            "name": "World Bank open data API: country metadata, population (SP.POP.TOTL) and GDP per capita (NY.GDP.PCAP.CD)",
            "url": "https://api.worldbank.org/v2/",
            "fetched": "2026-12-30",
            "note": "Each country uses the newest year with a value for that indicator, and the year is a column.",
            "years": years,
        },
        "counts": {name: len(table["rows"]) for name, table in tables.items()},
    }
    os.makedirs(OUT, exist_ok=True)
    path = os.path.join(OUT, "tables.json")
    json.dump(payload, open(path, "w", encoding="utf-8"), separators=(",", ":"))
    print("countries", len(countries), "indicators", len(indicators), f"{os.path.getsize(path) // 1024} KB")
    print("years", years)


if __name__ == "__main__":
    main()
