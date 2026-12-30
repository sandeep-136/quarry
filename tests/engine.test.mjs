/* Tests for the parser and the executor. The fixture is small on purpose: every
   expected number below can be checked by hand. */
import { test } from 'node:test';
import assert from 'node:assert/strict';

import { tokenize, parse, ParseError, hasAggregate, columnsIn } from '../sql.js';
import { execute, QueryError } from '../engine.js';

const tables = {
  countries: {
    columns: ['code', 'name', 'region', 'population'],
    rows: [
      { code: 'IND', name: 'India', region: 'South Asia', population: 100 },
      { code: 'PAK', name: 'Pakistan', region: 'South Asia', population: 40 },
      { code: 'NPL', name: 'Nepal', region: 'South Asia', population: 10 },
      { code: 'DEU', name: 'Germany', region: 'Europe', population: 80 },
      { code: 'FRA', name: 'France', region: 'Europe', population: 60 },
      { code: 'XXX', name: 'Nowhere', region: 'Nowhere', population: null },
    ],
  },
  indicators: {
    columns: ['country_code', 'indicator', 'year', 'value'],
    rows: [
      { country_code: 'IND', indicator: 'gdp', year: 2024, value: 3.5 },
      { country_code: 'PAK', indicator: 'gdp', year: 2024, value: 1.5 },
      { country_code: 'DEU', indicator: 'gdp', year: 2024, value: 50 },
    ],
  },
};

const run = (sql) => execute(parse(sql), tables);

test('the tokenizer keeps quoted strings, including an escaped quote', () => {
  const tokens = tokenize("select 'it''s', 42 from t");
  assert.equal(tokens[1].value, "it's");
  assert.equal(tokens[3].value, 42);
});

test('comments are ignored', () => {
  const tokens = tokenize('select 1 -- the answer\nfrom t');
  assert.deepEqual(tokens.map((t) => t.value), ['select', 1, 'from', 't', '']);
});

test('an unclosed string is a parse error with a position', () => {
  assert.throws(() => parse("select 'oops from t"), (error) => error instanceof ParseError && /never closed/.test(error.message));
});

test('a missing FROM says what it wanted', () => {
  assert.throws(() => parse('select name'), (error) => error instanceof ParseError && /FROM/.test(error.message));
});

test('junk after the query is rejected rather than ignored', () => {
  assert.throws(() => parse('select name from countries order by name nonsense'),
    (error) => error instanceof ParseError && /Unexpected "nonsense"/.test(error.message));
});

test('a select list keeps aliases and star forms', () => {
  const ast = parse('select c.name as country, count(*) from countries c');
  assert.equal(ast.select[0].alias, 'country');
  assert.equal(ast.select[1].expr.kind, 'aggregate');
  assert.equal(ast.from.alias, 'c');
});

test('hasAggregate and columnsIn see into nested expressions', () => {
  const ast = parse('select (max(population)) from countries where population > 5');
  assert.equal(hasAggregate(ast.select[0].expr), true);
  assert.deepEqual(columnsIn(ast.where).map((node) => node.name), ['population']);
});

test('a plain select returns the rows it should', () => {
  const result = run('select name, population from countries where population >= 60 order by population desc');
  assert.deepEqual(result.rows, [['India', 100], ['Germany', 80], ['France', 60]]);
  assert.deepEqual(result.columns, ['name', 'population']);
});

test('AND binds tighter than OR', () => {
  const result = run("select name from countries where region = 'Europe' or region = 'South Asia' and population > 50 order by name");
  assert.deepEqual(result.rows.map((row) => row[0]), ['France', 'Germany', 'India']);
});

test('LIKE treats % and _ as wildcards', () => {
  assert.deepEqual(run("select name from countries where name like 'P%'").rows, [['Pakistan']]);
  assert.deepEqual(run("select name from countries where name like '_ndia'").rows, [['India']]);
});

test('IN matches any listed value', () => {
  const result = run("select name from countries where region in ('Europe') order by name");
  assert.deepEqual(result.rows.map((row) => row[0]), ['France', 'Germany']);
});

test('IS NULL finds the empty values and IS NOT NULL the rest', () => {
  assert.deepEqual(run('select name from countries where population is null').rows, [['Nowhere']]);
  assert.equal(run('select name from countries where population is not null').rows.length, 5);
});

test('a comparison against null is never true, so the row is left out', () => {
  assert.equal(run('select name from countries where population > 0').rows.length, 5);
});

test('count(*), sum, avg, min and max', () => {
  const result = run('select count(*), sum(population), avg(population), min(population), max(population) from countries where population is not null');
  assert.deepEqual(result.rows, [[5, 290, 58, 10, 100]]);
});

test('count of a column skips the nulls', () => {
  assert.deepEqual(run('select count(population) from countries').rows, [[5]]);
});

test('group by with an aggregate and an alias', () => {
  const result = run('select region, sum(population) as people from countries where population is not null group by region order by people desc');
  assert.deepEqual(result.rows, [['South Asia', 150], ['Europe', 140]]);
  assert.deepEqual(result.columns, ['region', 'people']);
});

test('having filters the groups, not the rows', () => {
  const result = run('select region, count(*) as n from countries group by region having count(*) > 2');
  assert.deepEqual(result.rows, [['South Asia', 3]]);
});

test('a bare column next to an aggregate must be grouped', () => {
  assert.throws(() => run('select region, sum(population) from countries'), (error) => error instanceof QueryError && /GROUP BY/.test(error.message));
});

test('an inner join keeps only matching rows', () => {
  const result = run('select c.name, i.value from countries c join indicators i on i.country_code = c.code order by i.value desc');
  assert.deepEqual(result.rows, [['Germany', 50], ['India', 3.5], ['Pakistan', 1.5]]);
});

test('a left join keeps the unmatched left rows with nulls', () => {
  const result = run('select c.name, i.value from countries c left join indicators i on i.country_code = c.code where i.value is null');
  assert.deepEqual(result.rows.map((row) => row[0]).sort(), ['France', 'Nepal', 'Nowhere']);
});

test('an ambiguous column is refused, not guessed', () => {
  assert.throws(() => run('select name from countries a join countries b on a.code = b.code'),
    (error) => error instanceof QueryError && /ambiguous/.test(error.message));
});

test('an unknown column is named in the error', () => {
  assert.throws(() => run('select nonsense from countries'), (error) => error instanceof QueryError && /nonsense/.test(error.message));
});

test('an unknown table is named in the error', () => {
  assert.throws(() => run('select name from planets'), (error) => error instanceof QueryError && /planets/.test(error.message));
});

test('order by a column position', () => {
  const result = run('select name, population from countries where population is not null order by 2 asc limit 2');
  assert.deepEqual(result.rows, [['Nepal', 10], ['Pakistan', 40]]);
});

test('order by with nulls sorts them last', () => {
  const result = run('select name from countries order by population desc');
  assert.equal(result.rows[result.rows.length - 1][0], 'Nowhere');
});

test('distinct removes duplicate rows', () => {
  const result = run('select distinct region from countries order by region');
  assert.deepEqual(result.rows, [['Europe'], ['Nowhere'], ['South Asia']]);
});

test('limit slices the result', () => {
  assert.equal(run('select name from countries limit 2').rows.length, 2);
});

test('the plan records every step with the rows it saw and passed on', () => {
  const result = run('select region, count(*) from countries where population is not null group by region order by region limit 1');
  const steps = result.plan.map((step) => step.step);
  assert.deepEqual(steps, ['scan', 'where', 'group', 'project', 'sort', 'limit']);
  const scan = result.plan[0];
  const where = result.plan[1];
  assert.equal(scan.rowsOut, 6);
  assert.equal(where.rowsIn, 6);
  assert.equal(where.rowsOut, 5);
  assert.equal(result.plan[2].rowsOut, 2);
});

test('the join plan counts the pairs it built', () => {
  const result = run('select c.name from countries c join indicators i on i.country_code = c.code');
  const join = result.plan.find((step) => step.step === 'join');
  assert.equal(join.rowsIn, 6);
  assert.equal(join.rowsOut, 3);
});

test('the elapsed time is a number', () => {
  const result = run('select name from countries');
  assert.equal(typeof result.ms, 'number');
  assert.ok(result.ms >= 0);
});

test('arithmetic follows precedence and divides', () => {
  const result = run('select 2 + 3 * 4, (2 + 3) * 4, 10 / 4 from countries limit 1');
  assert.deepEqual(result.rows, [[14, 20, 2.5]]);
});

test('division by zero gives an empty value, not Infinity', () => {
  const result = run("select population / 0 from countries where code = 'IND' limit 1");
  assert.deepEqual(result.rows, [[null]]);
});

test('arithmetic works over columns and aggregates', () => {
  const result = run('select sum(population) / count(*) from countries where population is not null');
  assert.deepEqual(result.rows, [[58]]);
});

test('the scalar functions round, lower, upper, length and coalesce', () => {
  const result = run("select round(population / 3, 1), lower(name), upper(name), length(name), coalesce(population, -1) from countries where code = 'XXX'");
  assert.equal(result.rows[0][0], null);
  assert.equal(result.rows[0][1], 'nowhere');
  assert.equal(result.rows[0][2], 'NOWHERE');
  assert.equal(result.rows[0][3], 7);
  assert.equal(result.rows[0][4], -1);
});

test('an unknown function names the ones that exist', () => {
  assert.throws(() => run('select shuffle(name) from countries'),
    (error) => error instanceof QueryError && /ROUND/.test(error.message));
});

test('an alias can be used in ORDER BY', () => {
  const result = run('select name, population * 2 as doubled from countries where population is not null order by doubled desc limit 2');
  assert.deepEqual(result.rows, [['India', 200], ['Germany', 160]]);
});
