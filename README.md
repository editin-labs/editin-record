<p align="center">
  <a href="https://editin.app/?utm_source=github&utm_medium=readme&utm_campaign=editin-record"><img src="docs/assets/editin-logo.png" alt="Editin" width="64" height="64"></a>
</p>

<h1 align="center">editin-record</h1>

<p align="center">
  <strong>Tell Claude what to show. Get a clean screen recording back.</strong><br>
  editin-record controls a browser from plain words, then records the demo again cleanly at 60 fps, with a smooth cursor and zooms on each click.
</p>

<p align="center">
  <a href="LICENSE"><img src="https://img.shields.io/badge/license-MIT-FFA800" alt="MIT license"></a>
  <img src="https://img.shields.io/badge/price-free-2ea44f" alt="Free">
  <img src="https://img.shields.io/badge/MCP-server-111111" alt="MCP server">
  <img src="https://img.shields.io/badge/runs-locally-111111" alt="Runs locally">
</p>

---

## What is editin-record?

You tell Claude what to show:

> Make a screen recording of how to add text to a video on staging.reactvideoeditor.com. Add a headline, type "Lights out", and drag it into place. Make a 16:9 and a 9:16 version.

Claude opens the app and does the demo. editin-record then gives you:

- **`final.mp4`**: the demo at 60 fps. The camera zooms in on each action and pans between actions.
- **`final-9x16.mp4`**: a vertical version for Reels, TikTok and Shorts. The crop follows the action.
- **`raw.mp4`**: the full frame with no zoom, for your own editor.
- **`script.json`**: the steps. Edit them and record again. You do not need to describe the demo again.
- **`events.json`**: the time and the position of each action, for captions and your own effects.

## Why the result looks clean

An AI agent that uses a browser is slow. It stops to think and sometimes misses a click. A recording of that run is not good footage. Thus editin-record uses two passes:

1. **Plan pass.** Claude controls the browser through MCP. It looks at the page, and does one action at a time. Each action that works becomes a step in `script.json`. Nothing is recorded.
2. **Record pass.** editin-record replays the script like a person:
   - The cursor moves on soft curves and waits a little before each click.
   - It types one key at a time.
   - It holds after each action.
   - Setup steps (for example, close a welcome pop-up) run before the recording starts.
3. **Render pass.** ffmpeg adds the camera from `events.json`.

The recording uses the Chrome DevTools screencast at 1.5x pixel density (2880x1620 for a 1920x1080 page). Thus the zooms stay sharp.

## Quick start

You need [Node.js](https://nodejs.org) 20 or later, [pnpm](https://pnpm.io) and ffmpeg.

```bash
brew install ffmpeg                    # macOS. On Linux, use your package manager.
git clone https://github.com/editin-labs/editin-record
cd editin-record
pnpm install
pnpm exec playwright install chromium
```

### Use it from Claude Code

```bash
claude mcp add editin-record -- npx tsx /path/to/editin-record/src/cli.ts mcp
```

Then ask Claude for a recording in plain words. The MCP server tells Claude the flow.

### Use it from Cursor or another MCP client

```json
{
  "mcpServers": {
    "editin-record": { "command": "npx", "args": ["tsx", "/path/to/editin-record/src/cli.ts", "mcp"] }
  }
}
```

### Record a script again from the command line

```bash
pnpm cli record recordings/how-to-add-text/script.json --aspect 16:9,9:16
pnpm cli render recordings/how-to-add-text --zoom 1.3      # a new camera, no new recording
```

## MCP tools

| Tool | What it does |
|---|---|
| `start_session` | Opens a browser at a URL and starts a new script. |
| `snapshot` | Lists the visible elements with short refs (`e12 button "Add text"`). |
| `screenshot` | Gives a picture of the page. Use it for canvases, timelines and drag targets. |
| `click`, `hover`, `type`, `press`, `drag`, `upload`, `scroll`, `wait`, `goto` | Do one action and save it as a step. Give an element by its ref, or give x and y. |
| `undo_step`, `list_steps` | Change the script. |
| `end_session` | Saves the script and closes the browser. |
| `record` | Replays the script, records it, and renders the videos. |
| `render` | Renders the videos again with a new aspect or zoom. |

Each action can have:

- `caption`: a short text for an explainer. It goes into `events.json`.
- `pause_after`: the time to hold after the action, in milliseconds.
- `zoom: false`: the camera stays wide for this action.
- `setup: true`: the action runs before the recording starts. This works only for actions at the start of the script.

## The script

```json
{
  "version": 1,
  "title": "How to add text",
  "url": "https://staging.reactvideoeditor.com",
  "viewport": { "width": 1920, "height": 1080 },
  "steps": [
    { "action": "click", "setup": true, "target": { "role": "button", "name": "Got it" } },
    { "action": "click", "caption": "Open the Text panel", "target": { "css": "button:has(svg.lucide-type)" } },
    { "action": "type", "text": "Lights out", "clear": true, "target": { "placeholder": "Enter your text here..." } },
    { "action": "drag", "from": { "point": { "x": 1072, "y": 216 } }, "to": { "point": { "x": 1200, "y": 420 } } }
  ]
}
```

A target can contain more than one way to find the element. The replay tries `testId`, then `role` and `name`, `label`, `placeholder`, `text` and `css`. It uses the first one that finds exactly one visible element. If none of them finds an element, it uses `point`.

## Apps that need a sign-in

```bash
pnpm cli login https://app.example.com --save auth.json
```

Sign in in the browser window, and then press Enter. Put `"auth": "auth.json"` in the script, or give `auth` to `start_session`. Do not commit this file. It contains your session.

## Options

| Option | Default | What it does |
|---|---|---|
| `--aspect` | `16:9` | `16:9`, `9:16`, `1:1`, or a list: `16:9,9:16`. |
| `--zoom` | `1.5` | The largest zoom. Use `1` for no zoom. |
| `--scale` | `1.5` | The pixel density of the recording. `2` is sharper, but the frame rate is about 30 fps. |
| `--headed` | off | Shows the browser while it records. |

## Limits

- The tool records one browser tab. It does not record a new tab or a native app.
- A page that changes on each load (a random feed, a live clock) can change the positions between the plan pass and the record pass. Targets with a role, a label or a test ID are safer than points.
- The tool does not record audio.

## Licence

MIT. Made by [Editin](https://editin.app/?utm_source=github&utm_medium=readme&utm_campaign=editin-record).
