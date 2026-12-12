# L018-ref-heads: general ref heads

A ref rule set sits at the ground prefix of its heads (`p.q` for `p.q[x].r := v`) and
defines the object under it. Each definition, for every environment of its body and
every value of its head terms, defines one nested path: a whole value at its end, `true`
for a head with no value, or, for `contains`, one element of the set there. Head terms
are read as OPA rewrites them, the dynamic ones (a ref, a call) first, so a variable a
head ref binds (`p[input.xs[i]].r := i`, `p[q].r contains input.o[q]`) is bound for the
rest of the head. A definition whose body never holds, or whose head terms are undefined
under every body environment, defines nothing; a ref rule set that defines nothing is
`{}`. The documents under the rule set merge into the same object: a child partial set
unions with a set leaf, a child partial object or ref head merges key by key, an
intermediate node's extent merges, and a complete rule's whole value stands only when
everything defined under it is already in it, exactly. Two definitions that disagree at
one path — different values, a set against an object, a key injected into a whole
object — are the `eval_conflict_error` `object keys must be unique`. A partial-object
rule at the same ground prefix (`p[y] := 2` beside `p[x].r := 1`) defines the same
object and merges with it; a set, a complete rule or a function at that prefix is still
the conflicting-rules compile error. The value is whole: reading any part of it computes
it, a conflict anywhere in it included. A builtin error in a definition is set aside,
the entries it already gave standing and the rest of that definition left, unless the
query makes it strict; a nested conflict, recursion and a strict builtin error
propagate.

A keyword right before `.` is a name, not the keyword: `else.foo contains "a"`,
`true.foo == 1` and `foo.else` all head or read refs, while `else := 1`,
`default p := 1` and a bare `true` keep the keyword. The reading is made once a syntax
parse function is reached for the source (the registry re-marks such a word an identifier
in the token list). A term reaches one at a terminator keyword after it
(`src/core/syntax.js`), so every keyword rule after a rule whose value or key is a term
heads its ref: `p := 1`, `p contains "a"` or `default p := 1`, then `else.foo := 2`,
`if.foo := 2`, `default.foo := 2` or `import.foo := 2`, in `:=`, `contains` and function
form alike, and the keyword itself after such a term is never swallowed
(`p := 1 if { true } else := 2` keeps its body and its chain). What still fails to parse
is exactly what no term or syntax entry precedes: a `default.foo` or `import.foo` rule
standing first in its module (the other thirteen keywords head their ref there) or after
an import, and an `as.foo` rule after an import with no alias, where the parser core's
import, default and alias dispatch decides before the reading can run. No reading this
leaf owns can run earlier: the public API hands each module's source straight to the
parser core and a parse error leaves before the compiler (and with it any core hook)
runs, no syntax entry is looked up before that dispatch, and the one core function the
dispatch itself consults, `tokenKey`, is shown the keyword token alone — the same
token, in the same calls, for `default.foo := 2` as for `default p := 1` — so nothing
in this leaf's files or in `src/core/**` can tell the name from the keyword there.
Those three positions are the parser core's to read, and until it does they are a
`rego_parse_error` where OPA reads a ref.

`src/lang/ref-heads.js` registers the rule kind `ref`: `value(ruleSet, ctx)`, the whole
object, kept in the context's cache, and `prepare(program)`, which reads a
partial-object rule beside a general ref head as the ref head it is before the rule tree
is built (`src/core/compile.js` runs every landed leaf's preparation). The trie of
defined paths and its merge are in `src/lang/ref-heads/trie.js`; the expression literal
no leaf owns and the scalar-keyword ref of a term (`p := true.foo`) are read in
`src/lang/ref-heads/keyword.js`, registered as the registry's literal fallback and the
infix entry of `.`. This leaf stands in front of a ref evaluation and teaches the
context's cache to answer a ref rule set, which the evaluation core otherwise refuses
as this leaf's stub. It touches no other leaf's files and registers nothing another
leaf's absence would break: beside the partial-object, else and not leaves it composes
through the same cache, and without them it stands alone.
