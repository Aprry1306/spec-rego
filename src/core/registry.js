// The tables that make the design table-driven (DESIGN.md "The registry"). Each leaf's module fills its own entries as
// it loads (src/modules.js loads every one), and the lexer, the parser, the compiler and the evaluator read them, so a
// leaf's pull request replaces its own files and touches no other leaf's. A key is defined once: a second definition
// is a wiring bug and throws as the module loads.
//
//   lexeme    a character the lexer core does not know ('$') -> lex(scanner) -> token
//   syntax    table 'term' | 'comprehension' | 'literal' | 'infix' | 'logic', key -> parse(p, ...) -> node
//   node      AST kind -> evaluate(node, env) -> iterable (DESIGN.md "Evaluation")
//   match     term kind -> match(term, value, env) -> iterable of Env
//   special   builtin name -> evaluate(call, env) -> iterable of Env (a builtin that binds variables)
//   builtin   builtin name -> {fn} | {relation} (DESIGN.md "Builtins")
//   rule      rule kind -> the evaluator of a rule set of that kind (DESIGN.md "Rules")
//   hook      'extent' | 'merge' | 'with-function' -> the hook of that name (DESIGN.md "Documents")
//   stage     compile stage name (STAGES, in the order core/compile.js runs them) -> stage(program)

import { catalogueEntry } from './catalogue.js';
import { InternalError, notImplemented } from './errors.js';
import { KEYWORDS, TERMINATORS, yieldTerminator } from './syntax.js';

const SYNTAX_TABLES = ['term', 'comprehension', 'literal', 'infix', 'logic'];
const HOOKS = ['extent', 'merge', 'with-function'];

/** The compile stages, in the order core/compile.js runs them (DESIGN.md "Compile stages"). */
export const STAGES = Object.freeze([
  'imports', 'modules', 'locals', 'declarations', 'annotations', 'conflicts', 'functions', 'safety', 'recursion', 'types',
]);
const TABLES = ['lexeme', ...SYNTAX_TABLES, 'node', 'match', 'special', 'builtin', 'rule', 'hook', 'stage'];
const tables = new Map(TABLES.map((t) => [t, new Map()]));

function define(table, key, entry) {
  const map = tables.get(table);
  if (map === undefined) throw new InternalError(`no registry table ${table}`);
  if (map.has(key)) throw new InternalError(`${table} ${key} is defined twice`);
  const callable = typeof entry === 'function' || (entry !== null && typeof entry === 'object');
  if (!callable) throw new InternalError(`${table} ${key}: not a function`);
  map.set(key, entry);
}

const read = (table, key) => tables.get(table).get(key);

/** Registers the lexer of tokens that start with the character `ch`. */
export function defineLexeme(ch, lex) {
  if (typeof ch !== 'string' || ch.length !== 1) throw new InternalError(`lexeme ${ch}: one character`);
  define('lexeme', ch, lex);
}

/** The lexer of tokens starting with `ch`, or undefined. */
export const lexemeOf = (ch) => read('lexeme', ch);

/** Registers a parse function: `table` one of term, comprehension, literal, infix, logic. */
export function defineSyntax(table, key, parse) {
  if (!SYNTAX_TABLES.includes(table)) throw new InternalError(`no syntax table ${table}`);
  define(table, key, parse);
}

// A keyword right before an adjacent `.` is a name, not the keyword (DESIGN.md "Where OPA
// v1.23.0 decides"): `else.foo`, `true.foo` and `default.foo` head refs, while `else := 1`,
// `true` and `default p := 1` keep the keyword. The lexer marks every such word `keyword`
// alike, and the parser core tells some of them apart by position alone, so the first syntax
// parse function a module or query reaches reads its whole token list once and re-marks each
// keyword an adjacent `.` follows as the identifier it is. Every later reading of that token
// (a rule head, an `else` chain, a body, an infix `in`) then sees a name. A term reaches a
// syntax parse function at a terminator keyword after it (core/syntax.js), so a keyword rule
// after a rule whose value or key is a term (`p := 1` then `else.foo := 2`) is read as the
// name it is, and the keyword itself (`p := 1 if { … } else := 2`) is put back and yielded,
// never swallowed. What no reading reaches in time is a `default.foo` or `import.foo` rule
// standing first in its module or after an import, and an `as.foo` rule after an import
// with no alias: the parser core's import, default and alias dispatch decides those before
// any term or syntax entry is read, and they still fail to parse.
const reclassified = new WeakSet();
const KEYWORD_SET = new Set(KEYWORDS);

function reclassifyKeywordRefs(tokens) {
  if (!Array.isArray(tokens) || reclassified.has(tokens)) return;
  reclassified.add(tokens);
  for (let i = 0; i + 1 < tokens.length; i += 1) {
    const tok = tokens[i];
    const dot = tokens[i + 1];
    if (tok.type === 'keyword' && dot.value === '.' && dot.start === tok.end) tok.type = 'ident';
  }
}

// Whether `tok`, just consumed by the parser `p`, is a keyword an adjacent `.` made a name.
function isKeywordRef(p, tok) {
  const dot = p?.tokens?.[p.pos];
  return tok?.type === 'ident' && KEYWORD_SET.has(tok.value)
    && dot?.value === '.' && dot.start === tok.end;
}

let literalFallback = null;

/**
 * Registers `parse(p, token)`, the parse function of a body literal no leaf's syntax entry
 * owns (an expression literal), which the parser core otherwise reads itself. It is also
 * asked for a literal whose first word is a keyword an adjacent `.` made a name (`some.foo`),
 * in place of that keyword's own entry.
 */
export function defineLiteralFallback(parse) {
  if (literalFallback !== null && literalFallback !== parse) {
    throw new InternalError('literal fallback is defined twice');
  }
  literalFallback = parse;
}

const syntaxWrappers = new Map();
const TERMINATOR_SET = new Set(TERMINATORS);

// `entry` with the keyword-ref reading above in front of it. A literal that starts with such
// a name goes to the fallback instead of the keyword's entry; an infix word that is such a
// name (`"a"` then a newline, then `in.foo contains …`) is no operator at all, so the term
// before it stands and the word is put back for the rule it heads. A terminator keyword that
// is the keyword itself is likewise no operator: it is put back and yielded (core/syntax.js),
// so the term ends and the parser core reads the keyword where it stands.
function wrappedSyntax(table, key, entry) {
  const id = `${table}:${key}`;
  let wrapper = syntaxWrappers.get(id);
  if (wrapper !== undefined) return wrapper;
  wrapper = (p, ...rest) => {
    reclassifyKeywordRefs(p?.tokens);
    const tok = table === 'literal' || table === 'term' ? rest[0] : rest[1];
    if (isKeywordRef(p, tok)) {
      if (table === 'literal' && literalFallback !== null) return literalFallback(p, tok);
      if (table === 'infix') {
        p.pos -= 1;
        return rest[0];
      }
    }
    if (table === 'infix' && TERMINATOR_SET.has(key)) {
      p.pos -= 1;
      yieldTerminator(key);
      return rest[0];
    }
    return entry(p, ...rest);
  };
  syntaxWrappers.set(id, wrapper);
  return wrapper;
}

/**
 * The parse function under `key` in `table`, or undefined. A literal with no entry is the
 * fallback's, once one is registered; an infix operator with no entry still answers, with a
 * parse function that makes the keyword-ref reading and then refuses as not implemented, so
 * the parser core reads the operator itself as it does for a stub.
 */
export function syntaxOf(table, key) {
  const entry = read(table, key);
  if (entry !== undefined) return wrappedSyntax(table, key, entry);
  if (table === 'literal' && literalFallback !== null) {
    return wrappedSyntax(table, key, literalFallback);
  }
  if (table === 'infix') return wrappedSyntax(table, key, () => notImplemented('infix'));
  return undefined;
}

/** Registers the evaluator of AST nodes of `kind`. */
export const defineNode = (kind, evaluate) => define('node', kind, evaluate);

/** The evaluator of `kind`, or undefined. */
export const nodeOf = (kind) => {
  const fn = read('node', kind);
  if (kind === 'Ref' && fn !== undefined) {
    const obj = read('rule', 'object');
    if (obj !== null && typeof obj === 'object' && typeof obj.wrapRef === 'function') {
      return obj.wrapRef(fn);
    }
  }
  return fn;
};

/** Registers the matcher of terms of `kind` against a known value. */
export const defineMatch = (kind, match) => define('match', kind, match);

/** The matcher of `kind`, or undefined (core/eval.js match() then evaluates the term and compares). */
export const matchOf = (kind) => read('match', kind);

function catalogued(name) {
  if (catalogueEntry(name) === undefined) throw new InternalError(`builtin ${name} is not in the catalogue`);
}

/** Registers the evaluator of the builtin `name` as a special: it binds variables, so it sees the call's terms. */
export function defineSpecial(name, evaluate) {
  catalogued(name);
  if (read('builtin', name) !== undefined) throw new InternalError(`builtin ${name} is defined twice`);
  define('special', name, evaluate);
}

/** The special evaluator of the builtin `name`, or undefined. */
export const specialOf = (name) => read('special', name);

/** Registers the implementation of the builtin `name`: {fn} (a value function) or {relation} (a generator). */
export function defineBuiltin(name, impl) {
  catalogued(name);
  const forms = ['fn', 'relation'].filter((k) => impl?.[k] !== undefined);
  if (forms.length !== 1) throw new InternalError(`builtin ${name} needs exactly one of fn, relation`);
  if (read('special', name) !== undefined) throw new InternalError(`builtin ${name} is defined twice`);
  define('builtin', name, Object.freeze({ ...impl }));
}

/** The implementation of the builtin `name`, or undefined. */
export const builtinOf = (name) => read('builtin', name);

/** Registers the evaluator of rule sets of `kind`. */
export const defineRule = (kind, evaluator) => define('rule', kind, evaluator);

/** The evaluator of rule sets of `kind`, or undefined. */
export const ruleOf = (kind) => read('rule', kind);

/** Registers the hook `name`, one of extent, merge, with-function. */
export function defineHook(name, fn) {
  if (!HOOKS.includes(name)) throw new InternalError(`no hook ${name}`);
  define('hook', name, fn);
}

/** The hook `name`, or undefined. */
export const hookOf = (name) => read('hook', name);

/** Registers the compile stage `name`, a name of STAGES. */
export function defineStage(name, stage) {
  if (!STAGES.includes(name)) throw new InternalError(`no compile stage ${name}`);
  define('stage', name, stage);
}

/** The compile stage `name`, or undefined. */
export const stageOf = (name) => read('stage', name);

/** Every entry of every table, as [table, key, entry], in table order then registration order. */
export function registryEntries() {
  return TABLES.flatMap((t) => [...tables.get(t)].map(([key, entry]) => [t, key, entry]));
}
