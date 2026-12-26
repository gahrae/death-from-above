// @ts-check
// Every gameplay number that is tuned by feel lives here (DESIGN.md 4: "compressed reality").
// Distances are game metres; speeds are about half of real, engagement ranges about a third.
const DEG = Math.PI / 180;

export const TUNING = {
  gravity: 9.81,
  soundSpeed: 343,               // m/s: distant impacts and blasts are heard late
  gunship: {
    accel: 9,                    // m/s² towards the commanded velocity (cruise weight)
    brake: 11,                   // m/s² when the command opposes the motion
    cruise: 28,                  // m/s, flying sideways or backwards relative to the nose
    sprint: 42,                  // m/s, flying within sprintCone of the nose
    sprintCone: 35 * DEG,
    noeMax: 22,                  // m/s at NOE (trees)
    yawRate: 60 * DEG,           // nose yaw rate (rad/s)
    yawAccel: 300 * DEG,         // rad/s² (no snapping)
    bands: [
      { name: 'NOE', alt: 5, scale: 1.0 },
      { name: 'LOW', alt: 30, scale: 1.06 },
      { name: 'HIGH', alt: 150, scale: 1.15 },
    ],
    bandTime: 1.7,               // s per band change
    startBand: 1,
    chinFwd: 3.4,                // m from the rotor mast to the gun
    chinDown: 1.4,               // m below the reference altitude
    shadowCapLow: 3,             // shadow offset at HIGH is capped at this multiple of the LOW offset (DESIGN note 2)
  },
  cannon: {
    name: '30 MM',
    round: 'HEDP',
    muzzle: 400,                 // m/s
    drag: 4.64e-4,               // 1/m: loses 40 % of its speed in 1,100 m (WEAPONS 1)
    rof: 10,                     // rounds/s
    maxRange: 1100,
    effRange: 700,
    turretLimit: 110 * DEG,      // either side of the nose
    slew: 120 * DEG,             // rad/s
    bursts: [10, 20, 50, 0],     // 0 = free fire while held
    ammo: 450,
    tracerEvery: 4,
    // dispersion (mrad, full cone diameter)
    baseMrad: 6, manoeuvreMrad: 4, heatMrad: 3, lockHoverMrad: -2,
    hardAccel: 5,                // m/s²: above this the airframe counts as manoeuvring
    fastYaw: 30 * DEG,           // rad/s: above this the airframe counts as manoeuvring
    heatRounds: 30, heatRecover: 4,
    burstWalkMrad: 1.6,          // each burst's mean point is offset by this (sigma)
    walkStepMrad: 0.35,          // and drifts by this per round
    pen: 50,                     // mm steel equivalent (WEAPONS 5)
    penSpread: 0.15,
    spall: 0.45,                 // behind-armour damage per penetration (component hp is 1)
    fragRadius: 3,               // m, against soft targets
    lockRadius: 15,              // m around the aim point (scaled by range)
  },
  camera: {
    lookAhead: 0.35,             // of the screen, towards the aim point
    smooth: 3.5,                 // 1/s
    zoomMin: 0.5, zoomMax: 1.5,
    startZoom: 0.6,              // engagement ranges (300-700 m) need the wide view; see progress.md (open question)
    freeLook: 300,               // m, middle mouse
  },
  wreck: { burnMin: 60, burnMax: 240 },
};
