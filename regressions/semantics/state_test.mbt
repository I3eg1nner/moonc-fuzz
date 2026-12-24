///|
fn account(initial : Int32) -> ((Int32) -> Unit, () -> Int32) {
  let mut balance = initial
  let credit = fn(amount : Int32) { balance += amount }
  let read = fn() { balance }
  (credit, read)
}

///|
test "two closures share their account but separate accounts stay independent" {
  let (credit, read) = account(12)
  let (other_credit, other_read) = account(30)
  credit(5)
  other_credit(-4)
  credit(-3)
  assert_eq(read(), 14)
  assert_eq(other_read(), 26)
}

///|
test "rebinding a variable does not redirect a previously captured reference" {
  let mut current = [10]
  let original = current
  let read_current = fn() { current[0] }
  let read_original = fn() { original[0] }
  current = [25]
  original[0] += 4
  assert_eq(read_current(), 25)
  assert_eq(read_original(), 14)
}

///|
test "a returned callback retains its own argument and a shared total" {
  let mut total = 1
  let make = fn(step : Int32) {
    fn() {
      total += step
      total
    }
  }
  let up = make(3)
  let down = make(-2)
  assert_eq(up(), 4)
  assert_eq(down(), 2)
  assert_eq(up(), 5)
  assert_eq(total, 5)
}

///|
test "short circuit operators suppress side effects on the unused side" {
  let mut calls = 0
  let record = fn(answer : Bool) {
    calls += 1
    answer
  }
  assert_true(record(true) || record(false))
  assert_false(record(false) && record(true))
  assert_eq(calls, 2)
  assert_true(record(false) || record(true))
  assert_eq(calls, 4)
}

///|
test "a view follows writes to the original array" {
  let items = [3, 5, 7, 11]
  let middle = items[1:3]
  items[2] = 13
  assert_eq(middle.length(), 2)
  assert_eq(middle[0], 5)
  assert_eq(middle[1], 13)
}
