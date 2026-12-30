// Cuts are half-open intervals in source frames. The spine is a separate,
// continuous clock in project frames. No rounded decimal seconds in XML.
export const seconds = (frames, rate) => frames * rate.den / rate.num;
export const framesAt = (time, rate) => Math.round(time * rate.num / rate.den);

export function threeShotPlan(shots) {
  const first = shots[0].rate;
  // A high-speed source still plays at real speed on a standard timeline.
  const rate = first.num / first.den > 60 ? { num: first.num / 2, den: first.den } : first;
  let total = 0;
  const edits = shots.map(({ rate: source, start, end, frames }) => {
    const offset = total;
    const convert = (count) => count * source.den * rate.num / (source.num * rate.den);
    const available = Math.floor(convert(frames - start));
    const duration = Math.min(available, Math.max(1, Math.round(convert(end - start))));
    total += duration;
    return { offset, duration };
  });
  return { rate, edits, total };
}
