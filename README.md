# Quarry

A SQL engine written from scratch in plain JavaScript: a tokenizer, a recursive-descent parser and an executor that runs the query over two real tables and then shows the plan it actually executed, step by step, with the row count at every step.

Live: https://sandeep-136.github.io/quarry/

## Why

Every SQL tool you use hides the plan. Quarry shows it: how many rows the scan produced, how many candidate pairs the join built, how many rows survived the filter, how many groups there were, and what the sort and the limit did. It is a small engine on purpose, so the whole path from text to rows fits in three files you can read.

## How it is built

```
sql.js      tokenizer + recursive-descent parser -> a tree, or a ParseError with a position
engine.js   schema binding, scan, join, filter, group, project, distinct, sort, limit
csv.js      results to CSV, with cells that spreadsheets would treat as formulas defused
```

- **Parsing** is one pass with one token of lookahead. Expressions are layered by precedence: OR, AND, NOT, comparison, addition, multiplication, unary sign, then values, columns, calls and aggregates.
- **Column resolution** binds every column to `alias.column` before a row is touched, so an unknown column is an error before execution and an ambiguous one (two joined tables with the same column name) is refused rather than guessed.
- **Execution** is a pipeline of steps that each record their input and output counts. Joins are nested loops: the plan shows the candidate pairs, which is the honest reason a nested loop is fine here and not on a million rows.
- **Grouping** is a hash map on the GROUP BY expressions. A bare column beside an aggregate without a GROUP BY is refused, the same way a database would refuse it.
- **Ordering** handles a column, an output alias, a column position (`ORDER BY 2`) or an expression, and puts empty values last in both directions so a NULL can never top a "highest" list.

Supported: SELECT, aliases, DISTINCT, INNER and LEFT JOIN, WHERE with AND / OR / NOT, comparisons, LIKE (`%`, `_`), IN, IS NULL, GROUP BY, HAVING, ORDER BY, LIMIT, arithmetic with precedence, ROUND, ABS, LOWER, UPPER, LENGTH, COALESCE, and COUNT / SUM / AVG / MIN / MAX including COUNT(DISTINCT …).

Not supported: subqueries, UNION, window functions, INSERT or UPDATE. The engine says so instead of guessing.

## The data

Two tables from the World Bank open data API, fetched 2026-12-30, no key needed:

| Table | Rows | Columns |
| --- | --- | --- |
| `countries` | 217 | code, name, region, income, capital, lat, lon |
| `indicators` | 426 | country_code, indicator, year, value |

`indicators` holds population and GDP per capita for each country, using the newest year that has a value, with the year kept as a column so a figure can always be traced to its year. That means a join across the two tables is a real join, not a fixture.

Regions are the Bank's classification, not a geographic one: Afghanistan and Pakistan sit under "Middle East, North Africa, Afghanistan & Pakistan", which is why South Asia holds six countries here.

The Bank's own list also carries its aggregates - "World", "Arab World", the IBRD-only groups - and those are dropped: summing them with real countries would count the same people several times. A test pins that, because the first version of this dataset did exactly that.

## Tests

52 tests, none of them needing a browser or a network:

- **36 on the parser and engine** against a six-row fixture whose every number can be checked by hand: tokenizing quoted strings and comments, the parse errors and their messages, AND binding tighter than OR, LIKE wildcards, IN, IS NULL, a comparison against null never matching, count / sum / avg / min / max, count skipping nulls, grouping, HAVING, the bare-column-beside-an-aggregate refusal, inner and left joins (including the unmatched left rows), ambiguous and unknown columns, ORDER BY by position and by alias, nulls sorting last, DISTINCT, LIMIT, arithmetic precedence, division by zero returning empty rather than Infinity, the scalar functions, an unknown function naming the ones that exist, and the plan recording the right row counts at every step.
- **5 on the CSV writer**: formula-leading cells defused with a leading quote, quotes and commas and newlines escaped, empty values, and a whole table round-tripped.
- **12 on the dataset**: the newest-year rule, nulls skipped even in the newest year, a zero counting as a value, rows without a country ignored, and the shipped file checked for its declared columns, its declared row counts, unique country codes, indicator rows that all belong to a real country, plausible years, and the Bank's aggregates excluded.

## Run it

```sh
python3 pipeline/build_data.py          # World Bank data -> data/tables.json
node --test tests/engine.test.mjs tests/csv.test.mjs
python3 -m unittest discover -s tests   # the dataset
```

The page itself needs nothing but a browser: open `index.html` through any static server.

## Layout

```
index.html            the page
sql.js                tokenizer and parser
engine.js             execution and the plan
csv.js                safe CSV export
app.js                the editor, results, plan and schema panels
data/tables.json      the two tables
pipeline/build_data.py  the dataset build
tests/                the engine, the CSV writer and the dataset
```

A project by Sandeep Sagar
