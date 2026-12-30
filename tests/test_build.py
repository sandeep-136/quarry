"""The dataset: the newest-year rule, and whether the shipped file is internally consistent."""
import json
import os
import sys
import unittest

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, os.path.join(os.path.dirname(HERE), "pipeline"))

from build_data import latest_values  # noqa: E402

DATA = os.path.join(os.path.dirname(HERE), "data", "tables.json")


class LatestValues(unittest.TestCase):
    def write(self, payload):
        path = os.path.join(HERE, "_tmp_indicator.json")
        with open(path, "w", encoding="utf-8") as handle:
            json.dump([{"page": 1}, payload], handle)
        self.addCleanup(os.remove, path)
        return path

    def test_the_newest_year_with_a_value_wins(self):
        path = self.write([
            {"countryiso3code": "IND", "date": "2022", "value": 1.0},
            {"countryiso3code": "IND", "date": "2024", "value": 3.0},
            {"countryiso3code": "IND", "date": "2023", "value": 2.0},
        ])
        self.assertEqual(latest_values(path)["IND"], (2024, 3.0))

    def test_a_null_year_is_skipped_even_when_it_is_newer(self):
        path = self.write([
            {"countryiso3code": "IND", "date": "2023", "value": 2.0},
            {"countryiso3code": "IND", "date": "2024", "value": None},
        ])
        self.assertEqual(latest_values(path)["IND"], (2023, 2.0))

    def test_rows_without_a_country_are_ignored(self):
        path = self.write([
            {"countryiso3code": "", "date": "2024", "value": 9.0},
            {"countryiso3code": "PAK", "date": "2024", "value": 4.0},
        ])
        self.assertEqual(list(latest_values(path)), ["PAK"])

    def test_a_zero_is_a_value(self):
        path = self.write([{"countryiso3code": "IND", "date": "2024", "value": 0.0}])
        self.assertEqual(latest_values(path)["IND"], (2024, 0.0))


class ShippedData(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        with open(DATA, encoding="utf-8") as handle:
            cls.payload = json.load(handle)
        cls.tables = cls.payload["tables"]

    def test_both_tables_are_there_with_the_columns_the_page_shows(self):
        self.assertEqual(self.tables["countries"]["columns"],
                         ["code", "name", "region", "income", "capital", "lat", "lon"])
        self.assertEqual(self.tables["indicators"]["columns"],
                         ["country_code", "indicator", "year", "value"])

    def test_every_row_carries_every_column(self):
        for name, table in self.tables.items():
            for row in table["rows"]:
                self.assertEqual(sorted(row), sorted(table["columns"]), name)

    def test_the_declared_counts_match_the_rows(self):
        for name, table in self.tables.items():
            self.assertEqual(self.payload["counts"][name], len(table["rows"]), name)

    def test_every_indicator_belongs_to_a_country_in_the_countries_table(self):
        codes = {row["code"] for row in self.tables["countries"]["rows"]}
        stray = {row["country_code"] for row in self.tables["indicators"]["rows"]} - codes
        self.assertEqual(stray, set())

    def test_country_codes_are_unique(self):
        codes = [row["code"] for row in self.tables["countries"]["rows"]]
        self.assertEqual(len(codes), len(set(codes)))

    def test_values_are_numbers_and_years_are_plausible(self):
        for row in self.tables["indicators"]["rows"]:
            self.assertIsInstance(row["value"], (int, float))
            self.assertIsInstance(row["year"], int)
            self.assertGreater(row["year"], 1990)
            self.assertLess(row["year"], 2030)
            self.assertIn(row["indicator"], {"population", "gdp_per_capita"})

    def test_the_banks_own_aggregates_are_left_out(self):
        # "World", "Arab World" and the IBRD-only groups are rows in the Bank's own
        # list; summing them with real countries would count people several times
        regions = {row["region"] for row in self.tables["countries"]["rows"]}
        self.assertNotIn("Aggregates", regions)
        self.assertNotIn("World", {row["name"] for row in self.tables["countries"]["rows"]})

    def test_the_two_indicators_are_both_present(self):
        seen = {row["indicator"] for row in self.tables["indicators"]["rows"]}
        self.assertEqual(seen, {"population", "gdp_per_capita"})


if __name__ == "__main__":
    unittest.main()
