#derive(Eq)
struct P { x : Int; y : Int }
fn compute() -> String {
  let p = { x: 1, y: -2 }
  let q = { x: 3, y: 4 }
  "\{p.x}|\{p.y}|\{p == q}"
}
fn main { println(compute()) }
