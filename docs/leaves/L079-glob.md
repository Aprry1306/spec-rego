# L079-glob: glob.match and glob.quote_meta

`glob.match(pattern, delimiters, match)` compiles `pattern` with the delimiter
characters as its separators and answers whether `match` matches it whole, in
gobwas/glob v1.1.0's grammar as OPA v1.23.0 uses it: `*` is any sequence of
non-separator characters, `**` any sequence at all (a run of three or more is `**`
then `*`, so it crosses the separators; it is not a globstar, and `**/x` does not
match `x`), `?` is one non-separator character, `[abc]`, `[!abc]`, `[a-c]` and
`[!a-c]` are one character of a list or of the one range (`-` a literal in a list,
`^` no negation; only a class's first character can open a range, raw and unescaped,
so `[\-a]` is the range `\` to `a`, `[a-]` runs out, and NUL is an ordinary class
character), `{a,b}` is one of its alternatives (an alternative may be empty, and
alternatives nest; a `,` or `}` outside the braces is a literal, not an error), `\c`
is the character `c`, and every other character is itself. A class and a literal are
not limited by the separators: `[!a]` matches a separator and `[.]` matches the dot.
Characters are Unicode code points, in the pattern, the delimiters and the matched
string alike.

The delimiters operand is OPA's: `null` is no separators, an empty array is the
default separator `.`, and every element of a non-empty array is a single character.
A wrong operand type is the `eval_type_error` OPA reports for it
(`glob.match: operand 1 must be string but got number`, the delimiters
`one of {null, array}`, an element that is not one character
`array of runes but got array containing string`); a pattern that does not compile
is an `eval_builtin_error` in gobwas v1's own words behind the builtin's name —
`glob.match: glob: syntax error at <byte offset>: <reason>`, the reason one of
`unclosed \`{\``, `trailing backslash`, `unexpected end of input` (a class that runs
out), `expected close range character`, `range hi character is less than lo`, or
`could not parse range` (an empty class). Like every builtin error they leave the
call undefined unless the query is strict.

`glob.quote_meta(pattern)` escapes every glob metacharacter — `* ? [ ] { }` and the
escape `\` itself — so the result, used as a pattern, matches the string itself;
`glob.quote_meta("*.github.com")` is `\*.github.com`.

`src/builtins/glob.js` registers the two builtins and reads the operands;
`src/builtins/glob/pattern.js` is the grammar and `src/builtins/glob/match.js` the
match, the terms compiled to a nondeterministic automaton (one state per term, an
epsilon edge into and out of each alternative) that the string runs through a
character at a time, keeping every state the pattern could be in, so many wildcards
against a long string stay polynomial. It stands alone over the landed core: no
other leaf's files, and nothing another leaf's absence would break.
