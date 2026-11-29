/**
 * Load `server-settings.json` and put the resolved values into `process.env`
 * before anything else imports the game.
 *
 * `server.ts` imports this module first on purpose: bot HP/blocks and the round
 * clock are read from the environment, and module-level constants in
 * `serverBot.ts` would otherwise capture the defaults before the file is read.
 * Tests import the game modules directly, so a developer's local settings file
 * can never change a test run.
 */
import { applyServerSettings, loadServerSettings } from './serverSettings';

const loaded = loadServerSettings();
applyServerSettings(loaded.settings);

export const activeSettings = loaded.settings;
export const settingsWarnings = loaded.warnings;
