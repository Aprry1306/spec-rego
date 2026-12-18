// L061-sprintf: float64s under Go's fmt verbs: strconv's formatting of a double (strconv/ftoa.go genericFtoa,
// formatDigits, fmtE, fmtF, fmtB, strconv/ftoa.go fmtX) and fmt's sign, # and padding around it (fmt/format.go
// fmtFloat). Digits are exact: a double's decimal expansion is computed in bigints and rounded half to even, as
// strconv rounds (its decimal shouldRoundUp, and the Ryu paths that agree with it); the shortest digits that read
// back as the same double are JavaScript's own, which ask the same of the same double.
//
// The behaviour follows Go's fmt and strconv packages (Copyright The Go Authors, BSD-style licence), written anew in
// JavaScript over this program's values.

import { pad, writePadding } from './pad.js';

const MANT_BITS = 52n;
const U64 = (1n << 64n) - 1n;
const BIT60 = 1n << 60n;

// The sign, mantissa and binary exponent of `x` as strconv reads them: x = mant * 2^(exp - 52).
function decompose(x) {
  const view = new DataView(new ArrayBuffer(8));
  view.setFloat64(0, x);
  const bits = view.getBigUint64(0);
  let exp = Number((bits >> MANT_BITS) & 0x7ffn);
  let mant = bits & ((1n << MANT_BITS) - 1n);
  if (exp === 0) exp += 1;
  else mant |= 1n << MANT_BITS;
  return { neg: bits >> 63n === 1n, mant, exp: exp - 1023 };
}

// The exact decimal digits of mant * 2^(exp - 52): {d, dp}, the value 0.d x 10^dp, d with no trailing zero.
function exactDigits(mant, exp) {
  if (mant === 0n) return { d: '', dp: 0 };
  const e = exp - Number(MANT_BITS);
  const s = e >= 0 ? (mant << BigInt(e)).toString() : (mant * 5n ** BigInt(-e)).toString();
  return { d: s.replace(/0+$/, ''), dp: e >= 0 ? s.length : s.length + e };
}

// The shortest digits that read back as `x`.
function shortestDigits(x) {
  if (x === 0) return { d: '', dp: 0 };
  const [m, e] = Math.abs(x).toExponential().split('e');
  return { d: m.replace('.', ''), dp: Number(e) + 1 };
}

// strconv's decimal Round to `nd` digits: half to even on the exact digits, nothing when nd is out of range.
function roundDigits({ d, dp }, nd) {
  if (nd < 0 || nd >= d.length) return { d, dp };
  const half = d[nd] === '5' && nd + 1 === d.length;
  const up = half ? nd > 0 && (d.charCodeAt(nd - 1) - 48) % 2 === 1 : d[nd] >= '5';
  if (!up) return { d: d.slice(0, nd).replace(/0+$/, ''), dp };
  for (let i = nd - 1; i >= 0; i -= 1) {
    if (d[i] < '9') return { d: d.slice(0, i) + String.fromCharCode(d.charCodeAt(i) + 1), dp };
  }
  return { d: '1', dp: dp + 1 };
}

const exponent = (exp) => `${exp < 0 ? '-' : '+'}${String(Math.abs(exp)).padStart(2, '0')}`;

// strconv.fmtE: d.ddddde±dd with `prec` digits after the point.
function fmtE(neg, { d, dp }, prec, letter) {
  let s = (neg ? '-' : '') + (d.length > 0 ? d[0] : '0');
  if (prec > 0) s += `.${d.slice(1, prec + 1).padEnd(prec, '0')}`;
  return `${s}${letter}${exponent(d.length === 0 ? 0 : dp - 1)}`;
}

// strconv.fmtF: ddddd.ddd with `prec` digits after the point.
function fmtF(neg, { d, dp }, prec) {
  let s = neg ? '-' : '';
  s += dp > 0 ? d.slice(0, dp).padEnd(dp, '0') : '0';
  if (prec > 0) {
    let frac = '';
    for (let i = 0; i < prec; i += 1) frac += dp + i >= 0 && dp + i < d.length ? d[dp + i] : '0';
    s += `.${frac}`;
  }
  return s;
}

// strconv.formatDigits for %g and %G: %e when the exponent is below -4 or at least the precision, else %f.
function fmtG(neg, digs, prec, shortest, letter) {
  let eprec = prec;
  if (eprec > digs.d.length && digs.d.length >= digs.dp) eprec = digs.d.length;
  if (shortest) eprec = 6;
  const exp = digs.dp - 1;
  if (exp < -4 || exp >= eprec) return fmtE(neg, digs, Math.min(prec, digs.d.length) - 1, letter);
  return fmtF(neg, digs, Math.max((prec > digs.dp ? digs.d.length : prec) - digs.dp, 0));
}

// strconv.fmtB: the mantissa in decimal, p, the binary exponent.
function fmtB(neg, mant, exp) {
  const e = exp - Number(MANT_BITS);
  return `${neg ? '-' : ''}${mant}p${e >= 0 ? '+' : ''}${e}`;
}

// strconv.fmtX's rounding of the mantissa (its leading 1 at bit 60) to `prec` hexadecimal digits.
function roundHex(mant, exp, prec) {
  const shift = BigInt(prec * 4);
  const extra = (mant << shift) & (BIT60 - 1n);
  let m = mant >> (60n - shift);
  if ((extra | (m & 1n)) > 1n << 59n) m += 1n;
  m <<= 60n - shift;
  if ((m & (1n << 61n)) !== 0n) return { mant: m >> 1n, exp: exp + 1 };
  return { mant: m, exp };
}

// strconv.fmtX: -0x1.yyyyp±dd, `prec` hexadecimal digits after the point (-1: as many as the mantissa needs).
function fmtX(neg, mant0, exp0, prec, letter) {
  let mant = mant0 << (60n - MANT_BITS);
  let exp = mant0 === 0n ? 0 : exp0;
  while (mant !== 0n && (mant & BIT60) === 0n) {
    mant <<= 1n;
    exp -= 1;
  }
  if (prec >= 0 && prec < 15) ({ mant, exp } = roundHex(mant, exp, prec));
  const digits = letter === 'X' ? '0123456789ABCDEF' : '0123456789abcdef';
  let s = `${neg ? '-' : ''}0${letter}${(mant >> 60n) & 1n}`;
  mant = (mant << 4n) & U64;
  if (prec < 0 ? mant !== 0n : prec > 0) s += '.';
  for (let i = 0; prec < 0 ? mant !== 0n : i < prec; i += 1) {
    s += digits[Number((mant >> 60n) & 15n)];
    mant = (mant << 4n) & U64;
  }
  return `${s}${letter === 'X' ? 'P' : 'p'}${exponent(exp)}`;
}

// The digits `prec` asks of a fixed-precision format, and the precision formatDigits is then given.
function fixedDigits(mant, exp, fmt, prec) {
  const exact = exactDigits(mant, exp);
  if (fmt === 'e' || fmt === 'E') return { digs: roundDigits(exact, prec + 1), prec };
  if (fmt === 'f') return { digs: roundDigits(exact, exact.dp + prec), prec };
  const p = prec === 0 ? 1 : prec;
  return { digs: roundDigits(exact, p), prec: p };
}

// The shortest digits, and the precision formatDigits is then given.
function shortest(x, fmt) {
  const digs = shortestDigits(x);
  if (fmt === 'e' || fmt === 'E') return { digs, prec: Math.max(digs.d.length - 1, 0) };
  if (fmt === 'f') return { digs, prec: Math.max(digs.d.length - digs.dp, 0) };
  return { digs, prec: digs.d.length };
}

/** strconv.FormatFloat(x, fmt, prec, 64): fmt one of b e E f g G x X, prec -1 for the shortest. */
export function formatFloat(x, fmt, prec) {
  const { neg, mant, exp } = decompose(x);
  if (fmt === 'b') return fmtB(neg, mant, exp);
  if (fmt === 'x' || fmt === 'X') return fmtX(neg, mant, exp, prec, fmt);
  const r = prec < 0 ? shortest(x, fmt) : fixedDigits(mant, exp, fmt, prec);
  if (fmt === 'e' || fmt === 'E') return fmtE(neg, r.digs, r.prec, fmt);
  if (fmt === 'f') return fmtF(neg, r.digs, r.prec);
  return fmtG(neg, r.digs, r.prec, prec < 0, fmt === 'G' ? 'E' : 'e');
}

// fmt's # on a float: a decimal point always, and for %v %g %G %x the trailing zeros up to the precision.
function sharpen(num, verb, prec) {
  let digits = 0;
  if ('vgGx'.includes(verb)) digits = prec === -1 ? 6 : prec;
  let body = num;
  let tail = '';
  let hasPoint = false;
  let sawNonzero = false;
  for (let i = 1; i < body.length; i += 1) {
    const c = body[i];
    if (c === '.') hasPoint = true;
    else if (c === 'p' || c === 'P' || ((c === 'e' || c === 'E') && verb !== 'x' && verb !== 'X')) {
      tail = body.slice(i);
      body = body.slice(0, i);
    } else {
      if (c !== '0') sawNonzero = true;
      if (sawNonzero) digits -= 1;
    }
  }
  if (!hasPoint) {
    if (body.length === 2 && body[1] === '0') digits -= 1;
    body += '.';
  }
  return body + '0'.repeat(Math.max(digits, 0)) + tail;
}

// fmt.fmtFloat: the strconv text of `x` with fmt's sign, # and padding (zeros after the sign).
function formatFloatVerb(p, x, verb, defaultPrec) {
  const f = p.f;
  const prec = f.precPresent ? f.prec : defaultPrec;
  let num = formatFloat(x, verb, prec);
  if (num[0] !== '-' && num[0] !== '+') num = `+${num}`;
  if (f.space && num[0] === '+' && !f.plus) num = ` ${num.slice(1)}`;
  if (f.sharp && verb !== 'b') num = sharpen(num, verb, prec);
  if (f.plus || num[0] !== '+') {
    if (f.zero && !f.minus && f.widPresent && f.wid > num.length) {
      p.out.push(num[0]);
      writePadding(p, f.wid - num.length);
      p.out.push(num.slice(1));
    } else pad(p, num);
    return;
  }
  pad(p, num.slice(1));
}

/** fmt's fmtFloat: the float64 `x` under `verb`. */
export function fmtFloat(p, x, verb) {
  if (verb === 'v') formatFloatVerb(p, x, 'g', -1);
  else if ('bgGxX'.includes(verb)) formatFloatVerb(p, x, verb, -1);
  else if ('feE'.includes(verb)) formatFloatVerb(p, x, verb, 6);
  else if (verb === 'F') formatFloatVerb(p, x, 'f', 6);
  else p.bad(verb);
}
