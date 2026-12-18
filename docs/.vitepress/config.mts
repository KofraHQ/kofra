import { defineConfig } from "vitepress";

const repo = "https://github.com/vineetjk/kofra";

export default defineConfig({
  title: "Kofra",
  description: "Self-hosted, white-label app store for teams and organisations: publish once, everyone gets the right build.",
  lang: "en",
  base: "/kofra/",
  cleanUrls: true,
  lastUpdated: true,
  srcExclude: ["examples/**", "brand/**", "README.md"],
  head: [
    ["link", { rel: "icon", type: "image/svg+xml", href: "/kofra/favicon.svg" }],
    ["meta", { name: "theme-color", content: "#B45309" }],
    ["meta", { property: "og:title", content: "Kofra documentation" }],
    ["meta", { property: "og:description", content: "Run your own app store. Publish from CI, install the right build on every device." }],
  ],
  themeConfig: {
    logo: { light: "/logo.svg", dark: "/logo-dark.svg", alt: "Kofra" },
    nav: [
      { text: "Guide", link: "/guide/introduction", activeMatch: "^/(guide|install|configure|operate)/" },
      { text: "Download", link: "/download", activeMatch: "^/download" },
      { text: "Publishing", link: "/publish/", activeMatch: "^/publish/" },
      { text: "Telemetry", link: "/telemetry/", activeMatch: "^/telemetry/" },
      { text: "Admin", link: "/admin/people", activeMatch: "^/admin/" },
      { text: "API", link: "/reference/api", activeMatch: "^/reference/" },
      {
        text: "More",
        items: [
          { text: "Kofra Desktop", link: "/use/desktop" },
          { text: "Installing a VS Code extension", link: "/use/vscode-extensions" },
          { text: "Installing with pip, apt and dnf", link: "/use/package-managers" },
          { text: "Kofra for VS Code", link: "/use/vscode-extension" },
          { text: "Extension gallery for editors", link: "/use/vscode-registry" },
          { text: "Roadmap", link: "/roadmap" },
          { text: "Contributing", link: "/contributing/development" },
          { text: "Releases", link: `${repo}/releases` },
        ],
      },
    ],
    sidebar: [
      {
        text: "Getting started",
        items: [
          { text: "Introduction", link: "/guide/introduction" },
          { text: "Quick start", link: "/guide/quick-start" },
          { text: "Concepts", link: "/guide/concepts" },
        ],
      },
      {
        text: "Install",
        collapsed: false,
        items: [
          { text: "Overview and requirements", link: "/install/" },
          { text: "Download", link: "/download" },
          { text: "Ubuntu and Debian (.deb)", link: "/install/linux" },
          { text: "Windows (.msi)", link: "/install/windows" },
          { text: "Docker", link: "/install/docker" },
          { text: "From source", link: "/install/source" },
          { text: "First-run setup", link: "/install/setup" },
        ],
      },
      {
        text: "Configure",
        collapsed: false,
        items: [
          { text: "Settings reference", link: "/configure/settings" },
          { text: "LDAP and Active Directory", link: "/configure/ldap" },
          { text: "Single sign-on (OIDC)", link: "/configure/sso" },
          { text: "HTTPS and reverse proxies", link: "/configure/https" },
          { text: "External PostgreSQL", link: "/configure/database" },
          { text: "File storage (S3)", link: "/configure/storage" },
          { text: "Email (SMTP)", link: "/configure/email" },
          { text: "AI assistant", link: "/configure/ai" },
        ],
      },
      {
        text: "Operate",
        collapsed: true,
        items: [
          { text: "Upgrades", link: "/operate/upgrades" },
          { text: "Backups and restore", link: "/operate/backups" },
          { text: "Command line", link: "/operate/cli" },
          { text: "Troubleshooting", link: "/operate/troubleshooting" },
        ],
      },
      {
        text: "Using the store",
        collapsed: false,
        items: [
          { text: "Finding and installing apps", link: "/use/browsing" },
          { text: "Kofra Desktop", link: "/use/desktop" },
          { text: "Installing with pip, apt and dnf", link: "/use/package-managers" },
          { text: "Kofra for VS Code", link: "/use/vscode-extension" },
          { text: "Extension gallery for editors", link: "/use/vscode-registry" },
        ],
      },
      {
        text: "Publishing",
        collapsed: false,
        items: [
          { text: "Publish from the browser", link: "/publish/" },
          { text: "Platform detection", link: "/publish/platforms" },
          { text: "Publish from CI", link: "/publish/ci" },
          { text: "API tokens", link: "/publish/tokens" },
          { text: "AI writing help", link: "/publish/ai" },
        ],
      },
      {
        text: "Telemetry and crash reports",
        collapsed: false,
        items: [
          { text: "Overview", link: "/telemetry/" },
          { text: "JavaScript SDK", link: "/telemetry/javascript" },
          { text: "Python SDK", link: "/telemetry/python" },
          { text: ".NET SDK", link: "/telemetry/dotnet" },
          { text: "C++ SDK", link: "/telemetry/cpp" },
          { text: "HTTP API and other languages", link: "/telemetry/http" },
          { text: "The Insights console", link: "/telemetry/console" },
        ],
      },
      {
        text: "Administration",
        collapsed: false,
        items: [
          { text: "People and roles", link: "/admin/people" },
          { text: "Teams and private apps", link: "/admin/teams" },
          { text: "Approvals and approval flows", link: "/admin/review" },
          { text: "Source code and code scanning", link: "/admin/code-scanning" },
          { text: "Featuring apps", link: "/admin/featuring" },
          { text: "Announcements", link: "/admin/announcements" },
          { text: "Store settings and branding", link: "/admin/settings" },
          { text: "Overview and AI insights", link: "/admin/overview" },
        ],
      },
      {
        text: "Reference",
        collapsed: true,
        items: [
          { text: "REST API", link: "/reference/api" },
          { text: "Telemetry event format", link: "/reference/events" },
        ],
      },
      {
        text: "Project",
        collapsed: true,
        items: [
          { text: "Roadmap", link: "/roadmap" },
          { text: "Development", link: "/contributing/development" },
          { text: "Architecture", link: "/contributing/architecture" },
          { text: "UI rules", link: "/contributing/ui-rules" },
          { text: "Releasing Kofra", link: "/contributing/releasing" },
          { text: "Open decisions", link: "/contributing/decisions" },
        ],
      },
    ],
    socialLinks: [{ icon: "github", link: repo }],
    editLink: { pattern: `${repo}/edit/main/docs/:path`, text: "Edit this page on GitHub" },
    search: { provider: "local" },
    outline: { level: [2, 3] },
    footer: { message: "Kofra: your own app store.", copyright: `<a href="${repo}">github.com/vineetjk/kofra</a>` },
  },
});
