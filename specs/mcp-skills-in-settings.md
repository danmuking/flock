# Spec: Move MCP & Skills into Settings

## 1. Goal
Consolidate **MCP Servers** and **Skills** configuration directly into the centered **Settings** modal (`SettingsPage.tsx`), removing the separate `ExtensionsDrawer` slide-over and decluttering `BotSidebar`.

## 2. Requirements
1. **Settings Navigation**:
   - Add two first-class tabs to `SettingsPage.tsx`:
     - `MCP Servers` (`mcp`): list built-in and custom MCP servers (`stdio` / `http`), add new servers, toggle enabled/disabled, and delete custom servers.
     - `Skills` (`skills`): list user, built-in, and auto-discovered workspace `.flock/skills/*/SKILL.md` skills, add new custom skills, toggle enabled/disabled, and delete non-workspace skills.
   - Accept optional `initialTab?: SettingsTab` so `CommandPalette` actions ("Configure MCP Servers", "Configure Skills") open Settings directly to the corresponding tab.
2. **Sidebar & App Declutter**:
   - Remove the standalone `MCP & Skills` button from `BotSidebar.tsx` footer (leaving `Automations` cleanly prominent).
   - Remove `ExtensionsDrawer` state and mount from `App.tsx` and pass MCP/Skill handlers directly to `SettingsPage`.
3. **Visual Consistency**:
   - Use Geist Light (`#FFFFFF`/`#FAFAFA`/`#0A0A0A`) and Stealth Dark (`#09090B`/`#0F0F12`/`#F4F4F5`) hairline styling consistent with the rest of `SettingsPage`.

## 3. Acceptance Criteria
- Users can add, toggle, and delete MCP Servers and Skills directly inside Settings (`⌘,`).
- Changes to Skills immediately sync to `@skill:` autocomplete in `BotStage`.
- `BotSidebar` no longer shows a separate `MCP & Skills` drawer button.
- `pnpm --filter @flock/desktop typecheck`, `build`, `build:web`, and `cargo test` all pass.
