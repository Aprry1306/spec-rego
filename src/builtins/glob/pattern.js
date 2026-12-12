// The glob pattern grammar OPA's glob.match compiles (gobwas/glob v1.1.0, the version
// OPA v1.23.0 pins, as DESIGN.md "Leaves" names it for L079-glob): a pattern is a
// sequence of terms, and a term is
//
//   `*`        any sequence of non-separator characters
//   `**`       any sequence of characters, separators included (a run of three is `**`
//              then `*`, so any run of two or more crosses the separators)
//   `?`        any single non-separator character
//   `[` [!] class `]`
//              one character of a list (`[abc]`, `-` a literal there, so `[-a-c]` is the
//              list `-`, `a`, `c` and not a range), or of the one range `lo-hi`
//              (`[a-c]`); `!` negates it. A class is not limited by the separators:
//              `[!a]` matches a separator, and `[.]` matches the dot. Only the first
//              character can open a range, and it does so raw, unescaped: the character
//              after `[` (or `[!`) followed by `-` is the range's lo even when it is a
//              `\` (`[\-a]` is the range `\` to `a`), and the hi is likewise the raw
//              next character (`[a-\]]` has hi `\`). So `[a-]` is no list: its hi is
//              `]` and the class then runs out. A list's characters are read with
//              escapes resolved (`[\]x]` is the list `]`, `x`), and NUL is an ordinary
//              character everywhere (`[\0-a]` and `[\0]` compile).
//   `{` pattern {`,` pattern} `}`
//              one of the alternatives, an alternative possibly empty, alternatives
//              nesting; a `,` or `}` outside the braces is a literal character
//   `\` c      the character c itself
//   c          the character c itself (c not one of `* ? [ { \`, and inside braces
//              not `,` or `}` either; `]`, `!`, `-`, and outside braces `,` and `}`,
//              are literals)
//
// Characters are Unicode code points (Go runes), so a pattern and a matched string are
// read a code point at a time. A malformed pattern is refused with gobwas v1's own
// compile error, `glob: syntax error at <offset>: <reason>`, the offset a byte offset
// into the pattern: where the fault was detected, which for a class is the end of the
// class (its lexer reads the whole class before the parser judges it) or the character
// that broke it. The reasons are gobwas's: `unclosed \`{\`` at the pattern's end,
// `trailing backslash` at its end, `unexpected end of input` for a class that runs out,
// `expected close range character` for anything after a range but its `]`,
// `range hi character is less than lo` for a reversed range, and `could not parse
// range` for an empty class. The caller (glob.js) turns the refusal into the builtin's
// error.
//
// The reader is iterative: braces nest on an explicit stack of frames, never on the
// call stack, so a pattern of thousands of terms or a thousand nested alternatives
// compiles without overflowing.

/** A pattern that does not compile: its message is gobwas's own for the fault. */
export class GlobSyntaxError extends Error {}

// The UTF-8 byte length of one code point, as Go counts it (a lone surrogate, which
// no Go string holds, counts as the replacement character's three bytes).
function byteLength(ch) {
  const cp = ch.codePointAt(0);
  if (cp < 0x80) return 1;
  if (cp < 0x800) return 2;
  return cp < 0x10000 ? 3 : 4;
}

// The reader of one pattern: its code points, the place reached, and that place as a
// byte offset (gobwas's error offsets count bytes, not code points).
class Reader {
  constructor(pattern) {
    this.chars = [...pattern];
    this.pos = 0;
    this.bytes = 0;
    this.totalBytes = this.chars.reduce((sum, ch) => sum + byteLength(ch), 0);
  }

  peek(offset = 0) {
    return this.chars[this.pos + offset];
  }

  next() {
    const ch = this.chars[this.pos];
    if (ch !== undefined) {
      this.pos += 1;
      this.bytes += byteLength(ch);
    }
    return ch;
  }

  fail(offset, reason) {
    throw new GlobSyntaxError(`glob: syntax error at ${offset}: ${reason}`);
  }

  failHere(reason) {
    this.fail(this.bytes, reason);
  }

  failAtEnd(reason) {
    this.fail(this.totalBytes, reason);
  }
}

// The list characters of a class, read from its first character up to (not including)
// its `]`, escapes resolved. Running out is `unexpected end of input` -- even after a
// trailing `\`, whose own fault the class's running out replaces, as gobwas's lexer
// reports the later one.
function parseClassList(reader) {
  const list = new Set();
  for (;;) {
    const ch = reader.peek();
    if (ch === undefined) reader.failAtEnd('unexpected end of input');
    if (ch === ']') return list;
    reader.next();
    if (ch === '\\') {
      const escaped = reader.next();
      if (escaped === undefined) reader.failAtEnd('unexpected end of input');
      list.add(escaped);
    } else {
      list.add(ch);
    }
  }
}

// A class after its `[`: `[!abc]`, `[a-c]`, `[!a-c]`, `[-a-c]`. The first character
// (after an optional `!`) and what follows it decide the form, raw and unescaped:
// followed by `-` it is a range's lo and the character after the `-` its hi, anything
// else a list up to `]` (so `[-a-c]` is a list, `[a-]` a range with hi `]` that then
// runs out, and `[a-cx]` refuses at the `x`). An empty list is `could not parse range`
// and a reversed range `range hi character is less than lo`, both reported at the
// class's end, past its `]`.
function parseClass(reader) {
  const negated = reader.peek() === '!' ? (reader.next(), true) : false;
  const first = reader.peek();
  if (first === undefined) reader.failAtEnd('unexpected end of input');
  if (reader.peek(1) === '-') {
    reader.next();
    reader.next();
    const hi = reader.next();
    if (hi === undefined) reader.failAtEnd('unexpected end of input');
    const close = reader.next();
    if (close === undefined) reader.failAtEnd('unexpected end of input');
    if (close !== ']') reader.failHere('expected close range character');
    if (hi.codePointAt(0) < first.codePointAt(0)) {
      reader.failHere('range hi character is less than lo');
    }
    return { kind: 'class', negated, lo: first, hi, list: null };
  }
  const list = parseClassList(reader);
  reader.next(); // the `]`
  if (list.size === 0) reader.failHere('could not parse range');
  return { kind: 'class', negated, lo: null, hi: null, list };
}

// One frame of the brace stack: the alternatives finished so far, the terms of the
// alternative being read, and its pending literal characters. The bottom frame is
// the pattern itself, whose one alternative is the answer.
function frame() {
  return { alternatives: [], terms: [], text: [] };
}

function flushText(current) {
  if (current.text.length > 0) {
    current.terms.push({ kind: 'text', text: current.text.join('') });
    current.text = [];
  }
}

function finishAlternative(current) {
  flushText(current);
  current.alternatives.push(current.terms);
  current.terms = [];
}

// A literal character into the current alternative, an escape resolved: `\c` is c,
// and a `\` with nothing after it is `trailing backslash` at the pattern's end.
function readLiteral(reader, current) {
  const ch = reader.next();
  if (ch !== '\\') {
    current.text.push(ch);
    return;
  }
  const escaped = reader.next();
  if (escaped === undefined) reader.failAtEnd('trailing backslash');
  current.text.push(escaped);
}

/** The terms of `pattern`, or a GlobSyntaxError when it does not compile. */
export function parsePattern(pattern) {
  const reader = new Reader(pattern);
  const stack = [frame()];
  for (;;) {
    const current = stack[stack.length - 1];
    const ch = reader.peek();
    if (ch === undefined) {
      if (stack.length > 1) reader.failAtEnd('unclosed `{`');
      finishAlternative(current);
      return current.alternatives[0];
    }
    if (stack.length > 1 && ch === ',') {
      reader.next();
      finishAlternative(current);
    } else if (stack.length > 1 && ch === '}') {
      reader.next();
      finishAlternative(current);
      stack.pop();
      const parent = stack[stack.length - 1];
      flushText(parent);
      parent.terms.push({ kind: 'alt', alternatives: current.alternatives });
    } else if (ch === '{') {
      reader.next();
      stack.push(frame());
    } else if (ch === '*' || ch === '?' || ch === '[') {
      flushText(current);
      reader.next();
      if (ch === '?') current.terms.push({ kind: 'single' });
      else if (ch === '[') current.terms.push(parseClass(reader));
      else if (reader.peek() === '*') {
        reader.next();
        current.terms.push({ kind: 'super' });
      } else current.terms.push({ kind: 'any' });
    } else {
      // A literal character, `}` and `,` outside braces among them, or an escape.
      readLiteral(reader, current);
    }
  }
}
