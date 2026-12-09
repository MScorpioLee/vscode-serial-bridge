'use strict';

const paneIds = [0, 1, 2, 3];
const splitLayouts = ['columns', 'rows', 'grid'];
const layouts = ['single', ...splitLayouts];

function splitRatio(value) {
  return Number.isInteger(value) && value >= 25 && value <= 75 ? value : 50;
}

function monitorPreferences(value, acceptsBinding = () => true) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return undefined;
  const order = Array.isArray(value.order) && value.order.length === paneIds.length && paneIds.every(id => value.order.includes(id)) ? [...value.order] : [...paneIds];
  return {
    open: value.open === true,
    layout: layouts.includes(value.layout) ? value.layout : 'columns',
    order,
    ratios: Object.fromEntries(splitLayouts.map(layout => [layout, {
      x: splitRatio(value.ratios?.[layout]?.x),
      y: splitRatio(value.ratios?.[layout]?.y),
    }])),
    panes: paneIds.map(index => {
      const binding = Array.isArray(value.panes) ? value.panes[index]?.binding : undefined;
      return typeof binding === 'string' && binding.length <= 128 && (binding === '' || acceptsBinding(binding)) ? {binding} : {};
    }),
  };
}

module.exports = {monitorPreferences};
