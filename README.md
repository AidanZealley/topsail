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
| `run_gcode` | strictest of all printer permissions |
| `restart_klipper` | `restart` |
| `emergency_stop` | never gated |

Every tool takes an optional `printer`, required only when several are configured.

## Approval

A gate set to `ask` puts the question to the person through MCP elicitation. Clients on the 2026-07-28 protocol answer it as an input-required round trip; older clients get an elicitation request, over stdio or a 2025-era HTTP session. If a client can't elicit, Topsail refuses the action rather than letting the model approve it. `ask` trusts the client to show the question to a person.

A raw G-code script or macro can invoke any gated printer action. `run_gcode` therefore refuses the whole script if any permission is `deny`. If any permission is `ask` and none is `deny`, Topsail asks once for the whole script. Running raw G-code without approval requires every printer permission to be `allow`.

## Develop

```sh
npm install
npm test         # end-to-end against a fake Moonraker, on both protocol eras
npm run dev -- --config topsail.toml
```
