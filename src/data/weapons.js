// @ts-check
// Weapons carried by ground units (WEAPONS.md 3, 8). The gunship's cannon stays in tuning.js.
// v0 m/s, drag k (1/m, quadratic), rof rounds/s, burst [min,max] rounds, pause [min,max] s between bursts,
// range m against ground targets, air m against the gunship (0 = can't), mrad dispersion (full cone),
// pen mm, frag m (HE fragment radius, 0 = ball), calibre mm, tracer every n rounds (0 none).
export const WEAPONS = {
  rifle:  { name: 'RIFLE', v0: 800, drag: 1.1e-3, rof: 1.5, burst: [1, 3], pause: [0.8, 2.2], range: 450, air: 350, mrad: 4, pen: 4, frag: 0, calibre: 7.62, tracer: 0 },
  mg:     { name: 'MG', v0: 820, drag: 1.0e-3, rof: 11, burst: [6, 14], pause: [1.0, 2.5], range: 800, air: 650, mrad: 5, pen: 8, frag: 0, calibre: 7.62, tracer: 4 },
  hmg:    { name: 'HMG', v0: 860, drag: 5.0e-4, rof: 10, burst: [6, 12], pause: [1.2, 2.5], range: 1400, air: 1100, mrad: 3.5, pen: 22, frag: 0, calibre: 12.7, tracer: 4 },
  ac23:   { name: '23 MM', v0: 970, drag: 6.0e-4, rof: 28, burst: [12, 25], pause: [1.6, 3.2], range: 2000, air: 2000, mrad: 3.2, pen: 35, frag: 1.2, calibre: 23, tracer: 3 },
  ac30:   { name: '30 MM', v0: 960, drag: 4.6e-4, rof: 5, burst: [3, 8], pause: [1.2, 2.5], range: 1800, air: 1300, mrad: 2.5, pen: 60, frag: 2.5, calibre: 30, tracer: 2 },
  tank:   { name: '125 MM', v0: 1650, drag: 1.0e-4, rof: 1, burst: [1, 1], pause: [6.5, 8.5], range: 2500, air: 1500, airHoverOnly: true, mrad: 0.6, pen: 550, frag: 4, calibre: 125, tracer: 1 },
  rpg:    { name: 'RPG', v0: 220, drag: 2.0e-4, rof: 1, burst: [1, 1], pause: [8, 14], range: 300, air: 250, airHoverOnly: true, mrad: 12, pen: 400, frag: 2.5, calibre: 85, tracer: 1, rocket: true },
  manpads:{ name: 'MANPADS', missile: 'ir', range: 0, air: 4200, minAir: 400, pause: [25, 40], salvo: 1 },
  // radar-guided SAM: fired only while the site's search radar holds a track on the gunship (UNITS 3)
  sam:    { name: 'SAM', missile: 'radar', range: 0, air: 6500, minAir: 500, pause: [12, 18], salvo: 1 },
  // indirect fire: lobbed at a spotted target the team can't see; rounds walk in as the observer corrects
  mortar: { name: 'MORTAR', indirect: true, range: 2800, air: 0, pause: [6, 10], burst: [1, 1], rof: 1, frag: 6, calibre: 82, flight: [14, 20], sigma: 40, pen: 0, v0: 0, drag: 0, mrad: 0, tracer: 0 },
};
