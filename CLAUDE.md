# Sidebots operating rules

`AGENTS.md` is a symlink to this file so Claude and Codex follow the same workflow.

## Layout
- `server/`: Node server (real server on port 4317 with data in `~/.sidebots`; dev copy on port 4318 with data in `~/.sidebots-dev`).
- `client/`: shared client package.
- `desktop/`: Electron desktop app.
- `mac/`: macOS menu bar wrapper app (`mac/build.sh`).
- `mobile/`: Expo iOS app (`APP_VARIANT=development` for Sidebots Dev; build Release for physical phones).
- `relay/` and `site/`: relay service and public website.
- `docs/specs/`: design specs.

## Running & releasing
- Start nothing until asked in this thread. When serving a branch or worktree, follow `.agents/skills/sidebots-serve/SKILL.md`: check whether `/Applications/Sidebots.app` is running first; if it is, serve only as a dev copy (`SIDEBOTS_HOME=~/.sidebots-dev PORT=4318`) and leave port 4317 and `~/.sidebots` untouched.
- Stop any dev-copy server (`lsof -tiTCP:4318 -sTCP:LISTEN`), dev Electron app, or booted simulator you started when finished unless asked to leave it running.
- For releases, follow `.agents/skills/sidebots-deploy/SKILL.md`. Only include App Store steps when explicitly asked.
- Never edit `~/.sidebots/sidebots.sqlite` or run schema migrations on the real server without asking first.
