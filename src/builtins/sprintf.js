// L061-sprintf: sprintf: Go's fmt verbs, flags, width and precision over Rego values. Its row is in DESIGN.md
// "Leaves".
//
// OPA's builtinSprintf (v1/topdown/strings.go at v1.23.0) converts each argument to a Go value and hands the
// format and the arguments to fmt.Sprintf: a number whose text has a fraction or an exponent becomes a float64
// (its own text when that overflows), an integer text an int64 when util.Atoi64 reads it and a *big.Int past
// that, a string a Go string, and every other value its Rego text (ast.Value.String()). This module is that
// conversion and Go's fmt doPrintf (fmt/print.go) over the four kinds of operand it can produce; the verbs
// themselves are in sprintf/ (integers, strings, floats, padding), following Go's fmt, strconv and math/big
// (Copyright The Go Authors, BSD-style licence), written anew in JavaScript.

import { operandTypeError } from '../core/operands.js';
import { defineBuiltin } from '../core/registry.js';
import { textOf } from '../core/text.js';
import { isArray, isNumber, isString } from '../core/value.js';
import { fmtFloat } from './sprintf/floats.js';
import { bigStruct, fmtInteger, formatBig } from './sprintf/integers.js';
import { clearFlags } from './sprintf/pad.js';
import { fmtS, fmtString } from './sprintf/strings.js';

// util.Atoi64 of an integer text: at most 19 characters after the sign, accumulated in a wrapping int64, and
// refused when the wrap changes the sign. The int64 as a bigint, or null.
function atoi64(text) {
  const negative = text[0] === '-';
  const s = negative ? text.slice(1) : text;
  if (s.length === 0 || s.length > 19) return null;
  let n = 0n;
  for (const ch of s) n = BigInt.asIntN(64, n * 10n + BigInt(ch.charCodeAt(0) - 48));
  if (!negative && n < 0n) return null;
  if (negative) {
    n = BigInt.asIntN(64, -n);
    if (n > 0n) return null;
  }
  return n;
}

// The Go operand OPA makes of a Rego value: {kind: 'int'|'big'|'float'|'string', v, type}.
function convert(v) {
  if (isNumber(v)) {
    const text = v.text;
    if (/[.eE]/.test(text)) {
      const f = Number(text);
      if (Number.isFinite(f)) return { kind: 'float', v: f, type: 'float64' };
      return { kind: 'string', v: text, type: 'string' };
    }
    const i = atoi64(text);
    if (i !== null) return { kind: 'int', v: i, type: 'int64' };
    return { kind: 'big', v: BigInt(text), type: '*big.Int' };
  }
  if (isString(v)) return { kind: 'string', v, type: 'string' };
  return { kind: 'string', v: textOf(v), type: 'string' };
}

// fmt's badVerb: %!verb(type=value), the value printed with %v under the directive's own flags. A *big.Int is
// reached by reflection there (erroring keeps its Format method out), so it prints as its struct.
function badVerb(p, verb, arg) {
  p.out.push(`%!${verb}(${arg.type}=`);
  if (arg.kind === 'big') {
    bigStruct(
      p,
      arg.v,
      (word) => {
        if (!p.f.sharpV) {
          fmtInteger(p, word, 'v');
          return;
        }
        const sharp = p.f.sharp;
        p.f.sharp = true;
        fmtInteger(p, word, 'x');
        p.f.sharp = sharp;
      },
      (neg) => fmtS(p, neg ? 'true' : 'false'),
    );
  } else {
    printArg(p, arg, 'v');
  }
  p.out.push(')');
}

// fmt's printArg for the four operand kinds. %T and %p are special and come first; %w on a *big.Int is a bad
// verb (it is no error), as it is on every other kind through its own verb switch.
function printArg(p, arg, verb) {
  p.bad = (v) => badVerb(p, v, arg);
  if (verb === 'T') {
    fmtS(p, arg.type);
    return;
  }
  if (verb === 'p') {
    if (arg.kind !== 'big') {
      badVerb(p, verb, arg);
      return;
    }
    // The address of the *big.Int: Go prints the real one, which no case can expect twice, so a fixed
    // heap-like address stands in, formatted as fmt0x64 formats it (0x unless #).
    const sharp = p.f.sharp;
    p.f.sharp = !sharp;
    fmtInteger(p, 0xc000000000n, 'x');
    p.f.sharp = sharp;
    return;
  }
  switch (arg.kind) {
    case 'int':
      fmtInteger(p, arg.v, verb);
      return;
    case 'float':
      fmtFloat(p, arg.v, verb);
      return;
    case 'string':
      fmtString(p, arg.v, verb);
      return;
    default:
      if (verb === 'w') badVerb(p, verb, arg);
      else formatBig(p, arg.v, verb);
  }
}

const tooLarge = (x) => x > 1e6 || x < -1e6;

// fmt's parsenum: the decimal number at format[start..end), or no number. An overflowing number consumes the
// rest of the format and is no number.
function parsenum(format, start, end) {
  if (start >= end) return { num: 0, isnum: false, newi: end };
  let num = 0;
  let isnum = false;
  let newi = start;
  for (; newi < end && format[newi] >= '0' && format[newi] <= '9'; newi += 1) {
    if (tooLarge(num)) return { num: 0, isnum: false, newi: end };
    num = num * 10 + (format.charCodeAt(newi) - 48);
    isnum = true;
  }
  return { num, isnum, newi };
}

// fmt's parseArgNumber: the bracketed index at format[i] ('[' known present), minus one, and the width to
// consume (1 when there is no closing bracket).
function parseArgNumber(format, i) {
  if (format.length - i < 3) return { index: 0, wid: 1, ok: false };
  for (let j = i + 1; j < format.length; j += 1) {
    if (format[j] === ']') {
      const { num, isnum, newi } = parsenum(format, i + 1, j);
      if (!isnum || newi !== j) return { index: 0, wid: j - i + 1, ok: false };
      return { index: num - 1, wid: j - i + 1, ok: true };
    }
  }
  return { index: 0, wid: 1, ok: false };
}

// fmt's intFromArg: the width or precision an argument stands for. Only an int64 operand is an int; a value
// past 1e6 in magnitude is refused. The argument is consumed whenever there is one.
function intFromArg(args, argNum) {
  if (argNum >= args.length) return { num: 0, isInt: false, newArgNum: argNum };
  const arg = args[argNum];
  let num = 0;
  let isInt = false;
  if (arg.kind === 'int' && arg.v >= -2147483648n && arg.v <= 2147483647n) {
    num = Number(arg.v);
    isInt = true;
  }
  if (tooLarge(num)) {
    num = 0;
    isInt = false;
  }
  return { num, isInt, newArgNum: argNum + 1 };
}

// Go's fmt.Sprintf over the converted arguments (fmt's doPrintf).
function sprintf(format, args) {
  const p = { out: [], f: clearFlags(), bad: () => {} };
  const end = format.length;
  let argNum = 0;
  let afterIndex = false;
  let reordered = false;
  let goodArgNum = true;

  // fmt's argNumber: an explicit [n] index at format[i], when there is one.
  const argNumber = (i) => {
    if (i >= end || format[i] !== '[') return { argNum, i, found: false };
    reordered = true;
    const { index, wid, ok } = parseArgNumber(format, i);
    if (ok && index >= 0 && index < args.length) return { argNum: index, i: i + wid, found: true };
    goodArgNum = false;
    return { argNum, i: i + wid, found: ok };
  };

  let i = 0;
  formatLoop: while (i < end) {
    goodArgNum = true;
    const lasti = i;
    while (i < end && format[i] !== '%') i += 1;
    if (i > lasti) p.out.push(format.slice(lasti, i));
    if (i >= end) break;
    i += 1; // the '%'

    p.f = clearFlags();
    simpleFormat: for (; i < end; i += 1) {
      const c = format[i];
      switch (c) {
        case '#':
          p.f.sharp = true;
          break;
        case '0':
          p.f.zero = true;
          break;
        case '+':
          p.f.plus = true;
          break;
        case '-':
          p.f.minus = true;
          break;
        case ' ':
          p.f.space = true;
          break;
        default: {
          // Fast path for a lower-case verb with nothing but flags before it.
          if (c >= 'a' && c <= 'z' && argNum < args.length) {
            if (c === 'w' || c === 'v') {
              p.f.sharpV = p.f.sharp;
              p.f.sharp = false;
              p.f.plusV = p.f.plus;
              p.f.plus = false;
            }
            printArg(p, args[argNum], c);
            argNum += 1;
            i += 1;
            continue formatLoop;
          }
          break simpleFormat;
        }
      }
    }

    ({ argNum, i, found: afterIndex } = argNumber(i));

    // Width: a '*', taking the next argument, or a number (never straight after an index).
    if (i < end && format[i] === '*') {
      i += 1;
      const w = intFromArg(args, argNum);
      p.f.wid = w.num;
      p.f.widPresent = w.isInt;
      argNum = w.newArgNum;
      if (!p.f.widPresent) p.out.push('%!(BADWIDTH)');
      if (p.f.wid < 0) {
        p.f.wid = -p.f.wid;
        p.f.minus = true;
        p.f.zero = false;
      }
      afterIndex = false;
    } else {
      const w = parsenum(format, i, end);
      p.f.wid = w.num;
      p.f.widPresent = w.isnum;
      i = w.newi;
      if (afterIndex && p.f.widPresent) goodArgNum = false;
    }

    // Precision: '.' and a '*', an index and a '*', or a number (a bare '.' is precision 0).
    if (i + 1 < end && format[i] === '.') {
      i += 1;
      if (afterIndex) goodArgNum = false;
      ({ argNum, i, found: afterIndex } = argNumber(i));
      if (i < end && format[i] === '*') {
        i += 1;
        const pr = intFromArg(args, argNum);
        p.f.prec = pr.num;
        p.f.precPresent = pr.isInt;
        argNum = pr.newArgNum;
        if (p.f.prec < 0) {
          p.f.prec = 0;
          p.f.precPresent = false;
        }
        if (!p.f.precPresent) p.out.push('%!(BADPREC)');
        afterIndex = false;
      } else {
        const pr = parsenum(format, i, end);
        p.f.prec = pr.num;
        p.f.precPresent = pr.isnum;
        i = pr.newi;
        if (!p.f.precPresent) {
          p.f.prec = 0;
          p.f.precPresent = true;
        }
      }
    }

    if (!afterIndex) ({ argNum, i, found: afterIndex } = argNumber(i));

    if (i >= end) {
      p.out.push('%!(NOVERB)');
      break;
    }
    const verb = String.fromCodePoint(format.codePointAt(i));
    i += verb.length;

    if (verb === '%') {
      p.out.push('%');
    } else if (!goodArgNum) {
      p.out.push(`%!${verb}(BADINDEX)`);
    } else if (argNum >= args.length) {
      p.out.push(`%!${verb}(MISSING)`);
    } else {
      if (verb === 'w' || verb === 'v') {
        p.f.sharpV = p.f.sharp;
        p.f.sharp = false;
        p.f.plusV = p.f.plus;
        p.f.plus = false;
      }
      printArg(p, args[argNum], verb);
      argNum += 1;
    }
  }

  if (!reordered && argNum < args.length) {
    p.f = clearFlags();
    p.out.push('%!(EXTRA ');
    for (let k = argNum; k < args.length; k += 1) {
      if (k > argNum) p.out.push(', ');
      p.out.push(`${args[k].type}=`);
      printArg(p, args[k], 'v');
    }
    p.out.push(')');
  }
  return p.out.join('');
}

defineBuiltin('sprintf', {
  fn: ([format, values]) => {
    if (!isString(format)) throw operandTypeError('sprintf', 1, format, 'string');
    if (!isArray(values)) throw operandTypeError('sprintf', 2, values, 'array');
    return sprintf(format, values.map(convert));
  },
});
