# AGENTS.md

This project is a BiliMusic plugin with a standard view. The settings page under
`src/ui/settings.tsx` renders host components and must stay free of DOM globals;
validation and state live in `src/settings/` and run in the plugin backend.

Follow the host repository's conventions in its `AGENTS.md`. Do not reintroduce a
WebView view without also declaring a `fallback` for hosts without standard
pages.
