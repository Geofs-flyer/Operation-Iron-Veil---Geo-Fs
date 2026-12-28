# Operation-Iron-Veil---Geo-Fs
full combat mission for Geo-Fs

OPERATION IRON VEIL
GeoFS Combat & Campaign Expansion — README
Version: 4.2.1
Platform: GeoFS
Language: JavaScript
Script type: Tampermonkey UserScript
Developer: Iron Veil
1. Overview
Operation Iron Veil is a standalone JavaScript expansion for GeoFS that introduces a fictional, DCS-style combat environment directly into the browser-based flight simulator.

Rather than simply adding visual effects, Iron Veil combines aircraft simulation, artificial intelligence, interactive avionics, mission progression, persistent campaign data, environmental effects, audio, and controller integration into a single userscript.

The project is designed to expand the existing GeoFS experience without requiring a separate game engine, executable application, or modification to the original simulator's installation.

Everything operates through the browser using GeoFS's internal objects, Cesium rendering capabilities, and native JavaScript APIs.

All combat and aircraft systems described in this project are fictional game mechanics, not real-world operating procedures.
2. Core Features
System	Description
Aircraft AI	Computer-controlled aircraft with energy-based flight behavior
Campaign	Progressive mission structure and persistent squadron data
Wingmen	Friendly AI aircraft
Tanker	KC-10 tanker integration
Threat simulation	Interactive airborne and ground-based game threats
HUD	Dynamic cockpit-style information overlay
Warning system	Visual and audible simulated threat notifications
Visual effects	Smoke, explosions, fire, and aircraft debris
Audio	Procedurally generated sound effects
HOTAS	Compatible game controller integration
Persistence	Browser-based campaign and controller settings
3. Installation
Requirements
- GeoFS running in a compatible desktop browser.
- A userscript manager such as Tampermonkey.
- JavaScript enabled.
- Access to GeoFS's internal Cesium objects.
- Optional compatible game controller.
Installation process
1. Install Tampermonkey in your browser.
2. Open the Tampermonkey dashboard.
3. Create a new userscript.
4. Replace the default contents with the Operation Iron Veil source code.
5. Save the script.
6. Open or refresh GeoFS.
7. Wait for the Iron Veil interface to initialize.
The script automatically runs on supported GeoFS domains, including:
https://www.geo-fs.com/
https://geo-fs.com/
https://*.geo-fs.com/
No external compilation process is required.
4. Project Architecture
Iron Veil is contained within a single JavaScript closure and organized into three major sections.
Part A — Foundation and Rendering
Responsible for:
- Geographic coordinate calculations.
- WGS84 and ECEF coordinate conversions.
- GeoFS and Cesium integration.
- Camera and screen projection.
- Central simulation state.
- Smoke and fire rendering.
- Aircraft and projectile visualization.
- Explosion effects.
- Camera shake.
- Procedural audio.
- HUD drawing utilities.
Part B — Simulation and Campaign
Responsible for:
- Terrain interaction.
- Aircraft flight behavior.
- AI aircraft.
- Friendly aircraft.
- Tanker integration.
- Simulated equipment.
- Campaign progression.
- Mission objectives.
- Persistent operational records.
Part C — Interface and Runtime
Responsible for:
- Audio notifications.
- Warning displays.
- HUD rendering.
- Interactive control panel.
- Keyboard input.
- HOTAS integration.
- Simulation updates.
- Initialization and diagnostics.
5. Aircraft Systems
Artificial intelligence
The aircraft system uses an energy-based flight model rather than relying exclusively on fixed visual animation paths.

The source includes simulation variables representing:
- Airspeed.
- Aircraft energy.
- Altitude.
- Aircraft attitude.
- G-loading.
- Aircraft behavior phases.
- Stall conditions.
- Visual model status.
The project references the following aircraft:
- F-16.
- F/A-18C Hornet.
- KC-10A Extender.
Friendly aircraft
The campaign includes a fictional squadron with named personnel and individual aircraft records.
Callsign	Role
VIPER 1	Player
NAVY 2	Friendly aircraft
NAVY 3	Friendly aircraft
DARKSTAR	AWACS
SHELL 71	Tanker
CREW CHIEF	Maintenance
The operational system stores aircraft identification numbers, accumulated hours, readiness status, and maintenance notes.
6. Campaign System
Operation Iron Veil includes a persistent campaign and squadron management system.
Campaign records
The source maintains:
- Pilot callsign.
- Flight hours.
- Sorties.
- Landing records.
- Mission history.
- Chapter progression.
- Story flags.
- Aircraft readiness.
- Maintenance information.
- Voice settings.
Persistent storage
Campaign data is stored using the browser's localStorage API.
Campaign storage: iv-ops-v1
Controller storage: iv-hotas2
This allows supported campaign and controller information to remain available between browser sessions, provided local storage is preserved.

Clearing browser storage may remove these records.
7. Graphics and Environmental Effects
Iron Veil combines Cesium world-space rendering with HTML canvas-based visual effects.
Visual features
- Dynamic smoke particles.
- Fire effects.
- Expanding explosion animations.
- Ground dust.
- Glowing light effects.
- Aircraft debris visualization.
- Camera shake.
- Screen-projected HUD elements.
Performance optimization
The rendering system uses:
- Reusable billboard collections.
- Cached canvas-generated textures.
- Reusable rendering objects.
- Limited particle collections.
- Shared Cesium geometry resources.
For example, the smoke rendering collection reserves up to 1,400 billboard entries, while flare visualization uses a separate reusable collection.

The intention is to reduce unnecessary object creation and rendering overhead during simulation.
8. Audio System
Iron Veil generates sound effects through the browser's Web Audio API.

The system includes synthesized:
- Environmental sound effects.
- Impact sounds.
- Mechanical audio.
- Warning tones.
- Notification sounds.
- Radio-style communication.
The audio engine uses oscillators, noise buffers, frequency filters, gain controls, and dynamic compression.

A shared audio output bus helps manage overlapping sounds.

Some browsers may require keyboard or mouse interaction before audio becomes available.
9. Heads-Up Display
The custom HUD provides an additional information layer over the GeoFS simulation.

It includes:
- Aircraft-related information.
- Campaign notifications.
- Simulation status.
- Warning indicators.
- Environmental information.
- Communication messages.
- Selected equipment information.
The interface is generated dynamically using JavaScript, HTML, and canvas elements rather than requiring separate interface files.
10. Keyboard Controls
The following bindings are defined in the source code.
Key	Function
P	Pause or resume Iron Veil
I	Toggle main panel
H	Open HOTAS configuration
O	Toggle operations interface
U	Cycle equipment stations
Shift + U	Reload simulated equipment
J	Toggle simulated threat network
.	Dispense visual countermeasure
Q	Alternate visual countermeasure input
,	Dispense alternate countermeasure
These bindings may overlap with existing GeoFS or other userscript controls.

Iron Veil's pause functionality is separate from the simulator's own pause functionality.
11. HOTAS Support
The project supports compatible controllers through the browser's Gamepad API.

Features include:
- Automatic controller detection.
- Configurable button assignments.
- Interactive button-learning interface.
- Persistent controller mappings.
- Button-state monitoring.
The default configuration recognizes three controller inputs, with additional customization available through the HOTAS interface.

Controller compatibility depends on browser support and device recognition.
12. Diagnostics
Iron Veil exposes a developer-facing object through:
window.ironVeil
This object provides access to runtime state, configuration, campaign systems, and diagnostic information.

To inspect the current simulation status:
window.ironVeil.diagnostics()
The diagnostic output can report:
- Current version.
- GeoFS availability.
- Cesium availability.
- Projection status.
- Aircraft position.
- Simulation pause state.
- Campaign phase.
- Fuel state.
- Weather information.
- Aircraft visual status.
- Friendly aircraft status.
- Tanker status.
- Active smoke count.
- Interface mounting status.
- Most recent recorded error.
To restart the campaign:
window.ironVeil.reset()
13. Technical Structure
OPERATION IRON VEIL
│
├── UserScript Metadata
│
├── Core Foundation
│   ├── Constants
│   ├── Geographic Mathematics
│   ├── GeoFS Integration
│   ├── Cesium Integration
│   └── Simulation State
│
├── Rendering
│   ├── World Layer
│   ├── Smoke
│   ├── Fire
│   ├── Explosions
│   ├── Aircraft Visualization
│   └── HUD
│
├── Simulation
│   ├── Terrain
│   ├── Aircraft Behavior
│   ├── Friendly AI
│   ├── Tanker
│   └── Environmental Effects
│
├── Campaign
│   ├── Mission Progression
│   ├── Pilot Records
│   ├── Squadron Records
│   ├── Aircraft Maintenance
│   └── Persistent Storage
│
├── Audio
│   ├── Sound Effects
│   ├── Warning Notifications
│   └── Communications
│
├── User Interface
│   ├── Main Panel
│   ├── Operations Interface
│   └── HOTAS Configuration
│
└── Runtime
    ├── Input Management
    ├── Simulation Loop
    ├── Diagnostics
    └── Initialization
14. Compatibility and Limitations
- Requires GeoFS and compatible browser APIs.
- Depends on internal GeoFS objects that may change after simulator updates.
- Cesium rendering availability affects visual functionality.
- Other userscripts may introduce conflicts.
- Audio behavior depends on browser permissions.
- Controller support depends on the browser's Gamepad API.
- Campaign persistence depends on local storage.
- The uploaded source has been inspected statically; installation, runtime behavior, and performance have not been independently tested.
15. Project Philosophy
Operation Iron Veil is designed to demonstrate how a browser-based flight simulator can be expanded through integrated software systems rather than relying exclusively on cosmetic modifications.

The project's distinguishing feature is the combination of simulation state, aircraft behavior, environmental rendering, audio, campaign progression, and persistent operational records within a single userscript.

The long-term architectural objective is an immersive, modular, performance-conscious simulation environment that complements GeoFS while maintaining its browser-based accessibility.

OPERATION IRON VEIL — v4.2.1

GeoFS simulation expansion.

Single-file JavaScript architecture.
