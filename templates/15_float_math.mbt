fn compute() -> String {
  let a = 2.0
  let b = 0.5
  let values : Array[Double] = [a.sqrt(), b.floor(), (1.5).ceil(), (-1.5).floor()]
  let text = values.map(fn(v) { v.to_string() }).join("|")
  let bits = values.map(fn(v) {
    if v.is_nan() { "nan" } else { v.reinterpret_as_uint64().to_string(radix=16) }
  }).join("|")
  text + "\n" + bits
}
fn main { println(compute()) }
