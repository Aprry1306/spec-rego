// L079-glob: glob.match with delimiters (gobwas/glob semantics), glob.quote_meta. Its
// row is in DESIGN.md "Leaves".
//
// glob.match(pattern, delimiters, match) compiles `pattern` (glob/pattern.js) with the
// delimiter characters as its separators and answers whether `match` matches it whole
// (glob/match.js): `*` and `?` never take a separator, `**` takes anything, classes
// and literals are not limited by the separators. The delimiters operand is OPA's
// RuneSliceOperand: null is no separators at all, an empty array is the default
// separator `.`, and every element of a non-empty array is one character (one code
// point) -- an element that is not, an empty or longer string or no string at all,
// is the type error OPA reports for it, `operand 2 must be array of runes but got
// array containing <type>`. A pattern that does not compile is the builtin error
// gobwas reports for it, which the evaluator sets aside unless the query is strict,
// as for every builtin.
//
// glob.quote_meta(pattern) is the pattern with every glob metacharacter escaped --
// `* ? [ ] { }` and the escape `\` itself -- so it matches the string itself.

import { builtinError, operandError, operandOf } from '../core/operands.js';
import { defineBuiltin } from '../core/registry.js';
import { typeName } from '../core/value.js';
import { matchPattern } from './glob/match.js';
import { GlobSyntaxError, parsePattern } from './glob/pattern.js';

const MATCH = 'glob.match';
const QUOTE_META = 'glob.quote_meta';
const META = new Set(['*', '?', '[', ']', '{', '}', '\\']);

// The separator characters of the delimiters operand: null none, [] the default `.`,
// else each element one character. A wrong type is the operand type error OPA reports.
function separatorsOf(delimiters) {
  if (delimiters === null) return new Set();
  operandOf(MATCH, 2, delimiters, 'null', 'array');
  if (delimiters.length === 0) return new Set(['.']);
  const separators = new Set();
  for (const delimiter of delimiters) {
    if (typeof delimiter !== 'string' || [...delimiter].length !== 1) {
      throw operandError(
        MATCH, 2, `must be array of runes but got array containing ${typeName(delimiter)}`,
      );
    }
    separators.add(delimiter);
  }
  return separators;
}

function globMatch([pattern, delimiters, match]) {
  operandOf(MATCH, 1, pattern, 'string');
  const separators = separatorsOf(delimiters);
  operandOf(MATCH, 3, match, 'string');
  let terms;
  try {
    terms = parsePattern(pattern);
  } catch (err) {
    if (err instanceof GlobSyntaxError) throw builtinError(MATCH, err.message);
    throw err;
  }
  return matchPattern(terms, match, separators);
}

function globQuoteMeta([pattern]) {
  operandOf(QUOTE_META, 1, pattern, 'string');
  return [...pattern].map((ch) => (META.has(ch) ? `\\${ch}` : ch)).join('');
}

defineBuiltin(MATCH, { fn: globMatch });
defineBuiltin(QUOTE_META, { fn: globQuoteMeta });
