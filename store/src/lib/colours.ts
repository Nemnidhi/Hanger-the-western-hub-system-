// Colour names as the shop writes them on a style ("wine", "bottle green", "off white"), as paint for
// a colour tag. An unknown name gives "" and the tag shows a photo of the piece instead.

const COLOURS: Record<string, string> = {
  black: "#151515",
  white: "#fbfbf9",
  "off white": "#f3efe6",
  ivory: "#f4eedf",
  cream: "#efe4cc",
  beige: "#dccbb0",
  nude: "#d9b8a0",
  sand: "#d6c3a2",
  camel: "#b98a56",
  tan: "#b5875c",
  khaki: "#a8996b",
  brown: "#6b4430",
  chocolate: "#4b2e20",
  coffee: "#5b3d2b",
  rust: "#a4472a",
  terracotta: "#b85c3c",
  orange: "#e0712e",
  peach: "#f3b597",
  coral: "#ef7a66",
  red: "#c0262d",
  cherry: "#9d1c2c",
  maroon: "#6d1a24",
  burgundy: "#6e1f33",
  wine: "#6c1f38",
  plum: "#5c2448",
  purple: "#5d2d7a",
  lilac: "#c6a9d6",
  lavender: "#b9a8dc",
  mauve: "#b07f95",
  magenta: "#b5246f",
  fuchsia: "#c8287e",
  "hot pink": "#e0457e",
  pink: "#eb9cb4",
  "baby pink": "#f4c6cf",
  blush: "#efc7c0",
  rose: "#d98c99",
  yellow: "#f2cf3a",
  lemon: "#f2e46a",
  mustard: "#c99a26",
  gold: "#c9a54a",
  silver: "#c4c6c9",
  grey: "#8d8f93",
  gray: "#8d8f93",
  charcoal: "#3b3d41",
  olive: "#6b6b34",
  sage: "#a3ae8b",
  mint: "#a9dcc3",
  green: "#2f7a4a",
  emerald: "#1f7a5a",
  "bottle green": "#1d4a35",
  teal: "#1f6f73",
  turquoise: "#3dbbbd",
  aqua: "#6fd1d6",
  "sky blue": "#9cc9ea",
  "powder blue": "#b8d1e6",
  blue: "#2f5fa8",
  "royal blue": "#2a4fb0",
  cobalt: "#1f47a0",
  denim: "#4d6d93",
  navy: "#1d2a4a",
};

/** The paint for a colour name, or "" when the name is not one we know. */
export function colourPaint(name: string): string {
  const words = name.toLowerCase().replace(/[^a-z ]/g, " ").replace(/\s+/g, " ").trim();
  if (!words) return "";
  if (COLOURS[words]) return COLOURS[words];
  const parts = words.split(" ");
  for (let size = parts.length - 1; size >= 1; size--) {
    for (let start = 0; start + size <= parts.length; start++) {
      const found = COLOURS[parts.slice(start, start + size).join(" ")];
      if (found) return found;
    }
  }
  return "";
}

/** Dark text on a light colour, light text on a dark one. */
export function inkOn(hex: string): string {
  const value = parseInt(hex.replace("#", ""), 16);
  const [r, g, b] = [(value >> 16) & 255, (value >> 8) & 255, value & 255];
  return 0.299 * r + 0.587 * g + 0.114 * b > 150 ? "#141416" : "#fbf9f5";
}
