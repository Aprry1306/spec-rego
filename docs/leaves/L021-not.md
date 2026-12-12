# L021-not: Negation: `not expr`, undefined as true

A negated literal holds exactly when the literal it negates has no environment: the
expression is false, or undefined, or a builtin error the query does not make strict.
That error is set aside per argument combination at the call itself, so one
combination's error never makes the negation hold while a later combination still
gives the literal an environment. A strict builtin error and every other error (a
nested rule's conflict, recursion) propagate. The negation binds nothing, so every
variable it reads must be bound by the body around it; a variable bound by a later
literal is read after that literal, as OPA's safety reordering gives it, and a
variable bound nowhere else is the unsafe-variable error. A wildcard inside the
negation is bound there and read nowhere. `not { … }` negates a whole body, read
existentially: a variable bound inside it, declared or unified there, is local to it.
`not.foo` is a ref whose head is the keyword, not a negation.

`src/lang/not.js` registers the literal syntax `not` and the node `Not`, stands in
front of a negated literal's evaluation, and registers `builtinCall` from
`src/core/definitions.js` in front of a call's, for the per-combination error above:
each combination is bound to variables fresh to that call, so a builtin nested in a
later argument cannot rebind an earlier one.
For the safety check it spells a body with its negated literals last when one reads a
variable a later literal binds (`src/core/respell.js`), and puts the program's own
bodies in that order once the compile stages pass. The query's body keeps its written
order, which its result expressions are read in: a negated query literal that needs
the reorder stands as `true` under its own text and is checked after the query's last
literal, under the environment the whole query bound.
