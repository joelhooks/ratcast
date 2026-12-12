type Cue = Pick<
  VTTCue,
  | "align"
  | "endTime"
  | "line"
  | "position"
  | "region"
  | "size"
  | "startTime"
  | "text"
  | "vertical"
>;

const singleLine = (cue: Cue) =>
  cue.endTime > cue.startTime &&
  cue.endTime - cue.startTime <= 1.5 &&
  cue.line === "auto" &&
  cue.position === "auto" &&
  cue.align === "center" &&
  cue.size === 100 &&
  cue.vertical === "" &&
  !cue.region &&
  cue.text.length > 0 &&
  cue.text.length <= 42 &&
  !/[\n\r<>]/u.test(cue.text);

export const pairCaptions = <T extends Cue>(cues: readonly T[]) => {
  const pairs: [T, T][] = [];
  let previous: T | undefined;

  for (const current of cues) {
    if (
      previous &&
      current.startTime >= previous.endTime &&
      current.startTime - previous.endTime <= 0.12 &&
      (previous.endTime - previous.startTime < 1 ||
        current.endTime - current.startTime < 1) &&
      singleLine(previous) &&
      singleLine(current)
    ) {
      pairs.push([previous, current]);
      previous = undefined;
    } else {
      previous = current;
    }
  }

  return pairs;
};
