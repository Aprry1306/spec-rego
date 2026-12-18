// L061-sprintf: the printer state and its padding, as Go's fmt keeps them (fmt/print.go pp, fmt/format.go fmt).
// A printer is {out, f, ...}: `out` the pieces written so far, `f` the flags of the directive being printed: wid and
// prec with their *Present switches, and the flags minus, plus, sharp, space, zero, plusV and sharpV. Widths count
// code points (Go counts runes of the UTF-8 text).
//
// The behaviour follows Go's fmt and strconv packages (Copyright The Go Authors, BSD-style licence), written anew in
// JavaScript over this program's values.

/** The flags of a fresh directive (fmt.clearflags). */
export function clearFlags() {
  return {
    wid: 0, widPresent: false, prec: 0, precPresent: false,
    minus: false, plus: false, sharp: false, space: false, zero: false, plusV: false, sharpV: false,
  };
}

/** The number of code points of `s`. */
export function runeCount(s) {
  let n = 0;
  for (let i = 0; i < s.length; i += 1) {
    const c = s.charCodeAt(i);
    if (c < 0xd800 || c > 0xdbff) n += 1;
  }
  return n;
}

/** fmt.writePadding: `n` bytes of padding, zeros when the zero flag is set (zero padding is left only). */
export function writePadding(p, n) {
  if (n <= 0) return;
  p.out.push((p.f.zero && !p.f.minus ? '0' : ' ').repeat(n));
}

/** fmt.pad: `s` padded to the width, on the left or (minus) on the right. */
export function pad(p, s) {
  const f = p.f;
  if (!f.widPresent || f.wid === 0) {
    p.out.push(s);
    return;
  }
  const width = f.wid - runeCount(s);
  if (f.minus) {
    p.out.push(s);
    writePadding(p, width);
  } else {
    writePadding(p, width);
    p.out.push(s);
  }
}

/** `pad` with the zero flag off for the call, as fmt pads what it has already zero-filled itself. */
export function padNoZero(p, s) {
  const zero = p.f.zero;
  p.f.zero = false;
  pad(p, s);
  p.f.zero = zero;
}
