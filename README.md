# Topsail

An MCP server for Klipper 3D printers through Moonraker. One server controls several printers, keeps their state live over Moonraker's websocket, and asks a person before risky actions instead of trusting the model.

## Set up Topsail

Install Node.js 24 or newer on the machine running your agent. The same machine needs to be able to reach Moonraker on your printer.

Once the package is published to npm, register Topsail with your client:

**Codex**

```sh
codex mcp add topsail -- npx -y topsail
```

**Claude Code**

```sh
claude mcp add --transport stdio --scope user topsail -- npx -y topsail
```

**Familiar or another local MCP client**

Choose stdio and enter `npx` as the command, with `-y` and `topsail` as two arguments.

Open a session and ask the agent to add your printer. Give it a short ID and your printer's IP address or hostname. Topsail tries port `7125`. For a custom setup, give the full Moonraker URL. If your client supports MCP forms, Topsail can ask for missing details in a form. Otherwise, the agent asks in chat.

Your client starts Topsail when it connects. The printer list starts empty and is saved at `~/.config/topsail/printers.sqlite`. Sessions running under the same user account on the same machine share the list. Ask your agent to list your printers to see their saved Moonraker URLs and status.

Moonraker must allow requests from the machine running Topsail without credentials. If you used a previous version with a TOML file or `MOONRAKER_URL`, add those printers again through chat.

## Tools

| Tool | Gate |
| --- | --- |
| `add_printer` | none, with a form for missing details when supported |
| `remove_printer` | type the exact printer ID in an MCP confirmation form |
| `list_printers`, `printer_status`, `list_files`, `list_macros`, `webcam_snapshot` | none |
| `pause_print`, `resume_print`, `cancel_print` | `control` |
| `set_temperature` | `heat` (never for 0, which turns a heater off) |
| `start_print` | `start_print` |
| `upload_gcode` | none. Screens and stores the file. |
| `run_macro` | approve the named public macro and its arguments |
| `restart_klipper` | `restart` |
| `emergency_stop` | never gated |

Tools that act on a printer take its ID in `printer`. You can omit it when only one printer is configured. Removal always needs the ID and a client that supports MCP forms. Removal only disconnects the printer from Topsail. It does not stop an active print.

## Approval

A gate set to `ask` puts the question to the person through MCP elicitation. Clients on the 2026-07-28 protocol answer it as an input-required round trip; older clients get an elicitation request over stdio. If a client can't elicit, Topsail refuses the action rather than letting the model approve it. `ask` trusts the client to show the question to a person.

`list_macros` shows macros loaded by Klipper, with their descriptions and any parameters Topsail can identify. `run_macro` accepts a public macro name and optional `params` with uppercase keys and numeric or single-token string values. Topsail shows the invocation for approval. Klipper controls what the macro does, so only approve macros you trust.

## Upload sliced G-code

Topsail reads active heater limits and XYZ travel bounds from Klipper before screening each file. Upload screening supports Cartesian, CoreXY, and CoreXZ printers. Call `upload_gcode` with the absolute host `path` to a regular UTF-8 `.gcode` file, up to 16 MiB. Topsail opens it on the machine running the MCP server, so enable this tool only for clients you trust to choose local files.

Use a Klipper profile with an OrcaSlicer, PrusaSlicer, or SuperSlicer header. Before XYZ travel the file must contain `SET_GCODE_OFFSET X=0 Y=0 Z=0 MOVE=0`, then a full `G28`, and establish absolute coordinates with `G90`. Set each axis to a known absolute position before moving it relatively. Finish the file with a newline.

The screen accepts a limited set of built-in commands, including linear moves, heater targets, and extrusion modes. Configure slicer start and end sequences accordingly. It refuses custom macros, arc moves, XYZ coordinate resets via `G92`, and commands outside the allowlist. Bounds apply to programmed moves and assume trusted Klipper configuration and standard command behaviour. Use a Moonraker configuration that preserves uploaded G-code.

Topsail writes upload results to stderr as JSON. Each accepted upload gets a unique stored filename. The tool returns the printer ID, the saved filename relative to Moonraker’s G-code directory, the SHA-256 checksum, and whether screening found positive heater targets. To print the file, pass the returned filename to `start_print` and approve that action separately. If an upload’s outcome is unknown, check Moonraker before retrying.

## Develop

```sh
npm install
npm test         # end-to-end against a fake Moonraker, on both protocol eras
npm run dev
```
