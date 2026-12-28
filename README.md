HUDS

<img width="648" height="450" alt="Screenshot 2026-12-26 121603" src="https://github.com/user-attachments/assets/3bec38e5-745c-4841-bf22-c29a703a9beb" />
<img width="567" height="467" alt="Screenshot 2026-12-26 121534" src="https://github.com/user-attachments/assets/cf09efee-a70c-4eef-829e-136a64e5261c" />
<img width="575" height="571" alt="Screenshot 2026-12-26 121524" src="https://github.com/user-attachments/assets/ecf003c5-bf25-48dc-a876-226d1eea1639" />

TANKER IMAGES

<img width="1225" height="537" alt="Screenshot 2026-12-27 024104" src="https://github.com/user-attachments/assets/80cef201-00a0-4128-a834-4a29746390ac" />
<img width="1096" height="457" alt="Screenshot 2026-12-27 024051" src="https://github.com/user-attachments/assets/91454c61-f267-44ff-b176-b28a6ff01e38" />
<img width="1375" height="727" alt="Screenshot 2026-12-27 023800" src="https://github.com/user-attachments/assets/4b0588f1-4cca-4266-b484-3d2fef5e7d48" />
<img width="630" height="337" alt="Screenshot 2026-12-27 023631" src="https://github.com/user-attachments/assets/541573df-7eec-48ce-a998-e8bb000a65e1" />
<img width="1125" height="621" alt="Screenshot 2026-12-27 023549" src="https://github.com/user-attachments/assets/a1f1dce3-ef70-4e47-8930-c6622261c1e4" />

BOMBINGS

<img width="1056" height="510" alt="Screenshot 2026-12-27 192639" src="https://github.com/user-attachments/assets/c2807d35-b7e1-4cb8-ab2c-586d4fdc5537" />
<img width="1470" height="572" alt="Screenshot 2026-12-27 024416" src="https://github.com/user-attachments/assets/ca506e2a-4a8c-4e53-b34c-1fd94ece3e72" />
<img width="1420" height="727" alt="Screenshot 2026-12-27 022547" src="https://github.com/user-attachments/assets/86e71824-b3dd-4c83-bb55-f02af2e37158" />
<img width="852" height="432" alt="Screenshot 2026-12-26 235756" src="https://github.com/user-attachments/assets/d343700d-1cc7-4f0d-accd-0707b0883fc9" />

FLARES

<img width="1092" height="505" alt="Screenshot 2026-12-27 022020" src="https://github.com/user-attachments/assets/c7422a51-0632-4823-9ab4-174259671570" />

MISSION

<img width="1175" height="646" alt="Screenshot 2026-12-26 235949" src="https://github.com/user-attachments/assets/8d36a903-f30b-4210-b9a0-71e248dad348" />
<img width="1372" height="740" alt="Screenshot 2026-12-26 235438" src="https://github.com/user-attachments/assets/90d9e200-2638-412a-b7af-2525d2fb36b3" />
<img width="1392" height="687" alt="Screenshot 2026-12-26 122443" src="https://github.com/user-attachments/assets/45cc37d8-bead-4fd0-9092-1cb90139afac" />
<img width="833" height="566" alt="Screenshot 2026-12-26 121446" src="https://github.com/user-attachments/assets/140fc5e4-0813-442b-b0b3-13058b08862c" />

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
