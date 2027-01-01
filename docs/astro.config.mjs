import { defineConfig } from "astro/config";
import starlight from "@astrojs/starlight";

export default defineConfig({
  site: "https://tslog.js.org",
  // The playground imports the library from ../src, so it always runs this version.
  vite: { server: { fs: { allow: [".."] } } },
  integrations: [
    starlight({
      title: "tslog",
      favicon: "/icon.svg",
      disable404Route: true,
      description:
        "Beautiful logging experience for TypeScript and JavaScript.",
      tableOfContents: { minHeadingLevel: 2, maxHeadingLevel: 4 },
      // Soft-wrap long code lines so blocks fit the content column instead of
      // scrolling horizontally; wrapped continuations keep the line's indent.
      expressiveCode: {
        themes: ["starlight-dark"],
        defaultProps: {
          wrap: true,
          preserveIndent: true,
        },
      },
      components: {
        Header: "./src/overrides/Header.astro",
        ThemeProvider: "./src/overrides/ThemeProvider.astro",
        ThemeSelect: "./src/overrides/ThemeSelect.astro",
      },
      customCss: [
        "@fontsource-variable/host-grotesk/wght.css",
        "@fontsource/ibm-plex-mono/latin-400.css",
        "@fontsource/ibm-plex-mono/latin-600.css",
        "./src/styles/tokens.css",
        "./src/styles/header.css",
        "./src/styles/custom.css",
      ],
      head: [
        { tag: "link", attrs: { rel: "icon", href: "/favicon.ico", sizes: "32x32" } },
        { tag: "link", attrs: { rel: "apple-touch-icon", href: "/apple-touch-icon.png" } },
        { tag: "meta", attrs: { property: "og:image", content: "https://tslog.js.org/assets/share.png" } },
      ],
    }),
  ],
});
