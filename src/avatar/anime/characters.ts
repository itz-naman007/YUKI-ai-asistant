// Character presets for the layered anime rig. A new character = a new palette entry here
// (or a new rig component implementing AvatarDriver for Live2D / other formats).
export interface Palette {
  name: string;
  hair: string;
  hairLight: string;
  hairShade: string;
  skin: string;
  skinShade: string;
  irisTop: string;
  irisMid: string;
  irisBottom: string;
  lash: string;
  outfit: string;
  collar: string;
  ribbon: string;
  phones: string;
  phonesAccent: string;
  clip: string;
}

export const CHARACTERS: Record<string, Palette> = {
  lumi: {
    name: "Lumi (violet)",
    hair: "#4a3d86",
    hairLight: "#8f80d8",
    hairShade: "#2c2457",
    skin: "#ffe8dc",
    skinShade: "#f4c8b6",
    irisTop: "#2e1f6b",
    irisMid: "#7b68ee",
    irisBottom: "#a6f1ff",
    lash: "#2a2045",
    outfit: "#f7f5ff",
    collar: "#353072",
    ribbon: "#ff6f91",
    phones: "#2c2a4a",
    phonesAccent: "#8b7bff",
    clip: "#ffd36e",
  },
  sora: {
    name: "Sora (honey)",
    hair: "#e9b46a",
    hairLight: "#ffe0a8",
    hairShade: "#b97f3c",
    skin: "#ffece2",
    skinShade: "#f2c6b0",
    irisTop: "#1f5e45",
    irisMid: "#3fbf8f",
    irisBottom: "#c8ffe6",
    lash: "#4a2a1a",
    outfit: "#fffaf2",
    collar: "#2f5d8a",
    ribbon: "#e94b5b",
    phones: "#3a3330",
    phonesAccent: "#ff9a6b",
    clip: "#7fd4ff",
  },
  yuki: {
    name: "Yuki (silver)",
    hair: "#dcdcf0",
    hairLight: "#ffffff",
    hairShade: "#a9a8cc",
    skin: "#fff0ea",
    skinShade: "#f0cfc2",
    irisTop: "#173a7a",
    irisMid: "#3d8bff",
    irisBottom: "#b8f0ff",
    lash: "#3b3a5c",
    outfit: "#f2f6ff",
    collar: "#1d2a55",
    ribbon: "#6fa8ff",
    phones: "#2a2f4a",
    phonesAccent: "#7fd4ff",
    clip: "#ff9ec0",
  },
};

export type Expression = "neutral" | "happy" | "listening" | "thinking" | "confused" | "surprised" | "explaining" | "sad";
