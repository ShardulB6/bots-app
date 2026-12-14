export const BOT_EYE_COLOR = "#141122";

interface Pose {
  x?: number;
  y?: number;
  angle?: number;
  scale?: number;
  scaleX?: number;
  scaleY?: number;
}

function frames(poses: Record<number, Pose>) {
  return Object.entries(poses).map(([percent, pose]) => ({
    offset: Number(percent) / 100,
    x: pose.x ?? 0,
    y: pose.y ?? 0,
    angle: pose.angle ?? 0,
    scaleX: pose.scaleX ?? pose.scale ?? 1,
    scaleY: pose.scaleY ?? pose.scale ?? 1,
  }));
}

export type SpriteMotion = ReturnType<typeof frames>;

function gaze(poses: Record<number, Pose>) {
  return frames({ 0: {}, ...poses, 89: {}, 93: { scaleY: 0.12 }, 97: {}, 100: {} });
}

const sprites = [
  {
    name: "Pop",
    color: "#ff5126",
    path: "M42.48 5.76Q44.77 0.27 48.16 5.16L55.17 15.28Q56.86 17.72 59.40 16.18L69.92 9.79Q75.00 6.70 74.87 12.64L74.59 24.95Q74.52 27.92 77.49 28.16L89.75 29.17Q95.68 29.66 92.08 34.39L84.62 44.19Q82.82 46.55 85.07 48.49L94.40 56.52Q98.91 60.40 93.22 62.10L81.42 65.65Q78.58 66.50 79.26 69.39L82.09 81.37Q83.46 87.16 77.85 85.19L66.23 81.13Q63.42 80.15 62.27 82.89L57.52 94.24Q55.23 99.73 51.84 94.84L44.83 84.72Q43.14 82.28 40.60 83.82L30.08 90.21Q25.00 93.30 25.13 87.36L25.41 75.05Q25.48 72.08 22.51 71.84L10.25 70.83Q4.32 70.34 7.92 65.61L15.38 55.81Q17.18 53.45 14.93 51.51L5.60 43.48Q1.09 39.60 6.78 37.90L18.58 34.35Q21.42 33.50 20.74 30.61L17.91 18.63Q16.54 12.84 22.15 14.81L33.77 18.87Q36.58 19.85 37.73 17.11Z",
    rotation: 0,
    eyes: "translate(55 48) rotate(-7)",
    eyeOrigin: "55% 48%",
    duration: 2400,
    keepFaceUpright: true,
    motion: frames({
      0: {},
      13: { angle: 41, scale: 0.94 },
      21: { angle: 36 },
      38: { angle: 77, scale: 0.94 },
      46: { angle: 72 },
      63: { angle: 113, scale: 0.94 },
      71: { angle: 108 },
      88: { angle: 149, scale: 0.94 },
      96: { angle: 144 },
      100: { angle: 144 },
    }),
    gaze: gaze({
      20: { x: -10, y: 3, angle: 8 },
      38: { x: -10, y: 3, angle: 8 },
      60: { y: -3, angle: -4 },
      82: { y: -3, angle: -4 },
    }),
  },
  {
    name: "Loop",
    color: "#b1ed09",
    path: "M6 72V52a44 44 0 0 1 88 0v20a17 17 0 0 1-34 0v-4a10 10 0 0 0-20 0v4a17 17 0 0 1-34 0Z",
    rotation: 0,
    eyes: "translate(49 35) rotate(0)",
    eyeOrigin: "49% 35%",
    duration: 1760,
    keepFaceUpright: false,
    motion: frames({
      0: {},
      8: { y: 5, scaleX: 1.06, scaleY: 0.9 },
      19: { x: -3, y: -9, angle: -9, scaleX: 0.95, scaleY: 1.07 },
      25: { x: -4, y: -12, angle: -12 },
      37: { x: -3, y: 5, angle: -4, scaleX: 1.07, scaleY: 0.88 },
      50: {},
      58: { y: 5, scaleX: 1.06, scaleY: 0.9 },
      69: { x: 3, y: -9, angle: 9, scaleX: 0.95, scaleY: 1.07 },
      75: { x: 4, y: -12, angle: 12 },
      87: { x: 3, y: 5, angle: 4, scaleX: 1.07, scaleY: 0.88 },
      100: {},
    }),
    gaze: gaze({
      15: { x: -5, y: -2 },
      30: { x: -5, y: -2 },
      46: {},
      65: { x: 5, y: -2 },
      80: { x: 5, y: -2 },
    }),
  },
  {
    name: "Bloom",
    color: "#ff54ba",
    path: "M50 16C76 -10 110 24 84 50C110 76 76 110 50 84C24 110 -10 76 16 50C-10 24 24 -10 50 16Z",
    rotation: 0,
    eyes: "translate(44 48) rotate(9)",
    eyeOrigin: "44% 48%",
    duration: 2800,
    keepFaceUpright: true,
    motion: frames({
      0: {},
      23: { angle: 26, scale: 0.92 },
      42: { angle: 4, scale: 1.04 },
      63: { angle: -26, scale: 0.92 },
      84: { angle: -4, scale: 1.04 },
      100: {},
    }),
    gaze: gaze({
      26: { x: 11, y: -2, angle: -16 },
      55: { x: 6, y: 6, angle: -9 },
      80: { x: -1, y: 2, angle: 4 },
    }),
  },
  {
    name: "Zip",
    color: "#ffce00",
    path: "M46 5 H73 Q85 5 78 16 L65 35 H82 C93 35 94 44 86 51 L34 93 C27 99 18 94 22 84 L32 64 H16 C6 64 5 56 10 48 L33 12 Q37 5 46 5Z",
    rotation: 0,
    eyes: "translate(47 46) rotate(10)",
    eyeOrigin: "47% 46%",
    duration: 1920,
    keepFaceUpright: false,
    motion: frames({
      0: {},
      13: { x: -5, y: 4, angle: -8, scale: 0.96 },
      20: { x: 9, y: -8, angle: 7, scale: 1.03 },
      28: { x: 3, y: -2, angle: 1 },
      37: { x: 7, y: -5, angle: 4 },
      49: {},
      62: { x: -5, y: 4, angle: -8, scale: 0.96 },
      69: { x: 9, y: -8, angle: 7, scale: 1.03 },
      78: { x: 3, y: -2, angle: 1 },
      86: { x: 5, y: -4, angle: 3 },
      100: {},
    }),
    gaze: gaze({
      20: { x: 4, y: -2, scaleY: 0.68 },
      30: { x: 2, y: -1 },
      50: {},
      69: { x: 4, y: -2, scaleY: 0.68 },
      80: { x: 2, y: -1 },
    }),
  },
  {
    name: "Puff",
    color: "#36baff",
    path: "M26 84 A23 23 0 0 1 23 38 C27 5 72 5 77 38 A23 23 0 0 1 74 84Z",
    rotation: 0,
    eyes: "translate(55 54) rotate(0)",
    eyeOrigin: "55% 54%",
    duration: 3200,
    keepFaceUpright: false,
    motion: frames({
      0: {},
      22: { x: 5, y: -10, angle: 5 },
      50: { y: 3, scaleX: 1.035, scaleY: 0.95 },
      76: { x: -5, y: -8, angle: -5 },
      100: {},
    }),
    gaze: gaze({
      20: { x: 4, y: -5 },
      48: { x: -6, y: 2 },
      70: { x: -14, y: -3 },
      80: { x: -14, y: -3 },
    }),
  },
  {
    name: "Glim",
    color: "#ff385f",
    path: "M43 9 Q50 -4 57 9 L67 27 Q69 31 73 33 L91 43 Q104 50 91 57 L73 67 Q69 69 67 73 L57 91 Q50 104 43 91 L33 73 Q31 69 27 67 L9 57 Q-4 50 9 43 L27 33 Q31 31 33 27Z",
    rotation: 0,
    eyes: "translate(49 49) rotate(-9)",
    eyeOrigin: "49% 49%",
    duration: 2560,
    keepFaceUpright: true,
    motion: frames({
      0: {},
      12: { angle: -9, scale: 0.85 },
      34: { angle: 96, scale: 1.11 },
      50: { angle: 90 },
      62: { angle: 81, scale: 0.85 },
      84: { angle: 186, scale: 1.11 },
      100: { angle: 180 },
    }),
    gaze: gaze({
      15: { y: 2, scale: 0.92 },
      34: { y: -3, angle: 14 },
      50: {},
      65: { y: 2, scale: 0.92 },
      84: { y: -3, angle: 14 },
    }),
  },
  {
    name: "Drip",
    color: "#8b3dff",
    path: "M50 5Q54 5 57 10C68 28 84 44 84 62A34 34 0 0 1 16 62C16 44 32 28 43 10Q46 5 50 5Z",
    rotation: 18,
    eyes: "translate(48 61) rotate(8)",
    eyeOrigin: "48% 61%",
    duration: 1800,
    keepFaceUpright: false,
    motion: frames({
      0: {},
      15: { y: 6, angle: -12, scaleX: 1.12, scaleY: 0.86 },
      32: { y: -6, angle: -18, scaleX: 0.89, scaleY: 1.1 },
      44: { y: -11, angle: -19, scaleX: 0.97, scaleY: 1.01 },
      58: { angle: -13, scaleX: 0.92, scaleY: 1.05 },
      64: { y: 10, angle: -10, scaleX: 1.21, scaleY: 0.77 },
      76: { y: -2, angle: 6, scaleX: 0.97, scaleY: 1.04 },
      87: { y: 2, angle: -3, scaleX: 1.04, scaleY: 0.96 },
      100: {},
    }),
    gaze: gaze({ 39: { x: 1, y: -6 }, 66: { x: -3, y: 6 } }),
  },
  {
    name: "Crush",
    color: "#ff8a1f",
    path: "M50 26C44 10 24 6 13 16C0 28 4 48 16 60L43 87Q50 94 57 87L84 60C96 48 100 28 87 16C76 6 56 10 50 26Z",
    rotation: 0,
    eyes: "translate(52 43) rotate(-6)",
    eyeOrigin: "52% 43%",
    duration: 1600,
    keepFaceUpright: false,
    motion: frames({
      0: {},
      12: { scale: 0.92 },
      23: { scale: 1.15, angle: -5 },
      35: { scale: 0.96 },
      47: { scale: 1.1, angle: 4 },
      63: { scale: 0.985 },
      81: { scale: 1.02 },
      100: {},
    }),
    gaze: gaze({
      24: { y: -3, angle: 6 },
      46: { y: -2, angle: 4 },
      70: { y: 2 },
    }),
  },
  {
    name: "Bean",
    color: "#12d6c5",
    path: "M34 8C64 2 94 22 94 52C94 80 70 96 44 94C22 92 8 80 10 66C12 54 28 54 28 44C28 36 12 34 12 24C12 14 22 10 34 8Z",
    rotation: 0,
    eyes: "translate(60 48) rotate(-8)",
    eyeOrigin: "60% 48%",
    duration: 2080,
    keepFaceUpright: false,
    motion: frames({
      0: {},
      17: { x: -6, angle: -20 },
      32: { x: -3, angle: -9, scaleX: 1.03, scaleY: 0.96 },
      54: { x: 6, angle: 21 },
      68: { x: 4, angle: 12, scaleX: 1.05, scaleY: 0.94 },
      83: { angle: -6 },
      100: {},
    }),
    gaze: gaze({
      15: { x: -11, y: 1, angle: 12 },
      32: { x: -11, y: 1, angle: 12 },
      52: { x: 4, y: -3, angle: -8 },
      67: { x: 4, y: -3, angle: -8 },
    }),
  },
];

export const BOT_SPRITES: ReadonlyArray<(typeof sprites)[number]> = sprites;

// The automatic assignment stays stable across renames, reordering and devices.
export function botSprite(bot: { readonly id: string; readonly avatar?: string | undefined }) {
  const chosen = sprites.find((sprite) => sprite.name === bot.avatar);
  if (chosen) return chosen;
  let hash = 0;
  for (const char of bot.id) hash = (hash * 31 + char.codePointAt(0)!) >>> 0;
  return sprites[hash % sprites.length]!;
}
