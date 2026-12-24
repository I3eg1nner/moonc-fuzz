fn compute() -> String {
  let x = 0.1
  let y = 1.0e21
  let z = 1.0e-7
  let w = -0.0
  let values : Array[Double] = [x, y, z, w, 0.0 / 0.0, 1.0 / 0.0]
  let text = values.map(fn(v) { v.to_string() }).join("|")
  let bits = values.map(fn(v) {
    if v.is_nan() { "nan" } else { v.reinterpret_as_uint64().to_string(radix=16) }
  }).join("|")
  text + "\n" + bits
}
fn main { println(compute()) }
