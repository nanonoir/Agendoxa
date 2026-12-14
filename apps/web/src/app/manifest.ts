import type { MetadataRoute } from "next";

// Icons come from the Agendoxa brand kit (public/icons).
export default function manifest(): MetadataRoute.Manifest {
  return {
    name: "Agendoxa",
    short_name: "Agendoxa",
    description: "Turnos y atención a clientes para tu negocio.",
    start_url: "/",
    display: "standalone",
    background_color: "#0E1014",
    theme_color: "#0E1014",
    icons: [
      {
        src: "/icons/icon-192x192.png",
        sizes: "192x192",
        type: "image/png",
        purpose: "any",
      },
      {
        src: "/icons/icon-512x512.png",
        sizes: "512x512",
        type: "image/png",
        purpose: "any",
      },
      {
        src: "/icons/icon-maskable-192x192.png",
        sizes: "192x192",
        type: "image/png",
        purpose: "maskable",
      },
      {
        src: "/icons/icon-maskable-512x512.png",
        sizes: "512x512",
        type: "image/png",
        purpose: "maskable",
      },
    ],
  };
}
