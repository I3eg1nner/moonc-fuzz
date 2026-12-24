///|
#derive(Eq, Debug)
pub(all) enum Observation {
  Value(String)
  Trap
  Incomplete
}

///|
pub(all) enum Expectation {
  Agreement
  Exact(String)
  ExpectTrap
  Alternatives(Array[String])
  References(Array[String])
}

///|
#derive(Eq, Debug)
pub(all) enum Verdict {
  Verified
  AgreementOnly
  ValueMismatch
  BackendMismatch
  ReferenceDisagreement
  Inconclusive
  SpecUnclear
}

///|
fn matches_any(value : String, models : Array[String]) -> Bool {
  for model in models {
    if value == model {
      return true
    }
  }
  false
}

///|
pub fn evaluate(
  expectation : Expectation,
  observations : Array[Observation],
) -> Verdict {
  if observations.is_empty() {
    return Inconclusive
  }
  if observations.contains(Incomplete) {
    return Inconclusive
  }
  match expectation {
    Alternatives(models) => if models.is_empty() { return Inconclusive }
    References(models) => {
      if models.is_empty() {
        return Inconclusive
      }
      let first = models[0]
      if models.any(fn(model) { model != first }) {
        return ReferenceDisagreement
      }
    }
    _ => ()
  }
  let first = observations[0]
  if observations.any(fn(observation) { observation != first }) {
    return BackendMismatch
  }
  match first {
    Incomplete => Inconclusive
    Trap =>
      match expectation {
        Agreement => Inconclusive
        ExpectTrap => Verified
        Exact(_) => ValueMismatch
        Alternatives(_) => ValueMismatch
        References(_) => ValueMismatch
      }
    Value(value) =>
      match expectation {
        Agreement =>
          if observations.length() < 2 || value.trim().is_empty() {
            Inconclusive
          } else {
            AgreementOnly
          }
        ExpectTrap => ValueMismatch
        Exact(expected) =>
          if value == expected {
            Verified
          } else {
            ValueMismatch
          }
        Alternatives(models) =>
          if !matches_any(value, models) {
            ValueMismatch
          } else if models.any(fn(model) { model != models[0] }) {
            SpecUnclear
          } else {
            Verified
          }
        References(models) =>
          if value == models[0] {
            Verified
          } else {
            ValueMismatch
          }
      }
  }
}
