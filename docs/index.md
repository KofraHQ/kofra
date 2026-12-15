---
layout: home

hero:
  name: Kofra
  text: Your own app store
  tagline: Publish once from CI or the browser. Everyone in your organisation gets the right build for their device, from one trusted place on your own server.
  image:
    light: /logo.svg
    dark: /logo-dark.svg
    alt: Kofra
  actions:
    - theme: brand
      text: Get started
      link: /guide/quick-start
    - theme: alt
      text: Download
      link: /download
    - theme: alt
      text: Install on a server
      link: /install/
    - theme: alt
      text: View on GitHub
      link: https://github.com/vineetjk/kofra

features:
  - title: Any kind of app
    details: MSI, EXE, MSIX, DEB, RPM, AppImage, DMG, APK, VS Code extensions, Python wheels, firmware images, MCP servers or plain files.
    link: /publish/
    linkText: Publishing
  - title: The right build, automatically
    details: Kofra detects each visitor's operating system and CPU and offers the matching installer first.
    link: /publish/platforms
    linkText: Platform detection
  - title: Publish from CI
    details: A GitHub Action, a portable script for any CI, and a REST API with scoped tokens.
    link: /publish/ci
    linkText: CI guide
  - title: Telemetry and crash reports
    details: Add a small SDK to your app and see live usage, crash-free sessions and grouped crash reports.
    link: /telemetry/
    linkText: Telemetry
  - title: Kofra Desktop
    details: A desktop app that installs and updates apps in one click, with every file checked against its SHA-256.
    link: /use/desktop
    linkText: Kofra Desktop
  - title: Optional AI help
    details: Connect any OpenAI-compatible endpoint, including models you host, to draft listings, write alt text and analyse the store.
    link: /configure/ai
    linkText: AI assistant
  - title: Fits your organisation
    details: LDAP and Active Directory sign-in with group-to-role mapping, a review queue, and roles for members, publishers and admins.
    link: /configure/ldap
    linkText: Directory sign-in
  - title: Self-hosted, white-label
    details: One .deb, .msi or container with a built-in database. Your name and colours, nothing loaded from the internet.
    link: /install/
    linkText: Installation
---

<div class="vp-doc" style="max-width: 1152px; margin: 64px auto 0; padding: 0 24px">

## See it

<img class="shot" src="./images/discover.png" alt="Kofra's Discover page with a featured app, app types and shelves of new and popular apps">

## Three ways in

| You are… | Start here |
| --- | --- |
| Setting up a store for your team | [Install](/install/) → [First-run setup](/install/setup) → [LDAP](/configure/ldap) |
| Shipping an app through the store | [Publish from the browser](/publish/) → [Publish from CI](/publish/ci) → [Telemetry](/telemetry/) |
| Building on Kofra | [REST API](/reference/api) → [Development](/contributing/development) |

</div>
