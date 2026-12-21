// Which command broke it? Looks for the step where a check goes from passing to failing by running the
// check in copies of earlier worlds. Real snapshots are tested, so nothing has to be replayed.

// steps: oldest first, each with a snapshot. test(step) -> true, false or null when it cannot tell.
export async function blame(steps, test, width = 2) {
  const known = new Map(),
    look = (is) =>
      Promise.all(
        is.filter((i) => !known.has(i)).map(async (i) => known.set(i, await test(steps[i]))),
      );
  let hi = steps.length - 1;
  if (hi < 1) return { reason: "there are no earlier steps" };
  await look([0, hi]);
  if (known.get(hi) !== false)
    return {
      reason: known.get(hi)
        ? "the check passes now, so nothing is broken"
        : "the check cannot run here",
    };
  // The oldest world may not have the files yet. Walk toward the present to find one that passes.
  let lo = 0;
  if (known.get(0) !== true) {
    lo = -1;
    for (let end = hi - 1; end > 0 && lo < 0; end -= width) {
      const is = Array.from({ length: width }, (_, k) => end - k).filter((i) => i > 0);
      await look(is);
      lo = is.find((i) => known.get(i) === true) ?? -1;
    }
    if (lo < 0) return { reason: "the check fails in every earlier step too", tested: known.size };
  }
  const unclear = new Set();
  while (true) {
    const open = Array.from({ length: hi - lo - 1 }, (_, k) => lo + 1 + k).filter(
      (i) => !unclear.has(i),
    );
    if (!open.length) break;
    const n = Math.min(width, open.length),
      is = Array.from({ length: n }, (_, k) => open[Math.floor(((k + 1) * open.length) / (n + 1))]);
    await look([...new Set(is)]);
    for (const i of new Set(is)) {
      if (i <= lo || i >= hi) continue;
      const v = known.get(i);
      if (v === true) lo = i;
      else if (v === false) {
        hi = i;
        break;
      } else unclear.add(i);
    }
  }
  return {
    good: steps[lo],
    bad: steps[hi],
    // steps in between that could not be tested leave more than one suspect
    between: steps.slice(lo + 1, hi),
    tested: known.size,
  };
}
