///|
fn main {
  let direct : Float = 9007199791611905
  let converted = @float.Float::from_uint64(9007199791611905UL)
  println(direct.reinterpret_as_uint())
  println(converted.reinterpret_as_uint())
  println(direct == converted)
}
