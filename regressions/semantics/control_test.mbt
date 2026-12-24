///|
suberror Rejection {
  Rejected(Int32)
}

///|
fn reserve(amount : Int32, log : Array[String]) -> Int32 raise Rejection {
  defer log.push("close")
  log.push("open")
  defer log.push("release")
  if amount < 0 {
    raise Rejected(amount)
  }
  if amount == 0 {
    return 0
  }
  log.push("commit")
  amount + 2
}

///|
test "deferred actions run in reverse order before the caller resumes" {
  let log : Array[String] = []
  let result = reserve(5, log)
  log.push("done")
  assert_eq(result, 7)
  assert_eq(log.join(","), "open,commit,release,close,done")
}

///|
test "early return still releases resources" {
  let log : Array[String] = []
  assert_eq(reserve(0, log), 0)
  assert_eq(log.join(","), "open,release,close")
}

///|
test "typed catch receives the payload after deferred actions" {
  let log : Array[String] = []
  let result = reserve(-3, log) catch {
    Rejected(amount) => {
      log.push("caught")
      amount
    }
  }
  assert_eq(result, -3)
  assert_eq(log.join(","), "open,release,close,caught")
}

///|
fn[T] with_cleanup(
  log : Array[String],
  work : () -> T raise Rejection,
) -> T raise Rejection {
  defer log.push("outer")
  work()
}

///|
test "error propagation unwinds a generic callback before its caller" {
  let log : Array[String] = []
  let result = with_cleanup(log, () => reserve(-8, log)) catch {
    Rejected(x) => -x
  }
  assert_eq(result, 8)
  assert_eq(log.join(","), "open,release,close,outer")
}

///|
test "continue and break both leave their iteration scope" {
  let log : Array[Int32] = []
  for i in 1..<=5 {
    defer log.push(-i)
    if i == 2 {
      continue
    }
    if i == 4 {
      break
    }
    log.push(i)
  }
  assert_eq(log.map(x => x.to_string()).join(","), "1,-1,-2,3,-3,-4")
}
