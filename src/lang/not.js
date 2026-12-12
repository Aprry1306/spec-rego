// L021-not: Negation: `not expr`, undefined as true (DESIGN.md "Evaluation").
//
// A negated literal holds exactly when the literal it negates has no environment: the
// expression is false, or undefined, or a builtin error the query does not make strict.
// A builtin error is set aside per argument combination at the call itself
// (core/definitions.js builtinCall, registered below), so a combination that errors
// never makes the negation hold while a later combination still gives the literal an
// environment. It binds nothing: variables the negated literal would bind stay unbound
// outside it, so every variable it reads must be bound by the body around it. OPA's
// safety check reorders a body to bind such a variable first (`not a = f(1); a = f(2)`);
// the seed's check refuses that order instead, so this leaf spells the body with its
// negated literals last for the check's second reading (core/respell.js) and puts the
// program's own bodies in that order once the stages pass, but only in a body where a
// negated literal reads a variable a later literal binds. The query's own body keeps
// its written order, which its result expressions are read in: a negated literal there
// that needs the reorder is checked after the query's last literal instead, under the
// environment the whole query bound. A variable bound nowhere else stays the
// unsafe-variable error OPA reports.
//
// `not { … }` negates a whole body, kept as a negated `And` of its literals so the
// compiler walks it as it walks any body. A variable bound inside that body, declared
// (`:=`, `some`, `some … in`) or unified there, is local to it: the body is read
// existentially, as OPA's not-body cases read it. A keyword right before `.` is a
// name, so `not.foo` is a ref, not a negation.

import { walk } from '../core/ast-walk.js';
import { afterStages } from '../core/compile.js';
import { builtinCall, builtinLiteral, setAside } from '../core/definitions.js';
import { evalLiteral, intercept } from '../core/eval.js';
import { defineNode, defineSyntax, specialOf } from '../core/registry.js';
import { spelling } from '../core/respell.js';
import { ASSIGN, UNIFY } from '../core/syntax.js';
import { makeBuiltinRef, tryCommaIn } from '../parser/expr.js';

// The literal `term` makes, with a trailing `=` or `:=` read as the parser reads one.
function exprLiteral(p, start, term) {
  let whole = tryCommaIn(p, term);
  if (p.at('=') || p.at(':=')) {
    const op = p.next();
    const fn = makeBuiltinRef(op.value === ':=' ? ASSIGN : UNIFY);
    whole = { kind: 'Call', text: p.text(start), fn, args: [whole, p.parseTerm(0)], target: null, infix: op.value };
  }
  return { kind: 'Expr', text: p.text(start), term: whole, negated: false, with: [] };
}

const negated = (literal, p, start) => ({ ...literal, negated: true, text: p.text(start) });

// Whether the `{` the parser stands at opens a term (an object, a set, a comprehension)
// rather than a negated body: a `,`, `:` or `|` at its own depth, before any `;`.
function opensTerm(p) {
  let depth = 0;
  for (let n = 0; ; n += 1) {
    const tok = p.peek(n);
    if (tok.type === 'eof') return false;
    if (tok.value === '{' || tok.value === '[' || tok.value === '(') depth += 1;
    else if (tok.value === '}' || tok.value === ']' || tok.value === ')') {
      depth -= 1;
      if (depth === 0) return false;
    } else if (depth === 1 && (tok.value === ',' || tok.value === ':' || tok.value === '|')) return true;
    else if (depth === 1 && tok.value === ';') return false;
  }
}

// The literal a `not` at `start` negates, the parser just past the word.
function parseNot(p, start) {
  if (p.at('.') && p.adjacent()) {
    p.reset({ pos: p.pos - 1, wildcardCount: p.wildcardCount });
    return exprLiteral(p, start, p.parseTerm(0));
  }
  if (p.at('{') && !opensTerm(p)) {
    p.next();
    const body = p.parseBody('}');
    return negated({ kind: 'And', text: p.text(start), left: body, right: [], negated: false, with: [] }, p, start);
  }
  if (p.at('(')) {
    const mark = p.mark();
    try {
      p.next();
      const inner = p.parseLiteral();
      p.expect(')');
      const next = p.peek();
      const continues = ['=', ':=', '==', '!=', '<', '<=', '>', '>=', '+', '-', '*', '/', '%', '&', '|', ',', 'in']
        .includes(next.value) && !next.nl;
      if (!continues) return negated(inner, p, start);
    } catch {
      // Not a grouped literal: read it as the term it is, below.
    }
    p.reset(mark);
  }
  return negated(exprLiteral(p, start, p.parseTerm(0)), p, start);
}

defineSyntax('literal', 'not', parseNot);

// The envs under which a negated literal holds: its own env, when the literal it negates
// has none. A builtin error the query does not make strict leaves that literal
// undefined, so the negation holds; a strict one, and every other error, propagates.
function* evalNot(literal, env) {
  const inner = { ...literal, negated: false };
  try {
    const it = evalLiteral(inner, env)[Symbol.iterator]();
    const any = !it.next().done;
    it.return?.();
    if (!any) yield env;
  } catch (err) {
    setAside(env.ctx, err);
    yield env;
  }
}

defineNode('Not', evalNot);
intercept('literal', 'Not', (literal, env) => evalNot(literal, env));

// A builtin call's error is set aside per argument combination, so one combination's
// error never makes a negation hold while a later combination still answers.
intercept('node', 'Call', (call, env, next) => builtinCall(call, env, next));
intercept('literal', 'Expr', (literal, env, next) => builtinLiteral(literal, env, next));

// The variable names a node mentions, its `with` values included; a call's function
// name and a `with` target are paths, not variables.
function namesIn(root) {
  const names = new Set();
  const visit = (value) => {
    if (Array.isArray(value)) {
      value.forEach(visit);
      return;
    }
    if (value === null || typeof value !== 'object') return;
    if (typeof value.kind !== 'string') {
      if (value.value !== undefined) visit(value.value);
      return;
    }
    if (value.kind === 'Var') names.add(value.name);
    for (const [field, child] of Object.entries(value)) {
      if (field !== 'fn' && field !== 'target') visit(child);
    }
  };
  visit(root);
  return names;
}

// Whether a negated literal of `body` reads a variable no earlier literal mentions and
// a later one does, so the body needs OPA's safety order: negated literals last.
function needsReorder(body) {
  const mentioned = new Set();
  let move = false;
  body.forEach((literal, i) => {
    const names = namesIn(literal);
    if (literal.negated) {
      const later = new Set(body.slice(i + 1).flatMap((other) => [...namesIn(other)]));
      if ([...names].some((name) => !mentioned.has(name) && later.has(name))) move = true;
    }
    for (const name of names) mentioned.add(name);
  });
  return move;
}

// A body with its negated literals last, in place, when it needs that order.
function reorderBody(body) {
  if (!needsReorder(body)) return;
  const positive = body.filter((literal) => !literal.negated);
  const negative = body.filter((literal) => literal.negated);
  body.splice(0, body.length, ...positive, ...negative);
}

// A wildcard inside a negated literal is bound there and read nowhere, so it is safe;
// the seed's check knows a generated name by a leading `$` alone, so a negated literal's
// wildcards are spelled that way, in the check's copy and in the program itself.
function renameWildcards(program) {
  walk([...program.modules, ...program.query], (node) => {
    if (!node.negated) return;
    walk([node], (inner) => {
      if (inner.kind === 'Var' && inner.name.startsWith('_$')) inner.name = inner.name.slice(1);
    });
    return false;
  });
}

// Every body of a program, nested ones included. The query's own body is among them
// only for the check's spelling; in the program itself it keeps its written order.
function bodiesOf(program, queryToo) {
  const bodies = queryToo ? [program.query] : [];
  walk([...program.modules, ...program.query], (node) => {
    if (Array.isArray(node.body)) bodies.push(node.body);
    if (Array.isArray(node.left)) bodies.push(node.left);
    if (Array.isArray(node.right)) bodies.push(node.right);
  });
  return bodies;
}

// The check's second reading: every body in safety order, the query's included.
function reorderProgram(program) {
  renameWildcards(program);
  for (const body of bodiesOf(program, true)) reorderBody(body);
}

// The negated query literals to check once a node has yielded, by that node: the
// query's last literal, or its term when the query reads the term's value itself.
const deferred = new WeakMap();

const holdsDeferred = (node, env) => (deferred.get(node) ?? [])
  .every((literal) => !evalNot(literal, env).next().done);

// A literal's envs, kept only where the negations deferred to it hold.
function* literalDeferred(literal, env, next) {
  for (const e of next()) if (holdsDeferred(literal, e)) yield e;
}

// A term's [value, env] pairs, kept only where the negations deferred to it hold.
function* termDeferred(term, env, next) {
  for (const pair of next()) if (holdsDeferred(term, pair[1])) yield pair;
}

for (const kind of ['Expr', 'And', 'Or', 'Some', 'SomeIn', 'Every', 'With']) {
  intercept('literal', kind, literalDeferred);
}
const TERM_KINDS = ['Scalar', 'Var', 'Ref', 'Call', 'ArrayTerm', 'ObjectTerm', 'SetTerm',
  'ArrayCompr', 'ObjectCompr', 'SetCompr', 'Template'];
for (const kind of TERM_KINDS) intercept('node', kind, termDeferred);

// The query in its written order, its negated literals checked last when one of them
// reads a variable a later literal binds: each such literal stands as `true` under its
// own text where it was written, and the negations themselves are deferred to the
// query's last literal, under the environment the whole query bound. A negation binds
// nothing, so checking it there keeps exactly the rows safety order keeps.
function deferQuery(query) {
  if (!needsReorder(query)) return;
  const negated = query.filter((literal) => literal.negated);
  query.forEach((literal, i) => {
    if (!literal.negated) return;
    const term = { kind: 'Scalar', value: true, text: 'true' };
    query[i] = { kind: 'Expr', text: literal.text, term, negated: false, with: [] };
  });
  const last = query[query.length - 1];
  const special = last.term?.kind === 'Call' && last.term.target?.kind === 'builtin'
    && specialOf(last.term.target.name) !== undefined;
  const plain = last.kind === 'Expr' && !last.negated && last.with.length === 0 && !special;
  deferred.set(plain ? last.term : last, negated);
}

// The program itself, once the stages pass: every body but the query's own in safety
// order, and the query's negations deferred instead.
function finishProgram(program) {
  renameWildcards(program);
  for (const body of bodiesOf(program, false)) reorderBody(body);
  deferQuery(program.query);
}

spelling(reorderProgram);
afterStages(finishProgram);
