/// <reference types="@raycast/api">

/* 🚧 🚧 🚧
 * This file is auto-generated from the extension's manifest.
 * Do not modify manually. Instead, update the `package.json` file.
 * 🚧 🚧 🚧 */

/* eslint-disable @typescript-eslint/ban-types */

type ExtensionPreferences = {
  /** Enable Logging - Log spoken text to file with timestamps */
  "enableLogging": boolean
}

/** Preferences accessible in all the extension's commands */
declare type Preferences = ExtensionPreferences

declare namespace Preferences {
  /** Preferences accessible in the `speak` command */
  export type Speak = ExtensionPreferences & {}
}

declare namespace Arguments {
  /** Arguments passed to the `speak` command */
  export type Speak = {}
}

