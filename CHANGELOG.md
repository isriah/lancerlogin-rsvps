# Changelog

All notable changes to this plugin. Versions follow LancerLogin's release rules: stable `X.Y.Z`, beta `X.Y.Z-beta.N`. Full patch notes for each release are in [docs/releases](docs/releases/README.md).

## [0.1.1] - 2026-12-29

Requires LancerLogin Core `>=2.1.0-beta.26 <3.0.0` (module SDK `^1.20.0`), as 0.1.0. [Release notes](docs/releases/v0.1.1.md). No migration.

### Changed

- The background job uses less CPU at a time. Each run opens with a slice that only reads. The post's text is rebuilt when a meeting or an icon changed, and once an hour for a renamed label or a new time zone, instead of every 5 minutes.

## [0.1.0] - 2026-12-27

Requires LancerLogin Core `>=2.1.0-beta.26 <3.0.0` (module SDK `^1.20.0`). [Release notes](docs/releases/v0.1.0.md).

### Added

- First release: a weekly Discord post that asks people with chosen labels which meetings they'll be at, one reminder, and the **RSVPs** page.
