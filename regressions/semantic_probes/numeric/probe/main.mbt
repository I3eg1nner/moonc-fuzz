///|
/// Emit one ASCII record: `R <id> <payload>`.
fn emit(id : String, payload : String) -> Unit {
  println("R " + id + " " + payload)
}

///|
fn bin_op_name(op : Int32) -> String {
  match op {
    0 => "add"
    1 => "sub"
    2 => "mul"
    3 => "div"
    4 => "mod"
    _ => "mod_method"
  }
}

///|
fn unary_op_name(op : Int32) -> String {
  match op {
    0 => "sqrt"
    1 => "trunc"
    2 => "floor"
    3 => "ceil"
    4 => "round"
    5 => "abs"
    _ => "neg"
  }
}

///|
fn chain_kind_name(kind : Int32) -> String {
  match kind {
    0 => "mul_add"
    1 => "add_mul"
    2 => "sub_div"
    _ => "div_mul"
  }
}

///|
fn int_to_float_op_name(op : Int32) -> String {
  match op {
    0 => "i32_to_f32"
    1 => "u32_to_f32"
    2 => "i64_to_f32"
    3 => "u64_to_f32"
    4 => "i32_to_f64"
    5 => "u32_to_f64"
    6 => "i64_to_f64"
    _ => "u64_to_f64"
  }
}

///|
fn float_to_int_target_name(op : Int32) -> String {
  match op {
    0 => "i32"
    1 => "u32"
    2 => "i64"
    _ => "u64"
  }
}

///|
fn math_op_name(op : Int32) -> String {
  match op {
    0 => "sin"
    1 => "cos"
    2 => "tan"
    3 => "exp"
    4 => "ln"
    5 => "ln_1p"
    6 => "expm1"
    7 => "pow"
    8 => "hypot"
    9 => "cbrt"
    10 => "sinh"
    11 => "cosh"
    12 => "tanh"
    13 => "asin"
    14 => "acos"
    15 => "atan"
    16 => "atan2"
    17 => "log2"
    _ => "log10"
  }
}

///|
fn observe_f32_bin() -> Unit {
  for i in 0..<f32_bin_cases.length() {
    let (op, a_bits, b_bits) = f32_bin_cases[i]
    let a = Float::reinterpret_from_uint(a_bits)
    let b = Float::reinterpret_from_uint(b_bits)
    let r : Float = match op {
      0 => a + b
      1 => a - b
      2 => a * b
      3 => a / b
      4 => a % b
      _ => a.mod(b)
    }
    emit(
      "f32." + bin_op_name(op) + "." + i.to_string(),
      r.reinterpret_as_uint().to_string(radix=16),
    )
  }
}

///|
fn observe_f64_bin() -> Unit {
  for i in 0..<f64_bin_cases.length() {
    let (op, a_bits, b_bits) = f64_bin_cases[i]
    let a = a_bits.reinterpret_as_double()
    let b = b_bits.reinterpret_as_double()
    let r : Double = match op {
      0 => a + b
      1 => a - b
      2 => a * b
      3 => a / b
      4 => a % b
      _ => a.mod(b)
    }
    emit(
      "f64." + bin_op_name(op) + "." + i.to_string(),
      r.reinterpret_as_uint64().to_string(radix=16),
    )
  }
}

///|
fn observe_f32_unary() -> Unit {
  for i in 0..<f32_unary_cases.length() {
    let (op, bits) = f32_unary_cases[i]
    let a = Float::reinterpret_from_uint(bits)
    let r : Float = match op {
      0 => a.sqrt()
      1 => a.trunc()
      2 => a.floor()
      3 => a.ceil()
      4 => a.round()
      5 => a.abs()
      _ => -a
    }
    emit(
      "f32." + unary_op_name(op) + "." + i.to_string(),
      r.reinterpret_as_uint().to_string(radix=16),
    )
  }
}

///|
fn observe_f64_unary() -> Unit {
  for i in 0..<f64_unary_cases.length() {
    let (op, bits) = f64_unary_cases[i]
    let a = bits.reinterpret_as_double()
    let r : Double = match op {
      0 => a.sqrt()
      1 => a.trunc()
      2 => a.floor()
      3 => a.ceil()
      4 => a.round()
      5 => a.abs()
      _ => -a
    }
    emit(
      "f64." + unary_op_name(op) + "." + i.to_string(),
      r.reinterpret_as_uint64().to_string(radix=16),
    )
  }
}

///|
fn observe_f32_chain() -> Unit {
  for i in 0..<f32_chain_cases.length() {
    let (kind, a_bits, b_bits, c_bits) = f32_chain_cases[i]
    let a = Float::reinterpret_from_uint(a_bits)
    let b = Float::reinterpret_from_uint(b_bits)
    let c = Float::reinterpret_from_uint(c_bits)
    let r : Float = match kind {
      0 => a * b + c
      1 => (a + b) * c
      2 => (a - b) / c
      _ => a / b * c
    }
    emit(
      "f32.chain." + chain_kind_name(kind) + "." + i.to_string(),
      r.reinterpret_as_uint().to_string(radix=16),
    )
  }
}

///|
fn observe_f64_chain() -> Unit {
  for i in 0..<f64_chain_cases.length() {
    let (kind, a_bits, b_bits, c_bits) = f64_chain_cases[i]
    let a = a_bits.reinterpret_as_double()
    let b = b_bits.reinterpret_as_double()
    let c = c_bits.reinterpret_as_double()
    let r : Double = match kind {
      0 => a * b + c
      1 => (a + b) * c
      2 => (a - b) / c
      _ => a / b * c
    }
    emit(
      "f64.chain." + chain_kind_name(kind) + "." + i.to_string(),
      r.reinterpret_as_uint64().to_string(radix=16),
    )
  }
}

///|
fn observe_conversions() -> Unit {
  for i in 0..<f32_to_f64_cases.length() {
    let f = Float::reinterpret_from_uint(f32_to_f64_cases[i])
    emit(
      "conv.f32_to_f64." + i.to_string(),
      f.to_double().reinterpret_as_uint64().to_string(radix=16),
    )
  }
  for i in 0..<f64_to_f32_cases.length() {
    let f = Float::from_double(f64_to_f32_cases[i].reinterpret_as_double())
    emit(
      "conv.f64_to_f32." + i.to_string(),
      f.reinterpret_as_uint().to_string(radix=16),
    )
  }
  for i in 0..<f32_roundtrip_cases.length() {
    let f0 = Float::reinterpret_from_uint(f32_roundtrip_cases[i])
    let f1 = Float::from_double(f0.to_double())
    emit(
      "conv.f32_roundtrip." + i.to_string(),
      f1.reinterpret_as_uint().to_string(radix=16),
    )
  }
  for i in 0..<int_to_float_cases.length() {
    let (op, bits) = int_to_float_cases[i]
    let out : String = match op {
      0 => {
        let v = bits.to_uint().reinterpret_as_int()
        Float::from_int(v).reinterpret_as_uint().to_string(radix=16)
      }
      1 => {
        let v = bits.to_uint()
        Float::from_uint(v).reinterpret_as_uint().to_string(radix=16)
      }
      2 => {
        let v = bits.reinterpret_as_int64()
        Float::from_int64(v).reinterpret_as_uint().to_string(radix=16)
      }
      3 => {
        Float::from_uint64(bits).reinterpret_as_uint().to_string(radix=16)
      }
      4 => {
        let v = bits.to_uint().reinterpret_as_int()
        v.to_double().reinterpret_as_uint64().to_string(radix=16)
      }
      5 => {
        let v = bits.to_uint()
        v.to_double().reinterpret_as_uint64().to_string(radix=16)
      }
      6 => {
        let v = bits.reinterpret_as_int64()
        v.to_double().reinterpret_as_uint64().to_string(radix=16)
      }
      _ => {
        bits.to_double().reinterpret_as_uint64().to_string(radix=16)
      }
    }
    emit(
      "conv." + int_to_float_op_name(op) + "." + i.to_string(),
      out,
    )
  }
  for i in 0..<f32_to_int_cases.length() {
    let (op, bits) = f32_to_int_cases[i]
    let a = Float::reinterpret_from_uint(bits)
    let out : String = match op {
      0 => a.to_int().to_string()
      1 => a.to_uint().to_string()
      2 => a.to_int64().to_string()
      _ => a.to_uint64().to_string()
    }
    emit(
      "conv.f32_to_" + float_to_int_target_name(op) + "." + i.to_string(),
      out,
    )
  }
  for i in 0..<f64_to_int_cases.length() {
    let (op, bits) = f64_to_int_cases[i]
    let a = bits.reinterpret_as_double()
    let out : String = match op {
      0 => a.to_int().to_string()
      1 => a.to_uint().to_string()
      2 => a.to_int64().to_string()
      _ => a.to_uint64().to_string()
    }
    emit(
      "conv.f64_to_" + float_to_int_target_name(op) + "." + i.to_string(),
      out,
    )
  }
}

///|
fn eval_math_double(op : Int32, a : Double, b : Double) -> Double {
  match op {
    0 => @math.sin(a)
    1 => @math.cos(a)
    2 => @math.tan(a)
    3 => @math.exp(a)
    4 => @math.ln(a)
    5 => @math.ln_1p(a)
    6 => @math.expm1(a)
    7 => @math.pow(a, b)
    8 => @math.hypot(a, b)
    9 => @math.cbrt(a)
    10 => @math.sinh(a)
    11 => @math.cosh(a)
    12 => @math.tanh(a)
    13 => @math.asin(a)
    14 => @math.acos(a)
    15 => @math.atan(a)
    16 => @math.atan2(a, b)
    17 => @math.log2(a)
    _ => @math.log10(a)
  }
}

///|
fn eval_math_float(op : Int32, a : Float, b : Float) -> Float {
  match op {
    0 => @math.sinf(a)
    1 => @math.cosf(a)
    2 => @math.tanf(a)
    3 => @math.expf(a)
    4 => @math.lnf(a)
    5 => @math.ln_1pf(a)
    6 => @math.expm1f(a)
    7 => @math.powf(a, b)
    8 => @math.hypotf(a, b)
    9 => @math.cbrtf(a)
    10 => @math.sinhf(a)
    11 => @math.coshf(a)
    12 => @math.tanhf(a)
    13 => @math.asinf(a)
    14 => @math.acosf(a)
    15 => @math.atanf(a)
    16 => @math.atan2f(a, b)
    _ => a
  }
}

///|
fn observe_math() -> Unit {
  for i in 0..<math_double_cases.length() {
    let (op, a_bits, b_bits) = math_double_cases[i]
    let a = a_bits.reinterpret_as_double()
    let b = b_bits.reinterpret_as_double()
    let r = eval_math_double(op, a, b)
    emit(
      "math.double." + math_op_name(op) + "." + i.to_string(),
      r.reinterpret_as_uint64().to_string(radix=16),
    )
  }
  for i in 0..<math_float_cases.length() {
    let (op, a_bits, b_bits) = math_float_cases[i]
    let a = Float::reinterpret_from_uint(a_bits)
    let b = Float::reinterpret_from_uint(b_bits)
    let r = eval_math_float(op, a, b)
    emit(
      "math.float." + math_op_name(op) + "." + i.to_string(),
      r.reinterpret_as_uint().to_string(radix=16),
    )
  }
}

///|
fn main {
  observe_f32_bin()
  observe_f64_bin()
  observe_f32_unary()
  observe_f64_unary()
  observe_f32_chain()
  observe_f64_chain()
  observe_conversions()
  observe_math()
}
