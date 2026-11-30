# Topsail

An MCP server for Klipper 3D printers through Moonraker. One server controls several printers, keeps their state live over Moonraker's websocket, and asks a person before risky actions instead of trusting the model.

## Run it

```sh
MOONRAKER_URL=http://voron.local:7125 npx topsail            # stdio, one printer
npx topsail --config topsail.toml                             # stdio, printers from a file
TOPSAIL_TOKEN=… npx topsail --http --host 0.0.0.0 --port 8765 # HTTP at /mcp
```

See [topsail.example.toml](topsail.example.toml) for the config. Without `--config`, Topsail reads `MOONRAKER_URL` (and `MOONRAKER_API_KEY`), then `./topsail.toml`, then `~/.config/topsail/config.toml`.

Over HTTP, Topsail needs `TOPSAIL_TOKEN` to listen beyond loopback, and clients send it as `Authorization: Bearer <token>`.

## Tools

| Tool | Gate |
| --- | --- |
| `list_printers`, `printer_status`, `list_files`, `list_macros`, `webcam_snapshot` | none |
| `pause_print`, `resume_print`, `cancel_print` | `control` |
| `set_temperature` | `heat` (never for 0, which turns a heater off) |
| `start_print` | `start_print` |
| `upload_gcode` | `start_print`, plus `heat` for positive heater targets |
| `run_gcode` | strictest of all printer permissions |
| `restart_klipper` | `restart` |
| `emergency_stop` | never gated |

Every tool takes an optional `printer`, required only when several are configured.

## Approval

A gate set to `ask` puts the question to the person through MCP elicitation. Clients on the 2026-07-28 protocol answer it as an input-required round trip; older clients get an elicitation request, over stdio or a 2025-era HTTP session. If a client can't elicit, Topsail refuses the action rather than letting the model approve it. `ask` trusts the client to show the question to a person.

`run_gcode` uses the same command and temperature checks as `upload_gcode`. It applies the strictest printer permission to the whole script. Use the dedicated tools for gated actions such as restarting Klipper.

## Upload sliced G-code

Topsail reads active heater limits and XYZ travel bounds from Klipper before screening each file. The printer’s `start_print` permission controls uploads, with `heat` also required for positive heater targets. Upload screening supports Cartesian, CoreXY, and CoreXZ printers. Call `upload_gcode` with a simple `.gcode` basename in `name` and the complete UTF-8 file as standard base64 in `bytes`. The decoded limit is 16 MiB.

Use a Klipper profile with an OrcaSlicer, PrusaSlicer, or SuperSlicer header. Before XYZ travel the file must contain `SET_GCODE_OFFSET X=0 Y=0 Z=0 MOVE=0`, then a full `G28`, and establish absolute coordinates with `G90`. Set each axis to a known absolute position before moving it relatively. Finish the file with a newline.

The screen accepts a limited set of built-in commands, including linear moves, heater targets, and extrusion modes. Configure slicer start and end sequences accordingly. It refuses custom macros, arc moves, XYZ coordinate resets via `G92`, and commands outside the allowlist. Bounds apply to programmed moves and assume trusted Klipper configuration and standard command behaviour. Use a Moonraker configuration that preserves uploaded G-code.

Topsail writes upload results to stderr as JSON. Each accepted upload gets a unique stored filename. The tool reports whether Moonraker started or queued it. If the outcome is unknown, check Moonraker before retrying.

## Develop

```sh
npm install
npm test         # end-to-end against a fake Moonraker, on both protocol eras
npm run dev -- --config topsail.toml
```
