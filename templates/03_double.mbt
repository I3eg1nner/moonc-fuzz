fn compute() -> String {
  let z = 0.0
  let nz = -0.0
  let inf = 1.0 / z
  let nan = z / z
  let values : Array[Double] = [z, nz, inf, nan, 0.1 + 0.2, 1.0 / 3.0]
  let text = values.map(fn(v) { v.to_string() }).join("|")
  let bits = values.map(fn(v) {
    if v.is_nan() { "nan" } else { v.reinterpret_as_uint64().to_string(radix=16) }
  }).join("|")
  text + "\n" + bits
}
fn main { println(compute()) }
