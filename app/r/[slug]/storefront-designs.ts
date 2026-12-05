import type { StorefrontTemplate } from "@/lib/restaurant-branding";

type Design = {
  name: string;
  description: string;
  accent: string;
  page: string;
  hero: "cover" | "split" | "short" | "stacked";
  menu: "adaptive" | "tiles" | "rows" | "compact";
};

export const storefrontDesigns: Record<StorefrontTemplate, Design> = {
  signature: { name: "Signature", description: "Editorial photography and a generous menu grid", accent: "#173f35", page: "#f7f3ea", hero: "cover", menu: "adaptive" },
  cafe: { name: "Café", description: "A warm welcome and a tiled counter menu", accent: "#a45035", page: "#f8f0e3", hero: "split", menu: "tiles" },
  express: { name: "Express", description: "A compact menu for quick ordering", accent: "#b42318", page: "#ffffff", hero: "short", menu: "compact" },
  prestige: { name: "Prestige", description: "A full-width photograph and a course list", accent: "#8c632f", page: "#f8f5ed", hero: "cover", menu: "rows" },
  heritage: { name: "Heritage", description: "A story panel and framed dishes", accent: "#263f59", page: "#f7f0df", hero: "split", menu: "rows" },
  essential: { name: "Essential", description: "A text-first menu with a compact header", accent: "#08766c", page: "#ffffff", hero: "short", menu: "rows" },
  harvest: { name: "Harvest", description: "Airy cards with space for ingredients", accent: "#285c41", page: "#f7f5e9", hero: "split", menu: "tiles" },
  urban: { name: "Urban", description: "An offset hero and a graphic street-food menu", accent: "#a63d0b", page: "#f4f4f1", hero: "split", menu: "tiles" },
  hearth: { name: "Hearth", description: "A wide photo and generous family-style sections", accent: "#963c2f", page: "#faf1e3", hero: "stacked", menu: "tiles" },
  grand: { name: "Grand", description: "A structured introduction and information-first menu", accent: "#213a54", page: "#ffffff", hero: "split", menu: "rows" },
};
