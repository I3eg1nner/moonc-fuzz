///|
test "incomplete evidence takes precedence, even over a disagreement" {
  let a = @semantic.Value("a")
  let b = @semantic.Value("b")
  let conflict = @semantic.References(["a", "b"])
  assert_true(
    @semantic.evaluate(conflict, [a, b, @semantic.Incomplete])
    is @semantic.Inconclusive,
  )
  assert_true(
    @semantic.evaluate(conflict, [b, a]) is @semantic.ReferenceDisagreement,
  )
  assert_true(
    @semantic.evaluate(@semantic.Exact("a"), []) is @semantic.Inconclusive,
  )
  assert_true(
    @semantic.evaluate(@semantic.References([]), [a]) is @semantic.Inconclusive,
  )
  assert_true(
    @semantic.evaluate(@semantic.Alternatives([]), [a])
    is @semantic.Inconclusive,
  )
}

///|
test "backend disagreement is independent of order or expectation" {
  let a = @semantic.Value("a")
  let b = @semantic.Value("b")
  for
    e in [
      @semantic.Agreement,
      @semantic.Exact("a"),
      @semantic.References(["a", "a"]),
      @semantic.ExpectTrap,
      @semantic.Alternatives(["a", "b"]),
    ] {
    for
      obs in [
        [a, b],
        [b, a],
        [a, a, b],
        [a, @semantic.Trap],
        [@semantic.Trap, a],
      ] {
      assert_true(@semantic.evaluate(e, obs) is @semantic.BackendMismatch)
    }
  }
}

///|
test "identical output can still be wrong" {
  let v = @semantic.Value("7")
  let blank = @semantic.Value("")
  assert_true(
    @semantic.evaluate(@semantic.Agreement, [v, v]) is @semantic.AgreementOnly,
  )
  assert_true(
    @semantic.evaluate(@semantic.Agreement, [v]) is @semantic.Inconclusive,
  )
  assert_true(
    @semantic.evaluate(@semantic.Agreement, [blank, blank])
    is @semantic.Inconclusive,
  )
  assert_true(
    @semantic.evaluate(@semantic.Exact(""), [blank]) is @semantic.Verified,
  )
  assert_true(
    @semantic.evaluate(@semantic.Exact("7\n"), [v, v])
    is @semantic.ValueMismatch,
  )
  assert_true(
    @semantic.evaluate(@semantic.References(["8", "8"]), [v, v])
    is @semantic.ValueMismatch,
  )
  assert_true(
    @semantic.evaluate(@semantic.References(["7", "7"]), [v, v])
    is @semantic.Verified,
  )
}

///|
test "traps require an explicit expectation" {
  let traps = [@semantic.Trap, @semantic.Trap]
  assert_true(
    @semantic.evaluate(@semantic.Agreement, traps) is @semantic.Inconclusive,
  )
  assert_true(
    @semantic.evaluate(@semantic.ExpectTrap, traps) is @semantic.Verified,
  )
  assert_true(
    @semantic.evaluate(@semantic.Exact("trap"), traps)
    is @semantic.ValueMismatch,
  )
  assert_true(
    @semantic.evaluate(@semantic.ExpectTrap, [@semantic.Value("trap")])
    is @semantic.ValueMismatch,
  )
}

///|
test "two rounding interpretations differ from two disagreeing references" {
  let models = ["0x5A000001", "0x5A000000"]
  for model in models {
    let obs = [@semantic.Value(model)]
    assert_true(
      @semantic.evaluate(@semantic.Alternatives(models), obs)
      is @semantic.SpecUnclear,
    )
    assert_true(
      @semantic.evaluate(@semantic.References(models), obs)
      is @semantic.ReferenceDisagreement,
    )
    assert_true(
      @semantic.evaluate(@semantic.Alternatives([model, model]), obs)
      is @semantic.Verified,
    )
  }
  assert_true(
    @semantic.evaluate(@semantic.Alternatives(models), [
      @semantic.Value("0x5A000002"),
    ])
    is @semantic.ValueMismatch,
  )
}
