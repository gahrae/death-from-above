// @ts-check
// Campaign damage on a freshly generated region (DESIGN 9): levelled buildings and dropped bridges are flagged on the
// layout before the gameplay grids and the terrain bake see it. Indices are stable for a seed (generation is seeded).
/** @param {any} map @param {{buildings?:number[], bridges?:number[]}|null|undefined} damage */
export function applyDamage(map, damage) {
  if (!damage) return map;
  for (const i of damage.buildings || []) if (map.buildings[i]) map.buildings[i].ruined = true;
  for (const i of damage.bridges || []) if (map.bridges[i]) map.bridges[i].broken = true;
  return map;
}
