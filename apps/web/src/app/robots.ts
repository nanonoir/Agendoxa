import type { MetadataRoute } from "next";

export default function robots(): MetadataRoute.Robots {
  return {
    rules: {
      userAgent: "*",
      disallow: ["/login", "/select-business", "/crm/", "/api/"],
    },
    sitemap: "https://agendoxa.onflowlabs.com/sitemap.xml",
  };
}
