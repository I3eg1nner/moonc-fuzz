///|
trait Price {
  fn cents(Self) -> Int32
}

///|
struct UnitPrice {
  cents_per_item : Int32
  count : Int32
}

///|
struct Discount {
  amount : Int32
}

///|
impl Price for UnitPrice with fn cents(self) {
  self.cents_per_item * self.count
}

///|
impl Price for Discount with fn cents(self) {
  -self.amount
}

///|
fn[T : Price] subtotal(item : T, copies : Int32) -> Int32 {
  item.cents() * copies
}

///|
test "generic dispatch uses the implementation for each concrete receiver" {
  let order = UnitPrice::{ cents_per_item: 7, count: 3, }
  let voucher = Discount::{ amount: 5, }
  assert_eq(subtotal(order, 2), 42)
  assert_eq(subtotal(voucher, 2), -10)
}

///|
test "mixed trait objects retain receiver data after reordering" {
  let items : Array[&Price] = [
    UnitPrice::{ cents_per_item: 7, count: 3, },
    Discount::{ amount: 5, },
    UnitPrice::{ cents_per_item: 8, count: 2, },
  ]
  let first = items[0]
  items[0] = items[1]
  items[1] = first
  let mut total = 0
  for item in items {
    total = 10 * total + item.cents()
  }
  assert_eq(total, -274)
}

///|
fn[A, B] transform(x : Result[A, String], f : (A) -> B) -> Result[B, String] {
  match x {
    Ok(v) => Ok(f(v))
    Err(e) => Err(e)
  }
}

///|
test "generic transformation preserves an error without calling the callback" {
  let mut calls = 0
  let render = fn(v : Int32) {
    calls += 1
    v.to_string()
  }
  let result = transform(Err("missing"), render)
  assert_true(result is Err("missing"))
  assert_eq(calls, 0)
  assert_true(transform(Ok(17), render) is Ok("17"))
  assert_eq(calls, 1)
}

///|
enum Entry[T] {
  Missing
  Present(T)
}

///|
fn describe(entry : Entry[Int32?]) -> Int32 {
  match entry {
    Present(Some(n)) if n > 0 => n
    Present(Some(n)) => n - 1
    Present(None) => -100
    Missing => -200
  }
}

///|
test "guard fallback preserves payload and distinguishes nested absence" {
  assert_eq(describe(Present(Some(9))), 9)
  assert_eq(describe(Present(Some(-6))), -7)
  assert_eq(describe(Present(Some(0))), -1)
  assert_eq(describe(Present(None)), -100)
  assert_eq(describe(Missing), -200)
}

///|
test "a match subject with effects is evaluated once across failed guards" {
  let mut reads = 0
  let read = fn() {
    reads += 1
    Some(3)
  }
  let result = match read() {
    Some(x) if x > 5 => x
    Some(x) if x < 0 => -x
    Some(x) => 2 * x
    None => 0
  }
  assert_eq(result, 6)
  assert_eq(reads, 1)
}
