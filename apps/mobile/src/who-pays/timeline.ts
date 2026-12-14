const DUCK = 160; // the cat's ears go down first
const TOSS = 420;
const LAST_IN = 1300; // however many fish there are
const SHAKE = 720;
const PAUSE = 80;
const UP = 420;
const FLAP = 560;

/** When each part of the draw happens, in milliseconds from the start, for this many fish. */
export function drawTimeline(fish: number) {
  const gap = fish > 1 ? Math.min(200, (LAST_IN - TOSS - DUCK) / (fish - 1)) : 0;
  const tossAt = Array.from({ length: fish }, (_, i) => DUCK + i * gap);
  const shakeAt = DUCK + Math.max(0, fish - 1) * gap + TOSS;
  const earsAt: [number, number] = [shakeAt + 200, shakeAt + 520];
  const upAt = shakeAt + SHAKE + PAUSE;
  const flapAt = upAt + UP;
  return { duck: DUCK, tossAt, toss: TOSS, shakeAt, shake: SHAKE, earsAt, upAt, flapAt, doneAt: flapAt + FLAP };
}
