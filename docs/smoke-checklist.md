# Smoke Checklist

Date: 4/11/26

Branch: run-A

Browser: Google Chrome

WAD used: doom1.wad

| Check                       | Expected             | Result (Pass/Fail) | Notes |
| --------------------------- | -------------------- | ------------------ | ----- |
| Load WAD                    | No error in console  | Pass               |       |
| Load E1M1                   | First frame renders  | Pass               |       |
| Move player (WASD + arrows) | Player moves/rotates | Pass               |       |
| Switch level to E1M2        | New level loads      | Pass               |       |
| Console health              | No uncaught errors   | Pass               |       |

## City switch ("new city") checks

Pressing **N** cycles to the next city (E1M1 → E1M2 → … → E1M8 → E1M1). The
level-select dropdown uses the same transition path.

| Check                                                                  | Expected                                                                 | Result (Pass/Fail) | Notes |
| ---------------------------------------------------------------------- | ------------------------------------------------------------------------ | ------------------ | ----- |
| Loading overlay appears immediately on switch                          | "Loading city …" overlay visible; canvas not interactive underneath      |                    |       |
| Overlay only disappears after the new world renders                    | No drivable frame is exposed before the overlay hides                     |                    |       |
| Old traffic/pedestrians/trains do not remain                           | No entity from the previous city is visible or updated                    |                    |       |
| New city spawns its own things at its own positions                    | Sprites and player start match the new level's THINGS lump                |                    |       |
| Camera follows the new player immediately                              | View is framed from the new player's start spot/orientation               |                    |       |
| Camera never targets a removed/left subject                            | Departed/removed things are skipped by sprite projection                  |                    |       |
| Input is ignored during the switch                                     | Held keys do not move the freshly spawned player on its first frame       |                    |       |
| No interactive intermediate state                                      | Either the old working world or the complete new world is shown           |                    |       |
| Failed/duplicate switch                                                | A second N press mid-load is ignored; a failed build keeps the old world  |                    |       |
| Five rapid switches (E1M1…E1M5)                                        | No monotonic frame-time growth; last-round average within 20% of first     |                    |       |
| Memory after returning to a city                                       | JS heap returns near the level of first entry; does not climb per round    |                    |       |
