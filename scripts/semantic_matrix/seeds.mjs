function fnv1a32(text) {
  let hash = 0x811c9dc5;
  for (let index = 0; index < text.length; index += 1) {
    hash ^= text.charCodeAt(index);
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return hash >>> 0;
}

export function parseSeed(value, flag = '--seed') {
  const text = String(value);
  if (!/^(0|[1-9][0-9]*)$/.test(text)) throw new Error(`${flag} needs uint32: ${value}`);
  const number = Number(text);
  if (!Number.isSafeInteger(number) || number < 0 || number > 0xffffffff) {
    throw new Error(`${flag} out of uint32 range: ${value}`);
  }
  return number;
}

export function rotateSeed({
  date = new Date().toISOString().slice(0, 10),
  attempt = 0,
  salt = 'semantic-campaign',
  explicit = null,
} = {}) {
  if (explicit !== null && explicit !== undefined && explicit !== '') {
    const seed = parseSeed(explicit, '--explicit');
    return {
      seed,
      source: 'explicit',
      date,
      attempt,
      salt,
      replay: true,
      derivation: 'explicit seed used unchanged',
    };
  }
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) {
    throw new Error(`--date must be YYYY-MM-DD: ${date}`);
  }
  if (!/^(0|[1-9][0-9]*)$/.test(String(attempt))) {
    throw new Error(`--attempt must be nonnegative decimal: ${attempt}`);
  }
  const material = `${salt}:${date}:${attempt}`;
  const seed = fnv1a32(material);
  return {
    seed,
    source: 'rotated',
    date,
    attempt: Number(attempt),
    salt,
    replay: true,
    derivation: `FNV-1a-32("${material}")`,
    replayCommand: `node scripts/semantic_matrix/index.mjs seed --explicit ${seed} --date ${date} --attempt ${attempt} --salt ${salt}`,
  };
}
