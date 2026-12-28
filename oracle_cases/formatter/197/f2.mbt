///|
trait X {
  fn xxx() -> Unit
}

///|
impl X for Int32 with fn xxx() {
  ()
}
// xxx

///|
impl X for Bool with fn xxx() {
  ()
}
