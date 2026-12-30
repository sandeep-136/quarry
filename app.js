/* Quarry — page wiring. Table data is inserted as text, never as HTML. */
import { parse, ParseError } from './sql.js';
import { execute, QueryError } from './engine.js';
import { toCsv } from './csv.js';

const state = { tables: null, meta: null, result: null };

const el = (tag, className, text) => {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
};

const EXAMPLES = [
  {
    title: 'Population by region',
    sql: "SELECT region, COUNT(*) AS countries, SUM(value) / 1000000 AS people_millions\nFROM countries c\nJOIN indicators i ON i.country_code = c.code AND i.indicator = 'population'\nGROUP BY region\nORDER BY people_millions DESC",
  },
  {
    title: 'Richest countries per region',
    sql: "SELECT c.name, c.region, ROUND(i.value) AS gdp_per_person\nFROM countries c\nJOIN indicators i ON i.country_code = c.code\nWHERE i.indicator = 'gdp_per_capita'\nORDER BY i.value DESC\nLIMIT 15",
  },
  {
    title: 'Where the money is',
    sql: "SELECT income, COUNT(*) AS n\nFROM countries\nGROUP BY income\nHAVING COUNT(*) > 5\nORDER BY n DESC",
  },
  {
    title: 'Countries with no indicator',
    sql: "SELECT c.name, c.region\nFROM countries c\nLEFT JOIN indicators i ON i.country_code = c.code\nWHERE i.value IS NULL\nORDER BY c.name\nLIMIT 20",
  },
  {
    title: 'Search capitals',
    sql: "SELECT name, capital, region\nFROM countries\nWHERE capital LIKE 'New%' OR name LIKE '%island%'\nORDER BY name",
  },
];

function setError(message) {
  const node = document.getElementById('error');
  node.textContent = message || '';
  node.hidden = !message;
}

function renderHeadline() {
  const { counts, source } = state.meta;
  document.getElementById('headline').textContent =
    `${counts.countries} countries · ${counts.indicators} indicator rows · two tables, no server`;
  document.getElementById('source-line').textContent =
    `${source.name}. Fetched ${source.fetched}. ${source.note}`;
}

function renderSchema() {
  const out = document.getElementById('schema');
  out.replaceChildren();
  for (const [name, table] of Object.entries(state.meta.tables)) {
    const card = el('div', 'schema-card');
    const head = el('div', 'schema-head');
    head.append(el('span', 'schema-name', name));
    head.append(el('span', 'schema-count', `${table.rows.length} rows`));
    card.append(head);
    const list = el('div', 'schema-cols');
    for (const column of table.columns) {
      const chip = el('span', 'schema-col');
      chip.append(el('span', 'schema-col-name', column));
      chip.append(el('span', 'schema-col-type', table.types[column]));
      list.append(chip);
    }
    card.append(list);
    out.append(card);
  }
}

function renderResult(result) {
  const table = document.getElementById('result');
  table.replaceChildren();
  const head = el('tr');
  for (const column of result.columns) head.append(el('th', '', column));
  table.append(head);
  const shown = result.rows.slice(0, 200);
  for (const row of shown) {
    const tr = el('tr');
    for (const value of row) {
      const td = el('td', typeof value === 'number' ? 'num' : '');
      td.textContent = value === null || value === undefined ? '—' : String(value);
      tr.append(td);
    }
    table.append(tr);
  }
  document.getElementById('row-count').textContent = `${result.rows.length} row${result.rows.length === 1 ? '' : 's'}`;
  document.getElementById('result-hint').textContent = result.rows.length > shown.length
    ? `Showing the first ${shown.length} of ${result.rows.length} rows. The plan below covers all of them.`
    : '';

  const plan = document.getElementById('plan');
  plan.replaceChildren();
  for (const step of result.plan) {
    const item = el('li', 'plan-step');
    item.append(el('span', 'plan-name', step.step));
    item.append(el('span', 'plan-detail', step.detail || ''));
    const counts = step.rowsIn === null ? `${step.rowsOut} rows` : `${step.rowsIn} → ${step.rowsOut} rows`;
    item.append(el('span', 'plan-rows', counts));
    plan.append(item);
  }
  document.getElementById('timing').textContent =
    `Parsed and executed in ${result.ms} ms, in this tab.`;
}

function runQuery() {
  const sql = document.getElementById('sql').value;
  setError('');
  if (!sql.trim()) {
    setError('Type a query first, or pick one of the examples above.');
    return;
  }
  try {
    const ast = parse(sql);
    const result = execute(ast, state.tables);
    state.result = result;
    renderResult(result);
  } catch (error) {
    state.result = null;
    document.getElementById('result').replaceChildren();
    document.getElementById('plan').replaceChildren();
    document.getElementById('row-count').textContent = '';
    document.getElementById('timing').textContent = '';
    if (error instanceof ParseError) setError(`Could not parse that: ${error.message} (character ${error.position + 1}).`);
    else if (error instanceof QueryError) setError(error.message);
    else setError(`Something went wrong: ${error.message}`);
  }
}

function renderExamples() {
  const wrap = document.getElementById('examples');
  wrap.replaceChildren();
  for (const example of EXAMPLES) {
    const button = el('button', 'example', example.title);
    button.type = 'button';
    button.addEventListener('click', () => {
      document.getElementById('sql').value = example.sql;
      runQuery();
      document.getElementById('sql').scrollIntoView({ block: 'center', behavior: 'smooth' });
    });
    wrap.append(button);
  }
}

async function copyCsv() {
  const hint = document.getElementById('run-hint');
  if (!state.result) {
    hint.textContent = 'Run a query first.';
    return;
  }
  const csv = toCsv(state.result.columns, state.result.rows);
  try {
    await navigator.clipboard.writeText(csv);
    hint.textContent = `Copied ${state.result.rows.length} rows as CSV.`;
  } catch (error) {
    hint.textContent = 'The browser would not let the page use the clipboard.';
  }
}

async function init() {
  // revalidate rather than trust the 10-minute cache GitHub Pages sets: a rebuilt
  // dataset must show up on the next load, not ten minutes later
  const response = await fetch('data/tables.json', { cache: 'no-cache' });
  if (!response.ok) {
    setError(`Could not load the tables (${response.status}).`);
    return;
  }
  state.meta = await response.json();
  state.tables = state.meta.tables;
  renderHeadline();
  renderSchema();
  renderExamples();
  document.getElementById('sql').value = EXAMPLES[0].sql;
  document.getElementById('run').addEventListener('click', runQuery);
  document.getElementById('csv').addEventListener('click', copyCsv);
  document.getElementById('sql').addEventListener('keydown', (event) => {
    if (event.key === 'Enter' && (event.metaKey || event.ctrlKey)) {
      event.preventDefault();
      runQuery();
    }
  });
  runQuery();
}

document.addEventListener('DOMContentLoaded', init);
