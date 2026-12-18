# L061-sprintf: sprintf

`sprintf(format, args)`, as OPA v1.23.0's `builtinSprintf` (`v1/topdown/strings.go`): each
argument is converted to a Go value and the format and arguments go to Go's `fmt.Sprintf`.
A number whose text has a fraction or an exponent becomes a float64, or its own text when
that overflows float64 (`2e308`); an integer text becomes an int64 when `util.Atoi64` reads
it and a `*big.Int` past that; a string is itself; every other value (null, boolean, array,
object, set) is its Rego text. So `sprintf("%s", [true])` is `"true"`, `sprintf("%d", [1.0])`
is `"%!d(float64=1)"`, and `sprintf("%v", [[1, "a"]])` is `"[1, \"a\"]"`.

The formatting is Go's fmt whole: flags `#0+- `, width and precision as numbers or `*`
arguments, explicit argument indexes `[n]` (only straight before the `*` or verb they index),
and the verbs `v t d b o O x X c q U e E f F g G s T p w %`, with fmt's own error text for a
bad verb, a missing or extra argument, a bad index, width or precision (`%!d(MISSING)`,
`%!(EXTRA int64=5)`, `%!(BADWIDTH)`). Floats format as strconv formats a double: exact
digits rounded half to even at a fixed precision, the shortest digits that read back as the
same double otherwise. `%s` width and precision count code points; `%x` of a string counts
bytes. `%q` quoting follows strconv's IsPrint tables. The one verb no case can pin down is
`%p` of a `*big.Int`, Go's real heap address; a fixed address stands in for it.

Operand errors are OPA's: `sprintf: operand 1 must be string but got <type>`, operand 2
likewise for the array; not strict, the call is undefined.
