// Keyword ref heads in terms and bodies (DESIGN.md "Where OPA v1.23.0 decides"): a keyword
// right before `.` is a name. The registry's reading (core/registry.js) re-marks such a word
// an identifier once a syntax parse function is reached, which covers a body literal and a
// rule head after an earlier construct, a term's terminator keyword included
// (core/syntax.js). Two places are read here instead, because the parser core decides them
// before any syntax entry runs:
//
//   a body literal no leaf owns, the registry's literal fallback: the expression literal the
//   parser core reads itself, a term with a trailing `=` or `:=`, so a literal that starts
//   with a keyword name (`some.foo == 1`) or with `true.foo` is read as the ref it is;
//   a `.` after a scalar keyword in a term (`p := true.foo`), where the parser core has
//   already read `true` as the scalar: the infix entry of `.` (core/syntax.js) turns the
//   scalar back into the ref head it is, with the segments and call that follow it.

import { ASSIGN, UNIFY } from '../../core/syntax.js';
import { makeBuiltinRef, parseRefSuffixes, tryCommaIn } from '../../parser/expr.js';

/**
 * The expression literal at the parser's place, its first token already consumed: a term,
 * a `k, v in xs` among it, and a trailing `=` or `:=` with a second term, as the parser
 * core reads one.
 */
export function parseExpressionLiteral(p) {
  p.reset({ pos: p.pos - 1, wildcardCount: p.wildcardCount });
  const start = p.peek();
  let term = tryCommaIn(p, p.parseTerm(0));
  if (p.at('=') || p.at(':=')) {
    const op = p.next();
    const fn = makeBuiltinRef(op.value === ':=' ? ASSIGN : UNIFY);
    term = { kind: 'Call', text: p.text(start), fn, args: [term, p.parseTerm(0)], target: null, infix: op.value };
  }
  return { kind: 'Expr', text: p.text(start), term, negated: false, with: [] };
}

const SCALAR_KEYWORDS = new Set(['true', 'false', 'null']);

// The scalar keyword term at the end of `left`: itself, or the operand of a unary minus
// (`-true.foo`, which the parser core reads as minus(0, true) before the `.` is seen).
function scalarKeyword(left) {
  if (left.kind === 'Scalar' && SCALAR_KEYWORDS.has(left.text)) return left;
  const unary = left.kind === 'Call' && left.infix === null && left.fn.head?.name === 'minus'
    && left.args.length === 2 && left.args[1].kind === 'Scalar';
  return unary && SCALAR_KEYWORDS.has(left.args[1].text) ? left.args[1] : null;
}

/**
 * The term `left` continued by the `.` just consumed: the ref a scalar keyword heads, its
 * first segment the name after the dot, then the ref suffixes that follow. Any other scalar
 * before a `.` is the parse error the parser core would have given it.
 */
export function parseKeywordDot(p, left, dot) {
  const scalar = scalarKeyword(left);
  const head = p.tokens[p.pos - 2];
  const segment = p.peek();
  const adjacent = head?.end === dot.start && segment.start === dot.end;
  if (scalar === null || head?.value !== scalar.text || !adjacent
    || (segment.type !== 'ident' && segment.type !== 'keyword')) {
    p.fail('unexpected "." token');
  }
  p.next();
  const base = {
    kind: 'Ref',
    text: p.text(head),
    head: { kind: 'Var', name: scalar.text, text: scalar.text },
    path: [{ kind: 'Scalar', value: segment.value, text: segment.text }],
  };
  const ref = parseRefSuffixes(p, base, head, true);
  if (left === scalar) return ref;
  return { ...left, text: `-${ref.text}`, args: [left.args[0], ref] };
}
