# ScreepsProject

Scripting/Coding project for Screeps World.

## Current focus

- Resource gathering
- Spawn, extension, and tower refilling
- Construction and repair
- Controller upgrading fallback
- Low persistent memory usage
- Throttled runtime logging for movement, stuck creeps, idle creeps, spawning, and planning

The main AI is in `main.js`.

## Logging

Logging is enabled in `main.js` through `LOG_CONFIG`.

Temporary console controls:

```js
global.logEnabled = false; // silence logs until the runtime resets
global.logEnabled = true;
global.logLevel = 1; // 0 error, 1 warn, 2 info, 3 debug
```

Export buffer controls:

```js
JSON.stringify(Memory.logs || []); // copy this output here for analysis
Memory.logs = []; // clear exported logs after copying

global.logExportEnabled = true;
global.logExportLevel = 1; // exports error + warn by default
global.logExportLimit = 250; // capped at 500 by code
```

Exported entries use compact keys to reduce memory:

```js
{ t: 12345, l: "w", k: "log-key", m: "message" }
```
