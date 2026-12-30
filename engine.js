/* Quarry's execution engine: the parsed query goes in, rows and a plan come out.
   Every step records how many rows it saw and how many it passed on, so the plan on
   the page is the run that actually happened rather than a description of it. */

import { hasAggregate, columnsIn } from './sql.js';

export class QueryError extends Error {
  constructor(message) {
    super(message);
    this.name = 'QueryError';
  }
}

const NUMERIC = new Set(['number']);

function compare(a, b) {
  if (a === b) return 0;
  if (a === null || a === undefined) return 1;      // nulls sort last
  if (b === null || b === undefined) return -1;
  if (typeof a === 'number' && typeof b === 'number') return a - b;
  return String(a).localeCompare(String(b), undefined, { numeric: true, sensitivity: 'base' });
}

function likeToRegExp(pattern) {
  let out = '^';
  for (const ch of String(pattern)) {
    if (ch === '%') out += '.*';
    else if (ch === '_') out += '.';
    else out += ch.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  }
  return new RegExp(out + '$', 'is');
}

/** Table lookup with aliases, so "c.name" and "name" both resolve. */
function makeSchema(tables, from, joins) {
  const bound = [{ table: from.table, alias: from.alias }];
  for (const join of joins) bound.push({ table: join.table, alias: join.alias });
  const columns = new Map();     // bare name -> [qualified names]
  const qualified = new Set();
  for (const entry of bound) {
    const table = tables[entry.table];
    if (!table) throw new QueryError(`There is no table called "${entry.table}".`);
    for (const column of table.columns) {
      const key = `${entry.alias}.${column}`;
      qualified.add(key);
      if (!columns.has(column)) columns.set(column, []);
      columns.get(column).push(key);
    }
  }
  return { bound, columns, qualified };
}

function resolveColumn(schema, node) {
  if (node.table) {
    const key = `${node.table}.${node.name}`;
    if (schema.qualified.has(key)) return key;
    // the user may have written the table name instead of its alias
    for (const entry of schema.bound) {
      if (entry.table === node.table && schema.qualified.has(`${entry.alias}.${node.name}`)) {
        return `${entry.alias}.${node.name}`;
      }
    }
    throw new QueryError(`"${node.table}.${node.name}" is not a column of the tables in this query.`);
  }
  const matches = schema.columns.get(node.name) || [];
  if (matches.length === 0) throw new QueryError(`There is no column called "${node.name}".`);
  if (matches.length > 1) throw new QueryError(`"${node.name}" is ambiguous here: it exists as ${matches.join(' and ')}. Use the table name.`);
  return matches[0];
}

function evaluate(node, row, schema, groupRows) {
  switch (node.kind) {
    case 'number': return node.value;
    case 'string': return node.value;
    case 'column': {
      const key = resolveColumn(schema, node);
      if (groupRows) {
        const first = groupRows[0];
        return first ? first[key] : null;
      }
      return row ? row[key] : null;
    }
    case 'paren': return evaluate(node.expr, row, schema, groupRows);
    case 'unary': {
      const value = evaluate(node.expr, row, schema, groupRows);
      if (value === null || value === undefined) return null;
      return node.op === '-' ? -Number(value) : Number(value);
    }
    case 'not': return !truthy(evaluate(node.expr, row, schema, groupRows));
    case 'and': return truthy(evaluate(node.left, row, schema, groupRows)) && truthy(evaluate(node.right, row, schema, groupRows));
    case 'or': return truthy(evaluate(node.left, row, schema, groupRows)) || truthy(evaluate(node.right, row, schema, groupRows));
    case 'compare': {
      const a = evaluate(node.left, row, schema, groupRows);
      const b = evaluate(node.right, row, schema, groupRows);
      if (a === null || a === undefined || b === null || b === undefined) return false;
      switch (node.op) {
        case '=': return a === b || String(a) === String(b);
        case '!=': return !(a === b || String(a) === String(b));
        case '<': return a < b;
        case '<=': return a <= b;
        case '>': return a > b;
        case '>=': return a >= b;
        default: throw new QueryError(`Unknown comparison "${node.op}".`);
      }
    }
    case 'like': {
      const value = evaluate(node.left, row, schema, groupRows);
      const pattern = evaluate(node.right, row, schema, groupRows);
      if (value === null || value === undefined || pattern === null || pattern === undefined) return false;
      return likeToRegExp(pattern).test(String(value));
    }
    case 'in': {
      const value = evaluate(node.expr, row, schema, groupRows);
      return node.values.some((item) => {
        const candidate = evaluate(item, row, schema, groupRows);
        return value === candidate || String(value) === String(candidate);
      });
    }
    case 'isNull': {
      const value = evaluate(node.expr, row, schema, groupRows);
      const empty = value === null || value === undefined;
      return node.negated ? !empty : empty;
    }
    case 'binary': {
      const a = evaluate(node.left, row, schema, groupRows);
      const b = evaluate(node.right, row, schema, groupRows);
      if (a === null || a === undefined || b === null || b === undefined) return null;
      switch (node.op) {
        case '+': return Number(a) + Number(b);
        case '-': return Number(a) - Number(b);
        case '*': return Number(a) * Number(b);
        case '/': return Number(b) === 0 ? null : Number(a) / Number(b);
        default: throw new QueryError(`Unknown operator "${node.op}".`);
      }
    }
    case 'call': return scalarValue(node, row, schema, groupRows);
    case 'aggregate': return aggregateValue(node, groupRows, schema);
    default: throw new QueryError(`Cannot evaluate "${node.kind}".`);
  }
}

const SCALARS = {
  round: (value, digits = 0) => {
    if (value === null || value === undefined) return null;
    const factor = 10 ** Number(digits || 0);
    return Math.round(Number(value) * factor) / factor;
  },
  abs: (value) => (value === null || value === undefined ? null : Math.abs(Number(value))),
  lower: (value) => (value === null || value === undefined ? null : String(value).toLowerCase()),
  upper: (value) => (value === null || value === undefined ? null : String(value).toUpperCase()),
  length: (value) => (value === null || value === undefined ? null : String(value).length),
  coalesce: (...values) => values.find((value) => value !== null && value !== undefined) ?? null,
};

function scalarValue(node, row, schema, groupRows) {
  const fn = SCALARS[node.name];
  if (!fn) {
    throw new QueryError(`There is no function called ${node.name.toUpperCase()} here. The engine has ${Object.keys(SCALARS).map((name) => name.toUpperCase()).join(', ')}.`);
  }
  const args = node.args.map((arg) => evaluate(arg, row, schema, groupRows));
  return fn(...args);
}

function truthy(value) {
  return value === true || (typeof value === 'number' && value !== 0) || (typeof value === 'string' && value !== '');
}

function aggregateValue(node, groupRows, schema) {
  const rows = groupRows || [];
  if (node.name === 'count' && !node.arg) return rows.length;
  const values = rows.map((row) => evaluate(node.arg, row, schema, null))
    .filter((value) => value !== null && value !== undefined);
  if (node.distinct) {
    const seen = new Set();
    const unique = [];
    for (const value of values) {
      const key = String(value);
      if (!seen.has(key)) { seen.add(key); unique.push(value); }
    }
    values.length = 0;
    values.push(...unique);
  }
  switch (node.name) {
    case 'count': return values.length;
    case 'sum': return values.length ? values.reduce((a, b) => a + Number(b), 0) : null;
    case 'avg': return values.length ? values.reduce((a, b) => a + Number(b), 0) / values.length : null;
    case 'min': return values.length ? values.reduce((a, b) => (compare(a, b) <= 0 ? a : b)) : null;
    case 'max': return values.length ? values.reduce((a, b) => (compare(a, b) >= 0 ? a : b)) : null;
    default: throw new QueryError(`Unknown function "${node.name}".`);
  }
}

function scan(tableName, tables) {
  const table = tables[tableName];
  if (!table) throw new QueryError(`There is no table called "${tableName}".`);
  return table.rows.map((row) => {
    const out = {};
    for (const column of table.columns) out[`${tableName}.${column}`] = row[column];
    return out;
  });
}

function qualify(row, alias, tableName) {
  const out = {};
  for (const [key, value] of Object.entries(row)) {
    const column = key.slice(tableName.length + 1);
    out[`${alias}.${column}`] = value;
  }
  return out;
}

export function execute(ast, tables) {
  const started = typeof performance !== 'undefined' ? performance.now() : Date.now();
  const plan = [];
  const schema = makeSchema(tables, ast.from, ast.joins);

  let rows = scan(ast.from.table, tables).map((row) => qualify(row, ast.from.alias, ast.from.table));
  plan.push({ step: 'scan', detail: ast.from.table, rowsIn: null, rowsOut: rows.length });

  for (const join of ast.joins) {
    const right = scan(join.table, tables).map((row) => qualify(row, join.alias, join.table));
    const combined = [];
    const matchedLeft = new Set();
    rows.forEach((left, index) => {
      for (const candidate of right) {
        const merged = { ...left, ...candidate };
        if (truthy(evaluate(join.on, merged, schema, null))) {
          combined.push(merged);
          matchedLeft.add(index);
        }
      }
    });
    if (join.type === 'left') {
      const rightKeys = Object.keys(right[0] || {});
      rows.forEach((left, index) => {
        if (matchedLeft.has(index)) return;
        const padded = { ...left };
        for (const key of rightKeys) padded[key] = null;
        combined.push(padded);
      });
    }
    plan.push({ step: 'join', detail: `${join.type} join ${join.table} on ${join.alias}`, rowsIn: rows.length, rowsOut: combined.length });
    rows = combined;
  }

  if (ast.where) {
    const before = rows.length;
    rows = rows.filter((row) => truthy(evaluate(ast.where, row, schema, null)));
    plan.push({ step: 'where', detail: 'filter', rowsIn: before, rowsOut: rows.length });
  }

  const grouped = ast.groupBy.length > 0 || ast.select.some((item) => hasAggregate(item.expr))
    || (ast.having && hasAggregate(ast.having));
  let groups = null;
  if (grouped) {
    const keys = ast.groupBy.map((expr) => (expr.kind === 'paren' ? expr.expr : expr));
    if (keys.length) {
      const map = new Map();
      for (const row of rows) {
        const key = JSON.stringify(keys.map((expr) => evaluate(expr, row, schema, null)));
        if (!map.has(key)) map.set(key, []);
        map.get(key).push(row);
      }
      groups = [...map.values()];
    } else {
      groups = [rows];
    }
    plan.push({ step: 'group', detail: keys.length ? `${keys.length} key(s)` : 'whole table', rowsIn: rows.length, rowsOut: groups.length });
  }

  if (ast.having) {
    const before = groups ? groups.length : 0;
    groups = groups.filter((group) => truthy(evaluate(ast.having, group[0] || null, schema, group)));
    plan.push({ step: 'having', detail: 'filter on groups', rowsIn: before, rowsOut: groups.length });
  }

  const outColumns = [];
  const expandStar = (item) => {
    const wanted = item.expr.table;
    const keys = [...schema.qualified].filter((key) => !wanted || key.startsWith(`${wanted}.`));
    if (!keys.length) throw new QueryError(`"${wanted}.*" matches no table in this query.`);
    return keys;
  };

  const projectValues = (row, group) => {
    const values = [];
    for (const item of ast.select) {
      if (item.expr.kind === 'star') {
        for (const key of expandStar(item)) {
          const [table, name] = key.split('.');
          values.push(evaluate({ kind: 'column', table, name }, row, schema, group));
        }
      } else {
        values.push(evaluate(item.expr, row, schema, group));
      }
    }
    return values;
  };

  for (const item of ast.select) {
    if (item.expr.kind === 'star') {
      for (const key of expandStar(item)) outColumns.push(key);
    } else {
      outColumns.push(item.alias || item.text);
    }
  }

  // a bare column beside an aggregate has to be part of the grouping
  if (groups) {
    const groupingColumns = ast.groupBy.flatMap((expr) => columnsIn(expr)).map((node) => node.name);
    for (const item of ast.select) {
      if (item.expr.kind === 'star') throw new QueryError('SELECT * cannot be combined with an aggregate. Name the columns you want.');
      if (hasAggregate(item.expr)) continue;
      const stray = columnsIn(item.expr).find((node) => !groupingColumns.includes(node.name));
      if (stray) {
        throw new QueryError(ast.groupBy.length
          ? `"${stray.name}" is not in GROUP BY. Add it there, or wrap it in an aggregate such as MAX(${stray.name}).`
          : `"${stray.name}" cannot be selected beside an aggregate without a GROUP BY. Add GROUP BY ${stray.name}, or aggregate it too.`);
      }
    }
  }

  let entries = [];
  if (groups) {
    for (const group of groups) entries.push({ values: projectValues(group[0] || null, group), source: group[0] || null, group });
  } else {
    for (const row of rows) entries.push({ values: projectValues(row, null), source: row, group: null });
  }
  plan.push({ step: 'project', detail: `${outColumns.length} column(s)`, rowsIn: groups ? groups.length : rows.length, rowsOut: entries.length });

  if (ast.distinct) {
    const seen = new Set();
    const unique = [];
    for (const entry of entries) {
      const key = JSON.stringify(entry.values);
      if (!seen.has(key)) { seen.add(key); unique.push(entry); }
    }
    plan.push({ step: 'distinct', detail: 'remove duplicate rows', rowsIn: entries.length, rowsOut: unique.length });
    entries = unique;
  }

  if (ast.orderBy.length) {
    const keysFor = (entry) => ast.orderBy.map((item) => {
      if (item.expr.kind === 'number') {
        const index = Math.floor(item.expr.value) - 1;
        if (index < 0 || index >= entry.values.length) {
          throw new QueryError(`ORDER BY ${item.expr.value} points at a column that is not in the result.`);
        }
        return entry.values[index];
      }
      if (item.expr.kind === 'column' && !item.expr.table) {
        const index = outColumns.indexOf(item.expr.name);
        if (index >= 0) return entry.values[index];
      }
      return evaluate(item.expr, entry.source, schema, entry.group);
    });
    const decorated = entries.map((entry) => ({ entry, keys: keysFor(entry) }));
    decorated.sort((a, b) => {
      for (let i = 0; i < ast.orderBy.length; i += 1) {
        const direction = ast.orderBy[i].direction === 'desc' ? -1 : 1;
        const left = a.keys[i];
        const right = b.keys[i];
        const leftEmpty = left === null || left === undefined;
        const rightEmpty = right === null || right === undefined;
        // empty values sort last whichever direction was asked for, which is the
        // least surprising rule and keeps a NULL from topping a "highest" list
        if (leftEmpty || rightEmpty) {
          if (leftEmpty && rightEmpty) continue;
          return leftEmpty ? 1 : -1;
        }
        const diff = compare(left, right) * direction;
        if (diff !== 0) return diff;
      }
      return 0;
    });
    entries = decorated.map((item) => item.entry);
    plan.push({ step: 'sort', detail: ast.orderBy.map((item) => item.direction).join(', '), rowsIn: entries.length, rowsOut: entries.length });
  }

  if (ast.limit !== null) {
    const before = entries.length;
    entries = entries.slice(0, ast.limit);
    plan.push({ step: 'limit', detail: String(ast.limit), rowsIn: before, rowsOut: entries.length });
  }

  const ended = typeof performance !== 'undefined' ? performance.now() : Date.now();
  return {
    columns: outColumns.map((name) => (name.includes('.') ? name.split('.').slice(-1)[0] : name)),
    qualified: outColumns,
    rows: entries.map((entry) => entry.values),
    plan,
    ms: Math.round((ended - started) * 100) / 100,
  };
}
