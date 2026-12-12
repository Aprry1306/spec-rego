// The vocabulary of Rego v1's syntax (DESIGN.md "Tokens" and "The parser"): the keywords, the punctuation, the
// infix operators with their binding powers, and the key a token's syntax is registered under. The lexer, the parser
// core and every leaf that registers syntax read it here, so they agree on one grammar.

import { infixBuiltin } from './catalogue.js';

/** The keywords of Rego v1. `and` and `or` are keywords only in a module that enables them (DESIGN.md "Tokens"). */
export const KEYWORDS = Object.freeze([
  'as', 'contains', 'default', 'else', 'every', 'false', 'if', 'import', 'in', 'not', 'null', 'package', 'some', 'true',
  'with',
]);

/** The keywords a module turns on by `import rego.v2`, `import future.keywords.and` or `import future.keywords.or`. */
export const LOGIC_KEYWORDS = Object.freeze(['and', 'or']);

/** The punctuation tokens, longest first, so a lexer that takes the first match takes the longest. */
export const PUNCTUATION = Object.freeze([
  ':=', '==', '!=', '<=', '>=', '=', '<', '>', '+', '-', '*', '/', '%', '&', '|', '{', '}', '[', ']', '(', ')', '.', ',',
  ';', ':',
]);

/**
 * The keywords that end a term instead of continuing it: every keyword but `in`, the one keyword that is an
 * operator. A terminator right after a term is either the keyword itself (`p := 1 if { … } else := 2`, where
 * `if` opens the body and `else` the chain) or, when an adjacent `.` follows it, a name heading the next rule
 * (`p := 1` then `else.foo := 2`): the parser core tells the two apart only by position, and both stand where
 * it has already decided, so the term's own reading must reach them first (core/registry.js).
 */
export const TERMINATORS = Object.freeze(KEYWORDS.filter((word) => word !== 'in'));

// Terminators the registry has just yielded to (below): each is answered `undefined` once, by the parser
// core's immediate re-lookup of the word it put back, and by nothing else. Parsing is synchronous and the
// yield and the re-lookup are two steps of one turn of the precedence loop, so no other reading can
// intervene; a word yielded in a speculative reading that is then reset is yielded again when re-read.
const yieldedTerminators = new Set();

/** The terminator `word`, put back by the registry, ends the term: its next INFIX lookup answers undefined. */
export function yieldTerminator(word) {
  yieldedTerminators.add(word);
}

/**
 * The infix operators of terms, loosest first, as OPA's parser nests them (parseTermIn, parseTermRelation,
 * parseTermOr, parseTermAnd, parseTermArith, parseTermFactor): each binds tighter than the ones above it, and every
 * one is left-associative. `builtin` is the catalogue's builtin the operator calls; `in` is internal.member_2, and
 * `k, v in xs` its three-argument twin internal.member_3, whose parse function is the membership leaf's. The `.`
 * at operand power is no operator and calls no builtin: it is where a scalar keyword's ref continues (`true.foo`
 * in a term, where the parser core has already read `true` as the scalar), and the ref-heads leaf's infix entry
 * reads it as the ref it heads. A terminator (above) stands at power 0, looser than every operator, so only a
 * term read at the loosest power reaches it: its entry is no operator either, and exists so the parser core
 * hands the word to the registry, which re-marks a keyword an adjacent `.` made a name, or puts the keyword
 * itself back and yields it (yieldTerminator), so the term ends and the word is read where it stands.
 */
function infixTable() {
  const table = Object.fromEntries(
    [
      [10, ['in']],
      [20, ['==', '!=', '<', '<=', '>', '>=']],
      [30, ['|']],
      [40, ['&']],
      [50, ['+', '-']],
      [60, ['*', '/', '%']],
      [70, ['.']],
    ].flatMap(([power, ops]) => ops.map((op) => [op, Object.freeze({ power, builtin: infixBuiltin(op) })])),
  );
  for (const word of TERMINATORS) {
    const entry = Object.freeze({ power: 0, builtin: undefined });
    Object.defineProperty(table, word, {
      enumerable: true,
      get: () => (yieldedTerminators.delete(word) ? undefined : entry),
    });
  }
  return Object.freeze(table);
}

export const INFIX = infixTable();

/** The binding power of a term's operands: tighter than every infix operator. */
export const TERM_POWER = 70;

/** The builtin a literal `a := b` calls, and the one `a = b` calls. */
export const ASSIGN = infixBuiltin(':=');
export const UNIFY = infixBuiltin('=');

/** The root documents: a variable of one of these names is a ref (`data`, `input`). */
export const ROOT_DOCUMENTS = Object.freeze(['data', 'input']);

/**
 * The key `token`'s syntax is registered under (core/registry.js): its text for `punct` and `keyword` tokens, else
 * its type. The empty set `set()`, three tokens, is the parser core's to spot: its term key is `set()`.
 */
export function tokenKey(token) {
  if (token.type === 'punct' || token.type === 'keyword') return token.value;
  return token.type;
}
