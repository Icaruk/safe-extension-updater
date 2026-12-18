# Changelog

All notable changes to this project will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.0.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [1.7.0] - 2026-12-18

### Improved

- Security advisories are now listed one per line, each with its own severity badge: "CRITICAL", "HIGH", "MODERATE" or "LOW", always in the same color regardless of your color theme.
- Advisories for malicious packages now show a red "MALWARE" badge.
- Advisory links are now shown in a neutral gray so the severity colors stand out.
- The security report now shows each advisory's severity next to its link.

## [1.6.1] - 2026-12-03

### Fixed

- Security findings filed against other software that shares an extension's repository (such as a command-line tool released in the same project) are no longer shown for the extension or used to block its update.

## [1.6.0] - 2026-11-23

### Improved

- "Update all safely" now installs the updates in parallel instead of one at a time, so the whole batch finishes sooner.
- You can now update several extensions at once: each row keeps its own "Updating…" mark while its update is being installed.

## [1.5.2] - 2026-11-11

### Added

- The sidebar now lists extensions that were removed from the Marketplace for malicious behavior, with a one-click uninstall.

### Fixed

- The activity bar badge was displaying incorrect update count.

### Improved

- The badge now counts only updates worth acting on: releases older than your protection window, or any update with security findings.
- Updates blocked by security findings now offer "View report", which opens a tab explaining what was found in your installed version and in the update, so you can decide what to do.

## [1.5.1] - 2026-11-09

### Fixed

- The update count no longer includes old extension copies that VS Code leaves behind on disk after an update, so the badge now matches the official one.

## [1.5.0] - 2026-11-09

### Added

- Security checks now also cover advisories filed against an extension's source repository, so threats registered without a Marketplace entry are caught too.

## [1.4.0] - 2026-11-08

### Added

- The extension's icon in the activity bar now shows the number of pending updates as a badge, from the moment VS Code starts, no need to open the view first.

## [1.3.1] - 2026-11-05

### Improved

- The marketplace page now lists the new security checks.

## [1.3.0] - 2026-11-05

### Added

- Extensions removed from the Marketplace for malware or impersonation now appear in a red "Removed from the Marketplace" section, with the removal date and reason, and an **Uninstall** button.
- Updates from extensions whose source repository is private, deleted, or not declared show a yellow warning line.

### Improved

- Extensions that bundle their dependencies are checked against a security database: vulnerable bundled packages show a red warning line next to the update.

## [1.2.1] - 2026-11-04

### Fixed

- The "Updated" mark and the reload banner no longer disappear when you update this extension itself.

### Improved

- While an update is being installed, its row shows "Updating…" instead of the Update button.
- "No pending updates." is now centered with a green check, matching the auto-update status above it.

## [1.2.0] - 2026-11-04

### Added

- Installed updates show a green "Updated" tag and a banner with a **Reload VS Code** button; updates take effect after the reload.

### Changed

- "Malware" marker is now a tag, not a disabled button.

### Fixed

- Extensions stayed listed as pending right after updating them.

## [1.1.0] - 2026-11-04

### Added

- OSV check on the installed version: rows whose installed version has active findings show a "Must update" button (yellow) with links to the OSV entries.

## [1.0.1] - 2026-11-04

### Fixed

- Extension icon now has a transparent background.

## [1.0.0] - 2026-11-04

### Added

- Pending-updates view with per-extension Update and "Update all safely".
- Gallery queries against the VS Code Marketplace and Open VSX, with engine-compatible release picking.
- Early-release protection: warns before installing very recent releases.
- OSV.dev malicious-package findings (active and past) shown per update.
- Native auto-update tracking with a one-click fix.
