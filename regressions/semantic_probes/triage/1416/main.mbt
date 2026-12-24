fn bound(n : Int) -> Int {
  let m = n % 5
  if m < 0 { -m } else { m }
}

fn run(b : Bool, n : Int) -> Int {
  if (if b && b { true || b } else { b && true }) {
    let mut acc = 0
    let mut i = 0
    let limit = bound(n)
    while i < limit {
      acc = i
      i += 1
    }
    acc
  } else {
    2
  }
}

fn main {
  println(run(false, 1))
}
