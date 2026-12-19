export const STREAM_PHASES = Object.freeze([
  'STEADY_PHASE',
  'SPIKE_PHASE',
  'INVERSION_PHASE',
  'RANDOM_SCATTER_PHASE',
]);

export const PRODUCT_CATEGORIES = Object.freeze([
  'Smartphones & Tablets',
  'Laptops & Workstations',
  'Audio & Headphones',
  'Gaming Consoles & Gear',
  'Casual Wear & Apparel',
  'Footwear & Sneakers',
  'Home Decor & Lighting',
  'Kitchenware & Appliances',
  'Fitness & Outdoor Equipment',
  'Books & Stationery',
]);

/**
 * Create a fresh mutable phase-to-zero map across all canonical STREAM_PHASES.
 * @returns {Record<string, number>}
 */
export function createPhaseZeroMap() {
  const map = {};
  for (const phase of STREAM_PHASES) {
    map[phase] = 0;
  }
  return map;
}

/**
 * Create a fresh mutable category-to-zero map across all 10 canonical PRODUCT_CATEGORIES.
 * @returns {Record<string, number>}
 */
export function createCategoryZeroMap() {
  const map = {};
  for (const category of PRODUCT_CATEGORIES) {
    map[category] = 0;
  }
  return map;
}

export default {
  STREAM_PHASES,
  PRODUCT_CATEGORIES,
  createPhaseZeroMap,
  createCategoryZeroMap,
};
