/**
 * The registry. Adding a detector is one module beside these and one line here
 * — nothing else in the codebase changes.
 */

import type { Detector } from "../model.js";
import { argumentDrift } from "./argument-drift.js";
import { costAnomaly } from "./cost-anomaly.js";
import { deadTool } from "./dead-tool.js";
import { retryStorm } from "./retry-storm.js";
import { runawayTurn } from "./runaway-turn.js";
import { silentToolFailure } from "./silent-tool-failure.js";
import { toolLoop } from "./tool-loop.js";

export const DETECTORS: Readonly<Record<string, Detector>> = {
  tool_loop: toolLoop,
  runaway_turn: runawayTurn,
  silent_tool_failure: silentToolFailure,
  argument_drift: argumentDrift,
  dead_tool: deadTool,
  retry_storm: retryStorm,
  cost_anomaly: costAnomaly,
};

export { argumentDrift, costAnomaly, deadTool, retryStorm, runawayTurn, silentToolFailure, toolLoop };
