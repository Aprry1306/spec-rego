// L061-sprintf: strings under Go's fmt verbs (fmt/print.go fmtString, fmt/format.go fmtS, fmtQ, fmtSbx) and the
// quoting of strconv (Quote, QuoteToASCII, QuoteRune, QuoteRuneToASCII, CanBackquote).
//
// The behaviour follows Go's fmt and strconv packages (Copyright The Go Authors, BSD-style licence), written anew in
// JavaScript over this program's values.

import { isNotPrint16, isNotPrint32, isPrint16, isPrint32 } from './isprint.js';
import { pad } from './pad.js';

const SHORT = { 7: '\\a', 8: '\\b', 12: '\\f', 10: '\\n', 13: '\\r', 9: '\\t', 11: '\\v' };
const LOWER = '0123456789abcdef';
const UPPER = '0123456789ABCDEF';

// Whether `x` is in the sorted list `table` (strconv's bsearch, found half).
function listed(table, x) {
  let lo = 0;
  let hi = table.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (table[mid] < x) lo = mid + 1;
    else hi = mid;
  }
  return table[lo] === x;
}

// Whether `x` is in one of the inclusive range pairs of `table` and not an exception in `notTable`.
function inRanges(table, notTable, x) {
  let lo = 0;
  let hi = table.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (table[mid] < x) lo = mid + 1;
    else hi = mid;
  }
  if (lo >= table.length || x < table[lo & ~1] || table[lo | 1] < x) return false;
  return !listed(notTable, x);
}

/** strconv.IsPrint of the code point `cp`, by Go's own tables (isprint.js). */
export function isPrint(cp) {
  if (cp <= 0xff) {
    if (cp >= 0x20 && cp <= 0x7e) return true;
    if (cp >= 0xa1 && cp <= 0xff) return cp !== 0xad;
    return false;
  }
  if (cp < 0x10000) return inRanges(isPrint16, isNotPrint16, cp);
  if (cp <= 0x10ffff) return inRanges(isPrint32, [], cp) && !listed(isNotPrint32, cp - 0x10000);
  return false;
}

const hex = (n, width) => n.toString(16).padStart(width, '0');

// strconv.appendEscapedRune: the code point `cp` (a valid one) inside a quote of `quote`.
function escapeRune(cp, quote, asciiOnly) {
  if (cp === quote.charCodeAt(0) || cp === 0x5c) return `\\${String.fromCodePoint(cp)}`;
  if (asciiOnly ? cp < 0x80 && isPrint(cp) : isPrint(cp)) return String.fromCodePoint(cp);
  if (SHORT[cp] !== undefined) return SHORT[cp];
  if (cp < 0x20 || cp === 0x7f) return `\\x${hex(cp, 2)}`;
  return cp < 0x10000 ? `\\u${hex(cp, 4)}` : `\\U${hex(cp, 8)}`;
}

/** strconv.Quote (asciiOnly false) or QuoteToASCII (true) of `s`. */
export function quoteString(s, asciiOnly) {
  let out = '"';
  for (const ch of s) out += escapeRune(ch.codePointAt(0), '"', asciiOnly);
  return `${out}"`;
}

/** strconv.QuoteRune or QuoteRuneToASCII of the code point `cp`, any number (an invalid one reads as U+FFFD). */
export function quoteRune(cp, asciiOnly) {
  return `'${escapeRune(validRune(cp), "'", asciiOnly)}'`;
}

/** `cp` when it is a valid Unicode scalar value, else U+FFFD (utf8.ValidRune, utf8.AppendRune). */
export function validRune(cp) {
  return cp < 0 || cp > 0x10ffff || (cp >= 0xd800 && cp <= 0xdfff) ? 0xfffd : cp;
}

// strconv.CanBackquote.
function canBackquote(s) {
  for (const ch of s) {
    const cp = ch.codePointAt(0);
    if (cp >= 0x80) {
      if (cp === 0xfeff) return false;
    } else if ((cp < 0x20 && cp !== 9) || cp === 0x60 || cp === 0x7f) return false;
  }
  return true;
}

/** The UTF-8 bytes of `s`. */
export function utf8Bytes(s) {
  const bytes = [];
  for (const ch of s) {
    const cp = ch.codePointAt(0);
    if (cp < 0x80) bytes.push(cp);
    else if (cp < 0x800) bytes.push(0xc0 | (cp >> 6), 0x80 | (cp & 63));
    else if (cp < 0x10000) bytes.push(0xe0 | (cp >> 12), 0x80 | ((cp >> 6) & 63), 0x80 | (cp & 63));
    else bytes.push(0xf0 | (cp >> 18), 0x80 | ((cp >> 12) & 63), 0x80 | ((cp >> 6) & 63), 0x80 | (cp & 63));
  }
  return bytes;
}

// fmt.truncateString: `s` cut to the precision, counted in code points.
function truncate(p, s) {
  if (!p.f.precPresent) return s;
  const cps = [...s];
  return cps.length > p.f.prec ? cps.slice(0, p.f.prec).join('') : s;
}

/** fmt.fmtS: `s` cut to the precision and padded. */
export function fmtS(p, s) {
  pad(p, truncate(p, s));
}

// fmt.fmtQ: `s` cut to the precision, quoted (backquoted under #, ASCII only under +) and padded.
function fmtQ(p, s) {
  const t = truncate(p, s);
  if (p.f.sharp && canBackquote(t)) pad(p, `\`${t}\``);
  else pad(p, quoteString(t, p.f.plus));
}

// The width fmtSbx's encoding of `length` bytes takes.
function hexWidth(f, length) {
  let width = 2 * length;
  if (f.space) {
    if (f.sharp) width *= 2;
    width += length - 1;
  } else if (f.sharp) width += 2;
  return width;
}

// fmt.fmtSbx: the UTF-8 bytes of `s` in hexadecimal, at most the precision of them.
function fmtSx(p, s, digits) {
  const f = p.f;
  const bytes = utf8Bytes(s);
  const length = f.precPresent && f.prec < bytes.length ? f.prec : bytes.length;
  if (length === 0) {
    if (f.widPresent) p.out.push((f.zero ? '0' : ' ').repeat(Math.max(f.wid, 0)));
    return;
  }
  const width = hexWidth(f, length);
  const padding = f.widPresent && f.wid > width ? (f.zero ? '0' : ' ').repeat(f.wid - width) : '';
  const prefix = `0${digits === UPPER ? 'X' : 'x'}`;
  let text = f.sharp ? prefix : '';
  for (let i = 0; i < length; i += 1) {
    if (f.space && i > 0) text += f.sharp ? ` ${prefix}` : ' ';
    text += digits[bytes[i] >> 4] + digits[bytes[i] & 15];
  }
  p.out.push(f.minus ? text + padding : padding + text);
}

/** fmt's fmtString: the string `s` under `verb`. */
export function fmtString(p, s, verb) {
  switch (verb) {
    case 'v':
      if (p.f.sharpV) fmtQ(p, s);
      else fmtS(p, s);
      return;
    case 's':
      fmtS(p, s);
      return;
    case 'x':
      fmtSx(p, s, LOWER);
      return;
    case 'X':
      fmtSx(p, s, UPPER);
      return;
    case 'q':
      fmtQ(p, s);
      return;
    default:
      p.bad(verb);
  }
}
