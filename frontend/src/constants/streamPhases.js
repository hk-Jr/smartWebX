export const STREAM_PHASES = [
  'STEADY_PHASE',
  'SPIKE_PHASE',
  'INVERSION_PHASE',
  'RANDOM_SCATTER_PHASE',
];

export const PHASE_META = {
  STEADY_PHASE: {
    color: '#34d399',
    bg: 'rgba(16, 185, 129, 0.14)',
    border: 'rgba(52, 211, 153, 0.38)',
    label: 'Steady Phase',
    tag: 'NOMINAL',
  },
  SPIKE_PHASE: {
    color: '#f59e0b',
    bg: 'rgba(245, 158, 11, 0.16)',
    border: 'rgba(245, 158, 11, 0.42)',
    label: 'Spike Phase',
    tag: 'SURGE',
  },
  INVERSION_PHASE: {
    color: '#f43f5e',
    bg: 'rgba(244, 63, 94, 0.15)',
    border: 'rgba(244, 63, 94, 0.4)',
    label: 'Inversion Phase',
    tag: 'INVERSION',
  },
  RANDOM_SCATTER_PHASE: {
    color: '#a78bfa',
    bg: 'rgba(167, 139, 250, 0.15)',
    border: 'rgba(167, 139, 250, 0.4)',
    label: 'Random Scatter',
    tag: 'VOLATILE',
  },
};

export const PRODUCT_CATEGORIES = [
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
];

export function createZeroPhaseProbabilities() {
  return STREAM_PHASES.reduce((acc, phase) => {
    acc[phase] = 0;
    return acc;
  }, {});
}

export function getPhaseMeta(phase) {
  return PHASE_META[phase] || PHASE_META.STEADY_PHASE;
}
