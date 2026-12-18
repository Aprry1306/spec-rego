// L061-sprintf: integers under Go's fmt verbs. An int (a Rego number whose text strconv.ParseInt reads as an int64)
// goes through fmt/print.go fmtInteger and fmt/format.go fmtInteger, fmtC, fmtQc and fmtUnicode; a *big.Int (an
// integer text past int64) formats itself, as math/big's (*Int).Format does.
//
// The behaviour follows Go's fmt and math/big packages (Copyright The Go Authors, BSD-style licence), written anew in
// JavaScript over this program's values.

import { pad, padNoZero, writePadding } from './pad.js';
import { isPrint, quoteRune, validRune } from './strings.js';

const BASES = { v: 10, d: 10, b: 2, o: 8, O: 8, x: 16, X: 16 };
const U64 = (1n << 64n) - 1n;
const MAX_RUNE = 0x10ffffn;

// The leading zeros an int is filled with: the precision, or the width under the zero flag (room left for a sign).
function zeroFill(f, negative) {
  if (f.precPresent) return f.prec;
  if (f.zero && !f.minus && f.widPresent) return negative || f.plus || f.space ? f.wid - 1 : f.wid;
  return 0;
}

// The base prefix fmt writes under # (and %O's own 0o), before the sign.
function basePrefix(f, base, verb, digits) {
  let prefix = '';
  if (f.sharp) {
    if (base === 2) prefix = '0b';
    else if (base === 8 && digits[0] !== '0') prefix = '0';
    else if (base === 16) prefix = verb === 'X' ? '0X' : '0x';
  }
  return verb === 'O' ? `0o${prefix}` : prefix;
}

// fmt.fmtInteger of the int64 `v` (a bigint) in `base`.
function formatInt(p, v, base, verb) {
  const f = p.f;
  const negative = v < 0n;
  const u = negative ? -v : v;
  if (f.precPresent && f.prec === 0 && u === 0n) {
    const zero = f.zero;
    f.zero = false;
    writePadding(p, f.wid);
    f.zero = zero;
    return;
  }
  let digits = u.toString(base);
  if (verb === 'X') digits = digits.toUpperCase();
  const fill = zeroFill(f, negative);
  if (digits.length < fill) digits = '0'.repeat(fill - digits.length) + digits;
  digits = basePrefix(f, base, verb, digits) + digits;
  let sign = '';
  if (negative) sign = '-';
  else if (f.plus) sign = '+';
  else if (f.space) sign = ' ';
  padNoZero(p, sign + digits);
}

// fmt.fmtUnicode: U+ and at least four (or the precision of) upper-case hexadecimal digits, then under # the
// character quoted when it is printable.
function fmtUnicode(p, v) {
  const u = BigInt.asUintN(64, v);
  const width = p.f.precPresent && p.f.prec > 4 ? p.f.prec : 4;
  let text = `U+${u.toString(16).toUpperCase().padStart(width, '0')}`;
  if (p.f.sharp && u <= MAX_RUNE && isPrint(Number(u))) text += ` '${String.fromCodePoint(Number(u))}'`;
  padNoZero(p, text);
}

// The rune an int stands for under %c and %q: past utf8.MaxRune (a negative int too, as a uint64) it is U+FFFD.
function runeOf(v) {
  const u = BigInt.asUintN(64, v);
  return u > MAX_RUNE ? 0xfffd : Number(u);
}

/** fmt's fmtInteger: the int `v` (a bigint in the int64 range) under `verb`. */
export function fmtInteger(p, v, verb) {
  if (BASES[verb] !== undefined) formatInt(p, v, BASES[verb], verb);
  else if (verb === 'c') pad(p, String.fromCodePoint(validRune(runeOf(v))));
  else if (verb === 'q') pad(p, quoteRune(runeOf(v), p.f.plus));
  else if (verb === 'U') fmtUnicode(p, v);
  else p.bad(verb);
}

const BIG_BASES = { b: 2, o: 8, O: 8, d: 10, s: 10, v: 10, x: 16, X: 16 };

// math/big's sign character: - for a negative value, else + or a space as the flags ask.
function bigSign(f, v) {
  if (v < 0n) return '-';
  if (f.plus || f.plusV) return '+';
  return f.space ? ' ' : '';
}

// math/big's base prefix under # (and %O's own 0o).
function bigPrefix(f, verb) {
  if (verb === 'O') return '0o';
  if (!(f.sharp || f.sharpV)) return '';
  return { b: '0b', o: '0', x: '0x', X: '0X' }[verb] ?? '';
}

/** (*big.Int).Format: the integer `v` (a bigint past the int64 range) under `verb`, padded by its own rules. */
export function formatBig(p, v, verb) {
  const f = p.f;
  const base = BIG_BASES[verb];
  if (base === undefined) {
    p.out.push(`%!${verb}(big.Int=${v})`);
    return;
  }
  // Precision 0 and value 0 print nothing at all, not even width padding.
  if (f.precPresent && f.prec === 0 && v === 0n) return;
  const sign = bigSign(f, v);
  const prefix = bigPrefix(f, verb);
  let digits = (v < 0n ? -v : v).toString(base);
  if (verb === 'X') digits = digits.toUpperCase();
  let zeros = f.precPresent && digits.length < f.prec ? f.prec - digits.length : 0;
  const length = sign.length + prefix.length + zeros + digits.length;
  let left = 0;
  let right = 0;
  if (f.widPresent && length < f.wid) {
    const d = f.wid - length;
    if (f.minus) right = d;
    else if (f.zero && !f.precPresent) zeros = d;
    else left = d;
  }
  p.out.push(' '.repeat(left), sign, prefix, '0'.repeat(zeros), digits, ' '.repeat(right));
}

/**
 * What fmt's printValue writes for a *big.Int it reaches by reflection (a bad verb's operand, %w): `&{neg [words]}`,
 * the magnitude's 64-bit words least significant first, each and the sign printed under the directive's flags.
 */
export function bigStruct(p, v, printUnsigned, printBool) {
  const sharp = p.f.sharpV;
  p.out.push(sharp ? '&big.Int{' : '&{');
  if (p.f.plusV || sharp) p.out.push('neg:');
  printBool(v < 0n);
  p.out.push(sharp ? ', abs:big.nat{' : p.f.plusV ? ' abs:[' : ' [');
  let u = v < 0n ? -v : v;
  let first = true;
  while (u > 0n) {
    if (!first) p.out.push(sharp ? ', ' : ' ');
    printUnsigned(u & U64);
    u >>= 64n;
    first = false;
  }
  p.out.push(sharp ? '}}' : ']}');
}
