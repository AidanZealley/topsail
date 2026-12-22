import type { McpServer } from '@modelcontextprotocol/server'
import type { Fleet } from '../fleet.ts'
import { registerAddPrinter } from './add-printer.ts'
import { registerRemovePrinter } from './remove-printer.ts'
import { registerListPrinters } from './list-printers.ts'
import { registerPrinterStatus } from './printer-status.ts'
import { registerListFiles } from './list-files.ts'
import { registerPrintHistory } from './print-history.ts'
import { registerRecentActivity } from './recent-activity.ts'
import { registerListObjects } from './list-objects.ts'
import { registerCancelObject } from './cancel-object.ts'
import { registerWebcamSnapshot } from './webcam-snapshot.ts'
import { registerPausePrint } from './pause-print.ts'
import { registerResumePrint } from './resume-print.ts'
import { registerCancelPrint } from './cancel-print.ts'
import { registerStartPrint } from './start-print.ts'
import { registerTurnOffHeaters } from './turn-off-heaters.ts'
import { registerPreviewPrint } from './preview-print.ts'
import { registerUploadGcode } from './upload-gcode.ts'
import { registerSetTemperature } from './set-temperature.ts'
import { registerListMacros } from './list-macros.ts'
import { registerRunMacro } from './run-macro.ts'
import { registerRestartKlipper } from './restart-klipper.ts'
import { registerEmergencyStop } from './emergency-stop.ts'

export function registerTools(server: McpServer, fleet: Fleet): void {
  registerAddPrinter(server, fleet)
  registerRemovePrinter(server, fleet)
  registerListPrinters(server, fleet)
  registerPrinterStatus(server, fleet)
  registerListFiles(server, fleet)
  registerPrintHistory(server, fleet)
  registerRecentActivity(server, fleet)
  registerWebcamSnapshot(server, fleet)
  registerPausePrint(server, fleet)
  registerResumePrint(server, fleet)
  registerCancelPrint(server, fleet)
  registerListObjects(server, fleet)
  registerCancelObject(server, fleet)
  registerPreviewPrint(server, fleet)
  registerStartPrint(server, fleet)
  registerUploadGcode(server, fleet)
  registerSetTemperature(server, fleet)
  registerTurnOffHeaters(server, fleet)
  registerListMacros(server, fleet)
  registerRunMacro(server, fleet)
  registerRestartKlipper(server, fleet)
  registerEmergencyStop(server, fleet)
}
