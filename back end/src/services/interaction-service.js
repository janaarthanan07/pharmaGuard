'use strict';

function intersection(first, second) {
  const secondSet = new Set(second);
  return [...new Set(first.filter((item) => secondSet.has(item)))];
}

function hasInhibitor(role) {
  return /inhibitor/i.test(role);
}

function hasInducer(role) {
  return /inducer/i.test(role);
}

function isProcessedBy(role) {
  return /substrate|metabolized by|requires activation/i.test(role);
}

function enzymeRelationships(drugA, drugB) {
  const relationships = [];
  for (const enzymeA of drugA.enzymes) {
    for (const enzymeB of drugB.enzymes) {
      if (enzymeA.name !== enzymeB.name) continue;

      const aAltersB = (hasInhibitor(enzymeA.role) || hasInducer(enzymeA.role)) && isProcessedBy(enzymeB.role);
      const bAltersA = (hasInhibitor(enzymeB.role) || hasInducer(enzymeB.role)) && isProcessedBy(enzymeA.role);
      const kind = aAltersB || bAltersA ? 'potential-pharmacokinetic' : 'shared-enzyme';
      relationships.push({
        enzyme: enzymeA.name,
        drugARole: enzymeA.role,
        drugBRole: enzymeB.role,
        kind,
        potentiallyActionable: aAltersB || bAltersA,
        direction: aAltersB ? `${drugA.name} may alter ${drugB.name} processing` :
          bAltersA ? `${drugB.name} may alter ${drugA.name} processing` : null
      });
    }
  }
  return [...new Map(relationships.map((item) => [item.enzyme, item])).values()];
}

function riskSummary(sharedTargets, sharedPathways, enzymes) {
  if (enzymes.some((item) => item.potentiallyActionable)) {
    return { level: 'high', label: 'Potential pharmacokinetic interaction', reason: 'An inhibitor or inducer shares an enzyme with a medicine processed by that enzyme.' };
  }
  if (sharedTargets.length || sharedPathways.length) {
    return { level: 'moderate', label: 'Potential pharmacodynamic relationship', reason: 'The medicines share biological targets or pathways in the demo dataset.' };
  }
  return { level: 'unknown', label: 'No direct overlap in this dataset', reason: 'No shared primary targets, enzymes, or pathways were identified in the demo dataset.' };
}

function safeId(value) {
  return value.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/(^-|-$)/g, '');
}

/** Build Cytoscape-compatible graph elements for the selected medicines. */
function buildNetwork(drugA, drugB) {
  const nodes = new Map();
  const edges = [];
  const addNode = (id, name, type) => {
    if (!nodes.has(id)) nodes.set(id, { data: { id, name, type } });
  };
  const addAttributes = (drug, type, attributes, defaultLabel) => {
    for (const attribute of attributes) {
      const name = typeof attribute === 'string' ? attribute : attribute.name;
      const label = typeof attribute === 'string' ? defaultLabel : attribute.role;
      const nodeId = `${type}-${safeId(name)}`;
      addNode(nodeId, name, type);
      edges.push({
        data: {
          id: `${drug.id}-${nodeId}`,
          source: drug.id,
          target: nodeId,
          label
        }
      });
    }
  };

  addNode(drugA.id, drugA.name, 'drug');
  addNode(drugB.id, drugB.name, 'drug');
  for (const drug of [drugA, drugB]) {
    addAttributes(drug, 'target', drug.targets, 'targets');
    addAttributes(drug, 'enzyme', drug.enzymes, '');
    addAttributes(drug, 'pathway', drug.pathways, 'affects');
  }
  return { nodes: [...nodes.values()], edges };
}

function analyzeInteraction(drugA, drugB) {
  const sharedTargets = intersection(drugA.targets, drugB.targets);
  const sharedPathways = intersection(drugA.pathways, drugB.pathways);
  const enzymeInteractions = enzymeRelationships(drugA, drugB);

  return {
    analyzedAt: new Date().toISOString(),
    disclaimer: 'Educational prototype only. This result is not medical advice and must not be used for prescribing or changing medication.',
    drugs: [drugA, drugB],
    sharedTargets,
    sharedPathways,
    enzymeInteractions,
    network: buildNetwork(drugA, drugB),
    summary: riskSummary(sharedTargets, sharedPathways, enzymeInteractions)
  };
}

module.exports = { analyzeInteraction, buildNetwork };
