/* Quarry's SQL front end: a tokenizer and a recursive-descent parser for the subset the
   page supports. Nothing here touches data; it turns text into a tree or throws a
   ParseError that says what it wanted and where. */

export class ParseError extends Error {
  constructor(message, position) {
    super(message);
    this.name = 'ParseError';
    this.position = position;
  }
}

const KEYWORDS = new Set([
  'select', 'distinct', 'from', 'as', 'where', 'group', 'by', 'having', 'order', 'limit',
  'join', 'inner', 'left', 'right', 'outer', 'on', 'and', 'or', 'not', 'like', 'in', 'is',
  'null', 'asc', 'desc', 'count', 'sum', 'avg', 'min', 'max',
]);

const AGGREGATES = new Set(['count', 'sum', 'avg', 'min', 'max']);

export function tokenize(sql) {
  const tokens = [];
  let i = 0;
  while (i < sql.length) {
    const ch = sql[i];
    if (/\s/.test(ch)) { i += 1; continue; }
    if (ch === '-' && sql[i + 1] === '-') {
      while (i < sql.length && sql[i] !== '\n') i += 1;
      continue;
    }
    if (ch === "'") {
      let value = '';
      let j = i + 1;
      while (j < sql.length) {
        if (sql[j] === "'" && sql[j + 1] === "'") { value += "'"; j += 2; continue; }
        if (sql[j] === "'") break;
        value += sql[j];
        j += 1;
      }
      if (j >= sql.length) throw new ParseError('That string is never closed: add the missing quote.', i);
      tokens.push({ type: 'string', value, start: i, end: j + 1 });
      i = j + 1;
      continue;
    }
    if (/[0-9]/.test(ch) || (ch === '.' && /[0-9]/.test(sql[i + 1] || ''))) {
      let j = i;
      while (j < sql.length && /[0-9.]/.test(sql[j])) j += 1;
      const text = sql.slice(i, j);
      if ((text.match(/\./g) || []).length > 1) throw new ParseError(`"${text}" is not a number.`, i);
      tokens.push({ type: 'number', value: Number(text), start: i, end: j });
      i = j;
      continue;
    }
    if (/[A-Za-z_]/.test(ch)) {
      let j = i;
      while (j < sql.length && /[A-Za-z0-9_]/.test(sql[j])) j += 1;
      const word = sql.slice(i, j);
      tokens.push({ type: KEYWORDS.has(word.toLowerCase()) ? 'keyword' : 'ident', value: word, start: i, end: j });
      i = j;
      continue;
    }
    const two = sql.slice(i, i + 2);
    if (['<=', '>=', '<>', '!='].includes(two)) {
      tokens.push({ type: 'op', value: two, start: i, end: i + 2 });
      i += 2;
      continue;
    }
    if ('(),.*=<>+-/'.includes(ch)) {
      tokens.push({ type: 'op', value: ch, start: i, end: i + 1 });
      i += 1;
      continue;
    }
    throw new ParseError(`Unexpected character "${ch}".`, i);
  }
  tokens.push({ type: 'eof', value: '', start: sql.length, end: sql.length });
  return tokens;
}

export function parse(sql) {
  const tokens = tokenize(sql);
  let at = 0;
  const source = sql;

  const peek = () => tokens[at];
  const next = () => tokens[at++];
  const isKeyword = (word) => peek().type === 'keyword' && peek().value.toLowerCase() === word;
  const acceptKeyword = (word) => { if (isKeyword(word)) { at += 1; return true; } return false; };
  const acceptOp = (value) => { if (peek().type === 'op' && peek().value === value) { at += 1; return true; } return false; };
  const expectOp = (value) => {
    if (!acceptOp(value)) throw new ParseError(`Expected "${value}" but found "${peek().value || 'the end'}".`, peek().start);
  };
  const expectKeyword = (word) => {
    if (!acceptKeyword(word)) throw new ParseError(`Expected ${word.toUpperCase()} but found "${peek().value || 'the end'}".`, peek().start);
  };
  const ident = () => {
    if (peek().type !== 'ident') throw new ParseError(`Expected a name but found "${peek().value || 'the end'}".`, peek().start);
    return next().value;
  };

  function parseExpression() { return parseOr(); }

  function parseOr() {
    let left = parseAnd();
    while (acceptKeyword('or')) left = { kind: 'or', left, right: parseAnd() };
    return left;
  }

  function parseAnd() {
    let left = parseNot();
    while (acceptKeyword('and')) left = { kind: 'and', left, right: parseNot() };
    return left;
  }

  function parseNot() {
    if (acceptKeyword('not')) return { kind: 'not', expr: parseNot() };
    return parseComparison();
  }

  function parseComparison() {
    let left = parseAdditive();
    if (acceptKeyword('is')) {
      const negated = acceptKeyword('not');
      expectKeyword('null');
      return { kind: 'isNull', expr: left, negated };
    }
    if (acceptKeyword('like')) return { kind: 'like', left, right: parseAdditive() };
    if (acceptKeyword('in')) {
      expectOp('(');
      const values = [];
      if (!(peek().type === 'op' && peek().value === ')')) {
        values.push(parseExpression());
        while (acceptOp(',')) values.push(parseExpression());
      }
      expectOp(')');
      return { kind: 'in', expr: left, values };
    }
    if (peek().type === 'op' && ['=', '!=', '<>', '<', '<=', '>', '>='].includes(peek().value)) {
      const op = next().value === '<>' ? '!=' : tokens[at - 1].value;
      return { kind: 'compare', op, left, right: parseAdditive() };
    }
    return left;
  }

  function parseAdditive() {
    let left = parseMultiplicative();
    while (peek().type === 'op' && (peek().value === '+' || peek().value === '-')) {
      const op = next().value;
      left = { kind: 'binary', op, left, right: parseMultiplicative() };
    }
    return left;
  }

  function parseMultiplicative() {
    let left = parsePrimary();
    while (peek().type === 'op' && (peek().value === '*' || peek().value === '/')) {
      const op = next().value;
      left = { kind: 'binary', op, left, right: parsePrimary() };
    }
    return left;
  }

  function parsePrimary() {
    const token = peek();
    if (token.type === 'op' && (token.value === '-' || token.value === '+')) {
      next();
      return { kind: 'unary', op: token.value, expr: parsePrimary() };
    }
    if (token.type === 'op' && token.value === '(') {
      next();
      const expr = parseExpression();
      expectOp(')');
      return { kind: 'paren', expr };
    }
    if (token.type === 'number') { next(); return { kind: 'number', value: token.value }; }
    if (token.type === 'string') { next(); return { kind: 'string', value: token.value }; }
    if (token.type === 'op' && token.value === '*') { next(); return { kind: 'star' }; }
    if (token.type === 'keyword' && AGGREGATES.has(token.value.toLowerCase())) {
      const name = next().value.toLowerCase();
      expectOp('(');
      if (acceptOp('*')) {
        if (name !== 'count') throw new ParseError(`${name.toUpperCase()} needs a column, not *.`, token.start);
        expectOp(')');
        return { kind: 'aggregate', name, arg: null };
      }
      const distinct = acceptKeyword('distinct');
      const arg = parseExpression();
      expectOp(')');
      return { kind: 'aggregate', name, arg, distinct };
    }
    if (token.type === 'ident') {
      next();
      if (peek().type === 'op' && peek().value === '(' && !['where', 'group', 'order', 'limit'].includes(token.value.toLowerCase())) {
        next();
        const args = [];
        if (!(peek().type === 'op' && peek().value === ')')) {
          args.push(parseExpression());
          while (acceptOp(',')) args.push(parseExpression());
        }
        expectOp(')');
        return { kind: 'call', name: token.value.toLowerCase(), args };
      }
      if (acceptOp('.')) {
        const column = peek();
        if (column.type === 'op' && column.value === '*') {
          next();
          return { kind: 'star', table: token.value };
        }
        const name = ident();
        return { kind: 'column', table: token.value, name };
      }
      return { kind: 'column', name: token.value };
    }
    throw new ParseError(`Expected a value, a column or a function but found "${token.value || 'the end'}".`, token.start);
  }

  function parseSelectItem() {
    const startToken = peek();
    if (peek().type === 'op' && peek().value === '*') {
      next();
      return { expr: { kind: 'star' }, alias: null, text: '*' };
    }
    if (peek().type === 'ident' && tokens[at + 1] && tokens[at + 1].type === 'op' && tokens[at + 1].value === '.'
        && tokens[at + 2] && tokens[at + 2].type === 'op' && tokens[at + 2].value === '*') {
      const table = next().value;
      next(); next();
      return { expr: { kind: 'star', table }, alias: null, text: `${table}.*` };
    }
    const expr = parseExpression();
    const text = source.slice(startToken.start, tokens[at - 1].end).trim();
    let alias = null;
    if (acceptKeyword('as')) alias = ident();
    else if (peek().type === 'ident') alias = next().value;
    return { expr, alias, text };
  }

  function parseTableRef() {
    const table = ident();
    let alias = null;
    if (acceptKeyword('as')) alias = ident();
    else if (peek().type === 'ident') alias = next().value;
    return { table, alias: alias || table };
  }

  function parseList(parseOne) {
    const items = [parseOne()];
    while (acceptOp(',')) items.push(parseOne());
    return items;
  }

  expectKeyword('select');
  const distinct = acceptKeyword('distinct');
  const select = parseList(parseSelectItem);

  expectKeyword('from');
  const from = parseTableRef();
  const joins = [];
  while (isKeyword('join') || isKeyword('inner') || isKeyword('left')) {
    let type = 'inner';
    if (acceptKeyword('left')) { acceptKeyword('outer'); type = 'left'; } else { acceptKeyword('inner'); }
    expectKeyword('join');
    const target = parseTableRef();
    expectKeyword('on');
    joins.push({ type, ...target, on: parseExpression() });
  }

  const where = acceptKeyword('where') ? parseExpression() : null;
  const groupBy = acceptKeyword('group') ? (expectKeyword('by'), parseList(parseExpression)) : [];
  const having = acceptKeyword('having') ? parseExpression() : null;
  let orderBy = [];
  if (acceptKeyword('order')) {
    expectKeyword('by');
    orderBy = parseList(() => {
      const expr = parseExpression();
      const direction = acceptKeyword('desc') ? 'desc' : (acceptKeyword('asc'), 'asc');
      return { expr, direction };
    });
  }
  let limit = null;
  if (acceptKeyword('limit')) {
    const token = peek();
    if (token.type !== 'number') throw new ParseError('LIMIT needs a number.', token.start);
    next();
    limit = Math.max(0, Math.floor(token.value));
  }
  if (peek().type !== 'eof') {
    throw new ParseError(`Unexpected "${peek().value}" after the end of the query.`, peek().start);
  }
  return { kind: 'select', distinct, select, from, joins, where, groupBy, having, orderBy, limit };
}

/** Every column name an expression mentions, for validation and for grouping checks. */
export function columnsIn(node, out = []) {
  if (!node || typeof node !== 'object') return out;
  if (node.kind === 'column') out.push(node);
  for (const value of Object.values(node)) {
    if (Array.isArray(value)) value.forEach((item) => columnsIn(item, out));
    else if (value && typeof value === 'object') columnsIn(value, out);
  }
  return out;
}

/** True when the expression contains an aggregate call. */
export function hasAggregate(node) {
  if (!node || typeof node !== 'object') return false;
  if (node.kind === 'aggregate') return true;
  return Object.values(node).some((value) => {
    if (Array.isArray(value)) return value.some(hasAggregate);
    if (value && typeof value === 'object') return hasAggregate(value);
    return false;
  });
}
