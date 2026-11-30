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
| `upload_gcode` | none. Stores the file without printing it. |
| `run_macro` | approve the named public macro and its arguments |
| `restart_klipper` | `restart` |
| `emergency_stop` | never gated |

Tools that act on a printer take its ID in `printer`. You can omit it when only one printer is configured. Removal always needs the ID and a client that supports MCP forms. Removal only disconnects the printer from Topsail. It does not stop an active print.

## Approval

A gate set to `ask` puts the question to the person through MCP elicitation. Clients on the 2026-07-28 protocol answer it as an input-required round trip; older clients get an elicitation request over stdio. If a client can't elicit, Topsail refuses the action rather than letting the model approve it. `ask` trusts the client to show the question to a person.

`list_macros` shows macros loaded by Klipper, with their descriptions and any parameters Topsail can identify. `run_macro` accepts a public macro name and optional `params` with uppercase keys and numeric or single-token string values. Topsail shows the invocation for approval. Klipper controls what the macro does, so only approve macros you trust.

## Upload sliced G-code

`upload_gcode` takes the absolute path of a `.gcode` file on the machine running Topsail and stores it on the printer under a unique name. Pass the returned filename to `start_print`, which asks for approval and shows what the slicer recorded: material, temperatures, size and time. Those come from the file, so they help catch mistakes, not attacks.

Topsail doesn't check what the G-code does. Klipper enforces its configured temperature and travel limits, but an approved print runs whatever is in the file, so only approve files you trust. Topsail can upload any `.gcode` file its user can read.

## Develop

```sh
npm install
npm test         # end-to-end against a fake Moonraker, on both protocol eras
npm run dev
```
